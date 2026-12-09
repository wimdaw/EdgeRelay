import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = await fs.mkdtemp(path.join(root, "tests", ".opencode-"));
const originalFetch = globalThis.fetch;
try {
  const outfile = path.join(tmp, "app.mjs");
  await build({
    stdin: { resolveDir: root, contents: 'export {default as app} from "./src/index"; export * as db from "./src/storage/db"; export * as oc from "./src/opencode";' },
    platform: "node", target: "node20", bundle: true, format: "esm", outfile,
    external: ["@edgeone/pages-blob", "wreq-js", "@wreq-js/binding-linux-x64-gnu"],
    banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
  });
  const { app, db, oc } = await import(pathToFileURL(outfile).href);
  const env = { USE_MEMORY_STORE: "1", ENCRYPTION_KEY: randomUUID(), SESSION_SECRET: randomUUID(), ADMIN_BOOTSTRAP_TOKEN: randomUUID() };
  const calls = [];
  let reply = () => { throw Error("Unexpected upstream call"); };
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || "GET", headers: new Headers(init.headers), redirect: init.redirect,
      body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    return reply(call);
  };

  const req = (url, init = {}) => app.request(url, init, env);
  const post = (url, data, headers = {}) => req(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
  const password = "Fixture-" + randomUUID();
  const reg = await post("/api/auth/register", { email: "oc@example.test", password, bootstrapToken: env.ADMIN_BOOTSTRAP_TOKEN, tosAccepted: true, privacyAccepted: true });
  assert.equal(reg.status, 201);
  const cookie = reg.headers.get("set-cookie").split(";")[0];
  const action = (name, payload) => post("/api/admin/actions", { action: name, payload: { adminPassword: password, ...payload } }, { cookie });
  const keyRes = await post("/api/keys", { name: "local" }, { cookie });
  const relayKey = (await keyRes.json()).key;
  assert(relayKey);
  const provider = { id: "oc-fixture", slug: "opencode", kind: "openai_compat", name: "OpenCode", status: "disabled",
    baseUrl: "https://opencode.ai/zen/v1", authScheme: "none", createdAt: 1 };
  await db.setProviders(env, [provider]);
  await db.setModels(env, ["demo-chat", "legacy-free", "big-pickle"].map((id, i) => ({ id: String(i), providerId: provider.id, upstreamModel: id, publicName: id, enabled: 1, priority: 10, costWeight: 1, createdAt: 1 })));
  const messages = [{ role: "system", content: "Fixture system" }, { role: "user", content: "Fixture input" }];
  const tools = [{ type: "function", function: { name: "echo_value", parameters: { type: "object" } } }];
  const chat = (model, fields = {}) => post("/v1/chat/completions", { model: "opencode/" + model, messages, tools, ...fields }, { authorization: "Bearer " + relayKey });

  const disabled = await chat("demo-chat"); assert.equal(disabled.status, 404);
  assert.equal((await action("toggle_provider", { id: provider.id, status: "active" })).status, 400);
  await db.setProviders(env, [{ ...provider, status: "active" }]);
  const missing = await chat("demo-chat"); assert.equal(missing.status, 503); assert.match(await missing.text(), /API Key/);
  for (const model of ["legacy-free", "big-pickle"]) assert.equal((await chat(model)).status, 403);
  assert.equal(calls.length, 0);
  for (const url of ["/v1/models", "/api/models", "/api/playground/models"]) {
    const listing = await req(url, { headers: { cookie, authorization: "Bearer " + relayKey } });
    assert.equal(listing.status, 200); assert.doesNotMatch(await listing.text(), /legacy-free|big-pickle/);
  }

  const upstreamKey = randomUUID();
  await db.setProviders(env, [provider]);
  const save = await action("upsert_provider", { id: provider.id, name: provider.name, slug: provider.slug, kind: provider.kind, baseUrl: provider.baseUrl, key: upstreamKey });
  assert.equal(save.status, 200);
  assert.equal((await db.getProviders(env))[0].status, "disabled");
  assert.equal((await db.getProviders(env))[0].authScheme, "bearer");
  assert.equal((await action("upsert_provider", { ...provider, baseUrl: "https://mirror.example.test", key: upstreamKey })).status, 400);
  assert.equal((await action("upsert_provider", { ...provider, egressUrl: "https://relay.example.test" })).status, 400);
  assert.equal((await action("toggle_provider", { id: provider.id, status: "active" })).status, 200);

  const model = (id, type = "chat", api = { "chat-completions": {} }) => ({ id, type, api });
  reply = () => Response.json({ data: [model("demo-chat"), model("demo-chat"), model("legacy-free"), model("big-pickle"), model("embed", "embedding"), model("not-chat-api", "chat", { messages: {} })] });
  const catalog = await action("list_upstream_models", { providerId: provider.id });
  assert.equal(catalog.status, 200);
  const listing = await catalog.json();
  assert.deepEqual(listing.models, ["demo-chat"]); assert.equal(listing.manualSelection, true);
  assert.equal(calls.at(-1).url, "https://opencode.ai/inference/v1/models"); assert.equal(calls.at(-1).method, "GET");
  assert.equal(calls.at(-1).headers.has("authorization"), false);
  assert.equal((await action("sync_provider_models", { providerId: provider.id })).status, 400);
  const before = await db.getModels(env);
  reply = () => Response.json({ error: "fixture" }, { status: 503 });
  assert.equal((await action("list_upstream_models", { providerId: provider.id })).status, 502);
  assert.deepEqual(await db.getModels(env), before);

  // A stored installation can still say "none" even after its first valid key was added.
  await db.setProviders(env, [{ ...provider, status: "active" }]);
  const answer = { choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } };
  const wire = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n';
  reply = c => c.body.stream ? new Response(wire, { headers: { "content-type": "text/event-stream" } }) : Response.json(answer);
  const complete = await chat("demo-chat");
  assert.equal(complete.status, 200); assert.deepEqual(await complete.json(), answer);
  const sent = calls.at(-1);
  assert.equal(sent.url, "https://opencode.ai/inference/openai/v1/chat/completions");
  assert.equal(sent.headers.get("authorization"), "Bearer " + upstreamKey); assert.equal(sent.redirect, "error");
  assert.equal(sent.method, "POST"); assert.equal(sent.body.model, "demo-chat"); assert.equal(sent.body.stream, false);
  assert.deepEqual(sent.body.messages, messages); assert.deepEqual(sent.body.tools, tools);
  const stream = await chat("demo-chat", { stream: true, stream_options: { include_obfuscation: false } });
  assert.equal(stream.status, 200); assert.equal(await stream.text(), wire);
  assert.deepEqual(calls.at(-1).body.stream_options, { include_obfuscation: false, include_usage: true });

  assert.equal((await action("upsert_provider_key", { providerId: provider.id, key: randomUUID() })).status, 200);
  for (const status of [401, 402, 403, 429]) {
    reply = () => Response.json({ error: { message: "fixture rejection" } }, { status, headers: { "retry-after": "9" } });
    const n = calls.length, res = await chat("demo-chat");
    assert.equal(res.status, status); assert.equal(calls.length, n + 1); assert.equal(res.headers.get("retry-after"), "9");
  }
  const n = calls.length;
  assert.equal(oc.isOpenCodeBase("https://opencode.ai/zen/v1/"), true);
  assert.equal(oc.isOpenCodeBase("https://opencode.ai.example.test/zen/v1"), false);
  await assert.rejects(oc.requestOpenCodeChat("public", {})); assert.equal(calls.length, n);
  console.log("PASS OpenCode API: disabled/missing key, authenticated JSON & SSE, public directory, explicit model selection and upstream denials");
} finally {
  globalThis.fetch = originalFetch;
  await fs.rm(tmp, { recursive: true, force: true });
}
