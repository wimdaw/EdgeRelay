# Cloudflare Pages / Workers + D1 适配说明

本分支（`pages`）由 `edgeone` 分支适配而来，把运行平台从腾讯云 EdgeOne Makers 迁移到 Cloudflare Workers + D1。

功能范围与 `edgeone` 分支保持一致，未做删减。

## 核心思路

`edgeone` 分支的所有业务代码都通过同一个 `BlobStore` 接口访问数据：

```ts
interface BlobStore {
  get(key, options?): Promise<any>
  set(key, value): Promise<void>
  setJSON(key, value): Promise<void>
  delete(key): Promise<void>
  list(options?): Promise<{ blobs: { key: string }[] }>
}
```

因此适配的重点不是重写业务逻辑，而是**为这个接口提供一个 D1 实现**。

| 层 | edgeone 分支 | pages 分支 |
|---|---|---|
| 存储驱动 | `@edgeone/pages-blob` | `kv_store` 表 + D1 语句 |
| 数据模型 | Blob 键值 | 同样是键值（`key TEXT PRIMARY KEY, value TEXT`） |
| 上层业务 | 不变 | **不变** |

### 为什么用键值表而不是关系表

原实现的所有查询都是「按 key 取整条记录」，没有跨实体 JOIN。
照搬成关系表反而需要改写全部 20+ 个数据访问函数，风险高收益低。

如果后续需要报表类复杂查询（如按模型维度聚合用量），可以把 `usage_logs`
单独提升为关系表，与 `kv_store` 并存 —— 两者互不冲突。

## 文件改动

### 新增

| 文件 | 作用 |
|---|---|
| `src/storage/d1-store.ts` | D1 版 `BlobStore` 实现 |
| `src/cloudflare-entry.ts` | Workers `fetch` 入口 |
| `src/smtp-workers.ts` | 基于 worker-mailer 的邮件发送 |
| `src/vendor/ws-workers.ts` | Workers 原生 WebSocket 兼容层 |
| `src/vendor/deflate.ts` | deflate 平台分派（Node 版） |
| `src/vendor/deflate-workers.ts` | deflate 的 CompressionStream 实现 |
| `scripts/build-workers.mjs` | Workers 打包脚本 |
| `db/d1/0000_kv_store.sql` | D1 表结构 |
| `wrangler.toml` | Workers 部署配置 |

### 修改

| 文件 | 改动 |
|---|---|
| `src/storage/blob-store.ts` | 驱动选择：D1 → EdgeOne → 内存；EdgeOne 改为动态 import |
| `src/smtp.ts` | 变成平台转发壳，实际实现分到 `smtp-node.ts` / `smtp-workers.ts` |
| `src/duckai-image.ts` | `deflateSync` → 异步 `deflate`；`encodePng` 等改为 async |
| `src/duckai.ts` | `normalizeMessages` 改 async |
| `src/index.ts` | `/health` 按实际绑定报告 engine / storage |
| `package.json` | 加 `worker-mailer`、`wrangler`；新增 Workers 构建脚本 |

### 保留

`src/edgeone-entry.ts`、`scripts/build-bundle.mjs`、`edgeone.json` 均保留，
`edgeone` 部署路径仍可用（`npm run build:bundle`）。

## 平台差异与限制

### 已通过适配解决

| 能力 | edgeone | pages |
|---|---|---|
| 数据存储 | EdgeOne Blob | D1（`kv_store` 键值表） |
| WebSocket | `ws` 包 | 原生 WebSocket 兼容层 |
| SMTP 发信 | `node:tls` 手写 | worker-mailer（`cloudflare:sockets`） |
| zlib 压缩 | `node:zlib` | `CompressionStream` |

### 无法完全等价（Workers 运行时限制）

1. **`wreq-js` TLS 指纹模拟**
   Workers 不能加载原生模块。`opencode` 渠道的 Bun ClientHello 指纹模拟会失效，
   自动回退到标准 `fetch`。该渠道仍可用，但可能被上游判定为非常规客户端。

2. **`node:tls` 裸 socket（Gemini 网页反代）**
   `src/web/socket.ts` 优先尝试 `cloudflare:sockets`，在 Workers 上可正常工作；
   Node 分支的 `node:tls` 在 Workers 上会 import 失败并回退 fetch。

3. **CPU 时间**
   Workers 免费版单请求 CPU 上限 10ms（付费版 30s）。长上下文对话、
   大图转码等场景在免费版可能超限，建议使用付费套餐。

4. **子请求数**
   免费版单请求 50 个子请求上限，付费版 1000。多上游重试链路需留意。

## 部署

```bash
# 1. 建库
npx wrangler d1 create edgerelay-db
#    把返回的 database_id 填进 wrangler.toml

# 2. 初始化表
npx wrangler d1 execute edgerelay-db --remote --file=db/d1/0000_kv_store.sql

# 3. 配置密钥
npx wrangler secret put ENCRYPTION_KEY
npx wrangler secret put SESSION_SECRET

# 4. 构建并部署
npm run build
npx wrangler deploy
```

## 本地验证

```bash
npm run db:init:local     # 初始化本地 D1
npm run build             # 构建
npx wrangler dev          # 启动本地服务
```

已验证项：

- `/health` 返回 `engine: cloudflare-workers`、`storage: cloudflare-d1`
- `/`、`/login` 返回 200
- `/api/site` 返回站点配置
- 注册流程成功写入 `kv_store`（用户、余额、会话、索引、seed 配置）

## 数据迁移

如果需要把 EdgeOne 上已有的 Blob 数据搬到 D1：

1. 在 EdgeOne 侧导出（管理接口或 `dumpAll` 等价物）
2. 转成 `{ key, value }` 数组
3. 用 `batchPut(db, entries)`（见 `src/storage/d1-store.ts`）批量写入

`kv_store` 的 key 与原 Blob key 完全一致，无需做映射转换。
