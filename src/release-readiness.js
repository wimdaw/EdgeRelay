import { createHash, webcrypto } from "node:crypto";

const readJson = { type: "json", consistency: "strong" };
const retiredDefaults = new Set([
  "22f69fd4ff4a109286447e30b27d8eee0f732a29356d849edf27874a9517e0c0",
  "3682dec24bda9ccf1dcadabfdbcbf7b76a027a0120d8043d2615fc85f8cdc923",
]);

function configured(value) {
  if (typeof value !== "string" || Buffer.byteLength(value.trim()) < 24 || /^your-/i.test(value)) return false;
  return !retiredDefaults.has(createHash("sha256").update(value).digest("hex"));
}

async function storedSample(store, settings, providers) {
  for (const field of ["smtpPassEnc", "epayKeyEnc", "oauthGithubSecretEnc", "oauthGoogleSecretEnc"]) {
    if (settings[field]) return settings[field];
  }
  // Only sample a bounded number of existing records; never accept keys or ciphertext from a request.
  for (const provider of providers.slice(0, 2)) {
    if (typeof provider?.id !== "string" || !provider.id) continue;
    for (const suffix of [":s0", ""]) {
      const rows = await store.get("provider_keys:" + provider.id + suffix, readJson);
      const sample = Array.isArray(rows) && rows.find(row => row?.encryptedKey)?.encryptedKey;
      if (sample) return sample;
    }
  }
  return null;
}

async function compatible(secret, sample) {
  if (typeof sample !== "string" || sample.length > 65536) return false;
  const match = /^v1:([a-f0-9]{24}):((?:[a-f0-9]{2}){16,})$/i.exec(sample);
  if (!match) return false;
  const digest = createHash("sha256").update(secret).digest();
  const key = await webcrypto.subtle.importKey("raw", digest, "AES-GCM", false, ["decrypt"]);
  digest.fill(0);
  const plaintext = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(match[1], "hex") }, key, Buffer.from(match[2], "hex"));
  new Uint8Array(plaintext).fill(0);
  return true;
}

export async function checkReadiness(env, openStore, fullRelease = false) {
  try {
    const name = env.BLOB_STORE_NAME || "edgerelay-db";
    const token = env.EDGEONE_TOKEN_NEW || env.EDGEONE_TOKEN || env.EDGEONE_PAGES_API_TOKEN;
    const projectId = env.EDGEONE_PROJECT_ID || env.PAGES_PROJECT_ID;
    if (token && !projectId) return false;
    const store = openStore(token ? { name, projectId, token, consistency: "strong" } : name);
    const snap = await store.get("config:all", readJson);
    let settings = snap?.settings;
    let providers = snap?.providers;
    if (!snap) {
      // Read-only parity with the application's migration path. Never bootstrap a wrong/empty store.
      [settings, providers] = await Promise.all([store.get("settings:platform", readJson), store.get("providers:all", readJson)]);
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings) || !Array.isArray(providers)) return false;
    if (!fullRelease) return true;
    if (!configured(env.ENCRYPTION_KEY) || !configured(env.SESSION_SECRET) || env.ENCRYPTION_KEY === env.SESSION_SECRET) return false;
    return await compatible(env.ENCRYPTION_KEY, await storedSample(store, settings, providers));
  } catch {
    // Neither database details nor decryption errors are safe public diagnostics.
    return false;
  }
}
