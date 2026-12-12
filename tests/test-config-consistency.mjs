/**
 * tests/test-config-consistency.mjs
 *
 * 锁住 config:all 的读写一致性策略（2026-12 Blob 出站超额事故的直接修复点）：
 *  - 热路径读必须走 CDN 缓存域（consistency: "eventual"），否则每个请求都整包回源；
 *  - 读改写必须用强一致快照，否则并发的两次后台修改会互相覆盖；
 *  - 写配置必须带短缓存 Cache-Control，保证后台改完很快可见；
 *  - CONFIG_READ_CONSISTENCY=strong 是应急回退开关。
 *
 * 用 esbuild 把 src/storage/db.ts 打成一个测试专用 bundle，并把
 * @edgeone/pages-blob 换成记录调用的假实现，从而直接观察读写的 consistency。
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = await fs.mkdtemp(path.join(root, "tests", ".config-consistency-"));

const recorderPath = path.join(tmp, "pages-blob-recorder.mjs");
await fs.writeFile(
  recorderPath,
  `const calls = (globalThis.__blobCalls = globalThis.__blobCalls || []);
const snapshot = {
  "config:all": {
    settings: { siteName: "fixture-site", auditLogRetentionDays: 30 },
    providers: [{ id: "fixture", name: "Fixture", slug: "fixture", kind: "openai_compat", baseUrl: "https://upstream.example.test", authScheme: "bearer", status: "active", createdAt: 1 }],
    models: [{ id: "fixture-model", publicName: "fixture-model", providerId: "fixture", upstreamModel: "fixture-model", priority: 10, costWeight: 1, enabled: 1, createdAt: 1 }],
    pricing: {},
  },
};
const store = {
  async get(key, options) { calls.push({ op: "get", key, consistency: options?.consistency }); return snapshot[key] ?? null; },
  async set(key, value, options) { calls.push({ op: "set", key, options, value }); },
  async setJSON(key, value, options) { calls.push({ op: "setJSON", key, options, value }); },
  async delete(key) { calls.push({ op: "delete", key }); },
  async list(options) { calls.push({ op: "list", options }); return { blobs: [] }; },
};
export function getStore(name) { calls.push({ op: "getStore", name }); return store; }
export function listStores() { return { stores: [] }; }
`
);

const outfile = path.join(tmp, "db.bundle.mjs");
await build({
  stdin: { contents: `export * as db from "./src/storage/db";`, resolveDir: root, loader: "ts", sourcefile: "fixture-entry.ts" },
  platform: "node",
  target: "node20",
  bundle: true,
  format: "esm",
  outfile,
  logLevel: "silent",
  external: ["wreq-js", "@wreq-js/binding-linux-x64-gnu"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  plugins: [
    {
      name: "stub-pages-blob",
      setup(b) {
        b.onResolve({ filter: /^@edgeone\/pages-blob$/ }, () => ({ path: recorderPath }));
      },
    },
  ],
});

try {
  const { db } = await import(pathToFileURL(outfile).href);
  const calls = globalThis.__blobCalls;
  const env = { ENCRYPTION_KEY: "fixture-encryption-key-32bytes-ok", SESSION_SECRET: "fixture-session-key-32bytes-ok" };
  const configReads = (consistency) => calls.filter((c) => c.op === "get" && c.key === "config:all" && c.consistency === consistency);
  const allConfigReads = () => calls.filter((c) => c.op === "get" && c.key === "config:all");
  const configWrites = () => calls.filter((c) => c.op === "setJSON" && c.key === "config:all");

  // 1. 热路径读：默认走 CDN（eventual），绝不整包强一致回源
  const settings = await db.getSettings(env);
  assert.equal(settings.siteName, "fixture-site");
  assert.equal(configReads("eventual").length, 1, "热路径读配置必须走 eventual");
  assert.equal(configReads("strong").length, 0, "热路径读配置不得使用 strong");

  // 2. 同一请求内多个读取方共用同一份快照（模型/渠道不再各读一次）
  const models = await db.getModels(env);
  const providers = await db.getProviders(env);
  assert.equal(models.length, 1);
  assert.equal(providers.length, 1);
  assert.equal(allConfigReads().length, 1, "单请求内 config:all 只读一次");

  // 3. 应急开关：CONFIG_READ_CONSISTENCY=strong 可整体退回强一致
  const strongSettings = await db.getSettings({ ...env, CONFIG_READ_CONSISTENCY: "strong" });
  assert.equal(strongSettings.siteName, "fixture-site");
  assert.equal(configReads("strong").length, 1, "CONFIG_READ_CONSISTENCY=strong 应回退到强一致");

  // 4. 读改写：合并基于强一致快照，写入带短缓存策略，写完后热路径立刻读到新值且不额外回源
  const readsBeforeWrite = allConfigReads().length;
  const updated = await db.updateSettings(env, { siteName: "fixture-site-v2" });
  assert.equal(updated.siteName, "fixture-site-v2");
  assert.equal(allConfigReads().length, readsBeforeWrite, "updateSettings 应复用已读到的强一致快照");
  const writes = configWrites();
  assert.ok(writes.length >= 1, "updateSettings 必须写回 config:all");
  assert.match(String(writes.at(-1).options?.cacheControl || ""), /max-age=/, "写配置必须带 Cache-Control");
  assert.match(String(writes.at(-1).options?.cacheControl || ""), /stale-while-revalidate/, "写配置必须带 stale-while-revalidate");
  assert.equal((await db.getSettings(env)).siteName, "fixture-site-v2", "写完之后热路径必须立刻读到新值");
  assert.equal(allConfigReads().length, readsBeforeWrite, "写入后不得再为读旧值回源");

  // 5. 渠道 upsert 同样在现有快照上增量合并（不能从空列表重建）
  await db.upsertProvider(env, { id: "fixture-2", name: "Fixture 2", slug: "fixture-2", kind: "openai_compat", baseUrl: "https://upstream2.example.test", authScheme: "bearer", status: "active", createdAt: 2 });
  const providerWrite = configWrites().at(-1);
  assert.equal(providerWrite.value.providers.length, 2, "upsertProvider 必须在现有渠道列表上追加");
  assert.deepEqual(providerWrite.value.providers.map((p) => p.id).sort(), ["fixture", "fixture-2"]);

  console.log("PASS config consistency: 热路径走 CDN 缓存读、单请求只读一次、读改写强制强一致、写配置带短缓存策略");
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
