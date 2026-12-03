/**
 * 出站中转（egress）
 *
 * 背景：Cloudflare Workers 的出口是共享的 Cloudflare 内部 IP，部分上游（如 agnes）
 * 会按来源 IP 做限流，返回 429 / error code 1015。换 key、换请求头都无效，
 * 只能把请求交给另一条出口代发。
 *
 * 做法：渠道上配置 egressUrl（EdgeOne 中转地址），该渠道的所有上游请求打包成信封
 * 发给中转，由中转用自己的出口发出，再把状态码与响应体原样带回。
 *
 * 约定：
 *   - egressUrl 为空 = 直连（默认行为，零开销）
 *   - egressUrl 必须是 https 地址，末尾斜杠自动去掉
 *   - 鉴权令牌来自环境变量 EGRESS_TOKEN，与中转侧的 PROXY_TOKEN 一致
 */
import type { Env } from "./types";

export type Egress = { url: string; token: string } | null;

/** 把渠道上的 egressUrl + 环境变量解析成可用的中转配置；无效或不配置时返回 null（直连） */
export function resolveEgress(env: Env, egressUrl?: string | null): Egress {
  const url = String(egressUrl || "").trim().replace(/\/+$/, "");
  if (!url || !/^https:\/\//i.test(url)) return null;
  return { url, token: String((env as any)?.EGRESS_TOKEN || "") };
}

/**
 * 统一出站入口：有中转就发信封，没有就普通 fetch。
 * 返回的 Response 语义与直连一致（状态码、响应头、流式 body 都不变），
 * 因此上层的重试、故障转移、SSE 透传逻辑不需要任何改动。
 */
export async function egressFetch(egress: Egress, target: string, init: RequestInit): Promise<Response> {
  if (!egress) return fetch(target, init);

  if (!egress.token) {
    throw new Error("该渠道配置了出站中转，但服务端未设置 EGRESS_TOKEN");
  }

  const headers = new Headers((init.headers as any) || {});
  // 不用 Headers.entries()：服务端 tsconfig 未启用 DOM.Iterable
  const headerObject: Record<string, string> = {};
  headers.forEach((value, key) => {
    headerObject[key] = value;
  });

  const envelope = {
    url: target,
    method: String(init.method || "GET").toUpperCase(),
    headers: headerObject,
    // 目前所有上游请求体都是 JSON 字符串；二进制场景（音频上传等）后续再补 base64
    body: typeof init.body === "string" ? init.body : undefined,
    bodyEncoding: "utf8",
    timeoutMs: 110_000,
  };

  return fetch(`${egress.url}/relay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-relay-token": egress.token,
    },
    body: JSON.stringify(envelope),
    signal: init.signal ?? undefined,
  });
}
