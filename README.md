# EdgeRelay (腾讯云 EdgeOne Pages + Blob 数据库版本)

> 技术栈：Hono + TypeScript + EdgeOne Pages (Cloud Functions) + EdgeOne Blob 强一致性数据库 + 现代 React/Tailwind 控制台

本项目是 [aynuzbh/EdgeRelay](https://github.com/aynuzbh/EdgeRelay) 的 **腾讯云 EdgeOne Pages + Blob 数据库专属改造版**。
完全移除了对 Cloudflare D1/KV/Workers 的依赖，采用腾讯云 EdgeOne 官方 `@edgeone/pages-blob` SDK 提供底层强一致性（`consistency: "strong"`）文档型数据持久化与通用 KV 缓存。

---

## 🌟 改造亮点与优势

1. **全面适配 EdgeOne Pages 架构**：
   - 云函数入口标准对齐 `onRequest(context)`，底层由高性能轻量框架 `hono` 驱动。
   - 解决 EdgeOne Node 运行时下并发请求体惰性流竞态问题，在入口处进行请求体安全物化。
2. **纯原生 EdgeOne Blob 数据库引擎（方案 A）**：
   - 彻底脱离 D1 SQLite，数据平铺映射为文档型结构（`settings`, `users`, `keys`, `providers`, `models`, `pricing`, `balances`, `usage`, `audit`）。
   - 强一致性读写，杜绝边缘多节点读写分裂。
   - 首次部署**自动自举 Seed 引导数据**，无需手动执行复杂的 SQL 数据库迁移。
3. **空库管理员初始化**：
   - 只有提供部署方一次性 `ADMIN_BOOTSTRAP_TOKEN` 的首位注册者可建立 `superadmin`。已有账号时，普通注册不会获得管理权限。
4. **前端 SPA 静态资产一体化内嵌**：
   - 前端管理控制台（Landing 官网 + 登录注册 + 全部 Dashboard）产物完整内嵌进云函数 Bundle，彻底杜绝 EdgeOne makers 模式下根目录静态文件 404 的问题。
   - 根路径与页面路由访问时自动注入动态 SEO 标题、站点描述与自定义 Logo。
5. **独立「数据备份」控制台页面**：
   - 位于侧边栏「个人主页」下方，仅超级管理员可见。
   - 支持导出/导入完整 JSON 备份，覆盖用户、密钥、渠道、模型、计费、用量与审计日志。
   - 支持生成保存在 EdgeOne Blob 的站内快照（最多 10 份），无需 R2 等外部对象存储。
   - 支持 Telegram 机器人备份：加密保存 Bot Token，可发送测试消息并把完整备份文件推送到指定会话。
6. **完整保留原版所有合规与安全特性**：
   - 供应商授权协议编号存证 (`authorization_ref`)。
   - 上游密钥 AES-256-GCM 密文落盘，内存短暂解密。
   - 密码 PBKDF2-SHA256 哈希，API Key 仅存 SHA-256。
   - 审计日志全流程 SHA-256 防篡改哈希链（可验证完整性），按后台保留天数（30–180 天，默认 30 天）自动清理最旧记录。
   - 智能主备路由与 429 故障转移，真实 token 扣费结算与预冻结。

---

## 🚀 快速开始与本地开发

### 环境要求
- Node.js ≥ 20.0

### 安装与构建
```bash
# 1. 安装依赖（已提供 node_modules 软链接或运行 npm install）
npm install

# 2. 生成静态资产内嵌模块
npm run build:assets

# 3. 编译打包 EdgeOne 云函数 Bundle
npm run build:bundle
# 产物输出至 cloud-functions/[[default]].js (约 825 KiB)
```

### 运行自动化测试
项目中已内置完整的端到端回归测试套件（覆盖健康检查、SEO注入、资产分发、首位管理员提权、API Key 创建、模型查询、Step-up 二次验证、钱包充值、防篡改哈希链等 27 项测试）：
```bash
npm run test
```

---

## ☁️ 腾讯云 EdgeOne 部署指南

### 1. 登录 EdgeOne CLI
```bash
# 使用 Pages API Token 登录
edgeone login -t <YOUR_PAGES_API_TOKEN> --site global
```

### 2. 关联 EdgeOne 项目
在项目根目录下创建或配置 `.edgeone/project.json`：
```json
{
  "project_id": "makers-xxxxxx",
  "project_name": "edgerelay"
}
```

### 3. 配置环境变量
在 EdgeOne 控制台的「项目设置 → 环境变量」中配置以下变量：
- `ENCRYPTION_KEY`: 32+ 字节随机字符串（用于 AES-256-GCM 加密上游供应商密钥）
- `SESSION_SECRET`: 32+ 字节随机字符串（用于会话 Cookie 签名）
- `CORS_ORIGINS`: （可选）跨域允许的域名白名单，如 `https://your-domain.com`

### 4. 一键部署发布
```bash
npm run deploy
```

---

## 📱 接入灵宝 UI 桥接（本地 UI 自动化渠道）

[lingbao-ui-bridge](https://github.com/Although-now/lingbao-ui-bridge) 用 ADB + Windows OCR
驱动安卓模拟器里的《王者荣耀》灵宝聊天，对外提供 OpenAI 兼容接口（模型名 `lingbao-ui`）。
本网关把它当作普通 `openai_compat` 上游即可，无需改路由代码。

**桥接侧准备**

1. 启动桥接（固定监听 `127.0.0.1:20141`），首次启动会生成 `ui-bridge.key`。
2. 在桥接目录新建 `gateway.key`，写入一串随机密钥；桥接会把它与 `ui-bridge.key` 一并接受。
   这一步是为了让网关用独立密钥调用，不必共用你的个人密钥。

**网关侧接入**

1. 控制台「供应商 → 新增」点「灵宝 UI 桥接」预设，Base URL 默认 `http://127.0.0.1:20141`。
2. 凭据填 `gateway.key` 的内容，协议选 OpenAI 兼容，鉴权方式 Bearer。
3. 建一条模型映射：对外名 `lingbao-ui`，上游模型名同为 `lingbao-ui`。
4. 启用渠道后即可通过统一接口调用：`POST /v1/chat/completions`，`model` 填 `lingbao/lingbao-ui`。

**云端部署的关键前提**

EdgeOne 云函数运行在公网，**无法访问本机 `127.0.0.1`**。若网关部署在云端，
需先把桥接暴露到公网并把 Base URL 换成该地址，例如 cloudflared 临时隧道：

```bash
cloudflared tunnel --url http://127.0.0.1:20141
# 将输出的 https://xxx.trycloudflare.com 填入渠道 Base URL
```

**已知限制（来自桥接本身）**

- 单实例单并发：同时只处理一个请求，忙时返回 `429 Emulator busy`。
- 只取最后一条 user 文本，忽略历史、system 与工具定义；单条最多 120 字符，超长直接报错。
- `stream: true` 是在 OCR 完成后一次性下发 SSE，不是逐字流式。
- 回复必须完整落在当前屏幕内，长回复会被截断；OCR 与固定坐标对分辨率敏感。

---

## ⏱️ 全站定时任务（外部巡检）

视频排队重投与 OAuth 渠道每日签到/领额度**共用同一个心跳**，不需要分别建定时任务：

```text
GET /api/monitor/video?token=…     # cron-job.org / UptimeRobot，建议每 60 秒
```

每轮会：

- 刷新未完成的视频任务、按 60 秒节奏重投排队中的任务
- 顺带触发已注册渠道的每日签到/领额度（CodeBuddy 签到、ZCode 领额度、Qoder 签到）：
  **北京时间 09:00 前跳过**，每个渠道当天只真正执行一次（日期戳去重，心跳误配成秒级也不会重复执行）
- 响应里的 `checkin` 字段返回本轮结果（`ran` / `skipped` / `total` / `success`）

签到失败不会影响视频巡检，`checkin` 会带上失败原因。需要人工补签时，在控制台
「账号池」点「立即签到」即可；`/api/monitor/checkin` 仅作为独立补签入口保留，
无需为它单独配置定时器。

---

## 🧭 Trae 双区渠道（国内版 / 国际版）

Trae 由字节跳动出品，**国内版（trae.cn）与国际版（trae.ai）是两套独立账号体系**，域名、鉴权方案、模型目录都不同，因此接入为两条独立渠道，共用一个 OAuth 类型 `trae`，靠渠道 Base URL 区分区域。

| 项目 | 国内版 | 国际版 |
| --- | --- | --- |
| 授权页 | `https://www.trae.cn/authorization` | `https://www.trae.ai/authorization` |
| 数据面（对话/模型） | `https://trae-api-cn.mchost.guru` | `https://core-normal.traeapi.us`（备选 `core-normal.trae.ai` / `coresg-normal.trae.ai`） |
| 账号面（换票/用户信息） | `https://api.trae.com.cn` | `https://grow-normal.trae.ai` |
| 鉴权头 | `Authorization: Cloud-IDE-JWT <token>` | `Authorization: Bearer <token>` |
| 模型目录 | `GET /api/ide/v1/model_list`（实时） | 不开放（403），使用内置快照 |
| 渠道 slug | `trae-cn-oauth` | `trae-global-oauth` |

### 接入步骤

1. 控制台 → **渠道** → 「Trae (字节跳动)」→ 选择 **国内版** 或 **国际版**；
2. 点「打开授权页」登录 Trae 账号并确认授权；
3. 浏览器会跳转到 `http://127.0.0.1:<port>/authorize?...`，**页面打不开是正常的**；
4. 复制地址栏**整段回调 URL**粘贴回控制台，点「完成授权」；
5. 凭据（含 refresh_token、设备指纹、uid、区域）加密入库，随后拉取/导入模型即可调用。

### 调用与路由规则

- 统一入口：`POST /v1/chat/completions`（另支持 `/v1/models` 查询已上架模型）。
- 请求按「模型 → 渠道」映射路由；国内版与国际版是两条渠道，**同名模型需分别上架**。
- 双区同名的模型（如 `glm-5.3`、`minimax-m3`）可用前缀显式选边：`trae-cn/glm-5.3`、`trae-intl/Claude-Sonnet-4.6`；前缀只用于选边，不会发给上游。
- 上游通道优先 `POST /api/ide/v1/llm_raw_chat`；返回 404/405 或 `code 4001` 时自动退到兼容通道 `POST /api/agent/v3/llm_utils_chat`（`function=chat_v3`）。
- 上游恒为 SSE：流式请求逐事件转发为标准 OpenAI SSE；非流式请求在网关内聚合后一次性返回。

```bash
curl https://your-domain/v1/chat/completions \
  -H "Authorization: Bearer sk-your-key" \
  -H "Content-Type: application/json" \
  -d '{"model":"Gemini-3.1-Pro-Preview","messages":[{"role":"user","content":"hi"}],"stream":true}'
```

### 环境变量（均可选）

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `TRAE_CN_CORE_URL` | 国内版数据面 | `https://trae-api-cn.mchost.guru` |
| `TRAE_GLOBAL_CORE_URL` | 国际版数据面 | `https://core-normal.traeapi.us` |
| `TRAE_CN_ACCOUNT_URL` | 国内版账号面 | `https://api.trae.com.cn` |
| `TRAE_GLOBAL_ACCOUNT_URL` | 国际版账号面 | `https://grow-normal.trae.ai` |
| `TRAE_CLIENT_ID` / `TRAE_CN_CLIENT_ID` / `TRAE_GLOBAL_CLIENT_ID` | 授权 client_id | `ono9krqynydwx5` |

> 区域由渠道 Base URL 决定，不需要额外配置；上游改域时改环境变量即可，无需改代码。

### 本地验证

```bash
npm run build:typecheck                 # 类型检查
node tests/test-trae-region.mjs         # 双区单测：89 项（区域/端点/鉴权头/协议体/回调/错误码）
node tests/test-trae-handler.mjs        # 对话链路：27 项（mock 上游验证鉴权头 / SSE 转换 / 路由与授权入口）
npm run test                            # 全量回归（含上述两项）
npm run build:bundle                    # 云函数打包
```

---

## 📋 API 路由一览

| 路径 | 方法 | 说明 |
|---|---|---|
| `/health` | GET | 健康检查（包含引擎与存储标识） |
| `/v1/chat/completions` | POST | OpenAI 兼容对话（流式 SSE、故障转移、计费） |
| `/v1/videos` | POST | 创建视频任务（agnes 异步模式，立即返回任务对象 + `poll_url`） |
| `/v1/videos/{id}` | GET | 查询视频任务进度，完成后返回 `url` |
| `/v1/videos/{id}/wait` | GET | 服务端自动轮询到完成（≤110s），完成返回 200+url，超时 202+poll_url |
| `/v1/videos/{id}/share` | POST | 生成免 Key 分享链接（watch_url / status_url，24h） |
| `/v1/videos/{id}/status` | GET | 免 Key 状态查询（凭签名 token） |
| `/v1/videos/{id}/watch` | GET | 免 Key 观看页（自动轮询，完成后播放） |
| `/v1/videos/{id}/content` | GET | 302 跳转到视频文件 |
| `/v1/videos/generations` | POST | 旧版 one-api 视频端点（默认立即返回；传 `wait` 才同步等待，上限 100s） |
| `/v1/images/generations` | POST | OpenAI 兼容图片生成（agnes 同步透传，支持 url / b64_json） |
| `/v1/models` | GET | 对外模型列表（OpenAI 格式） |
| `/api/auth/register` | POST | 用户注册（仅空库且安装凭据正确时可初始化超级管理员） |
| `/api/auth/login` | POST | 用户登录（颁发 Session Cookie） |
| `/api/auth/logout` | POST | 用户登出 |
| `/api/auth/me` | GET | 当前登录用户与钱包余额 |
| `/api/auth/stepup` | POST | 管理接口二次验证 |
| `/api/keys` | GET / POST | Key 列表 / 创建 Key（明文仅返回一次） |
| `/api/keys/actions` | POST | Key 撤销 (`revoke`) 或轮换 (`roll`) |
| `/api/billing/balance` | GET | 钱包余额 |
| `/api/billing/ledger` | GET | 消费与充值流水（支持 `?format=csv` 导出） |
| `/api/admin/actions` | POST | 统一管理动作（用户、Key、渠道、模型、定价、充值、设置、审计校验） |
| `/api/admin/backup/export` | GET | 导出全站 JSON 备份（superadmin + 二次验证） |
| `/api/admin/backup/import` | POST | 导入并覆盖恢复全站数据（superadmin + 二次验证） |
| `/api/admin/backup/list` | GET | 站内快照列表 |
| `/api/admin/backup/snapshot` | POST | 生成站内快照（保存在 EdgeOne Blob） |
| `/api/admin/backup/restore` | POST | 恢复指定站内快照 |
| `/api/admin/backup/delete` | POST | 删除指定站内快照 |
| `/api/admin/backup/telegram` | GET / POST | 读取 / 保存 Telegram 机器人备份配置 |
| `/api/admin/backup/telegram/test` | POST | 发送 Telegram 测试消息 |
| `/api/admin/backup/telegram/push` | POST | 推送完整备份文件到 Telegram |
| `/api/admin/backup/telegram/clear` | POST | 清除 Telegram 机器人配置 |
| `/api/admin/stats` | GET | 24小时调用量与延迟统计 |
| `/api/admin/usage/trend`| GET | 用量图表数据走势 |
| `/api/site` | GET | 动态站点信息与 SEO 配置 |
| `/*` | GET | SPA 页面与静态资源分发 |

### EdgeOne API Key 请求签名
只对开启「强制签名」的 Key 生效。时间戳为 Unix 秒（±300 秒）。将时间戳、HTTP 大写方法、原始路径及查询串、UTF-8 原始请求体的 SHA-256 小写十六进制值用换行符连接，用 API Key 明文作密钥计算 HMAC-SHA256 小写十六进制。分别放入 `X-Timestamp` 和 `X-Signature`。同一签名不可重用；操练场请选择非签名 Key。

首次空库安装必须配置一次性的 `ADMIN_BOOTSTRAP_TOKEN`，在注册页填写；已有管理员的站点不需要。生产必须提供原有有效的 `ENCRYPTION_KEY`、`SESSION_SECRET`，Blob 使用平台身份或项目 ID 与密钥变量；不要把密钥写入代码。不能从旧健康接口返回的变量名推断已显式配置绑定。支付与站点 OAuth 使用可信的 `PUBLIC_BASE_URL`（此分支默认生产域），自建实例请设为自己的 HTTPS 源站地址。

EdgeOne 最终打包时须将 `@edgeone/pages-blob` 内嵌进云函数，不要将它列入 `edgeone.json` 的 `cloudFunctions.externalNodeModules`。应用的第一阶段构建保留 SDK import，交给平台构建器识别并绑定身份。升级已有站点时，`GET /relay-storage-ready` 验证可以读取原库；`GET /relay-storage-ready?scope=release` 还会验证显式的独立会话及加密密钥，并用现有密文样本核验 AES 兼容性。二者只返回成败且不写数据；找不到可验证样本时不放行，不要通过重置数据库或更换 AES 密钥绕过检查。
