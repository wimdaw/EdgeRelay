import { useEffect, useRef, useState } from "react";
import ProviderSubmissions from "./ProviderSubmissions";
import {
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Key,
  Pencil,
  Power,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  LogIn,
  Copy,
  ExternalLink,
  Users,
  Globe,
} from "lucide-react";
import { adminAction, adminActionStepUp, type Provider } from "../lib/api";
import { Button, Card, Dialog, EmptyState, Field, Input, Select, StatusTag, useConfirm, useToast } from "../components/ui";
import { cn } from "../lib/utils";

const PRESETS: Record<string, { name: string; slug: string; kind: string; url: string }> = {
  deepseek: { name: "DeepSeek", slug: "deepseek", kind: "openai_compat", url: "https://api.deepseek.com" },
  openai: { name: "OpenAI", slug: "openai", kind: "openai_compat", url: "https://api.openai.com" },
  anthropic: { name: "Anthropic", slug: "anthropic", kind: "anthropic", url: "https://api.anthropic.com" },
  google: { name: "Google Gemini", slug: "google", kind: "openai_compat", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  kilo: { name: "Kilo (免Key)", slug: "kilo", kind: "openai_compat", url: "https://api.kilo.ai/api/gateway" },
  opencode: { name: "OpenCode Console", slug: "opencode", kind: "opencode", url: "https://opencode.ai/inference/openai/v1" },
  duckai: { name: "Duck.ai (免Key)", slug: "duckai", kind: "openai_compat", url: "https://duck.ai" },
  bigmodel: { name: "智谱 GLM (BigModel)", slug: "bigmodel", kind: "openai_compat", url: "https://open.bigmodel.cn/api/paas/v4" },
  // 灵宝 UI 桥接：本地 Windows 服务（ADB + OCR 驱动模拟器），默认只监听 127.0.0.1。
  // EdgeOne 云端访问不到本机回环地址，云端使用时需把 baseUrl 换成隧道/公网地址。
  lingbao: { name: "灵宝 UI 桥接", slug: "lingbao", kind: "openai_compat", url: "http://127.0.0.1:20141" },
};

const isKeylessSlug = (slug?: string) => slug === "duckai" || slug === "kilo";
const isOpenCode = (p?: { slug?: string; kind?: string | null } | null) => p?.slug?.trim().toLowerCase() === "opencode" || p?.kind === "opencode";
const isOAuthKind = (kind?: string | null) => !!kind && kind.startsWith("oauth:");
const isWebKind = (kind?: string | null) => !!kind && kind.startsWith("web:");
const isOAuthProvider = (p?: Provider | null) => isOAuthKind(p?.kind);
const isWebProvider = (p?: Provider | null) => isWebKind(p?.kind);

/** OAuth 渠道目录（与后端 src/oauth/index.ts 保持一致） */
type OAuthMeta = {
  type: string;
  name: string;
  slug: string;
  baseUrl: string;
  mode: "redirect" | "device" | "redirect-poll";
  desc: string;
  models: string[];
  /** 双域渠道：同一入口下分国内/国际两套账号体系，授权前先选区域 */
  regionSelect?: boolean;
  regions?: { label: string; baseUrl: string; desc: string }[];
};

const OAUTH_CATALOG: OAuthMeta[] = [
  {
    type: "claude",
    name: "Claude (Anthropic)",
    slug: "claude-oauth",
    baseUrl: "https://api.anthropic.com",
    mode: "redirect" as const,
    desc: "Claude Code OAuth 授权，自动翻译为 Anthropic Messages 协议。",
    models: ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-4-5"],
  },
  {
    type: "codex",
    name: "Codex",
    slug: "codex-oauth",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    mode: "redirect" as const,
    desc: "Codex 账号授权（Codex CLI），自动翻译为 Responses 协议。",
    models: ["gpt-5.5", "gpt-5.4", "gpt-5.3-codex"],
  },
  {
    type: "antigravity",
    name: "Antigravity (Google)",
    slug: "antigravity-oauth",
    baseUrl: "https://daily-cloudcode-pa.googleapis.com",
    mode: "redirect" as const,
    desc: "Google 账号授权（Antigravity 客户端），自动翻译为 Gemini 协议。",
    models: ["gemini-3.7-flash", "gemini-3.1-pro"],
  },
  {
    type: "kimi",
    name: "Kimi (Moonshot)",
    slug: "kimi-oauth",
    baseUrl: "https://api.kimi.ai/coding",
    mode: "device" as const,
    desc: "Kimi 设备码授权，OpenAI 兼容协议直通（国际站/中国站自动识别）。",
    models: ["kimi-for-coding", "kimi-for-coding-highspeed"],
  },
  {
    type: "qwen",
    name: "Qwen (通义千问)",
    slug: "qwen-oauth",
    baseUrl: "https://portal.qwen.ai/v1",
    mode: "device" as const,
    desc: "Qwen 设备码授权，OpenAI 兼容协议直通。",
    models: ["coder-model", "qwen3-coder-plus"],
  },
  {
    type: "grok",
    name: "Grok (xAI)",
    slug: "grok-oauth",
    baseUrl: "https://cli-chat-proxy.grok.com/v1",
    mode: "device" as const,
    desc: "xAI 设备码授权，自动翻译为 Responses 协议。",
    models: ["grok-4.6", "grok-4.5"],
  },
  {
    type: "codebuddy",
    name: "CodeBuddy / WorkBuddy (腾讯)",
    slug: "codebuddy-oauth",
    baseUrl: "https://copilot.tencent.com",
    mode: "redirect-poll",
    regionSelect: true,
    regions: [
      { label: "国内版", baseUrl: "https://copilot.tencent.com", desc: "copilot.tencent.com / codebuddy.cn，腾讯云账号体系" },
      { label: "国际版", baseUrl: "https://www.workbuddy.ai", desc: "workbuddy.ai，与国内版账号完全独立" },
    ],
    desc: "腾讯 CodeBuddy / WorkBuddy 账号授权，国内版与国际版共用同一入口，授权时选择区域。",
    models: ["deepseek-v4.1-flash"],
  },
  {
    type: "zcode",
    name: "ZCode (智谱)",
    slug: "zcode-oauth",
    baseUrl: "https://zcode.z.ai",
    mode: "redirect-poll" as const,
    regionSelect: true,
    regions: [
      { label: "国际版（chat.z.ai）", baseUrl: "https://chat.z.ai", desc: "chat.z.ai OAuth（邮箱登录），走 z.ai 的体验/编程套餐额度" },
      { label: "国内版（zchat.z.ai）", baseUrl: "https://zchat.z.ai", desc: "zchat.z.ai OAuth（手机号登录）；旧的 bigmodel 微信扫码入口已下线" },
    ],
    desc: "智谱 ZCode 客户端额度通道（GLM-5.3 / GLM-5.3-Flash），Anthropic 协议反代；登录已迁到 Z.ai OAuth：国际 chat.z.ai、国内 zchat.z.ai，bigmodel 微信扫码已不可用。",
    models: ["GLM-5.3", "GLM-5.3-Flash"],
  },
  {
    type: "qoder",
    name: "Qoder",
    slug: "qoder-oauth",
    baseUrl: "https://qoder.com",
    mode: "redirect-poll" as const,
    regionSelect: true,
    regions: [
      { label: "国际版（qoder.com）", baseUrl: "https://qoder.com", desc: "api3.qoder.sh 推理集群，账号与国内版独立" },
      { label: "国内版（qoder.com.cn）", baseUrl: "https://qoder.com.cn", desc: "gateway.qoder.com.cn，QoderWork 账号体系" },
    ],
    desc: "Qoder 账号设备授权（COSY 签名反代），OpenAI 兼容协议直通，支持每日签到领 Credits。",
    models: ["auto", "qmodel_38max", "qfmodel", "qmodel_latest", "gmodel", "dmodel"],
  },
  {
    type: "trae",
    name: "Trae (字节跳动)",
    slug: "trae-oauth",
    baseUrl: "https://core-normal.traeapi.us",
    mode: "redirect" as const,
    regionSelect: true,
    regions: [
      { label: "国际版（trae.ai）", baseUrl: "https://core-normal.traeapi.us", desc: "core-normal.traeapi.us / coresg-normal.trae.ai，Bearer 鉴权" },
      { label: "国内版（trae.cn）", baseUrl: "https://trae-api-cn.mchost.guru", desc: "trae-api-cn.mchost.guru，Cloud-IDE-JWT 鉴权，与国内账号绑定" },
    ],
    desc: "Trae IDE 账号授权（国内版 / 国际版账号体系独立）。授权后浏览器会跳到 127.0.0.1 回调地址，把地址栏整段 URL 粘贴回来即可。",
    models: ["Gemini-3.1-Pro-Preview", "Claude-Sonnet-4.6", "GPT-5.5", "glm-5.3", "kimi-k3", "deepseek-V3"],
  },
  {
    type: "doubao",
    name: "豆包工作版 (字节跳动)",
    slug: "doubao-oauth",
    baseUrl: "https://www.doubao.com",
    mode: "redirect" as const,
    desc: "豆包客户端「工作模式」Cookie 反代（协议移植自开源 doubao2api），OpenAI 兼容输出；凭据为整段豆包 Cookie（需含 sessionid），支持每日签到领积分。",
    models: ["auto", "doubao-2.1-lite", "doubao-2.1-pro", "deepseek-v4-flash", "deepseek-v4-pro", "kimi-k3", "kimi-k3.1-pro", "kimi-k3.1-pro-fast", "glm-5.3", "glm-5.3-flash"],
  },
  {
    type: "awsquick",
    name: "Amazon Quick (AWS)",
    slug: "awsquick-oauth",
    baseUrl: "https://quick.aws.com",
    mode: "redirect" as const,
    desc: "Amazon Quick 个人/企业账号 PKCE 授权（协议移植自开源 awsquick2api），AIDP WebSocket 反代，OpenAI 兼容输出；支持 smart / balanced / fast / auto 档位与 -low/-medium/-high 思考强度后缀。",
    models: ["amazon-smart", "amazon-balanced", "amazon-fast", "amazon-auto", "amazon-advanced"],
  },
  {
    type: "cline",
    name: "Cline",
    slug: "cline-oauth",
    baseUrl: "https://api.cline.bot",
    mode: "device",
    desc: "Cline 账号 WorkOS 设备码授权，自动适配免费通道与「账号×模型」冷却。",
    models: ["cline-free/mimo-v2.6-flash", "cline-free/nemotron-3.5-super-vl", "nvidia/nemotron-3.5-lightning:free"],
  },
];

type OAuthDialogState = {
  meta: OAuthMeta;
  provider: Provider | null;
  mode: "redirect" | "device" | "redirect-poll";
  baseUrl: string;
  url: string;
  state: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  interval?: number;
  step: "region" | "loading" | "ready" | "polling" | "error";
  message?: string;
  codeInput: string;
  /** Amazon Quick 两步授权：1 = 已拿到第二步 authorize URL，等待第二次回调 */
  phase?: number;
  /** Trae 专用：客户端真实设备号（选填，签到域 UG 接口只认它） */
  deviceIdInput?: string;
  busy?: boolean;
};

/** Web 反代渠道目录（与后端 src/web/index.ts 保持一致） */
type WebMeta = {
  type: string;
  name: string;
  slug: string;
  baseUrl: string;
  desc: string;
  credHint: string;
  models: string[];
  /** 支持零凭据运行（匿名），凭据可留空 */
  anonymous?: boolean;
};

const WEB_CATALOG: WebMeta[] = [
  {
    type: "deepseek",
    name: "DeepSeek 网页版",
    slug: "deepseek-web",
    baseUrl: "https://chat.deepseek.com/api/v0",
    desc: "网页 userToken 反代，自动解 PoW；token 约 24h 有效。",
    credHint: "userToken（chat.deepseek.com 登录后 localStorage 里的 JWT）或官方 API Key（sk- 开头）",
    models: ["deepseek-v4-flash", "deepseek-v4-pro", "deepseek-v4-flash-search"],
  },
  {
    type: "kimiweb",
    name: "Kimi 网页版",
    slug: "kimi-web",
    baseUrl: "https://www.kimi.ai",
    desc: "Kimi 网页 Connect-RPC 协议反代，refresh_token 自动续期。",
    credHint: "access_token(JWT) 或 refresh_token（www.kimi.ai 登录后 Local Storage）",
    models: ["k3", "k3-agent-ultra", "k2d6", "k2d6-search"],
  },
  {
    type: "geminiweb",
    name: "Gemini 网页版",
    slug: "gemini-web",
    baseUrl: "https://gemini.google.com",
    desc: "Gemini 网页 Cookie 反代（SAPISIDHASH 鉴权）；不留凭据可直接匿名使用，额度与模型受限。",
    credHint: "Cookie 字符串（含 __Secure-1PSID / __Secure-3PSID / SAPISID）；留空即匿名模式",
    models: ["gemini-3.7-flash", "gemini-3.1-pro", "gemini-3.5-flash-thinking"],
    anonymous: true,
  },
  {
    type: "minimaxweb",
    name: "MiniMax Agent 网页版",
    slug: "minimax-web",
    baseUrl: "https://agent.minimaxi.com",
    desc: "MiniMax Agent 网页 SSE 反代，需要网页会话签名参数。",
    credHint: "token|agentId|uuid|deviceId|userId（token 为 JWT，其余可从 HAR 取，至少填 token）",
    models: ["MiniMax-M3", "MiniMax-M3-thinking", "MiniMax-M2.1"],
  },
  {
    type: "lingxi",
    name: "灵犀网页版（中国移动）",
    slug: "lingxi-web",
    baseUrl: "https://ai.yun.139.com",
    desc: "中国移动灵犀网页反代，Basic 授权 + userId。",
    credHint: "authorization|userId|sourceChannel（authorization 形如 Basic xxx）",
    models: ["lingxi-default", "qwen-3.7-plus", "deepseek-4.0-pro"],
  },
  {
    type: "chatgptweb",
    name: "ChatGPT 网页版",
    slug: "chatgpt-web",
    baseUrl: "https://chatgpt.com",
    desc: "ChatGPT 网页/App 协议反代（sentinel + PoW），适合 Free 账号。",
    credHint: "refresh_token（rt_xxx / rt.1.xxx；也支持发货整行自动提取）",
    models: ["gpt-5-5", "gpt-5-4", "gpt-5-3"],
  },
];

type WebDialogState = {
  meta: WebMeta;
  provider: Provider | null;
  name: string;
  slug: string;
  baseUrl: string;
  credential: string;
  saving?: boolean;
};

/** 管理操作遇到二次验证时：等待全局验证弹窗完成并自动重试一次（实现见 lib/api） */


export default function Providers() {
  const [rows, setRows] = useState<Provider[] | null>(null);
  const [tab, setTab] = useState<"direct" | "oauth" | "web" | "subs">("direct");
  const [dlg, setDlg] = useState(false);
  const [form, setForm] = useState({ id: "", name: "DeepSeek", slug: "deepseek", kind: "openai_compat", url: "https://api.deepseek.com", key: "", egress: "" });
  const [saving, setSaving] = useState(false);
  const [keyDlg, setKeyDlg] = useState<Provider | null>(null);
  const [keyVal, setKeyVal] = useState("");
  const [newKeyLabel, setNewKeyLabel] = useState("prod");
  // 保存凭据进行中：state 用于渲染，ref 用于拦截同一事件循环内的连点
  const [savingKey, setSavingKey] = useState(false);
  const savingKeyRef = useRef(false);
  const savingRef = useRef(false);
  const webSavingRef = useRef(false);
  const oauthBusyRef = useRef(false);
  // 模型导入流程
  const [importStep, setImportStep] = useState<{ providerId: string; providerName: string; models: string[]; picked: Set<string>; loading: boolean; error?: string; note?: string; manualSelection?: boolean } | null>(null);
  const [customModelInput, setCustomModelInput] = useState("");
  // 按上游同步（以上游列表为准：新增/移除 + 名称与优先级规范化）
  const [syncing, setSyncing] = useState(false);
  // OAuth 授权流程
  const [oauthDlg, setOauthDlg] = useState<OAuthDialogState | null>(null);
  const oauthTimer = useRef<number | null>(null);
  // Web 反代接入流程
  const [webDlg, setWebDlg] = useState<WebDialogState | null>(null);
  const { confirm, confirmEl } = useConfirm();
  const toast = useToast();

  const load = () => adminAction<{ providers: Provider[] }>("list_providers").then((d) => setRows(d.providers)).catch((e) => toast(e.message, "err"));
  useEffect(() => { load(); }, []);
  useEffect(() => () => stopOAuthPoll(), []);

  const openNew = () => {
    setForm({ id: "", name: "DeepSeek", slug: "deepseek", kind: "openai_compat", url: "https://api.deepseek.com", key: "", egress: "" });
    setDlg(true);
  };
  const openEdit = (p: Provider) => {
    setForm({
      id: p.id,
      name: p.name,
      slug: p.slug,
      kind: p.kind || (p.slug === "anthropic" ? "anthropic" : "openai_compat"),
      url: p.base_url,
      key: "",
      egress: p.egress_url || "",
    });
    setDlg(true);
  };

  const applyPreset = (key: string) => {
    const pre = PRESETS[key];
    if (pre) {
      setForm((f) => ({ ...f, name: pre.name, slug: pre.slug, kind: pre.kind, url: pre.url }));
    }
  };

  /** 保存供应商；成功后自动拉取上游模型列表进入导入步骤 */
  const save = async () => {
    if (savingRef.current) return;
    if (!form.name.trim()) return toast("请填写供应商名称", "err");
    if (!form.slug.trim()) return toast("请填写渠道标识符 (Slug)", "err");
    const isKeyless = isKeylessSlug(form.slug);
    if (!form.id && !form.key.trim() && !isKeyless) return toast("添加供应商必须录入上游密钥", "err");
    savingRef.current = true;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        slug: form.slug.trim().toLowerCase(),
        kind: form.kind,
        baseUrl: form.url.trim(),
        egressUrl: isOpenCode(form) ? null : form.egress.trim() || null,
      };
      if (form.id) payload.id = form.id;
      if (form.key.trim()) payload.key = form.key.trim();
      await adminAction("upsert_provider", payload);
      const providerId = form.id || (await adminAction<{ providers: Provider[] }>("list_providers")).providers.find((x) => x.name === form.name)?.id || "";
      toast("供应商已保存");
      setDlg(false); load();
      if (providerId) {
        setImportStep({ providerId, providerName: form.name, models: [], picked: new Set(), loading: true });
        await pullModels(providerId, form.name, form.url, form.key.trim(), isOpenCode(form));
      }
    } catch (e) { toast((e as Error).message, "err"); } finally { savingRef.current = false; setSaving(false); }
  };

  /** 各供应商最近一次录入的明文密钥（仅存内存，用于重试时浏览器直拉；不落 localStorage） */
  const keyMemo = useRef<Record<string, string>>({});

  /** 浏览器直拉上游 /v1/models（CORS 已开放）；失败回退后端代理 */
  const pullModels = async (providerId: string, providerName: string, baseUrl: string, key: string, openCode = false) => {
    if (key && !openCode) keyMemo.current[providerId] = key;
    const effectiveKey = key || keyMemo.current[providerId] || "";
    let models: string[] | null = null;
    let note = "";
    let manualSelection = openCode;
    if (!openCode && effectiveKey && baseUrl) {
      try {
        const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/models`, {
          headers: { authorization: `Bearer ${effectiveKey}` },
          signal: AbortSignal.timeout(20000),
        });
        if (resp.ok) {
          const d = await resp.json() as { data?: { id?: string }[] };
          models = (d.data ?? []).map((m) => m.id).filter((x): x is string => !!x).sort();
        }
        // 401/403（密钥无效）与其他非 200：都回退后端兜底
      } catch { /* 回退后端 */ }
    }
    if (models === null) {
      try {
        const r = await adminAction<{ models: string[]; note?: string; degraded?: boolean; manualSelection?: boolean }>("list_upstream_models", { providerId });
        models = r.models;
        manualSelection ||= r.manualSelection === true;
        if (r.note) note = r.degraded ? `上游模型目录不可用，已回退兜底清单：${r.note}` : r.note;
      } catch (e) {
        setImportStep({ providerId, providerName, models: [], picked: new Set(), loading: false, error: (e as Error).message });
        return;
      }
    }
    setImportStep({ providerId, providerName, models: models ?? [], picked: new Set(manualSelection ? [] : models ?? []), loading: false, manualSelection, note: note || undefined });
  };

  const openManualAdd = (providerId: string, providerName: string) => {
    // 直接打开空清单弹窗，走下方「手动输入模型名」流程
    setCustomModelInput("");
    setImportStep({ providerId, providerName, models: [], picked: new Set(), loading: false });
  };

  const fetchModels = async (providerId: string, providerName: string) => {
    const p = (rows ?? []).find((x) => x.id === providerId);
    // 弹窗内先切到 loading，避免旧列表残留；有本会话内存密钥时优先浏览器直拉，否则自动回退后端
    setImportStep({ providerId, providerName, models: [], picked: new Set(), loading: true });
    await pullModels(providerId, providerName, p?.base_url ?? "", "", isOpenCode(p));
  };

  const addCustomModel = () => {
    if (!customModelInput.trim() || !importStep) return;
    const names = customModelInput.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
    if (!names.length) return;
    const newModels = Array.from(new Set([...importStep.models, ...names]));
    const newPicked = new Set(importStep.picked);
    names.forEach((n) => newPicked.add(n));
    setImportStep({ ...importStep, models: newModels, picked: newPicked });
    setCustomModelInput("");
    toast(`已添加 ${names.length} 个模型到勾选列表`);
  };

  const importPicked = async () => {
    if (!importStep) return;
    const picked = [...importStep.picked];
    if (!picked.length) return toast("请至少选择一个模型", "err");
    try {
      const r = await adminActionStepUp<{ result?: { imported?: number } }>("import_models", { providerId: importStep.providerId, models: picked, priority: 10 });
      toast(`已导入 ${r.result?.imported ?? picked.length} 个模型，可在「模型与定价」调整定价`);
      setImportStep(null); load();
    } catch (e) { toast((e as Error).message, "err"); }
  };

  /** 以上游当前模型列表为准同步：上游没有的移除、新增的补齐，名称与优先级一并对齐 */
  const syncUpstream = async () => {
    if (!importStep || syncing) return;
    setSyncing(true);
    try {
      const r = await adminActionStepUp<{
        result?: { added?: string[]; removed?: string[]; renamed?: number; customKept?: number; priorityFixed?: number; deduped?: number; total?: number };
      }>("sync_provider_models", { providerId: importStep.providerId });
      const s = r.result ?? {};
      const parts = [
        `新增 ${s.added?.length ?? 0}`,
        `移除 ${s.removed?.length ?? 0}`,
        `名称对齐 ${s.renamed ?? 0}`,
        `保留自定义名 ${s.customKept ?? 0}`,
        `优先级修正 ${s.priorityFixed ?? 0}`,
        `去重 ${s.deduped ?? 0}`,
      ];
      toast(`已按上游同步：${parts.join("、")}，当前共 ${s.total ?? 0} 个模型`);
      setImportStep(null); load();
    } catch (e) { toast((e as Error).message, "err"); }
    finally { setSyncing(false); }
  };

  const saveKey = async () => {
    if (!keyVal.trim() || !keyDlg) return;
    // 连点保护：ref 同步置位，避免两次点击在同一渲染周期内都通过校验
    if (savingKeyRef.current) return;
    savingKeyRef.current = true;
    setSavingKey(true);
    try {
      const r = await adminAction<{ result?: { fingerprint?: string; count?: number; skipped?: number; duplicate?: boolean } }>("upsert_provider_key", {
        providerId: keyDlg.id,
        key: keyVal.trim(),
        label: newKeyLabel.trim() || (isOAuthProvider(keyDlg) || isWebProvider(keyDlg) ? `account-${(keyDlg.key_count ?? 0) + 1}` : "prod"),
      });
      const fp = r.result?.fingerprint ? `（指纹 ${r.result.fingerprint}）` : "";
      if (r.result?.duplicate && !r.result?.count) {
        toast(`该凭据已在池中，未重复添加${fp}`);
      } else {
        toast(isOAuthProvider(keyDlg) || isWebProvider(keyDlg) ? `账号凭据已加密入库${fp}` : `密钥已加密入库${fp}`);
      }
      const keyInput = keyVal.trim();
      setKeyVal("");
      const updated = await adminAction<{ providers: Provider[] }>("list_providers");
      setRows(updated.providers);
      const targetP = updated.providers.find((x) => x.id === keyDlg.id);
      if (targetP) setKeyDlg(targetP);
      // 首次录入后自动尝试拉取上游模型列表
      if (!isOAuthProvider(keyDlg) && (!targetP || (targetP.keys && targetP.keys.length <= 1))) {
        setImportStep({ providerId: keyDlg.id, providerName: keyDlg.name, models: [], picked: new Set(), loading: true });
        await pullModels(keyDlg.id, keyDlg.name, keyDlg.base_url, isWebProvider(keyDlg) ? "" : keyInput, isOpenCode(keyDlg));
      }
    } catch (e) { toast((e as Error).message, "err"); }
    finally {
      savingKeyRef.current = false;
      setSavingKey(false);
    }
  };

  const delKey = async (providerId: string, keyId: string) => {
    if (!(await confirm("确认删除该凭据？该凭据将从多 Key 调度池中彻底移除。"))) return;
    try {
      await adminAction("delete_provider_key", { providerId, keyId });
      toast("凭据已从池中删除");
      const updated = await adminAction<{ providers: Provider[] }>("list_providers");
      setRows(updated.providers);
      const targetP = updated.providers.find((x) => x.id === providerId);
      if (targetP) setKeyDlg(targetP);
    } catch (e) { toast((e as Error).message, "err"); }
  };

  const toggleKey = async (providerId: string, keyId: string, currentStatus: "active" | "disabled") => {
    const nextStatus = currentStatus === "active" ? "disabled" : "active";
    try {
      await adminAction("toggle_provider_key", { providerId, keyId, status: nextStatus });
      toast(`账号已${nextStatus === "active" ? "启用" : "停用"}`);
      const updated = await adminAction<{ providers: Provider[] }>("list_providers");
      setRows(updated.providers);
      const targetP = updated.providers.find((x) => x.id === providerId);
      if (targetP) setKeyDlg(targetP);
    } catch (e) { toast((e as Error).message, "err"); }
  };

  const toggleProvider = async (p: Provider) => {
    const nextStatus = p.status === "active" ? "disabled" : "active";
    try {
      await adminAction("toggle_provider", { id: p.id, status: nextStatus });
      toast(`已${nextStatus === "active" ? "启用" : "停用"}渠道「${p.name}」`);
      load();
    } catch (e) { toast((e as Error).message, "err"); }
  };

  const del = async (p: Provider) => {
    if (!(await confirm(`删除供应商「${p.name}」？其模型映射与上游凭据将一并删除，不可恢复。`))) return;
    try {
      await adminAction("delete_provider", { id: p.id });
      toast("已删除"); load();
    } catch (e) { toast((e as Error).message, "err"); }
  };

  /* ---------------- OAuth 授权流程 ---------------- */

  const stopOAuthPoll = () => {
    if (oauthTimer.current !== null) {
      window.clearTimeout(oauthTimer.current);
      oauthTimer.current = null;
    }
  };

  const closeOAuth = () => { stopOAuthPoll(); setOauthDlg(null); };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast("已复制到剪贴板"); }
    catch { toast("复制失败，请手动选择复制", "err"); }
  };

  /** 渠道默认 Base URL（CodeBuddy 国内版/国际版各有独立目录项与 baseUrl） */
  const oauthBaseUrl = (meta: OAuthMeta, existing?: Provider | null) => existing?.base_url || meta.baseUrl;

  /** 双域渠道按 Base URL 落到各区域的底层渠道 slug；非双域渠道返回 null */
  const oauthVariantOf = (meta: OAuthMeta, baseUrl: string): { slug: string; name: string } | null => {
    if (!meta.regionSelect) return null;
    if (meta.type === "zcode") {
      if (/zchat\.z\.ai/i.test(baseUrl)) return { slug: "zcode-cn-oauth", name: "ZCode 国内版 (zchat)" };
      if (/bigmodel\.cn/i.test(baseUrl)) return { slug: "zcode-bigmodel-oauth", name: "ZCode 国内版 (bigmodel·旧)" };
      return { slug: "zcode-oauth", name: "ZCode 国际版 (chat.z.ai)" };
    }
    if (meta.type === "qoder") {
      if (/qoder\.com\.cn/i.test(baseUrl)) return { slug: "qoder-cn-oauth", name: "Qoder 国内版" };
      return { slug: "qoder-oauth", name: "Qoder 国际版 (qoder.com)" };
    }
    if (meta.type === "trae") {
      if (/trae\.cn|trae\.com\.cn|mchost\.guru/i.test(baseUrl)) return { slug: "trae-cn-oauth", name: "Trae 国内版 (trae.cn)" };
      return { slug: "trae-global-oauth", name: "Trae 国际版 (trae.ai)" };
    }
    if (/workbuddy\.ai/i.test(baseUrl)) return { slug: "codebuddy-global-oauth", name: "CodeBuddy 国际版" };
    return { slug: "codebuddy-oauth", name: "CodeBuddy 国内版" };
  };

  /** OAuth 卡片匹配的 slug：目录默认 slug + 双域渠道的各区域变体（与 oauthVariantOf 落库结果一致） */
  const oauthSlugsOf = (meta: OAuthMeta): string[] => {
    const slugs = new Set([meta.slug]);
    for (const r of meta.regions ?? []) {
      const v = oauthVariantOf(meta, r.baseUrl);
      if (v) slugs.add(v.slug);
    }
    if (meta.type === "zcode") slugs.add("zcode-bigmodel-oauth");
    return [...slugs];
  };

  /** 授权成功后：渠道 + 凭据一次性原子落库（没添加成功就不落库），再自动拉取模型 */
  const finishOAuth = async (
    meta: OAuthMeta,
    baseUrl: string,
    refreshToken: string,
    email?: string,
    identity?: string,
  ) => {
    setOauthDlg((d) => (d ? { ...d, busy: true, message: "正在保存账号凭据…" } : d));
    try {
      // 双域渠道：国内/国际账号体系独立，落到各自的底层渠道，避免同一渠道混用两套域
      const variant = oauthVariantOf(meta, baseUrl);
      const slug = variant?.slug ?? meta.slug;
      const name = variant?.name ?? meta.name;
      // 渠道创建与凭据保存合并为一次后端原子操作：凭据加密成功前不写库，
      // 写库阶段失败由后端回滚刚建的渠道，前端不再先建渠道，杜绝残留空渠道
      const r = await adminActionStepUp<{
        result?: { providerId?: string; created?: boolean; fingerprint?: string; duplicate?: boolean; count?: number };
      }>("oauth_add_account", {
        provider: meta.type,
        slug,
        name,
        baseUrl,
        refreshToken,
        ...(email ? { email } : {}),
        // 同一账号重新授权时按身份覆盖旧凭据，避免多出一条重复账号
        ...(identity ? { identity } : {}),
      });
      const providerId = r.result?.providerId || "";
      if (!providerId) throw new Error("OAuth 渠道保存失败");
      toast(
        r.result?.duplicate && r.result?.count === 0
          ? "该凭据已在池中，未重复添加"
          : `授权成功，账号已加密入库（指纹 ${r.result?.fingerprint ?? ""}）`
      );
      stopOAuthPoll();
      setOauthDlg(null);
      const updated = await adminAction<{ providers: Provider[] }>("list_providers");
      setRows(updated.providers);
      setImportStep({ providerId, providerName: name, models: [], picked: new Set(), loading: true });
      await pullModels(providerId, name, baseUrl, "");
    } catch (e) {
      const msg = (e as Error).message;
      toast(msg, "err");
      setOauthDlg((d) => (d ? { ...d, step: "error", message: msg, busy: false } : d));
    }
  };

  const startOAuthPoll = (meta: OAuthMeta, baseUrl: string, state: string, intervalSec: number) => {
    const poll = async () => {
      try {
        const r = await adminAction<any>("oauth_poll", { provider: meta.type, state });
        const res = r.result ?? r;
        const token = res.refresh_token || res.refreshToken;
        if (res.status === "ok" && token) {
          await finishOAuth(meta, baseUrl, token as string, res.email, res.account?.uid);
          return;
        }
        if (res.status === "error") {
          setOauthDlg((d) => (d ? { ...d, step: "error", message: res.message || "授权失败" } : d));
          return;
        }
        setOauthDlg((d) => (d ? { ...d, message: "等待你在浏览器中确认授权…" } : d));
        oauthTimer.current = window.setTimeout(poll, Math.max(2, intervalSec) * 1000);
      } catch (e) {
        setOauthDlg((d) => (d ? { ...d, step: "error", message: (e as Error).message } : d));
      }
    };
    oauthTimer.current = window.setTimeout(poll, Math.max(2, intervalSec) * 1000);
  };

  const beginOAuth = async (meta: OAuthMeta, existing?: Provider) => {
    stopOAuthPoll();
    // 双域渠道（ZCode/Qoder/Trae/CodeBuddy）：每次都先选区域再授权。
    // 已有渠道时也必须弹区域选择，否则永远只能续授权入的那个区域，无法补另一区域；
    // 区域选中后会自动复用（或新建）对应区域的渠道。
    if (meta.regionSelect) {
      setOauthDlg({
        meta,
        provider: existing ?? null,
        mode: meta.mode,
        baseUrl: meta.baseUrl,
        url: "",
        state: "",
        step: "region",
        codeInput: "",
      });
      return;
    }
    await startOAuthFlow(meta, existing ?? null, oauthBaseUrl(meta, existing ?? null));
  };

  /** 真正发起授权；区域选择完成后由 startOAuthFlow 接手 */
  const startOAuthFlow = async (meta: OAuthMeta, existing: Provider | null, baseUrl: string) => {
    stopOAuthPoll();
    // ZCode 旧国内版（bigmodel）：无设备授权接口，且微信扫码登录已于 2026-11 下线；
    // 保留创建通道 + 粘贴 access_token 的兜底，新用户请改用 zchat.z.ai 授权。
    if (meta.type === "zcode" && /bigmodel\.cn/i.test(baseUrl)) {
      try {
        // 创建前先按 slug 去重：旧版国内渠道已存在则直接复用，避免每次进入授权兜底流程都堆积一个空渠道
        const d0 = await adminAction<{ providers: Provider[] }>("list_providers");
        let created = false;
        if (!d0.providers.some((x) => x.slug === "zcode-bigmodel-oauth")) {
          await adminActionStepUp("upsert_provider", {
            name: "ZCode 国内版 (bigmodel·旧)",
            slug: "zcode-bigmodel-oauth",
            kind: "oauth:zcode",
            baseUrl,
          });
          created = true;
        }
        const d = created ? await adminAction<{ providers: Provider[] }>("list_providers") : d0;
        setRows(d.providers);
        setOauthDlg(null);
        toast(created
          ? "已创建旧版国内渠道：请粘贴客户端 access_token。注意 bigmodel 微信扫码已下线，建议改用 zchat.z.ai 重新授权"
          : "旧版国内渠道已存在，直接复用：请在该渠道卡片上粘贴客户端 access_token。注意 bigmodel 微信扫码已下线，建议改用 zchat.z.ai 重新授权", "ok");
      } catch (e) {
        setOauthDlg((x) => (x ? { ...x, step: "error", message: (e as Error).message } : x));
      }
      return;
    }
    setOauthDlg({
      meta,
      provider: existing,
      mode: meta.mode,
      baseUrl,
      url: "",
      state: "",
      step: "loading",
      codeInput: "",
    });
    try {
      const r = await adminActionStepUp<any>("oauth_start", { provider: meta.type, baseUrl });
      const d = r.result ?? {};
      const mode = (d.mode as "redirect" | "device" | "redirect-poll") || meta.mode;
      setOauthDlg({
        meta,
        provider: existing,
        mode,
        baseUrl,
        url: d.url ?? "",
        state: d.state ?? "",
        userCode: d.user_code,
        verificationUri: d.verification_uri,
        verificationUriComplete: d.verification_uri_complete,
        interval: Number(d.interval) || 5,
        step: mode === "redirect" ? "ready" : "polling",
        codeInput: "",
        message: mode === "device" ? "等待你在浏览器中确认授权…" : mode === "redirect-poll" ? "等待你在浏览器中完成登录…" : undefined,
      });
      if (mode !== "redirect" && d.state) {
        startOAuthPoll(meta, baseUrl, d.state as string, Number(d.interval) || 5);
      }
    } catch (e) {
      setOauthDlg((d) => (d ? { ...d, step: "error", message: (e as Error).message } : d));
    }
  };

  const completeOAuthNow = async () => {
    if (!oauthDlg) return;
    if (oauthBusyRef.current) return;
    if (!oauthDlg.codeInput.trim()) return toast("请粘贴授权返回的 code 或整段回调地址", "err");
    oauthBusyRef.current = true;
    setOauthDlg({ ...oauthDlg, busy: true, message: "正在换取 access_token…" });
    try {
      const r = await adminActionStepUp<any>("oauth_complete", {
        provider: oauthDlg.meta.type,
        code: oauthDlg.codeInput.trim(),
        state: oauthDlg.state,
        baseUrl: oauthDlg.baseUrl,
        deviceId: oauthDlg.deviceIdInput?.trim() || undefined,
      });
      // Amazon Quick 两步授权：第一次粘贴的是「授权发现」回调，后端返回第二步 authorize URL
      if (r.result?.needAuthorizeUrl && r.result?.authorizeUrl) {
        setOauthDlg((d) =>
          d
            ? {
                ...d,
                url: r.result.authorizeUrl,
                state: r.result.state || d.state,
                step: "ready",
                phase: 1,
                codeInput: "",
                busy: false,
                message: "第一步已完成：请打开第二步授权页登录，再把跳转后的回调地址粘贴回来。",
              }
            : d
        );
        return;
      }
      const token = r.result?.refreshToken;
      if (!token) throw new Error("上游未返回 refresh_token");
      await finishOAuth(oauthDlg.meta, oauthDlg.baseUrl, token, r.result?.email, r.result?.account?.uid);
    } catch (e) {
      toast((e as Error).message, "err");
      setOauthDlg((d) => (d ? { ...d, step: "error", message: (e as Error).message, busy: false } : d));
    } finally {
      oauthBusyRef.current = false;
    }
  };

  const retryOAuth = () => {
    if (!oauthDlg) return;
    beginOAuth(oauthDlg.meta, oauthDlg.provider ?? undefined);
  };

  /* ---------------- Web 反代接入流程 ---------------- */

  const beginWebAdd = (meta: WebMeta, existing?: Provider) => {
    setWebDlg({
      meta,
      provider: existing ?? null,
      name: existing?.name ?? meta.name,
      slug: existing?.slug ?? meta.slug,
      baseUrl: existing?.base_url ?? meta.baseUrl,
      credential: "",
    });
  };

  const saveWeb = async () => {
    if (!webDlg) return;
    if (webSavingRef.current) return;
    const d = webDlg;
    if (!d.provider && !d.credential.trim() && !d.meta.anonymous) return toast("请粘贴账号凭据", "err");
    if (!d.provider) {
      if (!d.name.trim()) return toast("请填写渠道名称", "err");
      if (!d.slug.trim()) return toast("请填写渠道 Slug", "err");
      if (!d.baseUrl.trim()) return toast("请填写 Base URL", "err");
    }
    webSavingRef.current = true;
    setWebDlg({ ...d, saving: true });
    try {
      let providerId = d.provider?.id || "";
      if (providerId) {
        await adminActionStepUp("upsert_provider_key", {
          providerId,
          key: d.credential.trim(),
          label: `account-${(d.provider?.key_count ?? 0) + 1}`,
        });
      } else {
        await adminActionStepUp("upsert_provider", {
          name: d.name.trim(),
          slug: d.slug.trim().toLowerCase(),
          kind: `web:${d.meta.type}`,
          baseUrl: d.baseUrl.trim(),
          key: d.credential.trim() || undefined,
        });
        const list = await adminAction<{ providers: Provider[] }>("list_providers");
        providerId = list.providers.find((x) => x.slug === d.slug.trim().toLowerCase())?.id || "";
        setRows(list.providers);
      }
      if (!providerId) throw new Error("Web 渠道创建失败");
      toast(d.credential.trim() ? "Web 渠道凭据已加密入库" : "Web 渠道已接入（匿名模式，无凭据）");
      setWebDlg(null);
      load();
      setImportStep({ providerId, providerName: d.name, models: [], picked: new Set(), loading: true });
      await pullModels(providerId, d.name, d.baseUrl, "");
    } catch (e) {
      toast((e as Error).message, "err");
      setWebDlg((s) => (s ? { ...s, saving: false } : s));
    } finally {
      webSavingRef.current = false;
    }
  };

  /* ---------------- 渲染 ---------------- */

  // 双域渠道（ZCode/Qoder/Trae/CodeBuddy）落库的是区域变体 slug（如 trae-cn-oauth / trae-global-oauth），
  // 只按目录默认 slug 匹配会让 OAuth 卡片永远显示「未接入」，而账号池里其实已有账号
  const webProviderOf = (meta: WebMeta) => (rows ?? []).find((x) => x.slug === meta.slug || x.kind === `web:${meta.type}`);
  const webMetaOf = (p?: Provider | null) => (p ? WEB_CATALOG.find((m) => m.slug === p.slug || p.kind === `web:${m.type}`) : undefined);
  const keyWebMeta = webMetaOf(keyDlg);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex w-full gap-1 overflow-x-auto rounded-lg bg-surface2 p-0.5 sm:w-fit" role="tablist">
        {([
          ["direct", "API 直连"],
          ["oauth", "OAuth 授权"],
          ["web", "Web 反代"],
          ["subs", "用户提交"],
        ] as const).map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "rounded-md px-4 py-1.5 text-xs font-medium transition-colors",
              tab === k ? "bg-surface text-brand shadow-sm" : "text-muted hover:text-ink"
            )}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === "subs" && <ProviderSubmissions />}

      {tab === "direct" && (
        <>
          <div className="flex justify-end">
            <Button onClick={openNew}><Plus size={14} />添加供应商</Button>
          </div>

          {rows === null ? (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {[...Array(8)].map((_, i) => <div key={i} className="skeleton h-36 rounded-xl2" />)}
            </div>
          ) : rows.filter((p) => !isOAuthProvider(p) && !isWebProvider(p)).length === 0 ? (
            <Card><EmptyState icon={<Server size={32} />} title="还没有上游供应商" hint="添加你持有授权的供应商并录入密钥，即可一键导入模型列表。" action={<Button className="mt-2" onClick={openNew}>添加供应商</Button>} /></Card>
          ) : (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {rows.filter((p) => !isOAuthProvider(p) && !isWebProvider(p)).map((p) => (
                <Card key={p.id} className={cn("p-4 flex flex-col justify-between transition-all", p.status === "disabled" && "opacity-75 border-dashed bg-surface/50")}>
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-sm font-bold text-brand">{p.name[0]}</div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold leading-tight">{p.name}</div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <code className="text-[10px] text-muted font-mono">{p.slug}</code>
                            <span className="text-[9px] rounded bg-line px-1 text-muted">
                              {p.slug === "anthropic" || p.kind === "anthropic" ? "Anthropic 原生" : isKeylessSlug(p.slug) ? "免 Key" : "OpenAI 兼容"}
                            </span>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleProvider(p)}
                        title={`点击${p.status === "active" ? "停用" : "启用"}该渠道（停用后相应模型在模型池与定价中隐藏）`}
                        className="cursor-pointer transition-transform hover:scale-105 shrink-0"
                      >
                        <StatusTag value={p.status} />
                      </button>
                    </div>
                    <dl className="mt-3 space-y-1.5 text-[11px] text-muted">
                      <div className="flex min-w-0 justify-between gap-2">
                        <span className="shrink-0 text-muted">端点</span>
                        <code className="truncate text-ink max-w-[140px]" title={p.base_url}>{p.base_url}</code>
                      </div>
                      {p.egress_url && (
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0 text-muted">出站</span>
                          <code className="truncate text-ink max-w-[140px]" title={p.egress_url}>
                            {p.egress_url.replace(/^https:\/\//, "")}
                          </code>
                        </div>
                      )}
                      <div className="flex justify-between items-center">
                        <span>密钥</span>
                        <span className="text-ink truncate">
                          {isKeylessSlug(p.slug) ? (
                            <span className="text-emerald-500 font-medium">免 Key</span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              {p.key_count} 个
                              {p.key_count === 0 ? (
                                <span className="text-warn">（未录）</span>
                              ) : p.keys?.some((k) => k.health_status === "demoted") ? (
                                <span className="text-err font-medium text-[10px]">有熔断</span>
                              ) : (
                                <span className="text-emerald-500 font-medium text-[10px]">就绪</span>
                              )}
                            </span>
                          )}
                        </span>
                      </div>
                      {p.authorization_expires_at && (
                        <div className="flex justify-between">
                          <span>授权到期</span>
                          <span className="text-ink">{new Date(p.authorization_expires_at * 1000).toLocaleDateString("zh-CN")}</span>
                        </div>
                      )}
                    </dl>
                  </div>

                  <div className="mt-3.5 flex items-center gap-1.5 border-t border-line pt-2.5">
                    <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => fetchModels(p.id, p.name)} title="模型管理：按上游同步 / 导入模型" aria-label="模型管理">
                      <RefreshCw size={13} />
                    </Button>
                    <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => openManualAdd(p.id, p.name)} title="手动添加模型" aria-label="手动添加模型">
                      <Plus size={13} />
                    </Button>
                    {!isKeylessSlug(p.slug) && (
                      <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => { setKeyDlg(p); setKeyVal(""); setNewKeyLabel("prod"); }} title={`管理多 Key 轮换池（当前 ${p.key_count} 个）`} aria-label="密钥池">
                        <Key size={13} />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      className={cn("!h-7 !w-7 !px-0", p.status === "active" ? "!text-muted hover:!text-err" : "!text-emerald-500 font-semibold")}
                      onClick={() => toggleProvider(p)}
                      title={`切换渠道启用/停用状态（当前${p.status === "active" ? "启用" : "停用"}）`}
                      aria-label={p.status === "active" ? "停用渠道" : "启用渠道"}
                    >
                      <Power size={13} />
                    </Button>
                    <Button variant="ghost" className="!h-7 !w-7 !px-0" onClick={() => openEdit(p)} title="编辑供应商" aria-label="编辑供应商"><Pencil size={13} /></Button>
                    <Button variant="ghost" className="!h-7 !w-7 !px-0 !text-err" onClick={() => del(p)} title="删除供应商" aria-label={`删除 ${p.name}`}><Trash2 size={13} /></Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "oauth" && (
        <div className="flex flex-col gap-4">
          <div className="rounded-xl border border-line bg-surface2/50 p-3 text-xs text-muted leading-relaxed">
            OAuth 渠道通过账号授权接入（实现移植自 CLIProxyAPI）：refresh_token 经 AES-256-GCM 加密后存入渠道凭据池，
            access_token 自动刷新；同一渠道可授权多个账号，自动轮换、遇 429/401 自动熔断冷却。
          </div>

          {rows === null ? (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {[...Array(8)].map((_, i) => <div key={i} className="skeleton h-40 rounded-xl2" />)}
            </div>
          ) : (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {OAUTH_CATALOG.map((meta) => {
                const slugs = new Set(oauthSlugsOf(meta));
                const matches = (rows ?? []).filter((x) => slugs.has(x.slug));
                // 多区域渠道（如 zcode 国际/国内）：把「有账号」的渠道作为卡片主体，
                // 避免空渠道排在前面把有效账号挡住（此前 zchat 渠道有账号但在供应商页不可见）
                const p = matches.find((x) => (x.key_count ?? 0) > 0) ?? matches[0] ?? null;
                const extraRegions = Math.max(0, matches.length - 1);
                const totalAccounts = matches.reduce((n, x) => n + (x.key_count ?? 0), 0);
                const hasDemoted = matches.some((x) => x.keys?.some((k) => k.health_status === "demoted"));
                const regionLabel = (x: Provider) => {
                  const v = oauthVariantOf(meta, x.base_url);
                  return v ? v.name : x.name;
                };
                return (
                  <Card key={meta.slug} className={cn("p-4 flex flex-col justify-between transition-all", p?.status === "disabled" && "opacity-75 border-dashed bg-surface/50")}>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                            <ShieldCheck size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold leading-tight">{meta.name}</div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <code className="text-[10px] text-muted font-mono">{p?.slug ?? meta.slug}</code>
                              <span className="rounded bg-brand/10 px-1 text-[9px] font-medium text-brand">OAuth</span>
                              {extraRegions > 0 && (
                                <span className="rounded bg-line px-1 text-[9px] text-muted" title={`${meta.name} 还有 ${extraRegions} 个其他区域的渠道，可在「账号池」中查看`}>
                                  +{extraRegions} 区域
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        {p ? (
                          <button type="button" onClick={() => toggleProvider(p)} title="点击切换启用/停用" className="shrink-0 cursor-pointer transition-transform hover:scale-105">
                            <StatusTag value={p.status} />
                          </button>
                        ) : (
                          <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-[10px] text-muted">未接入</span>
                        )}
                      </div>

                      <p className="mt-2.5 text-[11px] leading-relaxed text-muted">{meta.desc}</p>

                      <dl className="mt-2.5 space-y-1.5 text-[11px] text-muted">
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">授权方式</span>
                          <span className="text-ink">
                            {meta.mode === "device" ? "设备码轮询" : meta.mode === "redirect-poll" ? "授权链接 + 轮询" : "PKCE 授权链接"}
                          </span>
                        </div>
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">账号</span>
                          <span className="inline-flex items-center gap-1 text-ink">
                            <Users size={11} className="text-muted" />
                            {matches.length ? `${totalAccounts} 个` : "—"}
                            {totalAccounts > 0 && (
                              hasDemoted
                                ? <span className="text-[10px] font-medium text-err">有熔断</span>
                                : <span className="text-[10px] font-medium text-emerald-500">就绪</span>
                            )}
                          </span>
                        </div>
                        {matches.length > 1 && (
                          <div className="flex min-w-0 justify-between gap-2">
                            <span className="shrink-0">区域</span>
                            <span
                              className="truncate text-ink"
                              title={matches.map((x) => `${regionLabel(x)}（${x.key_count} 个账号${x.status === "disabled" ? " · 停用" : ""}）`).join("；")}
                            >
                              {matches.map((x) => `${regionLabel(x)} ${x.key_count}`).join(" / ")}
                            </span>
                          </div>
                        )}
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">候选模型</span>
                          <code className="truncate text-ink max-w-[170px]" title={meta.models.join(", ")}>{meta.models[0]} 等 {meta.models.length} 个</code>
                        </div>
                      </dl>
                    </div>

                    <div className="mt-3.5 flex items-center gap-1.5 border-t border-line pt-2.5">
                      <Button variant="soft" className="!h-7 !px-2.5 text-[11px]" onClick={() => beginOAuth(meta, p)}>
                        <LogIn size={12} />{p ? "授权新账号" : "授权并添加"}
                      </Button>
                      {p && (
                        <>
                          <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => fetchModels(p.id, p.name)} title="拉取/导入模型" aria-label="模型管理">
                            <RefreshCw size={13} />
                          </Button>
                          <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => { setKeyDlg(p); setKeyVal(""); setNewKeyLabel(`account-${p.key_count + 1}`); }} title="管理授权账号" aria-label="账号管理">
                            <Key size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            className={cn("!h-7 !w-7 !px-0 ml-auto", p.status === "active" ? "!text-muted hover:!text-err" : "!text-emerald-500 font-semibold")}
                            onClick={() => toggleProvider(p)}
                            title={p.status === "active" ? "停用渠道" : "启用渠道"}
                            aria-label={p.status === "active" ? "停用渠道" : "启用渠道"}
                          >
                            <Power size={13} />
                          </Button>
                          <Button variant="ghost" className="!h-7 !w-7 !px-0 !text-err" onClick={() => del(p)} title="删除渠道" aria-label="删除渠道"><Trash2 size={13} /></Button>
                        </>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "web" && (
        <div className="flex flex-col gap-4">
          <div className="rounded-xl border border-line bg-surface2/50 p-3 text-xs text-muted leading-relaxed">
            Web 反代渠道使用浏览器网页会话凭据（Cookie / userToken / refresh_token），无需官方 API Key；
            凭据经 AES-256-GCM 加密后存入渠道凭据池，多账号自动轮换，遇 401/429 自动熔断。
          </div>

          {rows === null ? (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {[...Array(6)].map((_, i) => <div key={i} className="skeleton h-40 rounded-xl2" />)}
            </div>
          ) : (
            <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {WEB_CATALOG.map((meta) => {
                const p = webProviderOf(meta);
                return (
                  <Card key={meta.slug} className={cn("p-4 flex flex-col justify-between transition-all", p?.status === "disabled" && "opacity-75 border-dashed bg-surface/50")}>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
                            <Globe size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold leading-tight">{meta.name}</div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <code className="text-[10px] text-muted font-mono">{meta.slug}</code>
                              <span className="rounded bg-amber-500/10 px-1 text-[9px] font-medium text-amber-500">Web</span>
                            </div>
                          </div>
                        </div>
                        {p ? (
                          <button type="button" onClick={() => toggleProvider(p)} title="点击切换启用/停用" className="shrink-0 cursor-pointer transition-transform hover:scale-105">
                            <StatusTag value={p.status} />
                          </button>
                        ) : (
                          <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-[10px] text-muted">未接入</span>
                        )}
                      </div>

                      <p className="mt-2.5 text-[11px] leading-relaxed text-muted">{meta.desc}</p>

                      <dl className="mt-2.5 space-y-1.5 text-[11px] text-muted">
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">凭据</span>
                          <code className="truncate text-ink max-w-[190px]" title={meta.credHint}>{meta.credHint}</code>
                        </div>
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">账号</span>
                          <span className="inline-flex items-center gap-1 text-ink">
                            <Users size={11} className="text-muted" />
                            {p ? `${p.key_count} 个` : "—"}
                            {p && p.key_count > 0 && (
                              p.keys?.some((k) => k.health_status === "demoted")
                                ? <span className="text-[10px] font-medium text-err">有熔断</span>
                                : <span className="text-[10px] font-medium text-emerald-500">就绪</span>
                            )}
                          </span>
                        </div>
                        <div className="flex min-w-0 justify-between gap-2">
                          <span className="shrink-0">候选模型</span>
                          <code className="truncate text-ink max-w-[170px]" title={meta.models.join(", ")}>{meta.models[0]} 等 {meta.models.length} 个</code>
                        </div>
                      </dl>
                    </div>

                    <div className="mt-3.5 flex items-center gap-1.5 border-t border-line pt-2.5">
                      <Button variant="soft" className="!h-7 !px-2.5 text-[11px]" onClick={() => beginWebAdd(meta, p)}>
                        <Plus size={12} />{p ? "添加账号" : "接入并添加"}
                      </Button>
                      {p && (
                        <>
                          <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => fetchModels(p.id, p.name)} title="拉取/导入模型" aria-label="模型管理">
                            <RefreshCw size={13} />
                          </Button>
                          <Button variant="soft" className="!h-7 !w-7 !px-0" onClick={() => { setKeyDlg(p); setKeyVal(""); setNewKeyLabel(`account-${p.key_count + 1}`); }} title="管理账号凭据" aria-label="账号管理">
                            <Key size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            className={cn("!h-7 !w-7 !px-0 ml-auto", p.status === "active" ? "!text-muted hover:!text-err" : "!text-emerald-500 font-semibold")}
                            onClick={() => toggleProvider(p)}
                            title={p.status === "active" ? "停用渠道" : "启用渠道"}
                            aria-label={p.status === "active" ? "停用渠道" : "启用渠道"}
                          >
                            <Power size={13} />
                          </Button>
                          <Button variant="ghost" className="!h-7 !w-7 !px-0 !text-err" onClick={() => del(p)} title="删除渠道" aria-label="删除渠道"><Trash2 size={13} /></Button>
                        </>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 添加/编辑供应商 */}
      <Dialog open={dlg} onClose={() => setDlg(false)} title={form.id ? "编辑供应商" : "添加供应商"} width={560}>
        <div className="space-y-3.5">
          {!form.id && (
            <Field label="快速载入预设模板（可选，点击快速填入）">
              <Select onChange={(e) => applyPreset(e.target.value)} defaultValue="">
                <option value="">自定义或选择常见预设...</option>
                {Object.entries(PRESETS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.name}（{v.kind === "anthropic" ? "Anthropic 官方" : "OpenAI 兼容"}）
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="供应商名称">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如: DeepSeek 或 OpenAI"
              />
            </Field>
            <Field label="渠道标识 (Slug)">
              <Input
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
                placeholder="例如: deepseek"
              />
            </Field>
            <div className="col-span-1 sm:col-span-2">
              <Field label="接口协议类型 (Protocol)">
                <Select
                  value={form.kind}
                  onChange={(e) => {
                    const nextKind = e.target.value;
                    setForm({
                      ...form,
                      kind: nextKind,
                      url: nextKind === "anthropic" ? "https://api.anthropic.com" : nextKind === "opencode" ? PRESETS.opencode.url : form.url,
                    });
                  }}
                >
                  <option value="openai_compat">OpenAI 兼容协议 (OpenAI / DeepSeek / Kilo / Google 等)</option>
                  <option value="opencode">OpenCode Console（官方 API Key）</option>
                  <option value="anthropic">Anthropic 官方协议 (Claude 原生 Messages)</option>
                </Select>
              </Field>
            </div>
            <div className="col-span-1 sm:col-span-2">
              <Field label={form.kind === "anthropic" ? "Base URL（Anthropic 官方端点）" : "Base URL（OpenAI 兼容端点）"}>
                <Input
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                  placeholder={form.kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com"}
                />
              </Field>
            </div>
            <div className="col-span-1 sm:col-span-2">
              <Field label={isOpenCode(form) ? "OpenCode 仅直连官方 API，不向中转发送密钥" : "出站中转（可选，出口 IP 被上游限流的渠道填这里）"}>
                <Input disabled={isOpenCode(form)}
                  value={isOpenCode(form) ? "" : form.egress}
                  onChange={(e) => setForm({ ...form, egress: e.target.value })}
                  placeholder="留空 = 直连；示例：https://proxy.own.cloudns.nz"
                />
              </Field>
            </div>
            <div className="col-span-1 sm:col-span-2">
              <Field label={isKeylessSlug(form.slug) ? "上游密钥（免 Key 渠道，无需填写）" : form.id ? "追加新密钥（留空保持不变，支持多行批量录入）" : "上游密钥（必填，支持粘贴多个一行一个）"}>
                <textarea
                  value={form.key}
                  onChange={(e) => setForm({ ...form, key: e.target.value })}
                  placeholder={isKeylessSlug(form.slug) ? "该渠道完全免费免 Key，直接保存即可" : "sk-xxxxxxxxxxxxxxxx\nsk-yyyyyyyyyyyyyyyy (支持粘贴多个Key一行一个，自动进入多Key轮换池)"}
                  rows={2}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs font-mono text-ink placeholder:text-muted/60 focus:border-brand focus:outline-none"
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-line">
            <Button variant="ghost" className="flex-1 sm:flex-initial" onClick={() => setDlg(false)}>取消</Button>
            <Button className="flex-1 sm:flex-initial" disabled={saving} onClick={save}>{saving ? "保存中…" : "保存并获取模型列表"}</Button>
          </div>
        </div>
      </Dialog>

      {/* 模型导入 / 手动添加 */}
      <Dialog open={!!importStep} onClose={() => setImportStep(null)} title={`渠道模型管理 — ${importStep?.providerName ?? ""}`} width={540}>
        {importStep?.loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted"><RefreshCw size={16} className="animate-spin" />正在从上游拉取模型列表…</div>
        ) : importStep?.error ? (
          <div className="py-4">
            <p className="text-[13px] text-err mb-3">{importStep.error}</p>
            <div className="rounded-lg border border-dashed border-line p-3 bg-surface2/30 mb-4">
              <div className="text-xs font-semibold text-ink mb-1.5">手动添加模型（跳过自动发现）</div>
              <div className="flex gap-2">
                <Input
                  className="!py-1 text-xs"
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  placeholder="如: deepseek-chat, deepseek-reasoner"
                />
                <Button variant="soft" className="!h-[34px] !px-3 shrink-0 text-xs" onClick={addCustomModel}>
                  加入
                </Button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setImportStep(null)}>关闭</Button>
              <Button onClick={() => fetchModels(importStep.providerId, importStep.providerName)}><RefreshCw size={14} />重试上游发现</Button>
              {importStep.picked.size > 0 && <Button onClick={importPicked}>导入已加模型 ({importStep.picked.size})</Button>}
            </div>
          </div>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs text-muted">候选模型清单（已勾选 {importStep?.picked.size ?? 0} 个）：</span>
              <div className="flex shrink-0 items-center gap-2">
                <button className="text-xs text-brand hover:underline" onClick={() => importStep && setImportStep({ ...importStep, picked: new Set(importStep.models) })}>全选</button>
                <Button variant="ghost" className="!h-6 !px-2 text-xs" title="重新从上游拉取模型列表"
                  onClick={() => importStep && fetchModels(importStep.providerId, importStep.providerName)}>
                  <RefreshCw size={12} />重新拉取模型
                </Button>
              </div>
            </div>
            {importStep?.note && (
              <p className="mb-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600">{importStep.note}</p>
            )}
            <div className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
              {importStep?.models.length === 0 && <p className="py-6 text-center text-xs text-muted">未发现上游模型，可在下方手动输入模型名称添加</p>}
              {importStep?.models.map((m) => (
                <label key={m} className={cn("flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs transition-colors", importStep.picked.has(m) ? "bg-brand/10 text-ink" : "hover:bg-surface2")}>
                  <input type="checkbox" className="h-4 w-4 accent-[#F38020]" checked={importStep.picked.has(m)}
                    onChange={() => { const p = new Set(importStep.picked); if (p.has(m)) p.delete(m); else p.add(m); setImportStep({ ...importStep, picked: p }); }} />
                  <code className="font-mono">{m}</code>
                </label>
              ))}
            </div>

            {/* 手动添加模型栏 */}
            <div className="mt-2.5 rounded-lg border border-dashed border-line p-2.5 bg-surface2/30">
              <div className="text-[11px] font-semibold text-ink mb-1">手动输入模型名（如上游未返回，或自定义模型）</div>
              <div className="flex gap-2">
                <Input
                  className="!py-1 text-xs"
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  placeholder="例如: deepseek-chat 或 gpt-5 (支持逗号/换行输入多个)"
                />
                <Button variant="soft" className="!h-[34px] !px-3 shrink-0 text-xs" onClick={addCustomModel}>
                  加入清单
                </Button>
              </div>
            </div>

            {!importStep?.manualSelection && <p className="mt-2.5 text-[11px] text-muted">
              「按上游同步」以上游当前列表为准：上游已不存在的模型会被移除，新增模型自动补齐；
              新增模型默认显示上游真实名，定价里改过对外名的保留自定义名，优先级统一为 10，自定义定价不受影响。
              只想追加个别模型时用「仅导入所选」。
            </p>}
            <div className="mt-3.5 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => setImportStep(null)}>取消</Button>
              <Button variant="soft" onClick={importPicked} disabled={!importStep?.picked.size}>仅导入所选 ({importStep?.picked.size ?? 0})</Button>
              {!importStep?.manualSelection && <Button onClick={syncUpstream} disabled={syncing}>
                <RefreshCw size={14} className={syncing ? "animate-spin" : undefined} />
                {syncing ? "同步中…" : "按上游同步"}
              </Button>}
            </div>
          </>
        )}
      </Dialog>

      {/* 凭据池 / 授权账号管理 */}
      <Dialog open={!!keyDlg} onClose={() => setKeyDlg(null)} title={`${isOAuthProvider(keyDlg) ? "授权账号管理" : isWebProvider(keyDlg) ? "Web 账号凭据管理" : "密钥池管理"} — ${keyDlg?.name ?? ""}`} width={560}>
        <div className="space-y-4">
          <p className="text-xs text-muted">
            {isOAuthProvider(keyDlg)
              ? "每个账号对应一条 refresh_token（AES-256-GCM 加密存储），网关自动刷新 access_token 并随机轮换；遇 429/401 自动降权冷却，到期自动恢复。"
              : isWebProvider(keyDlg)
              ? `${keyWebMeta?.credHint ?? "网页会话凭据"}。每个账号一条凭据（AES-256-GCM 加密存储），随机轮换；遇 401/429 自动熔断冷却。`
              : "已开启多 Key 负载均衡与健康熔断。网关使用 Fisher-Yates 随机打散实现均匀轮换分流；遇 429 自动降权跳过并轮换下一个 Key，60 秒后自动试用自愈。"}
          </p>

          {isOAuthProvider(keyDlg) && (
            <Button className="w-full" variant="soft" onClick={() => {
              const p = keyDlg;
              const meta = OAUTH_CATALOG.find((m) => m.slug === p?.slug);
              if (!p || !meta) return;
              setKeyDlg(null);
              beginOAuth(meta, p);
            }}>
              <LogIn size={13} />授权新账号
            </Button>
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold text-ink flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Key size={13} className="text-brand" />
                {isOAuthProvider(keyDlg) ? `已授权账号（${keyDlg?.key_count ?? keyDlg?.keys?.length ?? 0} 个）` : isWebProvider(keyDlg) ? `已接入账号（${keyDlg?.key_count ?? keyDlg?.keys?.length ?? 0} 个）` : `当前轮换 Key 列表（${keyDlg?.key_count ?? keyDlg?.keys?.length ?? 0} 个）`}
              </span>
              <span className="text-[11px] text-muted">{keyDlg?.keys_truncated ? `仅展示前 ${keyDlg?.keys?.length ?? 0} 个，共 ${keyDlg?.key_count ?? 0} 个` : isOAuthProvider(keyDlg) || isWebProvider(keyDlg) ? "支持多账号自动轮换" : "支持无缝挂载任意多个 Key"}</span>
            </div>

            {(!keyDlg?.keys || keyDlg.keys.length === 0) ? (
              <div className="rounded-lg border border-line p-3 text-center text-xs text-muted">
                {isOAuthProvider(keyDlg) ? "暂无已授权账号，请点击上方「授权新账号」" : isWebProvider(keyDlg) ? "暂无账号凭据，请在下方粘贴" : "暂无密钥，请在下方录入或批量粘贴 Key"}
              </div>
            ) : (
              <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-lg border border-line p-2">
                {keyDlg.keys.map((k) => (
                  <div key={k.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 rounded-lg bg-surface2/60 p-2 sm:px-2.5 sm:py-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <code className="text-ink font-mono font-medium truncate max-w-[120px] sm:max-w-[140px]">{k.fingerprint}...</code>
                      <span className="rounded bg-line px-1 py-0.5 text-[10px] text-muted">{k.label || "prod"}</span>
                      {k.status === "disabled" ? (
                        <span className="rounded bg-zinc-500/10 px-1 py-0.5 text-[10px] text-zinc-400">已停用</span>
                      ) : k.health_status === "demoted" ? (
                        <span className="flex items-center gap-0.5 rounded bg-red-500/10 px-1 py-0.5 text-[10px] font-medium text-red-500">
                          <ShieldAlert size={10} /> 熔断冷却
                        </span>
                      ) : k.health_status === "unhealthy" ? (
                        <span className="flex items-center gap-0.5 rounded bg-amber-500/10 px-1 py-0.5 text-[10px] font-medium text-amber-500">
                          <AlertTriangle size={10} /> 异常({k.failures}次)
                        </span>
                      ) : (
                        <span className="flex items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-0.5 text-[10px] font-medium text-emerald-500">
                          <CheckCircle2 size={10} /> {isOAuthProvider(keyDlg) || isWebProvider(keyDlg) ? "账号就绪" : "轮换就绪"}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-1 shrink-0 self-end sm:self-auto pt-0.5 sm:pt-0">
                      <Button
                        variant="ghost"
                        className="!h-6 !px-2 text-[11px]"
                        onClick={() => toggleKey(keyDlg.id, k.id, k.status)}
                      >
                        {k.status === "active" ? "停用" : "启用"}
                      </Button>
                      <Button
                        variant="ghost"
                        className="!h-6 !px-2 text-[11px] !text-err"
                        onClick={() => delKey(keyDlg.id, k.id)}
                      >
                        <Trash2 size={11} className="mr-0.5" />删除
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-dashed border-line p-3 space-y-2.5 bg-surface/50">
            <div className="text-xs font-semibold text-ink">{isOAuthProvider(keyDlg) ? "手动追加 refresh_token" : isWebProvider(keyDlg) ? "追加账号凭据" : "批量追加新密钥"}</div>
            <div className="space-y-1">
              <textarea
                value={keyVal}
                onChange={(e) => setKeyVal(e.target.value)}
                placeholder={isOAuthProvider(keyDlg) ? "粘贴 refresh_token，一行一个，例如：\nrt_xxxxxxxxxxxxxxxx\nrt_yyyyyyyyyyyyyyyy" : isWebProvider(keyDlg) ? `每行一个账号凭据，格式：\n${keyWebMeta?.credHint ?? ""}` : "支持单个或批量粘贴多个 Key，一行一个，例如：\nsk-xxxxxxxxxxxxxxxx\nsk-yyyyyyyyyyyyyyyy"}
                rows={3}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs font-mono text-ink placeholder:text-muted/60 focus:border-brand focus:outline-none"
              />
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted shrink-0">标签</span>
                <Input
                  className="!py-1 flex-1 sm:!w-28 text-xs"
                  value={newKeyLabel}
                  onChange={(e) => setNewKeyLabel(e.target.value)}
                  placeholder={isOAuthProvider(keyDlg) ? "如 account-2" : "如 prod-2"}
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" className="flex-1 sm:flex-initial" onClick={() => setKeyDlg(null)}>关闭</Button>
                <Button className="flex-1 sm:flex-initial" onClick={saveKey} disabled={!keyVal.trim() || savingKey}>{savingKey ? "保存中…" : isOAuthProvider(keyDlg) ? "保存账号凭据" : isWebProvider(keyDlg) ? "保存账号凭据" : "保存并追加至池"}</Button>
              </div>
            </div>
          </div>
        </div>
      </Dialog>

      {/* Web 反代接入 / 追加账号 */}
      <Dialog open={!!webDlg} onClose={() => setWebDlg(null)} title={`${webDlg?.provider ? "添加账号" : "接入 Web 反代"} — ${webDlg?.meta.name ?? ""}`} width={560}>
        <div className="space-y-4">
          <div className="rounded-lg border border-line bg-surface2/50 p-3 text-[11px] text-muted leading-relaxed">
            凭据从浏览器网页会话获取：<span className="text-ink">{webDlg?.meta.credHint}</span><br />
            每行一个账号，粘贴多个会自动进入轮换池；凭据仅加密存储，不会回显。
          </div>

          {!webDlg?.provider && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="渠道名称">
                <Input value={webDlg?.name ?? ""} onChange={(e) => webDlg && setWebDlg({ ...webDlg, name: e.target.value })} />
              </Field>
              <Field label="渠道 Slug">
                <Input value={webDlg?.slug ?? ""} onChange={(e) => webDlg && setWebDlg({ ...webDlg, slug: e.target.value })} />
              </Field>
              <div className="col-span-1 sm:col-span-2">
                <Field label="Base URL">
                  <Input value={webDlg?.baseUrl ?? ""} onChange={(e) => webDlg && setWebDlg({ ...webDlg, baseUrl: e.target.value })} />
                </Field>
              </div>
            </div>
          )}

          <Field label={webDlg?.provider ? "追加账号凭据（一行一个）" : webDlg?.meta.anonymous ? "账号凭据（可选，留空走匿名模式）" : "账号凭据（必填，一行一个）"}>
            <textarea
              value={webDlg?.credential ?? ""}
              onChange={(e) => webDlg && setWebDlg({ ...webDlg, credential: e.target.value })}
              rows={4}
              placeholder={webDlg?.meta.credHint}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs font-mono text-ink placeholder:text-muted/60 focus:border-brand focus:outline-none"
            />
          </Field>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-line">
            <Button variant="ghost" className="flex-1 sm:flex-initial" onClick={() => setWebDlg(null)}>取消</Button>
            <Button className="flex-1 sm:flex-initial" onClick={saveWeb} disabled={!!webDlg?.saving || (!webDlg?.credential.trim() && !(webDlg?.meta.anonymous && !webDlg?.provider))}>
              {webDlg?.saving ? "保存中…" : webDlg?.provider ? "保存并追加" : webDlg?.credential.trim() ? "保存并接入" : "匿名接入"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* OAuth 授权弹窗 */}
      <Dialog open={!!oauthDlg} onClose={closeOAuth} title={`OAuth 授权 — ${oauthDlg?.meta.name ?? ""}`} width={560}>
        {oauthDlg?.step === "region" ? (
          <div className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-muted">
              该渠道国内版与国际版账号体系完全独立，请选择要授权的区域。选错区域会导致授权成功但无法调用。
            </p>
            {(oauthDlg.meta.regions || []).map((r) => {
              // 区域选中后按变体 slug 复用该区域已有渠道；没有则由后端 oauth_add_account 按 slug 建新渠道
              const variant = oauthVariantOf(oauthDlg.meta, r.baseUrl);
              const matched = variant ? (rows ?? []).find((x) => x.slug === variant.slug) ?? null : null;
              return (
                <button
                  key={r.baseUrl}
                  onClick={() => void startOAuthFlow(oauthDlg.meta, matched, r.baseUrl)}
                  className="flex flex-col gap-1 rounded-lg border border-line bg-surface2/40 px-3 py-2.5 text-left transition-colors hover:border-brand/40 hover:bg-brand/5"
                >
                  <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                    {r.label}
                    {matched && <span className="rounded bg-brand/10 px-1 text-[10px] font-medium text-brand">复用已有渠道</span>}
                  </span>
                  <span className="text-[11px] text-muted">{r.desc}</span>
                </button>
              );
            })}
          </div>
        ) : oauthDlg?.step === "loading" ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
            <RefreshCw size={16} className="animate-spin" />正在向 {oauthDlg.meta.name} 发起授权请求…
          </div>
        ) : oauthDlg?.step === "error" ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-err/30 bg-err/5 p-3 text-xs text-err leading-relaxed">{oauthDlg.message}</div>
            <p className="text-[11px] text-muted">
              提示：授权链接有效期约 10 分钟；若使用了代理/无痕窗口，请保持同一浏览器完成授权。也可在下方手动粘贴 refresh_token。
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeOAuth}>关闭</Button>
              <Button onClick={retryOAuth}><RefreshCw size={14} />重新发起授权</Button>
            </div>
          </div>
        ) : oauthDlg?.mode === "redirect-poll" ? (
          <div className="space-y-4">
            <p className="text-xs leading-relaxed text-muted">
              请在浏览器中打开下方授权页，登录 {oauthDlg.meta.name} 账号并确认授权。完成后本弹窗会自动获取并保存凭据。
            </p>
            <div className="flex items-center gap-2">
              <Input readOnly value={oauthDlg.url} className="!py-1 flex-1 text-[11px] font-mono" />
              <Button variant="soft" className="!h-[34px] !px-2.5 shrink-0" onClick={() => copyText(oauthDlg.url)} title="复制授权链接"><Copy size={12} /></Button>
              <Button className="!h-[34px] !px-3 shrink-0" onClick={() => window.open(oauthDlg.url, "_blank", "noopener,noreferrer")}>
                <ExternalLink size={12} />打开授权页
              </Button>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-line bg-surface p-3 text-xs text-muted">
              <RefreshCw size={13} className="animate-spin text-brand" />
              <span>{oauthDlg.message || "等待你在浏览器中完成登录…"}</span>
              <span className="ml-auto text-[10px]">每 {oauthDlg.interval || 5}s 轮询</span>
            </div>
            <p className="text-[11px] text-muted">
              授权链接由 {oauthDlg.meta.name} 官方签发，有效期约 1 小时。如需为同一渠道添加第二个账号，建议使用无痕窗口打开授权页。
            </p>
            <div className="flex justify-end">
              <Button variant="ghost" onClick={closeOAuth}>取消授权</Button>
            </div>
          </div>
        ) : oauthDlg?.mode === "device" ? (
          <div className="space-y-4">
            <p className="text-xs text-muted leading-relaxed">
              请在浏览器中打开下方授权页，登录 {oauthDlg.meta.name} 账号并确认设备码：
            </p>
            <div className="rounded-xl border border-line bg-surface2/60 p-3 text-center">
              <div className="text-[11px] text-muted">设备码 / User Code</div>
              <div className="mt-1 font-mono text-2xl font-bold tracking-widest text-brand">{oauthDlg.userCode || "—"}</div>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <Button variant="soft" className="!h-7 !px-2.5 text-[11px]" onClick={() => copyText(oauthDlg.userCode || "")}>
                  <Copy size={11} />复制设备码
                </Button>
                <Button
                  className="!h-7 !px-2.5 text-[11px]"
                  onClick={() => window.open(oauthDlg.verificationUriComplete || oauthDlg.verificationUri || oauthDlg.url, "_blank", "noopener,noreferrer")}
                >
                  <ExternalLink size={11} />打开授权页
                </Button>
              </div>
              {(oauthDlg.verificationUriComplete || oauthDlg.verificationUri) && (
                <div className="mt-2 truncate text-[10px] text-muted" title={oauthDlg.verificationUriComplete || oauthDlg.verificationUri}>
                  {oauthDlg.verificationUriComplete || oauthDlg.verificationUri}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-line bg-surface p-3 text-xs text-muted">
              <RefreshCw size={13} className="animate-spin text-brand" />
              <span>{oauthDlg.message || "等待你在浏览器中确认授权…"}</span>
              {oauthDlg.interval ? <span className="ml-auto text-[10px]">每 {oauthDlg.interval}s 轮询</span> : null}
            </div>
            <p className="text-[11px] text-muted">
              如需为同一渠道添加第二个账号，请使用无痕窗口打开授权页，避免浏览器复用已登录会话。
            </p>
            <div className="flex justify-end">
              <Button variant="ghost" onClick={closeOAuth}>取消授权</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {oauthDlg?.meta.type === "doubao" ? (
              <p className="text-xs leading-relaxed text-muted">
                1. 点击下方按钮打开豆包网页版并登录（www.doubao.com）；<br />
                2. 浏览器按 <code className="rounded bg-line px-1">F12</code> 打开开发者工具 → Network（网络）面板 → 刷新页面 → 点击任一 doubao.com 请求；<br />
                3. 复制请求头（Request Headers）里整段 <code className="rounded bg-line px-1">Cookie</code> 粘贴到下方（必须含 <code className="rounded bg-line px-1">sessionid=</code>）。
              </p>
            ) : oauthDlg?.meta.type === "awsquick" ? (
              <p className="text-xs leading-relaxed text-muted">
                1. 点击下方按钮打开 Amazon Quick 授权页并登录；浏览器会跳转到 <code className="rounded bg-line px-1">127.0.0.1:18080</code> 回调地址（页面打不开属正常现象）；<br />
                2. 复制地址栏整段 URL 粘贴到下方并提交，系统会解析授权发现信息并生成第二步授权链接；<br />
                3. {oauthDlg?.phase === 1
                  ? "打开第二步授权链接完成登录，再次复制跳转后的回调 URL 粘贴提交，即可完成授权。"
                  : "打开第二步授权链接完成登录后，再次复制回调 URL 粘贴提交。"}
              </p>
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                1. 点击下方按钮打开 {oauthDlg?.meta.name} 授权页并登录；<br />
                2. 授权后浏览器会跳转到 <code className="rounded bg-line px-1">127.0.0.1</code> 回调地址（页面打不开属正常现象）；<br />
                3. {oauthDlg?.meta.type === "trae"
                  ? "直接复制地址栏的整段回调 URL（必须含 refreshToken / authCode）粘贴到下方。"
                  : <>复制地址栏 <code className="rounded bg-line px-1">code=</code> 后的整段内容（或整段回调 URL）粘贴到下方。</>}
              </p>
            )}
            <div className="flex items-center gap-2">
              <Input readOnly value={oauthDlg?.url ?? ""} className="!py-1 flex-1 text-[11px] font-mono" />
              <Button variant="soft" className="!h-[34px] !px-2.5 shrink-0" onClick={() => copyText(oauthDlg?.url ?? "")} title="复制授权链接"><Copy size={12} /></Button>
              <Button className="!h-[34px] !px-3 shrink-0" onClick={() => window.open(oauthDlg?.url ?? "", "_blank", "noopener,noreferrer")}>
                <ExternalLink size={12} />{oauthDlg?.meta.type === "doubao" ? "打开豆包" : "打开"}
              </Button>
            </div>
            <Field label={oauthDlg?.meta.type === "doubao" ? "豆包 Cookie（整段）" : oauthDlg?.meta.type === "awsquick" ? (oauthDlg?.phase === 1 ? "第二步回调地址（含 code/state）" : "第一步回调地址（含 nonce）") : "授权 code 或整段回调地址"}>
              <textarea
                value={oauthDlg?.codeInput ?? ""}
                onChange={(e) => oauthDlg && setOauthDlg({ ...oauthDlg, codeInput: e.target.value })}
                rows={3}
                placeholder={oauthDlg?.meta.type === "doubao" ? "sessionid=...; sid_tt=...; ttwid=...; ..." : oauthDlg?.meta.type === "awsquick" ? "粘贴浏览器地址栏整段回调 URL（http://127.0.0.1:18080/?nonce=... 或 ?code=...）" : "粘贴 code 或 http://localhost:xxxxx/callback?code=..."}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs font-mono text-ink placeholder:text-muted/60 focus:border-brand focus:outline-none"
              />
            </Field>
            {oauthDlg?.meta.type === "trae" && (
              <Field label="客户端真实设备号（选填，每日签到用）">
                <Input
                  value={oauthDlg.deviceIdInput ?? ""}
                  onChange={(e) => oauthDlg && setOauthDlg({ ...oauthDlg, deviceIdInput: e.target.value.replace(/\D/g, "").slice(0, 20) })}
                  placeholder="十进制 12~20 位数字"
                  inputMode="numeric"
                  className="font-mono"
                />
                <p className="mt-1 text-[10px] leading-relaxed text-muted">
                  签到接口只认 Trae 客户端注册过的真实设备号（聊天不受影响）。获取：打开客户端 storage.json
                  （Windows <code className="rounded bg-line px-0.5">%APPDATA%\Trae CN\User\globalStorage\storage.json</code>，macOS{" "}
                  <code className="rounded bg-line px-0.5">~/Library/Application Support/Trae CN/User/globalStorage/storage.json</code>
                  ，搜索 <code className="rounded bg-line px-0.5">icube-dc</code>，键名冒号后那串十进制数字即为设备号）。不填则签到可能被拒（9074）。
                </p>
              </Field>
            )}
            {oauthDlg?.message && <div className="text-[11px] text-muted">{oauthDlg.message}</div>}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeOAuth}>取消</Button>
              <Button onClick={completeOAuthNow} disabled={oauthDlg?.busy || !oauthDlg?.codeInput.trim()}>
                {oauthDlg?.busy ? "正在验证…" : "完成授权"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      {confirmEl}
    </div>
  );
}
