/**
 * tests/test-duckai-chat-headers.mjs
 * Duck.ai 对话请求形态回归测试。
 *
 * 背景（2026-12 线上故障）：
 *   duck.ai 的 /duckchat/v1/chat 现在强制要求请求带 Accept-Encoding。
 *   缺失时上游直接返回 418 + {"type":"ERR_BN_LIMIT","overrideCode":"d0d7"}，
 *   表现与「IP 限流」完全一样，极易被误判成出口 IP 被封。
 *   undici / Node fetch 会给 GET 自动补这个头（所以 /status 一直正常），
 *   但 POST 不会，于是 status 通过、chat 必挂。
 *
 *   实测对照（同一出口 IP，各 3 轮）：
 *     不带 Accept-Encoding          → 3/3 全 418
 *     带 gzip / gzip,deflate / ...  → 9/9 全 200
 *   带齐请求头后仍有约 10% 概率命中 418（上游瞬时风控），
 *   同一 challenge 可复用重试，故 postDuckChat 对 418 做有限退避重试。
 *
 * 本测试锁定：
 *   1. DEFAULT_HEADERS 始终带 Accept-Encoding；
 *   2. 所有 CHAT_URL 请求都收敛在 postDuckChat 内（不绕过统一入口）；
 *   3. 418 + ERR_BN_LIMIT 会重试并最终成功；非该错误不重试；
 *   4. 首页 x-fe-version 新旧两种 HTML 形态都能解析。
 */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let pass = 0;
const fails = [];
const ok = (name, cond, detail = "") => {
  if (cond) pass++;
  else fails.push(`${name}${detail ? "\n      " + detail : ""}`);
};

const src = readFileSync(join(root, "src", "duckai.ts"), "utf8");

/* ---------- 1. 结构断言 ---------- */
const DEFAULT_HEADERS_BLOCK = src.slice(
  src.indexOf("const DEFAULT_HEADERS"),
  src.indexOf("};", src.indexOf("const DEFAULT_HEADERS"))
);
ok(
  "DEFAULT_HEADERS 显式声明 Accept-Encoding",
  /"Accept-Encoding"\s*:/.test(DEFAULT_HEADERS_BLOCK),
  "缺少 Accept-Encoding 会让 chat 直接 418 ERR_BN_LIMIT"
);

const postStart = src.indexOf("async function postDuckChat");
ok("存在统一的 postDuckChat 入口", postStart > 0);

/* Cloudflare Workers 上 node:vm 是 unenv 空壳，依赖它会让 Pages 整条渠道不可用 */
const codeOnly = src
  .split("\n")
  .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
  .join("\n");
ok(
  "不依赖 node:vm",
  !/from\s+["']node:vm["']/.test(codeOnly) && !/\brunInContext\s*\(/.test(codeOnly),
  "node:vm 在 Cloudflare Workers 上只有空实现，runInContext 会直接抛错"
);
ok(
  "挑战脚本走 new Function 执行",
  /new Function\(/.test(src) && /runChallengeInScope/.test(src)
);

/*
 * Cloudflare Pages 既禁止从字符串生成代码，又不接受 unsafe-eval 兼容标志
 * （部署会被直接拒绝："No such compatibility flag: unsafe-eval"）。
 * 因此 Workers 侧必须能自动降级到 QuickJS(WASM) 解释器，
 * 否则 duckai 渠道在 Pages 上完全不可用。
 */
ok(
  "按运行时能力分派挑战求解",
  /canUseDynamicCode/.test(src) && /executeChallenge/.test(src),
  "需要能力探测：Node 走 new Function，Workers 走 QuickJS"
);
ok(
  "Workers 分支降级到 QuickJS",
  /runChallengeInQuickJS/.test(src) && /duckai-quickjs/.test(src)
);

const qjsSrc = readFileSync(join(root, "src", "duckai-quickjs.ts"), "utf8");
ok("QuickJS 求解模块存在", qjsSrc.length > 0);
ok(
  "QuickJS 模块驱动微任务队列",
  /executePendingJobs/.test(qjsSrc),
  "挑战脚本是 async IIFE，不驱动微任务拿不到结果"
);
ok(
  "QuickJS 模块提供 atob/btoa",
  /globalThis\.atob/.test(qjsSrc) && /globalThis\.btoa/.test(qjsSrc),
  "QuickJS 没有内置 atob/btoa，挑战脚本会用到"
);

const pagesBuild = readFileSync(join(root, "scripts", "build-pages.mjs"), "utf8");
ok(
  "Pages 构建挂上 QuickJS WASM 插件",
  /quickjsWasmInlinePlugin/.test(pagesBuild),
  "Pages 里 QuickJS 需要专门的 wasm 交付处理"
);
ok(
  "Pages 构建把 wasm 作为静态资源交付",
  /QUICKJS_WASM_PATH/.test(pagesBuild) && /QUICKJS_WASM_FILENAME/.test(pagesBuild),
  "workerd 禁止运行时编译 wasm，只认与 _worker.js 同级交付的预编译模块"
);

/*
 * workerd 实测：WebAssembly.compile / instantiate / new Module 全部报
 * "Wasm code generation disallowed by embedder"，唯一可行路径是静态 import
 * 一个 .wasm 文件拿到预编译 Module。插件必须走 instantiateWasm 钩子，
 * 且不能残留 import.meta.url（Pages 里它不是合法绝对 URL）。
 */
const pluginSrc = readFileSync(join(root, "scripts", "quickjs-wasm-plugin.mjs"), "utf8");
ok(
  "WASM 插件走 instantiateWasm 注入预编译模块",
  /instantiateWasm/.test(pluginSrc) && /new WebAssembly\.Instance/.test(pluginSrc),
  "运行时编译被 workerd 禁止，只能用静态 import 的 Module"
);
ok(
  "WASM 插件消除 import.meta.url",
  /replaceAll\(\s*"import\.meta\.url"/.test(pluginSrc),
  "Pages 的 _worker.js 里 import.meta.url 非法，new URL() 会抛 Invalid URL string"
);

const chatFetchIdx = [...src.matchAll(/fetchDuckWithRetry\(\s*CHAT_URL/g)].map((m) => m.index ?? -1);
ok(
  "所有 CHAT_URL 请求都收敛到 postDuckChat",
  chatFetchIdx.length === 1 && chatFetchIdx[0] > postStart,
  `CHAT_URL 直连处 ${chatFetchIdx.length} 个，应只有 postDuckChat 内 1 个`
);

/* ---------- 2. 行为断言：mock 上游，验证 418 重试 ---------- */
const out = await build({
  entryPoints: [join(root, "src", "duckai.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  logLevel: "silent",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

/* x-fe-version 解析 */
ok(
  "解析新格式（data-version-tag + sha）",
  mod.parseFeVersion(
    '<html data-version-tag="serp_20261202_172003_ET" data-version-sha="60927726bede4dc13e658dc3f8d927f610c3677b">'
  ) === "serp_20261202_172003_ET-60927726bede4dc13e658dc3f8d927f610c3677b"
);
ok(
  "解析旧格式（整串内联）",
  mod.parseFeVersion("x serp_20260424_180649_ET-0bdc33b2a02ebf8f235def65d887787f694720a1 y") ===
    "serp_20260424_180649_ET-0bdc33b2a02ebf8f235def65d887787f694720a1"
);
ok("无法解析时返回 null", mod.parseFeVersion("<html></html>") === null);

/* 假上游：status 正常发挑战；chat 前 N 次 418 ERR_BN_LIMIT，之后 200 */
const CHALLENGE_JS = `(async function(){return {server_hashes:['a','b','c'],client_hashes:['ua','x','y'],signals:{},meta:{v:'4',challenge_id:'cid',timestamp:'1',debug:''}};})()`;

function makeMockFetch(chatPlan) {
  const seen = { status: 0, chat: 0, chatHeaders: [] };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/duckchat/v1/status")) {
      seen.status++;
      return new Response('{"status":"0"}', {
        status: 200,
        headers: { "x-vqd-hash-1": Buffer.from(CHALLENGE_JS).toString("base64") },
      });
    }
    if (u.includes("/duckchat/v1/chat")) {
      const plan = chatPlan[seen.chat] ?? "ok";
      seen.chat++;
      seen.chatHeaders.push(init.headers ?? {});
      if (plan === "ok") {
        return new Response('data: {"action":"success","type":"content","text":"hi"}\n\ndata: [DONE]\n\n', {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (plan === "bn") {
        return new Response('{"action":"error","status":418,"type":"ERR_BN_LIMIT","overrideCode":"d0d7"}', {
          status: 418,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (plan === "challenge") {
        return new Response('{"action":"error","status":418,"type":"ERR_CHALLENGE","overrideCode":"d78d"}', {
          status: 418,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (plan === "refusal") {
        return new Response('{"action":"error","status":403,"type":"ERR_REFUSAL"}', {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    if (u === "https://duck.ai/") {
      return new Response(
        '<html data-version-tag="serp_20261202_172003_ET" data-version-sha="60927726bede4dc13e658dc3f8d927f610c3677b">',
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, seen };
}

async function runWith(chatPlan) {
  const { fetchImpl, seen } = makeMockFetch(chatPlan);
  const orig = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const res = await mod.handleDuckAiRequest({
      model: "gpt-5.4-mini",
      messages: [{ role: "user", content: "say hi" }],
      stream: false,
    });
    const text = await res.text();
    return { status: res.status, text, seen };
  } finally {
    globalThis.fetch = orig;
  }
}

/* 首次即成功 */
{
  const { status, seen } = await runWith(["ok"]);
  ok("正常路径返回 200", status === 200, `实际 ${status}`);
  ok(
    "chat 请求带 Accept-Encoding",
    typeof seen.chatHeaders[0]?.["Accept-Encoding"] === "string" &&
      seen.chatHeaders[0]["Accept-Encoding"].length > 0,
    `实际 ${JSON.stringify(seen.chatHeaders[0]?.["Accept-Encoding"])}`
  );
}

/* 418 ERR_BN_LIMIT 重试后成功 */
{
  const { status, seen } = await runWith(["bn", "ok"]);
  ok("418 ERR_BN_LIMIT 重试后成功", status === 200, `实际 ${status}，chat 次数 ${seen.chat}`);
  ok("418 确实触发了第二次 chat", seen.chat === 2, `实际 ${seen.chat}`);
}

/* 连续 418 超过重试上限，最终把 418 透出（不无限重试） */
{
  const { status, seen } = await runWith(["bn", "bn", "bn", "bn", "bn", "ok"]);
  ok("418 重试有上限", status === 418, `实际 ${status}`);
  ok("重试次数受控（≤4 次 chat）", seen.chat <= 4, `实际 ${seen.chat}`);
}

/* 418 ERR_CHALLENGE 同样重试（上游挑战抖动的正常表现，与求解质量无关） */
{
  const { status, seen } = await runWith(["challenge", "ok"]);
  ok("418 ERR_CHALLENGE 重试后成功", status === 200, `实际 ${status}，chat 次数 ${seen.chat}`);
  ok("ERR_CHALLENGE 触发了第二次 chat", seen.chat === 2, `实际 ${seen.chat}`);
  ok("重试前重新取了挑战", seen.status >= 2, `status 次数 ${seen.status}`);
}

/* 非可重试的 4xx 不重试，直接透出 */
{
  const { status, seen } = await runWith(["refusal", "ok"]);
  ok("非可重试 418 不重试", status === 403 && seen.chat === 1, `status=${status} chat=${seen.chat}`);
}

if (fails.length) {
  console.error("❌ FAIL:\n" + fails.map((f) => "  - " + f).join("\n"));
  process.exit(1);
}
console.log(`✅ PASS: Duck.ai 对话请求形态 ${pass} 项断言全部通过`);
