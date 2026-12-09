import { current, append } from "./journal";
import { getBlobStore, createOnce } from "./blob-store";
import type { UsageRecord } from "../types";

type Summary = { requests: number; success: number; prompt: number; completion: number; cost: number; byModel: Record<string,{n:number;cost:number}> };
const opts = { type: "json", consistency: "strong" } as const;
const key = (uid: string, date: string) => "usage:summary:" + uid + ":" + date;
const empty = (): Summary => ({ requests:0,success:0,prompt:0,completion:0,cost:0,byModel:{} });
function add(s: Summary,r: UsageRecord): Summary {
  const model = r.publicModel || "unknown";
  const before = Object.hasOwn(s.byModel,model) ? s.byModel[model] : {n:0,cost:0};
  return { requests:s.requests+1,success:s.success+Number(r.status==="success"),prompt:s.prompt+(r.promptTokens||0),
    completion:s.completion+(r.completionTokens||0),cost:s.cost+(r.costUsd||0),
    byModel:{...s.byModel,[model]:{n:before.n+1,cost:before.cost+(r.costUsd||0)}} };
}
async function baseline(env: any,uid: string,date: string,persist: boolean): Promise<Summary> {
  const store = getBlobStore(env), k = key(uid,date)+":base";
  const saved = await store.get(k,opts);
  if (saved) return saved;
  const rows: UsageRecord[] = await store.get("usage:user:"+uid+":"+date,opts) || [];
  const base = rows.reduce(add,empty());
  if (persist && !(await createOnce(store,k,base))) return await store.get(k,opts);
  return base;
}
/** 幂等键：同一请求重试会带同一个 requestId，但会生成新的记录 id */
const opKey = (r: UsageRecord) => r.requestId || r.id;

export async function recordUserSummary(env: any,r: UsageRecord,date: string): Promise<void> {
  await append(getBlobStore(env),key(r.userId,date),opKey(r),()=>baseline(env,r.userId,date,true),s=>add(s,r));
}
export async function getUserSummary(env: any,uid: string,date: string): Promise<Summary> {
  return (await current(getBlobStore(env),key(uid,date),()=>baseline(env,uid,date,false))).value;
}
