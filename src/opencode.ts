import { ApiError, ErrorCode } from "./errors";

// 模型目录是公开接口；推理使用独立的 OpenAI 兼容端点和 Console API Key。
const ORIGIN = "https://opencode.ai";
export const OPENCODE_BASE = ORIGIN + "/inference/openai/v1";
export const OPENCODE_MODELS = ORIGIN + "/inference/v1/models";

export function isOpenCode(slug?: string, kind?: string): boolean {
  return slug === "opencode" || kind === "opencode";
}

export function isOpenCodeBase(base: string): boolean {
  try {
    const u = new URL(base);
    return u.origin === ORIGIN && !u.username && !u.password && !u.search && !u.hash &&
      ["", "/zen/v1", "/inference/v1", "/inference/openai/v1"].includes(u.pathname.replace(/\/+$/, ""));
  } catch {
    return false;
  }
}

export function isClientOnlyModel(id: string): boolean {
  return id.toLowerCase() === "big-pickle" || id.toLowerCase().endsWith("-free");
}

export async function fetchOpenCodeModels(): Promise<string[]> {
  const res = await fetch(OPENCODE_MODELS, {
    headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new ApiError(502, ErrorCode.UPSTREAM_ERROR, "无法连接 OpenCode 官方模型目录"); });
  if (!res.ok) throw new ApiError(502, ErrorCode.UPSTREAM_ERROR, "OpenCode 模型目录返回 HTTP " + res.status);
  const catalog = await res.json().catch(() => null) as { data?: Array<{ id?: string; type?: string; api?: Record<string, unknown> }> } | null;
  const data = catalog?.data;
  if (!Array.isArray(data)) throw new ApiError(502, ErrorCode.UPSTREAM_ERROR, "OpenCode 模型目录格式不正确");
  return [...new Set(data.filter(m => typeof m?.id === "string" && m.id && m.type === "chat" &&
    m.api?.["chat-completions"] && !isClientOnlyModel(m.id)).map(m => m.id!))];
}

export async function requestOpenCodeChat(apiKey: string, body: Record<string, unknown>): Promise<Response> {
  if (!apiKey.trim() || apiKey.trim() === "public") throw new Error("OpenCode 需要有效的 Console API Key");
  // 旧配置的镜像或中转只用于匿名请求，不能将用户的正式密钥转发给它们。
  return fetch(OPENCODE_BASE + "/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(110000),
    headers: { authorization: "Bearer " + apiKey.trim(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
