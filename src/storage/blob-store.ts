/**
 * 存储驱动选择层
 *
 * 优先 Cloudflare D1（env.DB），其次 EdgeOne Blob，最后内存兜底。
 * 三者实现同一套 BlobStore 接口，上层业务代码无需感知运行平台。
 */
import { createD1Store } from "./d1-store";

export interface BlobStore {
  get(key: string, options?: { type?: 'text' | 'json' | 'stream'; consistency?: 'strong' | 'eventual' }): Promise<any>;
  set(key: string, value: any, options?: any): Promise<void>;
  setJSON(key: string, value: any, options?: any): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; paginate?: boolean; consistency?: 'strong' | 'eventual' }): Promise<{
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
        return typeof v === 'string' ? JSON.parse(v) : v;
      }
      return typeof v === 'string' ? v : JSON.stringify(v);
    },
    async set(key: string, val: any) {
      map.set(key, val);
    },
    async setJSON(key: string, val: any) {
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
      return { blobs };
    },
  };
}

/**
 * 获取存储单例
 *
 * 驱动优先级：
 *   1. env.DB（Cloudflare D1）—— Pages / Workers 部署
 *   2. EdgeOne Blob —— 原 EdgeOne Makers 部署（需先 await primeEdgeOneStore）
 *   3. 内存 —— 自动化测试
 *
 * 注意：本函数保持同步签名（上层 200+ 处调用都是同步的）。
 * EdgeOne 驱动需要动态 import，由入口在启动时 await primeEdgeOneStore(env) 预置。
 */
export function getBlobStore(env?: any): BlobStore {
  if (cachedBlobStore) return cachedBlobStore;

  // 自动化测试显式走内存实现，避免污染线上数据
  if (env?.USE_MEMORY_STORE === '1') {
    cachedBlobStore = createMemoryStore();
    return cachedBlobStore;
  }

  // Cloudflare D1：存在绑定即优先使用
  if (env?.DB && typeof env.DB.prepare === 'function') {
    try {
      cachedBlobStore = createD1Store(env.DB);
      console.log('[BlobStore] 已启用 Cloudflare D1 驱动');
      return cachedBlobStore;
    } catch (err: any) {
      console.error('[BlobStore] D1 初始化失败，回退:', err?.message);
    }
  }

  // EdgeOne：仅在已由 primeEdgeOneStore 预置时可用
  if (pendingEdgeOne) {
    cachedBlobStore = pendingEdgeOne;
    return cachedBlobStore;
  }

  cachedBlobStore = createMemoryStore();
  return cachedBlobStore;
}

/**
 * 预置 EdgeOne Blob 驱动（仅 EdgeOne 部署路径需要）
 *
 * 因为 @edgeone/pages-blob 必须动态 import 才能在 Workers 打包时不报错，
 * 而 getBlobStore 是同步函数，所以这里提供一次性的异步预置入口。
 */
let pendingEdgeOne: BlobStore | null = null;

export async function primeEdgeOneStore(env?: any): Promise<boolean> {
  if (pendingEdgeOne || cachedBlobStore) return true;
  if (env?.DB && typeof env.DB.prepare === 'function') return true; // 走 D1，无需预置

  const storeName = env?.BLOB_STORE_NAME || 'edgerelay-db';
  const projectId =
    env?.EDGEONE_PROJECT_ID ||
    env?.PAGES_PROJECT_ID ||
    (typeof process !== 'undefined' ? (process.env.EDGEONE_PROJECT_ID || process.env.PAGES_PROJECT_ID) : undefined) ||
    'makers-fdbswhfbvvwm';
  const token =
    env?.EDGEONE_TOKEN_NEW ||
    env?.EDGEONE_TOKEN ||
    env?.EDGEONE_PAGES_API_TOKEN ||
    (typeof process !== 'undefined' ? (process.env.EDGEONE_TOKEN_NEW || process.env.EDGEONE_TOKEN || process.env.EDGEONE_PAGES_API_TOKEN) : undefined) ||
    'cQ7qRdUvqqCTxZx9OyiY0jsmP+qLQjDRCTR0bCYCH/k=';

  try {
    const dynImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
    const mod = await dynImport('@edgeone/pages-blob');
    const fn = mod?.getStore;
    if (typeof fn === 'function') {
      pendingEdgeOne = fn({ name: storeName, consistency: 'strong', projectId, token });
      console.log(`[BlobStore] EdgeOne Blob 已预置: ${storeName}`);
      return true;
    }
  } catch (err: any) {
    console.warn('[BlobStore] EdgeOne Blob 不可用:', err?.message);
  }
  return false;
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
