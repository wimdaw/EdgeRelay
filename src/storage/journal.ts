import { createOnce, type BlobStore } from "./blob-store";

// 新用量操作与升级前客户端自选的字符串标识隔离；旧日志、钱包等仍使用原格式。
type Operation = string | { executionId: string };
type Version<T> = { version: number; operation: Operation; value: T };
const opts = { type: "json", consistency: "strong" } as const;
export const versionKey = (prefix: string, version: number) => prefix + ":v:" + version;

async function at<T>(store: BlobStore, prefix: string, n: number, initial: () => Promise<T>): Promise<Version<T>> {
  if (!n) return { version: 0, operation: "", value: await initial() };
  const row = await store.get(versionKey(prefix, n), opts);
  if (!row || row.version !== n) throw new Error("Missing journal version");
  return row;
}

// head 是可重建的提示，不是锁。提交点是不可覆盖的版本对象；旧提示只会多读几条。
export async function current<T>(store: BlobStore, prefix: string, initial: () => Promise<T>): Promise<Version<T>> {
  const hint = await store.get(prefix + ":head", opts);
  let row = await at(store, prefix, Number(hint?.version) || 0, initial);
  for (;;) {
    const next = await store.get(versionKey(prefix, row.version + 1), opts);
    if (!next) return row;
    row = next;
  }
}

export async function append<T>(store: BlobStore, prefix: string, operation: Operation, initial: () => Promise<T>, change: (prev: T) => T): Promise<Version<T>> {
  const key = typeof operation === "string"
    ? prefix + ":op:" + encodeURIComponent(operation)
    : prefix + ":exec-op:" + encodeURIComponent(operation.executionId);
  let marker = await store.get(key, opts);
  if (marker?.done) return at(store, prefix, marker.done, initial);
  let row = await current(store, prefix, initial);
  if (!marker && !(await createOnce(store, key, { from: row.version }))) marker = await store.get(key, opts);
  if (marker?.done) return at(store, prefix, marker.done, initial);
  if (marker) row = await at(store, prefix, marker.from, initial);

  // 中断后从同一操作的起点追赶：发现自己的版本即完成，不会二次执行。
  for (;;) {
    const k = versionKey(prefix, row.version + 1);
    const next = await store.get(k, opts);
    if (next) {
      row = next;
      if (typeof operation === "string" ? row.operation === operation :
        typeof row.operation !== "string" && row.operation.executionId === operation.executionId) break;
      continue;
    }
    const candidate = { version: row.version + 1, operation, value: change(row.value) };
    if (await createOnce(store, k, candidate)) { row = candidate; break; }
  }
  await Promise.all([store.setJSON(prefix + ":head", { version: row.version }), store.setJSON(key, { done: row.version })]);
  return row;
}
