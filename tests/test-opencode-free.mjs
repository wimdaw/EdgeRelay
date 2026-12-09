import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = await fs.mkdtemp(path.join(root, "tests", ".opencode-free-"));
const originalFetch = globalThis.fetch;
try {
  const outfile = path.join(tmp, "fixture.mjs");
  await build({
    stdin: { resolveDir: root, contents: 'export {default as app} from "./src/index"; export * as db from "./src/storage/db"; export {listRoutes} from "./src/router"; export {testUpstreamConnectivity} from "./src/provider-test";' },
    platform: "node", target: "node20", bundle: true, format: "esm", outfile,
    external: ["@edgeone/pages-blob", "wreq-js", "@wreq-js/binding-linux-x64-gnu"],
    banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
  });
  const { app, db, listRoutes, testUpstreamConnectivity } = await import(pathToFileURL(outfile).href);
  const env = { USE_MEMORY_STORE: "1", ENCRYPTION_KEY: randomUUID(), SESSION_SECRET: randomUUID(), ADMIN_BOOTSTRAP_TOKEN: randomUUID() };
  let upstreamCalls = 0;
  globalThis.fetch = async () => { upstreamCalls++; throw Error("Unexpected upstream traffic"); };
  const req = (url, init) => app.request(url, init, env);
  const post = (url, body, headers = {}) => req(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const password = "Fixture-" + randomUUID();
  const signup = await post("/api/auth/register", { email: "free@example.test", password, bootstrapToken: env.ADMIN_BOOTSTRAP_TOKEN, tosAccepted: true, privacyAccepted: true });
  assert.equal(signup.status, 201);
  const cookie = signup.headers.get("set-cookie").split(";")[0];
  const admin = (action, payload) => post("/api/admin/actions", { action, payload: { adminPassword: password, ...payload } }, { cookie });
  const gateway = await (await post("/api/keys", { name: "test" }, { cookie })).json();
  assert(gateway.key);
  const headers = { authorization: "Bearer " + gateway.key };
  const chat = (model, stream = false) => post("/v1/chat/completions", { model, messages: [{ role: "user", content: "test" }], stream }, headers);
  const getBalance = async () => (await req("/api/billing/balance", { headers: { cookie } })).json();
  const balance = await getBalance();

  const config = { id: "opencode", slug: "opencode", name: "OpenCode", kind: "openai_compat", baseUrl: "https://opencode.ai/zen/v1" };
  await db.setProviders(env, []);
  assert.equal((await admin("upsert_provider", config)).status, 200);
  const [free] = await db.getProviders(env);
  assert.equal(free.status, "disabled"); assert.equal(free.authScheme, "none");
  assert.deepEqual(await db.getProviderKeysAll(env, free.id), []);
  assert.equal((await admin("toggle_provider", { id: free.id, status: "active" })).status, 400);
  const other = { ...free, id: "fixture", slug: "fixture", baseUrl: "https://provider.example.test", status: "active", kind: "openai_compat", authScheme: "none" };
  const rows = [
    ["1", free.id, "old-free", "old-free"], ["2", free.id, "big-pickle", "big-pickle"], ["3", free.id, "not-free-tier", "paid"],
    ["4", other.id, "other-chat", "other-chat"], ["5", other.id, "opencode/old-free", "other-alias-target"],
  ].map(([id, providerId, publicName, upstreamModel]) => ({ id, providerId, publicName, upstreamModel, enabled: 1, priority: 10, costWeight: 1, createdAt: 1 }));
  await db.setModels(env, rows);
  const catalog = await admin("list_upstream_models", { providerId: free.id });
  assert.equal(catalog.status, 200);
  const data = await catalog.json();
  assert.deepEqual([...data.models].sort(), ["big-pickle", "old-free"]);
  assert.equal(data.degraded, true); assert.match(data.note, /官方客户端/);
  assert.equal((await admin("sync_provider_models", { providerId: free.id })).status, 400);
  assert.deepEqual(await db.getModels(env), rows);
  for (const status of ["disabled", "active"]) {
    await db.setProviders(env, [{ ...free, status }, other]);
    for (const name of ["opencode/old-free", "opencode/not-free-tier", "big-pickle"]) {
      assert.equal((await chat(name, true)).status, 404);
    }
    for (const url of ["/v1/models", "/api/models", "/api/playground/models"]) {
      const listing = await req(url, { headers: { ...headers, cookie } });
      assert.equal(listing.status, 200);
      const text = await listing.text();
      assert.match(text, /other-chat/); assert.doesNotMatch(text, /big-pickle|not-free-tier/);
    }
    const routes = await listRoutes(env, "fixture/other-chat");
    assert.deepEqual(routes.map(r => r.providerId), [other.id]);
  }
  const probe = await testUpstreamConnectivity({ baseUrl: config.baseUrl, kind: config.kind, authScheme: "none", key: "" });
  assert(!probe.ok); assert.match(probe.message, /官方客户端/);
  assert.deepEqual(await getBalance(), balance);
  assert.equal(upstreamCalls, 0);
  console.log("PASS OpenCode rollback: keyless settings, saved free models preserved, no inference, fallback or billing; other routes unchanged");
} finally {
  globalThis.fetch = originalFetch;
  await fs.rm(tmp, { recursive: true, force: true });
}
