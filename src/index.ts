/**
 * EdgeRelay 主应用入口 (Hono + EdgeOne Pages)
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./types";
import { chatRouter } from "./routes/chat";
import { modelsRouter, apiModelsRouter } from "./routes/models";
import { authRouter } from "./routes/auth";
import { keysRouter } from "./routes/keys";
import { billingRouter } from "./routes/billing";
import { payRouter } from "./routes/pay";
import { adminRouter } from "./routes/admin";
import { backupRouter } from "./routes/backup";
import { usageRouter } from "./routes/usage";
import { inviteRouter } from "./routes/invite";
import { profileRouter } from "./routes/profile";
import { siteRouter } from "./routes/site";
import { videoRouter } from "./routes/video";
import { imagesRouter } from "./routes/images";
import { audioRouter } from "./routes/audio";
import { userProvidersRouter } from "./routes/user-providers";
import { chatroomRouter } from "./routes/chatroom";
import { monitorRouter } from "./routes/monitor";
import { videoManageRouter } from "./routes/video-manage";
import { playgroundRouter } from "./routes/playground";
import { staticRouter } from "./routes/static";

const app = new Hono<{ Bindings: Env }>();

// 1. 全局 CORS 中间件（单例，避免每个请求重复构造中间件闭包）
const corsMiddleware = cors({
  origin: (origin, c) => {
    const allowStr = (c.env as any)?.CORS_ORIGINS ?? "";
    const allowList = allowStr.split(",").map((s: string) => s.trim()).filter(Boolean);
    if (allowList.length === 0) return origin || "*";
    return origin && allowList.includes(origin) ? origin : allowList[0];
  },
  allowHeaders: ["authorization", "content-type", "x-request-id", "x-timestamp", "x-signature"],
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  maxAge: 86400,
  credentials: true,
});
app.use("*", corsMiddleware);

// 2. 健康检查（附带实例探针：同一进程内 instance 不变、requests 递增，便于确认热复用）
const INSTANCE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let instanceRequests = 0;

/** 按实际绑定推断运行平台，部署后可据此核对适配是否生效 */
function detectEngine(env: any): string {
  if (env?.DB && typeof env.DB.prepare === "function") {
    // Pages 会注入 CF_PAGES 标记，据此区分 Pages 与独立 Worker
    return env?.CF_PAGES ? "cloudflare-pages" : "cloudflare-workers";
  }
  // 无 D1 绑定时为本地/其他运行时
  return "unknown";
}
function detectStorage(env: any): string {
  return env?.DB && typeof env.DB.prepare === "function" ? "cloudflare-d1" : "unknown";
}

app.get("/health", (c) =>
  c.json({
    status: "ok",
    engine: detectEngine(c.env),
    storage: detectStorage(c.env),
    instance: INSTANCE_ID,
    requests: ++instanceRequests,
    ctxKeys: (globalThis as any).__EO_CTX_KEYS ?? null,
    waitUntil: (globalThis as any).__EO_CTX_WAITUNTIL ?? null,
    envKeys: (globalThis as any).__EO_CTX_ENV_KEYS ?? null,
  })
);

// 3. 核心 API 路由
app.route("/v1/chat/completions", chatRouter);
app.route("/v1/videos", videoRouter);
app.route("/v1/images", imagesRouter);
app.route("/v1/audio", audioRouter);
app.route("/api/monitor", monitorRouter);
app.route("/api/video", videoManageRouter);
app.route("/api/playground", playgroundRouter);
app.route("/v1/models", modelsRouter);
app.route("/api/models", apiModelsRouter);
app.route("/api/auth", authRouter);
app.route("/api/keys", keysRouter);
app.route("/api/billing", billingRouter);
app.route("/api/pay", payRouter);
app.route("/api/admin", adminRouter);
app.route("/api/admin/backup", backupRouter);
app.route("/api/usage", usageRouter);
app.route("/api/invite", inviteRouter);
app.route("/api/user/profile", profileRouter);
app.route("/api/user/providers", userProvidersRouter);
app.route("/api/chatroom", chatroomRouter);
app.route("/api", siteRouter);

// 4. 静态资产与 SPA Fallback 路由（最后挂载）
app.route("/", staticRouter);

export default app;
