/**
 * 计费与额度 (EdgeOne Pages + Blob)
 *  - 请求前：按 max_tokens 估算冻结额度（hold），余额不足抛 402
 *  - 响应后：按实际 usage 结算（capture），差额解冻（release）
 *  - 全部变动写 ledger 流水，可对账/导出
 *  - Key 级额度在认证层已检查（api_keys.spentUsd）
 *
 * 运行环境适配：EdgeOne 每次请求都是全新进程，余额与账本**必须在本请求内 await 落库**；
 * 余额单键写 + 账本按 scope 分组批量读改写，全部并行，付费调用也只多 1~2 轮往返。
 * 零费用调用（免费模型）完全跳过余额/账本，热路径零计费开销。
 */
import type { HandlerCtx } from "./types";
import { ApiError, ErrorCode } from "./errors";
import { uuid } from "./crypto";
import { createOnce, getBlobStore } from "./storage/blob-store";
import {
  getAllPricing,
  getOrCreateBalance,
  changeWallet,
  touchApiKeyUsage,
} from "./storage/db";

export type Pricing = {
  publicName: string;
  inputPerMillion: number;
  outputPerMillion: number;
  currency: string;
  rpmLimit?: number | null;
};

export function estimateCost(p: Pricing, promptTokens: number, completionTokens: number): number {
  return (promptTokens / 1_000_000) * p.inputPerMillion + (completionTokens / 1_000_000) * p.outputPerMillion;
}

/**
 * 取模型定价。
 * 只做精确匹配：定价表以模型的 publicName 为键，调用方应传入库里登记的规范名
 * （路由解析后的 model.publicName），避免大小写模糊匹配在同名歧义时取错价格，
 * 更不能因为取不到价格就把付费模型当成免费模型放行。
 */
export async function getPricing(env: any, publicName: string): Promise<Pricing | null> {
  const map = await getAllPricing(env);
  const p = map[publicName];
  return p
    ? {
        publicName: p.publicName,
        inputPerMillion: p.inputPerMillion,
        outputPerMillion: p.outputPerMillion,
        currency: p.currency,
        rpmLimit: p.rpmLimit,
      }
    : null;
}

export async function getBalance(env: any, scope: string): Promise<{ available: number; frozen: number; currency: string }> {
  const b = await getOrCreateBalance(env, scope);
  return { available: b.available, frozen: b.frozen, currency: b.currency };
}

/** 同一版本同时包含余额与流水；条件创建成功才算提交。 */
export async function hold(c: HandlerCtx, scope: string, amount: number, requestId: string, userRole?: string): Promise<{ holdId: string }> {
  if (userRole === "superadmin" || amount <= 0) return { holdId: "" };
  const holdId = uuid();
  await changeWallet(c.env,scope,"hold:"+holdId,bal => {
    if (bal.available - bal.frozen < amount) throw new ApiError(402,ErrorCode.INSUFFICIENT_BALANCE,"余额不足，请充值");
    bal.frozen += amount;
    return [{ id: holdId,scope,type:"hold",amount,balanceAfter:bal.available-bal.frozen,requestId,createdAt:bal.updatedAt }];
  });
  return { holdId };
}

export async function settle(c: HandlerCtx, args: { scope: string; holdId: string; heldAmount: number; actualCost: number; requestId: string; userId: string; apiKeyId?: string; unlimited?: boolean; operationId?: string }): Promise<void> {
  if (!args.holdId && !args.actualCost && !args.heldAmount) return;
  const id = args.holdId || args.operationId || uuid();
  const result = await changeWallet(c.env,args.scope,"close:"+id,bal => {
    if (!args.unlimited) {
      bal.available -= args.actualCost;
      bal.frozen = Math.max(0,bal.frozen-args.heldAmount);
    }
    const common = { scope: args.scope, userId: args.userId, requestId: args.requestId, balanceAfter: bal.available, createdAt: bal.updatedAt };
    const rows: import("./types").LedgerEntryRecord[] = [{ ...common,id: id+":capture",type:"capture",amount:args.actualCost }];
    if (!args.unlimited && args.heldAmount > args.actualCost) rows.push({ ...common,id:id+":release",type:"release",amount:args.heldAmount-args.actualCost });
    return rows;
  });
  if (!args.unlimited && result.balance.available <= 0 && args.userId) {
    const { syncUserVipStatus } = await import("./storage/db");
    await syncUserVipStatus(c.env,args.userId,result.balance.available);
  }
  if (args.apiKeyId && args.actualCost > 0) touchApiKeyUsage(c.env,args.apiKeyId,{ spentDelta:args.actualCost, operationId:id });
}

export async function releaseHold(c: HandlerCtx,scope: string,holdId: string,heldAmount: number,requestId: string): Promise<void> {
  if (!holdId || heldAmount <= 0) return;
  await changeWallet(c.env,scope,"close:"+holdId,bal => {
    bal.frozen = Math.max(0,bal.frozen-heldAmount);
    return [{ id:holdId+":release",scope,type:"release",amount:heldAmount,balanceAfter:bal.available-bal.frozen,requestId,createdAt:bal.updatedAt }];
  });
}

export async function topup(c: HandlerCtx,scope: string,amount: number,memo: string,operationId = uuid(), requireFunds = false): Promise<void> {
  await changeWallet(c.env,scope,"topup:"+operationId,bal => {
    if (requireFunds && bal.available-bal.frozen < -amount) throw new ApiError(402,ErrorCode.INSUFFICIENT_BALANCE,"可转出余额不足");
    bal.available += amount;
    return [{ id:operationId,scope,type:amount >= 0 ? "topup" : "adjustment",amount,balanceAfter:bal.available,memo,createdAt:bal.updatedAt }];
  });
}

/** Each leg can resume after a function restart. An operation ID cannot be reused for a different transfer. */
export async function transferCredit(c: HandlerCtx, input: { id: string; actor: string; from: string; to: string; amount: number; memo: string }) {
  const { id, actor, from, to, amount, memo } = input;
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(id) || !Number.isFinite(amount) || amount === 0 || from === to) {
    throw new ApiError(400, ErrorCode.BAD_REQUEST, "充值参数或业务编号无效");
  }
  const key = "transfer:" + actor + ":" + id;
  const store = getBlobStore(c.env);
  if (!(await createOnce(store,key,{ from, to, amount, memo }))) {
    const saved = await store.get(key,{type:"json",consistency:"strong"});
    if (!saved || saved.from !== from || saved.to !== to || saved.amount !== amount)
      throw new ApiError(409,ErrorCode.BAD_REQUEST,"该业务编号已绑定其他转账");
  }
  if (amount > 0) await topup(c,from,-amount,"转出至 " + to,key + ":debit",from !== "system:mint");
  await topup(c,to,amount,memo,key + ":credit");
}
