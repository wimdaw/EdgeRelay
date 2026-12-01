/**
 * Cloudflare Workers / Pages Functions 入口
 *
 * 对应 EdgeOne 版的 src/edgeone-entry.ts，差异：
 *   - Workers 的 fetch(request, env, ctx) 签名，无需手工 materialize body
 *   - env 由平台注入（含 D1 绑定 DB），不再从 process.env 兜底
 *   - 保留 waitUntil 供后台任务使用
 */
import app from "./index";
import { primeEdgeOneStore } from "./storage/blob-store";

export interface CloudflareEnv {
  /** D1 数据库绑定（wrangler.toml 中 [[d1_databases]]） */
  DB: unknown;
  ENCRYPTION_KEY?: string;
  SESSION_SECRET?: string;
  [key: string]: unknown;
}

/** 兼容 Node 风格的 process.env 读取（部分旧代码仍在用） */
function ensureProcessEnvShim(env: CloudflareEnv): void {
  const g = globalThis as any;
  if (typeof g.process === "undefined") {
    g.process = { env: {} };
  }
  if (!g.process.env) g.process.env = {};
  // 把 Workers 的 env 绑定镜像到 process.env，避免旧代码读到 undefined
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === "string" && !(k in g.process.env)) {
      g.process.env[k] = v;
    }
  }
}

export default {
  async fetch(request: Request, env: CloudflareEnv, ctx: any): Promise<Response> {
    ensureProcessEnvShim(env);

    // 诊断信息，供 /health 读取
    const g = globalThis as any;
    g.__EO_CTX_KEYS = ["waitUntil", "passThroughOnException"];
    g.__EO_CTX_WAITUNTIL = typeof ctx?.waitUntil === "function";
    g.__EO_CTX_ENV_KEYS = Object.keys(env || {});

    // EdgeOne 驱动需要异步预置；D1 场景下直接返回
    await primeEdgeOneStore(env);

    const finalEnv = {
      ENCRYPTION_KEY: env.ENCRYPTION_KEY || "edgerelay-default-encryption-secret-32b",
      SESSION_SECRET: env.SESSION_SECRET || "edgerelay-default-session-secret-32b",
      ...env,
    };

    return await app.fetch(request, finalEnv as any, ctx);
  },
};
