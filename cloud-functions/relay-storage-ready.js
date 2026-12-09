// Deployment readiness: check platform-supplied Blob credentials only. Never use application fallback secrets.
import { getStore } from "@edgeone/pages-blob";

export async function onRequest(context) {
  const options = { headers: { "content-type": "application/json", "cache-control": "no-store" } };
  if (context.request.method !== "GET") return new Response(null, { status: 405 });
  try {
    const env = { ...process.env, ...(context.env || {}) };
    const name = env.BLOB_STORE_NAME || "edgerelay-db";
    const token = env.EDGEONE_TOKEN_NEW || env.EDGEONE_TOKEN || env.EDGEONE_PAGES_API_TOKEN;
    const projectId = env.EDGEONE_PROJECT_ID || env.PAGES_PROJECT_ID;
    const store = token && projectId ? getStore({ name, projectId, token }) : getStore(name);
    const snap = await store.get("config:all", { type: "json", consistency: "strong" });
    const ready = Boolean(snap?.settings && Array.isArray(snap.providers));
    return new Response(JSON.stringify({ check: "blob-readiness-v1", ready }), { ...options, status: ready ? 200 : 503 });
  } catch {
    return new Response(JSON.stringify({ check: "blob-readiness-v1", ready: false }), { ...options, status: 503 });
  }
}
