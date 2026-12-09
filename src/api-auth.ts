/**
 * 媒体类接口（视频 / 图片）共用的 API Key 认证
 *
 * 与 /v1/chat/completions 的校验口径保持一致：
 * Bearer sk-gw-* → 哈希查库 → 状态/过期/额度 → IP 白名单 → 记录 lastUsedAt
 * 返回限流所需的默认配额（RPM / TPM / 并发）。
 */
import type { Env, ApiKeyRecord } from "./types";
import { clientIp } from "./auth";
import { ApiError, ErrorCode } from "./errors";
import { getSettings } from "./settings";
import { claimSignatureNonce } from "./ratelimit";
import { hmacHex, timingSafeEqualHex, sha256Hex } from "./crypto";
import { getApiKeyByHash, getBlobStore, touchApiKeyUsage } from "./storage/db";

export type ApiKeyAuth = {
  keyId: string;
  userId: string;
  row: ApiKeyRecord;
  limits: { rpm: number; tpm: number; concurrency: number };
  ip: string;
};

export function assertKeyIp(row: { ipWhitelist?: string | null }, ip: string): void {
  if (!row.ipWhitelist) return;
  let list: unknown;
  try { list = JSON.parse(row.ipWhitelist); } catch { /* fail closed */ }
  if (!Array.isArray(list) || !list.every(v => typeof v === "string") || (list.length && (ip === "unknown" || !list.includes(ip))))
    throw new ApiError(403, ErrorCode.FORBIDDEN, "来源 IP 不在白名单内");
}

export async function authenticateSkGwKey(c: any): Promise<ApiKeyAuth> {
  const env = c.env as Env;
  const authHeader = c.req.header("authorization") ?? "";
  const am = authHeader.match(/^Bearer\s+(sk-gw-\S+)$/i);
  if (!am) throw new ApiError(401, ErrorCode.AUTH_REQUIRED, "缺少 Bearer API Key");

  const keyHash = await sha256Hex(am[1]!);
  const nowSec = Math.floor(Date.now() / 1000);
  const [row, settings] = await Promise.all([getApiKeyByHash(env, keyHash), getSettings(env)]);
  if (!row) throw new ApiError(401, ErrorCode.AUTH_INVALID, "API Key 无效");
  if (row.status === "revoked") throw new ApiError(401, ErrorCode.KEY_REVOKED, "API Key 已撤销");
  if (row.expiresAt && row.expiresAt < nowSec) throw new ApiError(401, ErrorCode.KEY_EXPIRED, "API Key 已过期");
  if (row.quotaUsd !== null && row.quotaUsd !== undefined && row.spentUsd >= row.quotaUsd) {
    throw new ApiError(429, ErrorCode.KEY_QUOTA_EXCEEDED, "该 API Key 额度已用尽");
  }

  const ip = clientIp({
    url: c.req.url,
    method: c.req.method,
    header: (n: string) => c.req.header(n),
    text: () => c.req.text(),
    json: () => c.req.json(),
  });

  assertKeyIp(row, ip);
  const owner = await getBlobStore(env).get("user:" + row.userId, { type: "json", consistency: "strong" });
  if (!owner || owner.status !== "active") throw new ApiError(403, ErrorCode.FORBIDDEN, "账户不可用");
  if (row.requiresSigning) {
    const ts = c.req.header("x-timestamp") || "";
    const sig = (c.req.header("x-signature") || "").toLowerCase();
    if (!/^\d{10}$/.test(ts) || Math.abs(nowSec - Number(ts)) > 300 || !/^[0-9a-f]{64}$/.test(sig))
      throw new ApiError(401, ErrorCode.SIGNATURE_INVALID, "缺少有效的请求签名或时间戳");
    const u = new URL(c.req.url);
    if (!c.req.raw?.clone) throw new ApiError(401, ErrorCode.SIGNATURE_INVALID, "当前入口不支持已签名请求");
    const digest = await sha256Hex(await c.req.raw.clone().text());
    const canonical = [ts, c.req.method.toUpperCase(), u.pathname + u.search, digest].join("\n");
    const expected = await hmacHex(am[1], canonical);
    if (!(await timingSafeEqualHex(expected, sig)) || !(await claimSignatureNonce(env, sig, ts)))
      throw new ApiError(401, ErrorCode.SIGNATURE_INVALID, "请求签名无效或已使用");
  }

  touchApiKeyUsage(env, row.id, { lastUsedAt: nowSec });

  return {
    keyId: row.id,
    userId: row.userId,
    row,
    limits: { rpm: settings.defaultRpm, tpm: settings.defaultTpm, concurrency: 10 },
    ip,
  };
}

/** 模型白名单校验（支持 slug/model 定向写法；大小写不敏感） */
export function assertModelAllowed(row: { modelWhitelist?: string | null }, publicModel: string): void {
  if (!row.modelWhitelist) return;
  try {
    const whitelist = JSON.parse(row.modelWhitelist) as string[];
    const sub = publicModel.includes("/") ? publicModel.slice(publicModel.indexOf("/") + 1) : publicModel;
    // 大小写不敏感比较：用户写 GLM-4.7-Flash 而白名单登记的是 glm-4.7-flash 时也应放行
    const allowed = whitelist.some(
      (w) => w === publicModel || w === sub || w.toLowerCase() === publicModel.toLowerCase() || w.toLowerCase() === sub.toLowerCase()
    );
    if (Array.isArray(whitelist) && whitelist.length && !allowed) {
      throw new ApiError(403, ErrorCode.MODEL_NOT_ALLOWED, `该 Key 无权调用模型 ${publicModel}`);
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(403, ErrorCode.MODEL_NOT_ALLOWED, "Key 模型白名单配置无效");
  }
}
