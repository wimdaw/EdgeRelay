import { getStore } from "@edgeone/pages-blob";
import { checkReadiness } from "../src/release-readiness.js";

export async function onRequest(context) {
  const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (context.request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, allow: "GET" } });
  const full = new URL(context.request.url).searchParams.get("scope") === "release";
  const ready = await checkReadiness({ ...process.env, ...(context.env || {}) }, getStore, full);
  return new Response(JSON.stringify({ check: full ? "release-readiness-v2" : "blob-readiness-v2", ready }), { headers, status: ready ? 200 : 503 });
}
