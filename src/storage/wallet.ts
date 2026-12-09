import { getBlobStore } from "./blob-store";
import { append, current, versionKey } from "./journal";
import type { BalanceRecord, LedgerEntryRecord } from "../types";

type Wallet = { balance: BalanceRecord; entries: LedgerEntryRecord[] };
const prefix = (scope: string) => "wallet:v2:" + encodeURIComponent(scope);
const opts = { type: "json", consistency: "strong" } as const;
const initial = (env: any, scope: string) => async (): Promise<Wallet> => ({
  balance: await getBlobStore(env).get("balance:" + scope, opts) || { id: scope, scope, available: 0, frozen: 0, currency: "CNY", updatedAt: 0 },
  entries: [],
});

export async function getOrCreateBalance(env: any, scope: string): Promise<BalanceRecord> {
  return (await current(getBlobStore(env), prefix(scope), initial(env, scope))).value.balance;
}

export async function changeWallet(env: any, scope: string, id: string, change: (balance: BalanceRecord) => LedgerEntryRecord[]) {
  return (await append(getBlobStore(env), prefix(scope), id, initial(env, scope), prev => {
    const balance = { ...prev.balance, updatedAt: Math.floor(Date.now()/1000) };
    const entries = change(balance);
    if (![balance.available, balance.frozen, ...entries.map(e => e.amount)].every(Number.isFinite) || balance.frozen < 0) throw new Error("Invalid wallet update");
    return { balance, entries };
  })).value;
}

export async function getLedgerEntries(env: any, scope: string, limit = 50): Promise<LedgerEntryRecord[]> {
  const store = getBlobStore(env), key = prefix(scope);
  const latest = await current(store, key, initial(env, scope));
  const out = latest.value.entries.slice().reverse();
  let n = latest.version - 1;
  while (n > 0 && out.length < limit) {
    const reads = [];
    for (let i = 0; i < 8 && n > 0; i++, n--) reads.push(store.get(versionKey(key, n), opts));
    for (const row of await Promise.all(reads)) out.push(...row.value.entries.slice().reverse());
  }
  if (out.length < limit) out.push(...(await store.get("ledger:" + scope, opts) || []));
  return out.slice(0,limit);
}
