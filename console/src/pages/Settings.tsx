import { useEffect, useState } from "react";
import { adminAction, adminActionStepUp, api, type PlatformSettings, type SiteInfo } from "../lib/api";
import { Button, Card, Field, Input, Select, useToast } from "../components/ui";
import Announcements from "./Announcements";

type SmtpCfg = { enabled: boolean; host: string; port: number; username: string; from: string; passwordSet: boolean };
type OAuthCfg = { github: { enabled: boolean; clientId: string; secretSet: boolean }; google: { enabled: boolean; clientId: string; secretSet: boolean } };
type EpayCfg = { enabled: boolean; gateway: string; pid: string; hasKey: boolean; channels: string[]; minAmount: number; maxAmount: number; productName: string };
type EgressCfg = { hasToken: boolean };

/** 易支付支持的支付方式（与后端 set_epay 的白名单一致） */
const EPAY_CHANNELS: { key: string; label: string }[] = [
  { key: "alipay", label: "支付宝" },
  { key: "wxpay", label: "微信支付" },
  { key: "qqpay", label: "QQ 钱包" },
  { key: "usdt", label: "USDT" },
];

export default function Settings() {
  const [s, setS] = useState<PlatformSettings | null>(null);
  const [site, setSite] = useState<SiteInfo | null>(null);
  const [smtp, setSmtp] = useState<SmtpCfg | null>(null);
  const [smtpPass, setSmtpPass] = useState("");
  const [oauth, setOauth] = useState<OAuthCfg | null>(null);
  const [oauthSecrets, setOauthSecrets] = useState({ gh: "", gg: "" });
  const [webhook, setWebhook] = useState("");
  const [epay, setEpay] = useState<EpayCfg | null>(null);
  const [epayKey, setEpayKey] = useState("");
  const [egress, setEgress] = useState<EgressCfg | null>(null);
  const [egressToken, setEgressToken] = useState("");
  const [tab, setTab] = useState<"billing" | "moderation" | "compliance" | "webhook" | "site" | "smtp" | "egress" | "oauth" | "epay" | "announcements">("billing");
  /** 聊天室机器人模型候选：全部启用模型（按渠道分组渲染） */
  const [botModels, setBotModels] = useState<Array<{ id: string; provider: string; slug: string; kind?: string }>>([]);
  useEffect(() => {
    api<{ models: Array<{ id: string; provider: string; slug: string; kind?: string }> }>("/api/playground/models")
      .then((d) => setBotModels(d.models || []))
      .catch(() => {});
  }, []);
  const toast = useToast();

  useEffect(() => {
    adminAction<{ settings: PlatformSettings }>("get_settings").then((d) => setS(d.settings)).catch((e) => toast(e.message, "err"));
    adminAction<{ smtp: SmtpCfg }>("get_smtp").then((d) => setSmtp(d.smtp)).catch(() => setSmtp(null));
    adminAction<{ oauth: OAuthCfg }>("get_oauth").then((d) => setOauth(d.oauth)).catch(() => setOauth(null));
    adminAction<{ epay: EpayCfg }>("get_epay").then((d) => setEpay(d.epay)).catch(() => setEpay(null));
    adminAction<{ egress: EgressCfg }>("get_egress").then((d) => setEgress(d.egress)).catch(() => setEgress(null));
    fetch("/api/site").then((r) => r.json()).then(setSite).catch(() => {});
  }, []);

  const save = async () => {
    if (!s) return;
    try {
      await adminAction("set_settings", s as Record<string, unknown>);
      toast("设置已保存（已写入审计日志）");
    } catch (e) { toast((e as Error).message, "err"); }
  };
  const set = (k: string, v: unknown) => setS({ ...s!, [k]: v });

  if (!s) return <div className="grid gap-4 md:grid-cols-2">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-44" />)}</div>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex w-full gap-1 overflow-x-auto rounded-lg bg-surface2 p-0.5 sm:w-fit" role="tablist">
        {([
          ["billing", "计费与限流"],
          ["moderation", "内容安全"],
          ["compliance", "注册与合规"],
          ["webhook", "Webhook 与安全"],
          ["site", "站点信息"],
          ["smtp", "发件配置"],
          ["egress", "出站中转"],
          ["oauth", "第三方登录"],
          ["epay", "支付配置"],
          ["announcements", "公告"],
        ] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors ${tab === k ? "bg-surface text-brand shadow-sm" : "text-muted hover:text-ink"}`}>{l}</button>
        ))}
      </div>

      {tab === "billing" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-4 text-sm font-semibold">计费与限流</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="默认 RPM（每 Key）" hint="填 0 为完全不限">
            <Input type="number" value={String(s.defaultRpm ?? 60)} onChange={(e) => set("defaultRpm", +e.target.value)} placeholder="0 为不限" />
          </Field>
          <Field label="默认 TPM（每 Key）" hint="填 0 为完全不限">
            <Input type="number" value={String(s.defaultTpm ?? 100000)} onChange={(e) => set("defaultTpm", +e.target.value)} placeholder="0 为不限" />
          </Field>
        </div>
        <p className="mt-3 text-xs text-muted">超出限制返回 HTTP 429 与 Retry-After。填 0 代表完全不限流；可在「定价」页面为每个大模型单独设置独立 RPM 限流。</p>
      </Card>
      )}

      {tab === "moderation" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-4 text-sm font-semibold">内容安全</h2>
        <label className="mb-3 flex items-center justify-between text-[13px]">
          启用内容安全审核
          <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.contentModerationEnabled} onChange={(e) => set("contentModerationEnabled", e.target.checked)} />
        </label>
        <label className="mb-3 flex items-center justify-between text-[13px]">
          记录脱敏内容片段（默认关闭，仅存摘要）
          <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.logContentEnabled} onChange={(e) => set("logContentEnabled", e.target.checked)} />
        </label>
        <Field label="外部审核 API（可选，POST {input} → {flagged}）"><Input value={String((s as Record<string, unknown>).MODERATION_API_URL ?? "")} onChange={(e) => set("MODERATION_API_URL", e.target.value)} placeholder="https://..." /></Field>
      </Card>
      )}

      {tab === "compliance" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-4 text-sm font-semibold">注册与合规文本</h2>
        <div className="flex flex-col gap-3">
          <label className="flex items-center justify-between text-[13px]">开放注册
            <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.signupsEnabled} onChange={(e) => set("signupsEnabled", e.target.checked)} />
          </label>
          <label className="flex items-center justify-between text-[13px]">注册强制邮箱验证码
            <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={s.requireEmailVerification !== false} onChange={(e) => set("requireEmailVerification", e.target.checked)} />
          </label>
          <label className="flex items-center justify-between text-[13px]">注册强制确认条款/隐私
            <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.requireTosAcceptance} onChange={(e) => set("requireTosAcceptance", e.target.checked)} />
          </label>
          <Field label="服务条款 URL"><Input value={String(s.termsOfServiceUrl ?? "")} onChange={(e) => set("termsOfServiceUrl", e.target.value)} /></Field>
          <Field label="隐私政策 URL"><Input value={String(s.privacyPolicyUrl ?? "")} onChange={(e) => set("privacyPolicyUrl", e.target.value)} /></Field>
          <Field label="审计日志保留天数（30–180，默认 30）" hint="最短 30 天，最长 180 天">
            <Input
              type="number"
              min={30}
              max={180}
              step={1}
              value={String(s.auditLogRetentionDays ?? 30)}
              onChange={(e) => set("auditLogRetentionDays", +e.target.value)}
              onBlur={(e) => set("auditLogRetentionDays", Math.min(180, Math.max(30, Math.round(+e.target.value) || 30)))}
            />
          </Field>
        </div>
      </Card>
      )}

      {["billing", "moderation", "compliance"].includes(tab) && (
        <div className="flex justify-end">
          <Button onClick={save}>保存合规与限流设置</Button>
        </div>
      )}

      {tab === "webhook" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-4 text-sm font-semibold">Webhook 与安全</h2>
        <Field label="上游事件 Webhook 地址"><Input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://api.obitw.cn/api/webhooks/upstream（X-Webhook-Secret 校验）" /></Field>
        <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
          <label className="flex items-center justify-between text-[13px]">
            关闭二次验证（管理操作仅需管理员角色，不再要求重新输入密码）
            <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.stepUpDisabled} onChange={(e) => set("stepUpDisabled", e.target.checked)} />
          </label>
          <label className="flex items-center justify-between text-[13px]">
            保持登录状态（会话 10 年有效，不再 7 天过期）
            <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={!!s.persistentSession} onChange={(e) => set("persistentSession", e.target.checked)} />
          </label>
          <p className="text-xs text-muted">⚠️ 关闭二次验证会降低管理接口安全性，建议仅在个人/内网环境使用。「保持登录状态」对之后的新登录生效，已有会话需重新登录一次。</p>
          <div><Button onClick={async () => {
            try {
              await adminAction("set_settings", { stepUpDisabled: !!s.stepUpDisabled, persistentSession: !!s.persistentSession });
              toast("安全选项已保存");
            } catch (err) { toast((err as Error).message, "err"); }
          }}>保存安全设置</Button></div>
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-muted">
          <li>API Key 支持强制签名：X-Timestamp + X-Signature（HMAC-SHA256），±300s 防重放窗口</li>
          <li>审计日志哈希链防篡改，建议每日运行「校验链完整性」</li>
        </ul>
      </Card>
      )}

      {/* 站点信息（SEO 与品牌） */}
      {tab === "site" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-semibold">站点信息</h2>
        <p className="mb-4 text-xs text-muted">用于各页面 SEO 与控制台品牌；此卡片独立保存。</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="站点名称"><Input value={String(s.siteName ?? "")} onChange={(e) => set("siteName", e.target.value)} /></Field>
          <Field label="站点主页（可选，用于 Logo 跳转）"><Input value={String(s.siteHomepage ?? "")} onChange={(e) => set("siteHomepage", e.target.value)} placeholder="https://..." /></Field>
          <Field label="首页徽章标签（Hero Badge）"><Input value={String(s.heroBadge ?? "跑在 Cloudflare 全球边缘节点")} onChange={(e) => set("heroBadge", e.target.value)} /></Field>
          <Field label="底部技术支持邮箱"><Input value={String(s.supportEmail ?? "hackerxiaow@gmail.com")} onChange={(e) => set("supportEmail", e.target.value)} /></Field>
          <Field label="聊天室机器人名字" hint="聊天室内 @ 该名字触发机器人回复"><Input value={String(s.chatBotName ?? "Relay 助手")} onChange={(e) => set("chatBotName", e.target.value)} placeholder="Relay 助手" /></Field>
          <Field label="聊天室机器人模型" hint="聊天室内 @ 机器人触发回复时使用的模型；✓ 为推荐">
            <Select value={String(s.chatBotModel ?? "agnes-3.0-flash")} onChange={(e) => set("chatBotModel", e.target.value)} className="w-full">
              {(() => {
                const cur = String(s.chatBotModel ?? "agnes-3.0-flash");
                const groups = new Map<string, Array<{ id: string; slug: string }>>();
                for (const m of botModels) {
                  const arr = groups.get(m.provider) || [];
                  arr.push(m);
                  groups.set(m.provider, arr);
                }
                const entries = [...groups.entries()].sort((a, b) => {
                  const rec = (list: Array<{ id: string; slug: string }>) => list.some((m) => `${m.slug}/${m.id}` === cur || m.id === cur) ? 0 : 1;
                  return rec(a[1]) - rec(b[1]) || a[0].localeCompare(b[0]);
                });
                return entries.map(([prov, list]) => (
                  <optgroup key={prov} label={`${prov}（${list.length}）`}>
                    {list.map((m) => (
                      <option key={`${m.slug}/${m.id}`} value={`${m.slug}/${m.id}`}>
                        `${m.slug}/${m.id}`
                      </option>
                    ))}
                  </optgroup>
                ));
              })()}
              {!botModels.some((m) => `${m.slug}/${m.id}` === String(s.chatBotModel ?? "")) && String(s.chatBotModel ?? "") !== "" && (
                <option value={String(s.chatBotModel)}>{String(s.chatBotModel)}（当前值）</option>
              )}
            </Select>
          </Field>
          <div className="md:col-span-2"><Field label="聊天室机器人系统提示词" hint="留空使用内置默认；修改后聊天室内 @ 机器人生效">
            <textarea className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink focus:border-brand focus:outline-none" rows={4}
              value={String(s.chatBotSystemPrompt ?? "")} onChange={(e) => set("chatBotSystemPrompt", e.target.value)}
              placeholder="留空使用内置默认（平台使用助手人设，含 [ESCALATE] 人工升级机制）" />
          </Field></div>
          <Field label="备案号（ICP）"><Input value={String(s.icpNumber ?? "")} onChange={(e) => set("icpNumber", e.target.value)} placeholder="如：京ICP备2024000000号-1；留空则不显示" /></Field>
          <Field label="版权文案"><Input value={String(s.copyrightText ?? "")} onChange={(e) => set("copyrightText", e.target.value)} placeholder="留空自动使用 © 年份 站点名" /></Field>
          <Field label="GitHub 链接"><Input value={String(s.githubUrl ?? "")} onChange={(e) => set("githubUrl", e.target.value)} placeholder="https://github.com/...；留空则隐藏图标" /></Field>
          <div className="md:col-span-2"><Field label="首页主标语（Hero 标题）">
            <Input value={String(s.heroTitle ?? "部署在 Cloudflare 边缘的合规 AI API 网关")} onChange={(e) => set("heroTitle", e.target.value)} />
          </Field></div>
          <div className="md:col-span-2"><Field label="首页副标语介绍">
            <textarea className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink focus:border-brand focus:outline-none" rows={2}
              value={String(s.heroSubtitle ?? "用统一 OpenAI 兼容接口，接入、路由和治理多家大模型服务。合法授权上游、透明计费、哈希链审计——面向开发者与企业的正规聚合分发平台。")} onChange={(e) => set("heroSubtitle", e.target.value)} />
          </Field></div>
          <div className="md:col-span-2"><Field label="站点描述（meta description / og:description）">
            <textarea className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink focus:border-brand focus:outline-none" rows={2}
              value={String(s.siteDescription ?? "")} onChange={(e) => set("siteDescription", e.target.value)} />
          </Field></div>
          <div className="flex items-center gap-4">
            {site?.siteLogoUrl && <img src={site.siteLogoUrl} alt="当前 Logo" className="h-12 w-12 rounded-lg border border-line object-contain" />}
            <label className="cursor-pointer rounded-lg border border-line bg-surface px-3 py-2 text-[13px] hover:bg-surface2">
              上传新 Logo（自动压缩）
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={async (e) => {
                const file = e.target.files?.[0]; if (!file) return;
                try {
                  // 压缩到 256×256 以内，兼容任意尺寸照片
                  const url = URL.createObjectURL(file);
                  const img = new Image();
                  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("无法读取该图片")); img.src = url; });
                  URL.revokeObjectURL(url);
                  const scale = Math.min(1, 256 / Math.max(img.width, img.height));
                  const canvas = document.createElement("canvas");
                  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
                  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
                  await adminAction("upsert_site_logo", { dataBase64: canvas.toDataURL("image/png") });
                  toast("Logo 已更新（R2 存储）"); location.reload();
                } catch (err) { toast((err as Error).message, "err"); }
              }} />
            </label>
            <span className="text-xs text-muted">当前：{String(s.siteLogoUrl ?? "/logo.png")}</span>
          </div>
        </div>
        <div className="mt-4"><Button onClick={save}>保存站点信息</Button></div>
      </Card>
      )}

      {/* 登录方式：SMTP */}
      {tab === "smtp" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-semibold">SMTP 邮件（密码重置验证码）</h2>
        <p className="mb-4 text-xs text-muted">此卡片独立保存，与「合规与限流」互不影响。</p>
        {smtp === null ? <div className="skeleton h-32" /> : (
          <div className="flex flex-col gap-3">
            <label className="flex items-center justify-between text-[13px]">启用 SMTP
              <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={smtp.enabled} onChange={(e) => setSmtp({ ...smtp, enabled: e.target.checked })} />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="SMTP 主机"><Input value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} placeholder="smtp.example.com" /></Field>
              <Field label="端口（465=TLS / 587=STARTTLS）"><Input type="number" value={String(smtp.port)} onChange={(e) => setSmtp({ ...smtp, port: +e.target.value || 465 })} placeholder="推荐 587" /></Field>
              <Field label="用户名（完整邮箱地址）"><Input value={smtp.username} onChange={(e) => setSmtp({ ...smtp, username: e.target.value })} placeholder="mail@collegehub.cn" /></Field>
              <Field label={`密码${smtp.passwordSet ? "（已设置，留空保持不变）" : ""}`}><Input type="password" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} /></Field>
            </div>
            <Field label="发件人地址（From）"><Input value={smtp.from} onChange={(e) => setSmtp({ ...smtp, from: e.target.value })} placeholder="noreply@example.com" /></Field>
            <div><Button onClick={async () => {
              try {
                await adminAction("set_smtp", { enabled: smtp.enabled, host: smtp.host, port: smtp.port, username: smtp.username, from: smtp.from, ...(smtpPass ? { password: smtpPass } : {}) });
                toast("SMTP 配置已保存（密码加密存储）"); setSmtpPass("");
              } catch (err) { toast((err as Error).message, "err"); }
            }}>保存 SMTP 配置</Button></div>
          </div>
        )}
      </Card>
      )}

      {/* 出站中转 */}
      {tab === "egress" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-semibold">出站中转令牌</h2>
        <p className="mb-4 text-xs text-muted">
          部分上游会按来源 IP 限流（典型是 Cloudflare 出口访问 agnes 返回 429 / error code 1015）。
          在渠道里填上「出站中转」地址后，该渠道的请求会交给中转代发。这里保存中转的鉴权令牌，
          与中转侧的 PROXY_TOKEN 一致；加密存储，保存后立即生效。
        </p>
        <div className="grid grid-cols-1 gap-3 sm:max-w-md">
          <Field label={`中转令牌${egress?.hasToken ? "（已配置，留空保持不变）" : "（未配置）"}`}>
            <Input
              type="password"
              value={egressToken}
              onChange={(e) => setEgressToken(e.target.value)}
              placeholder={egress?.hasToken ? "留空保持不变，输入新值可覆盖" : "粘贴中转令牌"}
            />
          </Field>
        </div>
        <div className="mt-4 flex gap-2">
          <Button onClick={async () => {
            if (!egressToken.trim()) return toast("请先填写令牌", "err");
            try {
              await adminAction("set_egress", { token: egressToken.trim() });
              toast("中转令牌已保存（加密存储）");
              setEgressToken("");
              setEgress({ hasToken: true });
            } catch (err) { toast((err as Error).message, "err"); }
          }}>保存令牌</Button>
          <Button variant="ghost" onClick={async () => {
            try {
              await adminAction("set_egress", { token: "" });
              toast("中转令牌已清除");
              setEgressToken("");
              setEgress({ hasToken: false });
            } catch (err) { toast((err as Error).message, "err"); }
          }}>清除令牌</Button>
        </div>
      </Card>
      )}

      {/* 登录方式：OAuth */}
      {tab === "oauth" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-semibold">OAuth 登录（GitHub / Google）</h2>
        <p className="mb-4 text-xs text-muted">此卡片独立保存；密钥加密存储。保存后不会被其他卡片的保存操作覆盖。</p>
        {oauth === null ? <div className="skeleton h-32" /> : (
          <div className="flex flex-col gap-4">
            {(["github", "google"] as const).map((p) => (
              <div key={p} className="rounded-lg border border-line p-3">
                <label className="mb-2 flex items-center justify-between text-[13px] font-medium">
                  启用 {p === "github" ? "GitHub" : "Google"} 登录
                  <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={oauth[p].enabled} onChange={(e) => setOauth({ ...oauth, [p]: { ...oauth[p], enabled: e.target.checked } })} />
                </label>
                <div className="grid gap-2.5">
                  <Field label="Client ID"><Input value={oauth[p].clientId} onChange={(e) => setOauth({ ...oauth, [p]: { ...oauth[p], clientId: e.target.value } })} /></Field>
                  <Field label={`Client Secret${oauth[p].secretSet ? "（已设置，留空保持不变）" : ""}`}>
                    <Input type="password" value={p === "github" ? oauthSecrets.gh : oauthSecrets.gg}
                      onChange={(e) => setOauthSecrets({ ...oauthSecrets, [p === "github" ? "gh" : "gg"]: e.target.value })} />
                  </Field>
                </div>
              </div>
            ))}
            <p className="text-xs text-muted">回调地址（在 GitHub/Google OAuth 应用中配置）：<code>{location.origin}/api/auth/oauth?provider=github|google&callback=1</code> · 密钥加密存储，仅登录流程内存解密。</p>
            <div><Button onClick={async () => {
              try {
                await adminAction("set_oauth", {
                  githubEnabled: oauth.github.enabled, googleEnabled: oauth.google.enabled,
                  githubClientId: oauth.github.clientId, googleClientId: oauth.google.clientId,
                  ...(oauthSecrets.gh ? { githubClientSecret: oauthSecrets.gh } : {}),
                  ...(oauthSecrets.gg ? { googleClientSecret: oauthSecrets.gg } : {}),
                });
                toast("OAuth 配置已保存"); setOauthSecrets({ gh: "", gg: "" });
              } catch (err) { toast((err as Error).message, "err"); }
            }}>保存 OAuth 配置</Button></div>
          </div>
        )}
      </Card>
      )}

      {/* 在线支付：易支付协议 */}
      {tab === "epay" && (
      <Card className="p-4 sm:p-5">
        <h2 className="mb-1 text-sm font-semibold">在线支付（易支付协议）</h2>
        <p className="mb-4 text-xs text-muted">
          兼容彩虹易支付 <code>mapi.php</code> / <code>submit.php</code> 协议，密钥加密存储。启用后用户可在余额页自助充值，到账由平台异步回调驱动。
        </p>
        {epay === null ? <div className="skeleton h-32" /> : (
          <div className="flex flex-col gap-4">
            <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-[13px] font-medium">
              启用在线支付
              <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={epay.enabled} onChange={(e) => setEpay({ ...epay, enabled: e.target.checked })} />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="网关地址" hint="易支付站点根地址，不要带 /submit.php">
                <Input value={epay.gateway} onChange={(e) => setEpay({ ...epay, gateway: e.target.value })} placeholder="https://epay-pages.pages.dev" />
              </Field>
              <Field label="商户 PID" hint="商户中心显示的商户编号">
                <Input value={epay.pid} onChange={(e) => setEpay({ ...epay, pid: e.target.value })} placeholder="如 1001" />
              </Field>
              <Field label={`商户密钥 KEY${epay.hasKey ? "（已设置，留空保持不变）" : ""}`} hint="32 位通信私钥，仅加密存储、不回显">
                <Input type="password" value={epayKey} onChange={(e) => setEpayKey(e.target.value)} placeholder={epay.hasKey ? "••••••••" : "粘贴商户密钥"} />
              </Field>
              <Field label="商品名称" hint="下单时展示给付款人">
                <Input value={epay.productName} onChange={(e) => setEpay({ ...epay, productName: e.target.value })} placeholder="API 额度充值" />
              </Field>
              <Field label="单笔最低金额（元）">
                <Input type="number" value={String(epay.minAmount)} onChange={(e) => setEpay({ ...epay, minAmount: +e.target.value || 0 })} />
              </Field>
              <Field label="单笔最高金额（元）">
                <Input type="number" value={String(epay.maxAmount)} onChange={(e) => setEpay({ ...epay, maxAmount: +e.target.value || 0 })} />
              </Field>
            </div>

            <Field label="启用的支付方式" hint="用户充值时可选的渠道">
              <div className="flex flex-wrap gap-2 pt-1">
                {EPAY_CHANNELS.map((ch) => {
                  const on = epay.channels.includes(ch.key);
                  return (
                    <button
                      key={ch.key}
                      type="button"
                      onClick={() => setEpay({ ...epay, channels: on ? epay.channels.filter((x) => x !== ch.key) : [...epay.channels, ch.key] })}
                      className={`cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${on ? "border-brand/40 bg-brand/10 text-brand" : "border-line text-muted hover:text-ink"}`}
                    >{ch.label}</button>
                  );
                })}
              </div>
            </Field>

            <p className="text-xs text-muted">
              异步回调地址（在易支付商户后台确认该地址可公网访问）：
              <code className="ml-1">{location.origin}/api/pay/epay/notify</code>
            </p>

            <div>
              <Button onClick={async () => {
                try {
                  await adminActionStepUp("set_epay", {
                    enabled: epay.enabled,
                    gateway: epay.gateway,
                    pid: epay.pid,
                    channels: epay.channels,
                    minAmount: epay.minAmount,
                    maxAmount: epay.maxAmount,
                    productName: epay.productName,
                    ...(epayKey ? { key: epayKey } : {}),
                  });
                  toast("支付配置已保存（密钥已加密存储）");
                  setEpayKey("");
                  adminAction<{ epay: EpayCfg }>("get_epay").then((d) => setEpay(d.epay)).catch(() => {});
                } catch (err) { toast((err as Error).message, "err"); }
              }}>保存支付配置</Button>
            </div>
          </div>
        )}
      </Card>
      )}

      {tab === "announcements" && <Announcements />}

    </div>
  );
}
