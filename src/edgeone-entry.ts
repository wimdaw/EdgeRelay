/**
 * EdgeOne Makers 云函数入口 onRequest
 */
import crypto from "node:crypto";

// 确保 Node 运行时环境提供标准 Web Crypto
if (typeof globalThis.crypto === "undefined") {
  // @ts-ignore
  globalThis.crypto = crypto;
} else {
  if (!globalThis.crypto.randomUUID && crypto.randomUUID) {
    globalThis.crypto.randomUUID = crypto.randomUUID.bind(crypto);
  }
  if (!globalThis.crypto.subtle && (crypto as any).webcrypto) {
    // @ts-ignore
    globalThis.crypto.subtle = (crypto as any).webcrypto.subtle;
  }
}

import app from "./index";

/**
 * EdgeOne 标准入口
 */
export async function onRequest(context: any) {
  const incoming: Request = context.request;

  const env = {
    ...process.env,
    ...(context?.env || {}),
  };

  const method = (incoming.method || "GET").toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";

  const headers = new Headers(incoming.headers);
  if (typeof context.clientIp === "string" && context.clientIp) headers.set("eo-connecting-ip", context.clientIp);
  let request = hasBody ? incoming : new Request(incoming.url, { method, headers });
  if (hasBody) {
    try {
      const buf = await incoming.arrayBuffer();
      request = new Request(incoming.url, {
        method,
        headers,
        body: buf.byteLength > 0 ? buf : undefined,
      });
    } catch (err: any) {
      console.error("[Entry] Failed to materialize request body:", err?.message);
      request = incoming;
    }
  }

  return await app.fetch(request, env, context);
}

export default app;
