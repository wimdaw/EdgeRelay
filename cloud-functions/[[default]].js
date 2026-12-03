/**
 * EdgeOne 通用出站中转（proxy）
 *
 * 一个文件、零依赖。为「出口 IP 被上游限流」的调用方提供代发通道，
 * 同时兼容主流 LLM 协议的路径透传（OpenAI / Anthropic / Gemini）。
 *
 * 注意：这是 HTTP 层转发，不是 TCP 代理。EdgeOne 云函数不提供裸 socket，
 * 因此 SOCKS5 / Trojan / VLESS / HTTP CONNECT 这类协议无法实现。
 *
 * 环境变量：
 *   PROXY_TOKEN         必填。调用方通过 x-relay-token 头或 ?_token= 传入
 *   PROXY_UPSTREAMS     可选。命名上游表，两种写法：
 *                         agnes=https://apihub.agnes-ai.com,other=https://api.example.com
 *                         {"agnes":"https://apihub.agnes-ai.com"}
 *                       默认 agnes=https://apihub.agnes-ai.com
 *   PROXY_ALLOW_HOSTS   可选。信封模式允许的目标主机，逗号分隔，支持 *.example.com
 *                       默认等于所有命名上游的 host
 *   PROXY_DEFAULT       可选。默认上游名，默认 agnes
 *
 * 路由：
 *   GET  /                      健康检查（不含敏感信息）
 *   GET  /health                详细自检（出口 IP / 区域 / 上游表），需鉴权
 *   *    /u/<name>/<path>       反向代理到命名上游
 *   *    /v1/*、/v1beta/* 等    反向代理到默认上游（SDK 可直接把 base_url 指向本站）
 *   POST /relay                 信封模式，可指定任意白名单内的目标
 */
import crypto from "node:crypto";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_TIMEOUT_MS = 118000;
const DEFAULT_TIMEOUT_MS = 110000;

const STRIP_REQUEST_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "accept-encoding",
  "x-relay-token",
]);

const STRIP_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function readEnv(context) {
  const merged = {};
  for (const [k, v] of Object.entries(process.env || {})) merged[k] = v;
  const ctxEnv = (context && context.env) || {};
  for (const [k, v] of Object.entries(ctxEnv)) {
    if (typeof v === "string" || typeof v === "number") merged[k] = String(v);
  }
  return merged;
}

function parseUpstreams(env) {
  const raw = String(env.PROXY_UPSTREAMS || "").trim();
  const map = {};
  if (raw.startsWith("{")) {
    try {
      const obj = JSON.parse(raw);
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "string" && /^https?:\/\//i.test(v)) map[k] = v.replace(/\/+$/, "");
      }
    } catch (_) {
      // 语法错误时退回默认值
    }
  } else if (raw) {
    for (const part of raw.split(",")) {
      const i = part.indexOf("=");
      if (i <= 0) continue;
      const name = part.slice(0, i).trim();
      const url = part.slice(i + 1).trim();
      if (name && /^https?:\/\//i.test(url)) map[name] = url.replace(/\/+$/, "");
    }
  }
  if (!Object.keys(map).length) map.agnes = "https://apihub.agnes-ai.com";
  return map;
}

function allowHosts(env, upstreams) {
  const raw = String(env.PROXY_ALLOW_HOSTS || "").trim();
  if (raw) {
    return raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  const hosts = new Set();
  for (const url of Object.values(upstreams)) {
    try {
      hosts.add(new URL(url).hostname.toLowerCase());
    } catch (_) {
      // 忽略非法上游地址
    }
  }
  return [...hosts];
}

function hostAllowed(host, list) {
  const h = String(host || "").toLowerCase();
  if (!h) return false;
  for (const rule of list) {
    if (rule.startsWith("*.")) {
      const suffix = rule.slice(1);
      if (h.endsWith(suffix) && h.length > suffix.length) return true;
    } else if (h === rule) {
      return true;
    }
  }
  return false;
}

function blockedHost(host) {
  const h = String(host || "").toLowerCase();
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa")) return true;
  if (h.startsWith("[") || h.includes(":")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

function capStream(stream, limit) {
  let total = 0;
  return stream.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > limit) {
          controller.error(new Error("response_too_large"));
          return;
        }
        controller.enqueue(chunk);
      },
    })
  );
}

function buildRequestHeaders(request) {
  const headers = new Headers();
  for (const [k, v] of request.headers.entries()) {
    const key = k.toLowerCase();
    if (STRIP_REQUEST_HEADERS.has(key)) continue;
    headers.set(k, v);
  }
  return headers;
}

function buildResponseHeaders(resp, started) {
  const headers = new Headers();
  for (const [k, v] of resp.headers.entries()) {
    const key = k.toLowerCase();
    if (STRIP_RESPONSE_HEADERS.has(key)) continue;
    headers.set(k, v);
  }
  headers.set("x-relay-upstream-status", String(resp.status));
  headers.set("x-relay-duration-ms", String(Date.now() - started));
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "x-relay-upstream-status, x-relay-duration-ms");
  return headers;
}

async function readBody(request, method) {
  if (method === "GET" || method === "HEAD") return undefined;
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared && declared > MAX_BODY_BYTES) {
    const err = new Error("request_too_large");
    err.code = "request_too_large";
    throw err;
  }
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) {
    const err = new Error("request_too_large");
    err.code = "request_too_large";
    throw err;
  }
  return buf.byteLength ? buf : undefined;
}

async function forward(targetUrl, method, headers, body, timeoutMs) {
  const started = Date.now();
  let resp;
  try {
    resp = await fetch(targetUrl, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(Math.min(timeoutMs, MAX_TIMEOUT_MS)),
      redirect: "manual",
    });
  } catch (err) {
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    console.error(`[proxy] ${method} ${new URL(targetUrl).hostname} 失败: ${err && err.message}`);
    return json(
      { error: timeout ? "上游超时" : `上游连接失败：${(err && err.message) || "unknown"}`, code: timeout ? "relay_timeout" : "relay_upstream_error" },
      timeout ? 504 : 502
    );
  }

  const headersOut = buildResponseHeaders(resp, started);
  let stream = resp.body;
  if (stream) stream = capStream(stream, MAX_RESPONSE_BYTES);

  console.log(`[proxy] ${method} ${new URL(targetUrl).hostname}${new URL(targetUrl).pathname} -> ${resp.status} (${Date.now() - started}ms)`);
  return new Response(stream, { status: resp.status, headers: headersOut });
}

async function resolveEgressIp() {
  const probes = [
    ["https://api.ipify.org?format=json", "json"],
    ["https://ifconfig.me/ip", "text"],
    ["https://icanhazip.com", "text"],
  ];
  for (const [url, kind] of probes) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      if (kind === "json") {
        try {
          const j = JSON.parse(text);
          if (j && typeof j.ip === "string") return j.ip;
        } catch (_) {
          // 继续下一个探针
        }
      } else if (text && text.length < 64) {
        return text;
      }
    } catch (_) {
      // 忽略探针失败
    }
  }
  return null;
}

function authorized(request, env, url) {
  const token = env.PROXY_TOKEN || env.EGRESS_TOKEN || "";
  if (!token) return { ok: false, reason: "not_configured" };
  const fromHeader = request.headers.get("x-relay-token") || "";
  const fromQuery = url.searchParams.get("_token") || "";
  if (safeEqual(fromHeader, token) || safeEqual(fromQuery, token)) return { ok: true };
  return { ok: false, reason: "denied" };
}

async function handleHealth(context, env, upstreams, hosts) {
  const ip = await resolveEgressIp();
  return json({
    ok: true,
    service: "edgeone-proxy",
    ts: Date.now(),
    region: (context && context.server && context.server.region) || null,
    egressIp: ip,
    upstreams: Object.keys(upstreams),
    allowHosts: hosts,
    protocols: ["openai", "anthropic", "gemini", "generic-envelope"],
    limits: { maxDurationSec: 120, maxBodyBytes: MAX_BODY_BYTES, maxTimeoutMs: MAX_TIMEOUT_MS },
  });
}

async function handleEnvelope(request, env, hosts, upstreams) {
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return json({ error: "请求体不是合法 JSON", code: "bad_envelope" }, 400);
  }

  const target = String((body && body.url) || "").trim();
  if (!target) return json({ error: "缺少 url", code: "bad_envelope" }, 400);

  let url;
  try {
    url = new URL(target);
  } catch (_) {
    return json({ error: "url 不是合法地址", code: "bad_envelope" }, 400);
  }

  if (url.protocol !== "https:" || url.username || url.password) {
    return json({ error: "只允许无凭据的 https 地址", code: "target_rejected" }, 403);
  }
  if (url.port && url.port !== "443") {
    return json({ error: "只允许 443 端口", code: "target_rejected" }, 403);
  }
  if (blockedHost(url.hostname)) {
    return json({ error: "目标主机被拒绝", code: "target_rejected" }, 403);
  }
  if (!hostAllowed(url.hostname, hosts)) {
    return json({ error: `目标主机不在白名单：${url.hostname}`, code: "target_rejected" }, 403);
  }

  const method = String((body && body.method) || "POST").toUpperCase();
  if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) {
    return json({ error: "不支持的 method", code: "bad_envelope" }, 400);
  }

  const headers = new Headers();
  const inHeaders = (body && body.headers) || {};
  if (inHeaders && typeof inHeaders === "object") {
    for (const [k, v] of Object.entries(inHeaders)) {
      const key = String(k).toLowerCase();
      if (!key || STRIP_REQUEST_HEADERS.has(key)) continue;
      if (typeof v !== "string") continue;
      headers.set(key, v);
    }
  }

  let outBody;
  if (method !== "GET" && method !== "HEAD") {
    const raw = body && body.body;
    if (typeof raw === "string") {
      outBody = (body.bodyEncoding || "utf8") === "base64" ? Buffer.from(raw, "base64") : raw;
    } else if (raw != null) {
      outBody = JSON.stringify(raw);
    }
  }

  const timeoutRaw = Number(body && body.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_TIMEOUT_MS;
  return forward(url.toString(), method, headers, outBody, timeoutMs);
}

export async function onRequest(context) {
  const request = context && context.request;
  if (!request) return json({ error: "缺少请求上下文", code: "bad_request" }, 400);

  const env = readEnv(context);
  const upstreams = parseUpstreams(env);
  const hosts = allowHosts(env, upstreams);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = (request.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type, authorization, x-api-key, x-relay-token, anthropic-version, anthropic-beta, openai-beta",
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-max-age": "86400",
      },
    });
  }

  if (path === "/" && method === "GET") {
    return json({ ok: true, service: "edgeone-proxy", hint: "POST /relay 或 /u/<name>/... 转发" });
  }

  const auth = authorized(request, env, url);
  if (!auth.ok) {
    if (auth.reason === "not_configured") {
      return json({ error: "中转未配置 PROXY_TOKEN", code: "proxy_not_configured" }, 500);
    }
    return json({ error: "鉴权失败", code: "proxy_denied" }, 401);
  }

  if (path === "/health" || path === "/healthz") {
    return handleHealth(context, env, upstreams, hosts);
  }

  if (path === "/relay") {
    if (method !== "POST") return json({ error: "请使用 POST", code: "bad_request" }, 405);
    return handleEnvelope(request, env, hosts, upstreams);
  }

  // /u/<name>/<path...> → 命名上游
  const m = path.match(/^\/u\/([^/]+)(\/.*)?$/);
  let upstreamUrl = null;
  let restPath = "";

  if (m) {
    const name = decodeURIComponent(m[1]);
    const base = upstreams[name];
    if (!base) return json({ error: `未知上游：${name}`, code: "unknown_upstream" }, 404);
    restPath = m[2] || "/";
    upstreamUrl = base + restPath + url.search;
  } else {
    const defaultName = String(env.PROXY_DEFAULT || "agnes");
    const base = upstreams[defaultName] || Object.values(upstreams)[0];
    if (!base) return json({ error: "未配置任何上游", code: "no_upstream" }, 500);
    restPath = path;
    upstreamUrl = base + restPath + url.search;
  }

  let body;
  try {
    body = await readBody(request, method);
  } catch (err) {
    if (err && err.code === "request_too_large") {
      return json({ error: "请求体过大", code: "request_too_large" }, 413);
    }
    return json({ error: `读取请求体失败：${(err && err.message) || "unknown"}`, code: "bad_request" }, 400);
  }

  return forward(upstreamUrl, method, buildRequestHeaders(request), body, DEFAULT_TIMEOUT_MS);
}

export default { onRequest };
