import type { UsageRecord } from "../types";
import { createOnce, type BlobStore } from "./blob-store";
import { mapLimit } from "./cache";

const opts = { type: "json", consistency: "strong" } as const;
const WINDOW = 200;
const RECENT = "usage:v2:recent:";
const executionKey = (encodedId: string) => "usage:v2:execution:" + encodedId;
const userPrefix = (uid: string, date: string) => "usage:v2:user:" + encodeURIComponent(uid) + ":" + date + ":";

// 先固定执行结果。补写失败的索引/汇总时，即使已跨天也要使用第一次的时间和金额。
export async function saveExecution(store: BlobStore, record: UsageRecord): Promise<UsageRecord> {
  if (!record.id || !record.userId || !Number.isSafeInteger(record.createdAt)) throw new Error("Invalid usage execution");
  const key = executionKey(encodeURIComponent(record.id));
  if (await createOnce(store, key, record)) return record;
  const saved: UsageRecord | null = await store.get(key, opts);
  if (!saved || saved.id !== record.id || saved.userId !== record.userId) throw new Error("Conflicting usage execution");
  return saved;
}

export function indexExecution(store: BlobStore, row: UsageRecord, date: string): Promise<void>[] {
  // COS 按键字典序列举；定宽倒序时间使第一页就是最新记录，不必扫描整个历史库。
  const time = String(Number.MAX_SAFE_INTEGER - row.createdAt).padStart(16, "0");
  const suffix = time + ":" + encodeURIComponent(row.id);
  return [RECENT, userPrefix(row.userId, date)].map(prefix => store.setJSON(prefix + suffix, true));
}

function latest(rows: UsageRecord[], limit: number): UsageRecord[] {
  const distinct = new Map<string, UsageRecord>();
  for (const row of rows) {
    if (!row || !row.userId || !(row.id || row.requestId)) continue;
    const key = JSON.stringify([row.userId, row.id || row.requestId]);
    if (!distinct.has(key)) distinct.set(key, row);
  }
  return [...distinct.values()].sort((a, b) => {
    const diff = b.createdAt - a.createdAt;
    const x = encodeURIComponent(a.id || ""), y = encodeURIComponent(b.id || "");
    return diff || (x < y ? -1 : x > y ? 1 : 0);
  }).slice(0, limit);
}

// 最早的备份可能只有单条旧记录，没有 usage:recent。逐页归并，只保留展示窗口。
async function legacyRecent(store: BlobStore, limit: number): Promise<UsageRecord[]> {
  let rows: UsageRecord[] = [], cursor: string | undefined;
  do {
    const page = await store.list({ prefix: "usage:record:", cursor, paginate: false, consistency: "strong" });
    const batch = await mapLimit(page.blobs, 12, b => store.get(b.key, opts));
    rows = latest([...rows, ...batch], limit);
    cursor = page.cursor;
  } while (cursor);
  return rows;
}

export async function readUsageLog(store: BlobStore, scope?: { userId: string; date: string }, limit = WINDOW): Promise<UsageRecord[]> {
  const prefix = scope ? userPrefix(scope.userId, scope.date) : RECENT;
  const legacyKey = scope ? "usage:user:" + scope.userId + ":" + scope.date : "usage:recent";
  const [page, legacy] = await Promise.all([
    store.list({ prefix, limit, paginate: true, consistency: "strong" }),
    store.get(legacyKey, opts),
  ]);
  const fresh = await mapLimit(page.blobs, 12, b => store.get(executionKey(b.key.slice(b.key.lastIndexOf(":") + 1)), opts));
  const old = Array.isArray(legacy) && legacy.length ? legacy : scope ? [] : await legacyRecent(store, limit);
  const rows = [...fresh, ...old];
  return latest(scope ? rows.filter(r => r?.userId === scope.userId) : rows, limit);
}
