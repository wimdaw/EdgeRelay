/**
 * 出站中转（egress）
 *
 * 背景：Cloudflare Workers 的出口是共享的 Cloudflare 内部 IP，部分上游（如 agnes）
 * 会按来源 IP 做限流，返回 429 / error code 1015。换 key、换请求头都无效，
 * 只能把请求交给另一条出口代发。
 *
 * 做法：渠道上配置 egressUrl（中转地址），该渠道的所有上游请求打包成信封发给中转，
 * 由中转用自己的出口发出，再把状态码与响应体原样带回。
 *
 * 令牌存储：单独一个键 `egress:config`，不走 config:all 快照缓存。
 * 快照是 stale-while-revalidate 的，改了配置后不同 isolate 会短时间读到旧值，
 * 令牌这种「改完就要立刻生效」的东西不能受这个影响。
 *
 * 令牌来源（优先级从高到低）：
 *   1. 环境变量 EGRESS_TOKEN（兼容旧部署，配了就优先用）
 *   2. 后台「出站中转」保存的令牌（AES-GCM 加密存库）
 */
import type { Env } from "./types";
import { decryptSecret, encryptSecret } from "./crypto";
import { getBlobStore } from "./storage/blob-store";

export type Egress = { url: string; token: string } | null;

const EGRESS_KEY = "egress:config";

/** 令牌短缓存：避免每个上游请求都读一次库（同一 isolate 内 30 秒） */
let tokenCache: { value: string; at: number } | null = null;
const TOKEN_CACHE_TTL_MS = 30_000;

/** 读取加密后的令牌（直连存储，绕过配置快照缓存） */
export async function readEgressTokenEnc(env: Env): Promise<string | null> {
  try {
    const store = getBlobStore(env);
    const raw = (await store.get(EGRESS_KEY, { type: "json", consistency: "strong" })) as { tokenEnc?: string } | null;
    return raw?.tokenEnc || null;
  } catch {
    return null;
  }
}

/** 保存令牌；传空串表示清除。写入后清掉本地缓存，立即生效 */
export async function saveEgressToken(env: Env, token: string): Promise<void> {
  const store = getBlobStore(env);
  const value = String(token || "").trim();
  if (!value) {
    await store.delete(EGRESS_KEY);
  } else {
    await store.setJSON(EGRESS_KEY, { tokenEnc: await encryptSecret(env, value), updatedAt: Date.now() });
  }
  tokenCache = null;
}

/** 后台保存令牌后调用，立即失效本地缓存 */
export function invalidateEgressTokenCache(): void {
  tokenCache = null;
}

async function resolveToken(env: Env): Promise<string> {
  const fromEnv = String((env as any)?.EGRESS_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  if (tokenCache && Date.now() - tokenCache.at < TOKEN_CACHE_TTL_MS) return tokenCache.value;
  const enc = await readEgressTokenEnc(env);
  const value = enc ? await decryptSecret(env, enc) : "";
  tokenCache = { value, at: Date.now() };
  return value;
}

/** 把渠道上的 egressUrl 解析成可用的中转配置；未配置或非法时返回 null（直连） */
export async function resolveEgress(env: Env, egressUrl?: string | null): Promise<Egress> {
  const url = String(egressUrl || "").trim().replace(/\/+$/, "");
  if (!url || !/^https:\/\//i.test(url)) return null;
  return { url, token: await resolveToken(env) };
}

/**
 * 统一出站入口：有中转就发信封，没有就普通 fetch。
 * 返回的 Response 语义与直连一致（状态码、响应头、流式 body 都不变），
 * 因此上层的重试、故障转移、SSE 透传逻辑不需要任何改动。
 */
export async function egressFetch(egress: Egress, target: string, init: RequestInit): Promise<Response> {
  if (!egress) return fetch(target, init);

  if (!egress.token) {
    throw new Error("该渠道配置了出站中转，但后台未保存中转令牌");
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
