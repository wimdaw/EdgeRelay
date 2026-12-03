# relay-proxy

EdgeOne 出站中转。给「出口 IP 被上游限流」的调用方（典型是 Cloudflare Workers）提供一条代发通道，同时兼容主流 LLM 协议的路径透传。

一个文件、零依赖、单请求上限 120 秒。

## 能做什么

| 协议 / 形态 | 是否支持 | 说明 |
|---|---|---|
| OpenAI 兼容 | 支持 | `/v1/chat/completions`、`/v1/models`、`/v1/responses` 等，路径原样透传 |
| Anthropic Messages | 支持 | `/v1/messages`，`anthropic-version` 等头原样透传 |
| Gemini | 支持 | `/v1beta/models/xxx:generateContent` |
| 通用信封 | 支持 | `POST /relay`，可指定任意白名单内的目标，支持 base64 体 |
| 流式 SSE | 支持 | 响应流直接透传，不缓冲 |
| SOCKS5 / Trojan / VLESS / HTTP CONNECT | **不支持** | 需要裸 TCP，EdgeOne 云函数只提供 HTTP 入口 |

## 部署

1. EdgeOne 控制台新建 Pages 项目，绑定本仓库的 `proxy` 分支
2. 配置环境变量（无法随代码推送，只能手工加）：
   - `PROXY_TOKEN`：必填，32 字节随机串
   - `PROXY_UPSTREAMS`：可选，默认 `agnes=https://apihub.agnes-ai.com`
   - `PROXY_ALLOW_HOSTS`：可选，默认等于上游的 host
   - `PROXY_DEFAULT`：可选，默认 `agnes`
3. 部署完成后访问 `/` 确认返回 `ok`

## 三种调用方式

### 1. 命名上游（推荐给 SDK）

`base_url` 直接指向 `/u/<name>`，SDK 会自己拼 `/chat/completions`：

```
base_url = https://<域名>/u/agnes/v1
header   = x-relay-token: <PROXY_TOKEN>
```

实际请求会落到 `https://apihub.agnes-ai.com/v1/chat/completions`。

### 2. 默认上游（最省事）

不写 `/u/agnes`，任意路径都转给 `PROXY_DEFAULT`：

```
base_url = https://<域名>
header   = x-relay-token: <PROXY_TOKEN>
```

`/v1/messages`、`/v1beta/models/...` 同样适用。

### 3. 信封（任意目标）

```bash
curl -X POST https://<域名>/relay \
  -H "content-type: application/json" \
  -H "x-relay-token: $PROXY_TOKEN" \
  -d '{
    "url": "https://apihub.agnes-ai.com/v1/chat/completions",
    "method": "POST",
    "headers": {"content-type":"application/json","authorization":"Bearer sk-..."},
    "body": "{\"model\":\"agnes-3.0-flash\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}",
    "bodyEncoding": "utf8",
    "timeoutMs": 110000
  }'
```

## 自检

```bash
# 详细状态：出口 IP、区域、上游表
curl -H "x-relay-token: $PROXY_TOKEN" https://<域名>/health

# 打一次真实上游（假 key，期望上游 401 而不是 429 / error code 1015）
curl -X POST https://<域名>/u/agnes/v1/chat/completions \
  -H "content-type: application/json" \
  -H "x-relay-token: $PROXY_TOKEN" \
  -H "authorization: Bearer sk-test" \
  -d '{"model":"agnes-3.0-flash","messages":[{"role":"user","content":"hi"}],"max_tokens":8}'
```

## 安全边界

- `x-relay-token` / `?_token=` 与 `PROXY_TOKEN` 做 timing-safe 比较
- 转发时剥掉 `x-relay-token`，不会泄漏给上游
- 信封模式只允许 `https` + 443，目标必须在 `PROXY_ALLOW_HOSTS`
- 拒绝 IP 字面量、`localhost`、内网段、URL 内嵌凭据
- 请求体 ≤ 8MB，响应流 ≤ 64MB，不跟随重定向
- 日志只记方法、主机、路径、状态、耗时，不记请求头和请求体

## 已知限制

- 单请求上限 120 秒，超长流式对话会被静默截断
- 平台请求体上限 6MB，中转自己卡在 8MB，以平台为准
- 默认区域（免费版不可切换），有需要再在控制台改
