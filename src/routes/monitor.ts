/**
 * 外部监控入口 /api/monitor/video
 *
 * 给 cron-job.org / UptimeRobot 这类外部定时器直接调用的免凭据接口：
 *  - 用签名 token 鉴权（GET /api/monitor/video?token=xxx），token 由后台生成，默认 30 天
 *  - 每次调用扫描未完成的视频任务，实时回查上游并落库
 *  - 返回本轮「新完成」的任务（含视频地址），便于监控端做告警/通知
 */
import { Hono } from "hono";
import type { Env } from "../types";
import { ApiError, ErrorCode, errorResponse } from "../errors";
import { verifyVideoToken, isTerminalVideoStatus, isWaitingSlot } from "../video";
import { inspectVideoTasks } from "./video-inspection";

export const monitorRouter = new Hono<{ Bindings: Env }>();

/** 监控 token 的签名主体（复用视频 token 的 HMAC 方案） */
export const VIDEO_MONITOR_SUBJECT = "__video_monitor__";

monitorRouter.get("/video", async (c) => {
  const env = c.env;
  try {
    if (!(await verifyVideoToken(env, VIDEO_MONITOR_SUBJECT, c.req.query("token")))) {
      throw new ApiError(403, ErrorCode.FORBIDDEN, "监控链接无效或已过期");
    }

    const { scanned, recent, checked } = await inspectVideoTasks(env, "monitor");
    const completed: any[] = [];
    const refreshed: any[] = [];
    let retried = 0;

    for (const { task: r, retried: didRetry } of checked) {
      if (didRetry) retried++;
      refreshed.push({
        id: r.id,
        model: r.model,
        status: r.status,
        progress: r.progress,
        url: r.url ?? null,
        error: r.error ?? null,
        waiting_slot: isWaitingSlot(r),
        retry_count: r.retryCount ?? 0,
        next_retry_at: r.nextRetryAt ?? null,
        created_at: r.createdAt,
      });
      if (isTerminalVideoStatus(r.status)) {
        completed.push({
          id: r.id,
          status: r.status,
          model: r.model,
          url: r.url ?? null,
          error: r.error ?? null,
          created_at: r.createdAt,
        });
      }
    }

    // 全站心跳顺带驱动 CodeBuddy 每日签到：当日去重 + 09:00 前跳过，
    // 因此每分钟一次的心跳里只有当天首次会真正签到，不需要再单独建定时任务。
    let checkin: unknown;
    try {
      const { maybeRunDailyCheckin } = await import("../checkin");
      checkin = await maybeRunDailyCheckin(env);
    } catch (err) {
      checkin = { ran: false, skipped: (err as Error).message || "签到异常" };
    }

    return new Response(
      JSON.stringify({
        ok: true,
        scanned,
        pending: checked.length - completed.length,
        queue_waiting: refreshed.filter((x) => x.waiting_slot).length,
        retried,
        checkin,
        newly_completed: completed,
        tasks: recent.map((t) => {
          const fresh = refreshed.find((x) => x.id === t.id);
          return (
            fresh ?? {
              id: t.id,
              model: t.model,
              status: t.status,
              progress: t.progress,
              url: t.url ?? null,
              error: t.error ?? null,
              created_at: t.createdAt,
            }
          );
        }),
        checked_at: Math.floor(Date.now() / 1000),
      }),
      { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(c, err);
  }
});

/** 签到定时链接的签名主体（与视频监控链接分开，互不通用） */
export const CODEBUDDY_CHECKIN_SUBJECT = "__codebuddy_checkin__";

/**
 * 外部定时入口 /api/monitor/checkin?token=…
 *
 * 给 cron-job.org / UptimeRobot 每天打一次，自动跑完所有 CodeBuddy（WorkBuddy）账号的每日签到。
 * 同日重复调用会被 src/checkin.ts 的日期戳挡掉，误配成分钟级也不会重复签到。
 */
monitorRouter.get("/checkin", async (c) => {
  const env = c.env;
  try {
    if (!(await verifyVideoToken(env, CODEBUDDY_CHECKIN_SUBJECT, c.req.query("token")))) {
      throw new ApiError(403, ErrorCode.FORBIDDEN, "签到链接无效或已过期");
    }
    const { runCodebuddyCheckinAll } = await import("../checkin");
    const r = await runCodebuddyCheckinAll(env);
    return new Response(JSON.stringify({ ok: true, ...r, checked_at: Math.floor(Date.now() / 1000) }), {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (err) {
    return errorResponse(c, err);
  }
});
