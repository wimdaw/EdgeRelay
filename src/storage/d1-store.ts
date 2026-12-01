/**
 * D1 驱动的 BlobStore 实现
 *
 * 设计思路：
 *   edgeone 分支的全部业务代码只通过 BlobStore 的五个方法访问数据
 *   （get / set / setJSON / delete / list）。因此把这一层换成 D1，
 *   上层 src/storage/db.ts 与所有业务路由无需改动即可运行在 Workers 上。
 *
 * 存储模型：
 *   CREATE TABLE kv_store (
 *     key        TEXT PRIMARY KEY,
 *     value      TEXT NOT NULL,   -- JSON 序列化后的值
 *     updated_at INTEGER NOT NULL
 *   );
 *
 * 与 EdgeOne Blob 的语义对齐：
 *   - get(key, {type:'json'}) 返回反序列化后的对象，缺失返回 null
 *   - setJSON(key, val) 覆盖写入
 *   - delete(key) 幂等
 *   - list({prefix}) 返回以 prefix 开头的 key 列表
 *
 * 并发注意：
 *   EdgeOne 版本依赖「每次请求新进程」，因此大量使用进程内缓存。
 *   Workers 的 isolate 会跨请求复用，进程内缓存依然有效，
 *   但多个 isolate 之间不共享 —— 强一致读始终回落到 D1，语义是安全的。
 */
import type { BlobStore } from './blob-store';

/** D1 绑定的最小接口，避免依赖 @cloudflare/workers-types */
export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown[]>;
}

export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  first<T = unknown>(colName?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: unknown }>;
}

/** 表名，可在 wrangler 侧调整 */
const TABLE = 'kv_store';

/** D1 单条语句参数上限约 100，批量写入时分片 */
const BATCH_CHUNK = 50;

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * 创建 D1 版 BlobStore
 *
 * @param db  Cloudflare D1 绑定（env.DB）
 */
export function createD1Store(db: D1Like): BlobStore {
  return {
    async get(key: string, options?: { type?: 'text' | 'json' | 'stream'; consistency?: string }) {
      const row = await db
        .prepare(`SELECT value FROM ${TABLE} WHERE key = ?1`)
        .bind(key)
        .first<{ value: string }>();

      if (!row) return null;

      const type = options?.type ?? 'text';
      if (type === 'json') {
        try {
          return JSON.parse(row.value);
        } catch {
          // 与 EdgeOne 行为对齐：损坏的 JSON 视为缺失，避免整条链路 500
          return null;
        }
      }
      if (type === 'stream') {
        return new Response(row.value).body;
      }
      return row.value;
    },

    async set(key: string, value: any) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      await db
        .prepare(
          `INSERT INTO ${TABLE} (key, value, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(key, text, nowSec())
        .run();
    },

    async setJSON(key: string, value: any) {
      await this.set(key, JSON.stringify(value));
    },

    async delete(key: string) {
      await db.prepare(`DELETE FROM ${TABLE} WHERE key = ?1`).bind(key).run();
    },

    async list(options?: { prefix?: string; cursor?: string; paginate?: boolean }) {
      const prefix = options?.prefix ?? '';
      // LIKE 需要转义 % _ \ ，否则 prefix 里的特殊字符会变成通配符
      const escaped = prefix.replace(/[\\%_]/g, (m) => '\\' + m);
      const res = await db
        .prepare(
          `SELECT key FROM ${TABLE}
           WHERE key LIKE ?1 ESCAPE '\\'
           ORDER BY key
           LIMIT 1000`
        )
        .bind(`${escaped}%`)
        .all<{ key: string }>();

      return {
        blobs: (res.results || []).map((r) => ({ key: r.key })),
        // 一次取 1000 条，超出部分由调用方按需分页；当前业务量级足够
        cursor: undefined,
      };
    },
  };
}

/**
 * 批量写入（用于备份恢复等大量写入场景）
 * 单条 run 在 D1 上有明显 RTT，批量走 batch 可显著提速。
 */
export async function batchPut(
  db: D1Like,
  entries: Array<{ key: string; value: unknown }>
): Promise<number> {
  if (!entries.length) return 0;
  let written = 0;
  for (let i = 0; i < entries.length; i += BATCH_CHUNK) {
    const chunk = entries.slice(i, i + BATCH_CHUNK);
    const stmts = chunk.map((e) =>
      db
        .prepare(
          `INSERT INTO ${TABLE} (key, value, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(e.key, typeof e.value === 'string' ? e.value : JSON.stringify(e.value), nowSec())
    );
    await db.batch(stmts);
    written += chunk.length;
  }
  return written;
}

/**
 * 备份导出：把整张 kv_store 拉出来
 * 供 /api/backup 之类的管理接口使用。
 */
export async function dumpAll(db: D1Like): Promise<Array<{ key: string; value: string }>> {
  const res = await db
    .prepare(`SELECT key, value FROM ${TABLE} ORDER BY key`)
    .all<{ key: string; value: string }>();
  return res.results || [];
}

/** 统计条目数与占用体积，供健康检查使用 */
export async function storeStats(db: D1Like): Promise<{ entries: number; bytes: number }> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS entries, COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM ${TABLE}`)
    .first<{ entries: number; bytes: number }>();
  return { entries: row?.entries ?? 0, bytes: row?.bytes ?? 0 };
}
