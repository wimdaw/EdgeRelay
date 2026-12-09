/**
 * 普通用户个人用量统计路由 /api/usage/*
 */
import { Hono } from "hono";
import type { Env, HandlerCtx } from "../types";
import { requireUser } from "../auth";
import { errorResponse } from "../errors";
import { json } from "../settings";
import { getUserSummary } from "../storage/user-summary";
import { getUserUsageRecords } from "../storage/db";

export const usageRouter = new Hono<{ Bindings: Env }>();

/** 个人用量概览：对齐前端 Stats 结构 */
usageRouter.get("/summary", async (c) => {
  const hCtx: HandlerCtx = { env: c.env, req: c.req as any };
  try {
    const user = await requireUser(hCtx);
    const today = new Date().toISOString().slice(0, 10);
    const s = await getUserSummary(c.env,user.id,today);
    const { requests: totalN, success: successN, prompt: pt, completion: ct, cost } = s;
    const errorN = totalN - successN;
    const byModelList = Object.entries(s.byModel).map(([public_model,v]) => ({public_model,...v}));
    return json({
      requests: totalN,
      errorRate: totalN ? +(errorN / totalN).toFixed(4) : 0,
      promptTokens: pt,
      completionTokens: ct,
      cost,
      currency: "CNY",
      pendingContentFlags: 0,
      byStatus: [
        { status: "success", n: successN },
        { status: "error", n: errorN },
      ],
      byModel: byModelList,
    });
  } catch (err) {
    return errorResponse(hCtx, err);
  }
});

/** 个人用量走势图：对齐前端 { points: TrendPoint[] } */
usageRouter.get("/trend", async (c) => {
  const hCtx: HandlerCtx = { env: c.env, req: c.req as any };
  try {
    const user = await requireUser(hCtx);
    const days = Math.min(Number(c.req.query("days")) || 7, 30);
    const now = Date.now();

    // 各天数据并发读取：7/14/30 天分别从 N 轮串行降为 1 轮
    const dates = Array.from({ length: days }, (_, i) => new Date(now - (days - 1 - i) * 86400 * 1000).toISOString().slice(0, 10));
    const totals = await Promise.all(dates.map(d => getUserSummary(c.env,user.id,d)));
    const points = dates.map((date,i) => {
      const s = totals[i]; return { date,requests:s.requests,tokens:s.prompt+s.completion,errors:s.requests-s.success,cost:s.cost };
    });

    return json({ days, points });
  } catch (err) {
    return errorResponse(hCtx, err);
  }
});

/** 个人用量日志列表：对齐前端 { logs: UsageLog[] } */
usageRouter.get("/logs", async (c) => {
  const hCtx: HandlerCtx = { env: c.env, req: c.req as any };
  try {
    const user = await requireUser(hCtx);
    const today = new Date().toISOString().slice(0, 10);
    const records = await getUserUsageRecords(c.env, user.id, today);

    const logs = records.slice(0, 50).map((r) => ({
      id: r.id,
      request_id: r.requestId,
      user_id: r.userId,
      public_model: r.publicModel,
      status: r.status,
      latency_ms: r.latencyMs ?? 0,
      prompt_tokens: r.promptTokens ?? 0,
      completion_tokens: r.completionTokens ?? 0,
      cost_usd: r.costUsd ?? 0,
      stream: r.stream ?? 0,
      error_code: r.errorCode ?? null,
      attempts: r.attempts ?? 1,
      ip: r.ip ?? "",
      created_at: r.createdAt,
    }));

    return json({ logs });
  } catch (err) {
    return errorResponse(hCtx, err);
  }
});
