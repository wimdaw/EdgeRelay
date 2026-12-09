import type { Env } from "../types";
import { getKV } from "../storage/blob-store";
import {
  isWaitingSlot, loadVideoTask, newestVideoFirst, refreshVideoTask, visitVideoTasks, type VideoTaskRecord,
} from "../video";
import { retryQueuedVideoTask } from "./video";

type Mode = "monitor" | "admin";
type Position = { since: number; id: string };
type Cursor = { after: Position; through: Position };
const compare = (a: Position, b: Position) => a.since - b.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function parseCursor(raw: string | null): Cursor | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw);
    const valid = (p: Position) => Number.isFinite(p?.since) && typeof p?.id === "string";
    return valid(c?.after) && valid(c?.through) ? c : null;
  } catch {
    return null;
  }
}

function duePosition(t: VideoTaskRecord, mode: Mode, now: number): Position | null {
  if (t.status !== "queued" && t.status !== "in_progress") return null;
  if (isWaitingSlot(t)) {
    // 管理员动作只回查，不新增上游提交；只有心跳负责重投到期的排队任务。
    if (mode !== "monitor" || (t.nextRetryAt ?? 0) > now) return null;
    return { since: t.nextRetryAt || t.createdAt || 0, id: t.id };
  }
  return t.upstreamTaskId ? { since: t.updatedAt || t.createdAt || 0, id: t.id } : null;
}

export async function inspectVideoTasks(env: Env, mode: Mode, limit = 15) {
  const budget = Math.min(15, Math.max(1, Math.trunc(limit) || 1));
  const kv = getKV(env), key = "video:inspection:" + mode;
  const cursor = parseCursor(await kv.get(key));
  const now = Math.floor(Date.now() / 1000);
  let scanned = 0, through: Position | undefined;
  let first: Position[] = [], remaining: Position[] = [], recent: VideoTaskRecord[] = [];

  await visitVideoTasks(env, rows => {
    scanned += rows.length;
    if (mode === "monitor") recent = recent.concat(rows).sort(newestVideoFirst).slice(0, 20);
    const due = rows.map(t => duePosition(t, mode, now)).filter((p): p is Position => p !== null).sort(compare);
    if (!due.length) return;
    const last = due[due.length - 1];
    if (!through || compare(through, last) < 0) through = last;
    first = first.concat(due).sort(compare).slice(0, budget);
    if (cursor) {
      const tail = due.filter(p => compare(p, cursor.after) > 0 && compare(p, cursor.through) <= 0);
      remaining = remaining.concat(tail).sort(compare).slice(0, budget);
    }
  });

  // 一轮有固定终点：持续流入的新任务不能推迟回绕。每次实际处理前记位置，
  // 即使上游卡住、缺 Key 或云函数中途超时，下次也不会永远从同一批开始。
  const page = remaining.length ? remaining : first;
  const end = remaining.length ? cursor!.through : through;
  const checked: { task: VideoTaskRecord; retried: boolean }[] = [];
  for (const pos of page) {
    await kv.put(key, JSON.stringify({ after: pos, through: end }), { expirationTtl: 86400 });
    const t = await loadVideoTask(env, pos.id);
    if (!t || !duePosition(t, mode, Math.floor(Date.now() / 1000))) continue;
    const before = t.retryCount ?? 0;
    const task = isWaitingSlot(t) ? await retryQueuedVideoTask(env, t) : await refreshVideoTask(env, t);
    checked.push({ task, retried: (task.retryCount ?? 0) > before });
  }
  return { scanned, recent, checked };
}
