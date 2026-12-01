-- EdgeRelay Cloudflare Pages / Workers + D1
--
-- 设计说明：
--   edgeone 分支的全部业务数据都通过 BlobStore 接口访问，
--   因此在 D1 上只需要一张键值表即可承载原有全部数据模型，
--   无需把 20+ 个业务实体逐一拆成关系表。
--
--   好处：业务代码零改动，迁移风险最低。
--   代价：失去 SQL 级联查询能力 —— 但原实现本来也没有依赖它
--        （所有查询都是「按 key 取整条记录」）。
--
-- 后续如需报表类复杂查询，可以按需把特定实体（如 usage_logs）
-- 提升为独立关系表，与 kv_store 并存。

CREATE TABLE IF NOT EXISTS kv_store (
  key        TEXT PRIMARY KEY NOT NULL,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 前缀扫描（getKV().list({prefix}) 依赖此索引）
CREATE INDEX IF NOT EXISTS kv_store_key_idx ON kv_store (key);

-- 按更新时间清理过期数据时使用
CREATE INDEX IF NOT EXISTS kv_store_updated_idx ON kv_store (updated_at);
