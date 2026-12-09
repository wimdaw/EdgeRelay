/**
 * EdgeOne Blob 底层驱动与兼容层
 */
import { getStore as edgeoneGetStore } from "@edgeone/pages-blob";

export interface BlobStore {
  get(key: string, options?: { type?: 'text' | 'json' | 'stream'; consistency?: 'strong' | 'eventual' }): Promise<any>;
  set(key: string, value: any, options?: any): Promise<void>;
  setJSON(key: string, value: any, options?: any): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; paginate?: boolean; limit?: number; consistency?: 'strong' | 'eventual' }): Promise<{
    blobs: Array<{ key: string; size?: number; uploadedAt?: string }>;
    cursor?: string;
  }>;
}

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    keys: Array<{ name: string }>;
    cursor?: string;
    list_complete: boolean;
  }>;
}

let cachedBlobStore: BlobStore | null = null;

/** 内存兜底 Store（仅当连不上 Blob 且用于极速测试时使用） */
function createMemoryStore(): BlobStore {
  const map = new Map<string, any>();
  return {
    async get(key: string, opts?: any) {
      const v = map.get(key);
      if (v === undefined) return null;
      if (opts?.type === 'json') {
        return typeof v === 'string' ? JSON.parse(v) : structuredClone(v);
      }
      return typeof v === 'string' ? v : JSON.stringify(v);
    },
    async set(key: string, val: any) {
      map.set(key, val);
    },
    async setJSON(key: string, val: any, opts?: { onlyIfNew?: boolean }) {
      if (opts?.onlyIfNew && map.has(key)) throw Object.assign(new Error("already exists"), { code: "PRECONDITION_FAILED" });
      map.set(key, JSON.parse(JSON.stringify(val)));
    },
    async delete(key: string) {
      map.delete(key);
    },
    async list(opts?: any) {
      const prefix = opts?.prefix ?? '';
      const blobs: Array<{ key: string }> = [];
      for (const k of map.keys()) {
        if (k.startsWith(prefix)) blobs.push({ key: k });
      }
      blobs.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
      const remaining = opts?.cursor ? blobs.filter(b => b.key > opts.cursor) : blobs;
      const size = opts?.limit ?? (opts?.paginate === false ? 1000 : remaining.length);
      const page = remaining.slice(0, size);
      return { blobs: page, cursor: page.length && page.length < remaining.length ? page[page.length - 1].key : undefined };
    },
  };
}

/**
 * 获取 EdgeOne Blob Store 单例
 * 强制使用 consistency: "strong"
 */
export function getBlobStore(env?: any): BlobStore {
  if (cachedBlobStore) return cachedBlobStore;

  // 自动化测试显式走内存实现，避免污染线上 Blob 数据
  if (env?.USE_MEMORY_STORE === '1') {
    cachedBlobStore = createMemoryStore();
    return cachedBlobStore;
  }

  const storeName = env?.BLOB_STORE_NAME || 'edgerelay-db';

  const projectId = env?.EDGEONE_PROJECT_ID || env?.PAGES_PROJECT_ID || process.env.PAGES_PROJECT_ID;
  const token = env?.EDGEONE_TOKEN_NEW || env?.EDGEONE_TOKEN || env?.EDGEONE_PAGES_API_TOKEN;
  if (token && !projectId) throw new Error("Blob Token 模式必须配置项目 ID");
  // 未显式配置 Token 时由 SDK 读取平台身份；不静默改用非持久存储。
  cachedBlobStore = token
    ? edgeoneGetStore({ name: storeName, projectId, token, consistency: "strong" })
    : edgeoneGetStore(storeName);
  return cachedBlobStore!;
}

export async function createOnce(store: BlobStore, key: string, value: unknown): Promise<boolean> {
  try {
    await store.setJSON(key, value, { onlyIfNew: true });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "PRECONDITION_FAILED") return false;
    throw e;
  }
}

/**
 * 包装为类似 Cloudflare KV 的通用接口
 */
export function getKV(env?: any): KVLike {
  const store = getBlobStore(env);
  return {
    async get(key: string): Promise<string | null> {
      try {
        const blobKey = `kv/${encodeURIComponent(key)}.json`;
        const item = await store.get(blobKey, { type: 'json', consistency: 'strong' });
        if (!item) return null;
        if (item.expiresAt && item.expiresAt < Math.floor(Date.now() / 1000)) {
          await store.delete(blobKey).catch(() => {});
          return null;
        }
        return typeof item.value === 'string' ? item.value : JSON.stringify(item.value);
      } catch {
        return null;
      }
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
      const blobKey = `kv/${encodeURIComponent(key)}.json`;
      const expiresAt = options?.expirationTtl
        ? Math.floor(Date.now() / 1000) + options.expirationTtl
        : null;
      await store.setJSON(blobKey, {
        key,
        value,
        expiresAt,
        updatedAt: Date.now(),
      });
    },
    async delete(key: string): Promise<void> {
      const blobKey = `kv/${encodeURIComponent(key)}.json`;
      await store.delete(blobKey).catch(() => {});
    },
    async list(options?: { prefix?: string; cursor?: string }): Promise<{
      keys: Array<{ name: string }>;
      cursor?: string;
      list_complete: boolean;
    }> {
      const prefix = options?.prefix ?? '';
      const blobPrefix = `kv/${encodeURIComponent(prefix)}`;
      const res = await store.list({
        prefix: blobPrefix,
        cursor: options?.cursor,
        paginate: false,
        consistency: 'strong',
      });
      const keys: Array<{ name: string }> = [];
      for (const b of res.blobs || []) {
        if (!b.key.startsWith('kv/') || !b.key.endsWith('.json')) continue;
        const rawEncoded = b.key.slice(3, -5);
        try {
          keys.push({ name: decodeURIComponent(rawEncoded) });
        } catch {
          keys.push({ name: rawEncoded });
        }
      }
      return {
        keys,
        list_complete: !res.cursor,
        cursor: res.cursor,
      };
    },
  };
}
