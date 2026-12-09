/**
 * EdgeRelay (EdgeOne Pages + Blob) — 核心类型定义
 */

export interface ApiKeyEntry {
  key: string;
  enabled: boolean;
}

export interface Env {
  // 环境变量与密钥
  ENCRYPTION_KEY: string;
  SESSION_SECRET: string;
  ADMIN_BOOTSTRAP_TOKEN?: string;
  CORS_ORIGINS?: string;
  OPENCODE_RELAY_URL?: string;
  OPENCODE_RELAY_TOKEN?: string;
  OPENCODE_MIRRORS_URL?: string;
  MODERATION_API_URL?: string;
  BILLING_CURRENCY?: string;
  /** Antigravity（Google Code Assist）OAuth 客户端凭据，缺失时该渠道授权/刷新会明确报错 */
  AG_CLIENT_ID?: string;
  AG_CLIENT_SECRET?: string;
  /** Trae 双区端点覆盖（可选；缺省用 src/oauth/trae.ts 内置默认值） */
  TRAE_CN_CORE_URL?: string;
  TRAE_GLOBAL_CORE_URL?: string;
  TRAE_CN_ACCOUNT_URL?: string;
  TRAE_GLOBAL_ACCOUNT_URL?: string;
  TRAE_CLIENT_ID?: string;
  TRAE_CN_CLIENT_ID?: string;
  TRAE_GLOBAL_CLIENT_ID?: string;
  // EdgeOne 相关
  EDGEONE_TOKEN?: string;
  EDGEONE_TOKEN_NEW?: string;
  BLOB_STORE_NAME?: string;
  /** 出站中转鉴权令牌（可选，优先级高于后台保存的令牌） */
  EGRESS_TOKEN?: string;
  [key: string]: unknown;
}

export type HandlerCtx = {
  env: Env;
  req: {
    url: string;
    method: string;
    header(name: string): string | undefined;
    text(): Promise<string>;
    json<T = unknown>(): Promise<T>;
  };
};

export type PlatformSettings = {
  /** 聊天室机器人模型（默认 agnes-3.0-flash，后台可改） */
  chatBotModel?: string;
  /** 聊天室机器人名字（默认 Relay 助手） */
  chatBotName?: string;
  /** 聊天室机器人系统提示词（留空用内置默认） */
  chatBotSystemPrompt?: string;
  signupsEnabled: boolean;
  requireTosAcceptance: boolean;
  /** 注册是否强制邮箱验证码。默认 true；仅当后台显式关闭时才允许无码注册 */
  requireEmailVerification?: boolean;
  privacyPolicyUrl: string;
  termsOfServiceUrl: string;
  contentModerationEnabled: boolean;
  blocklist: string[];
  logContentEnabled: boolean;
  defaultRpm: number;
  defaultTpm: number;
  auditLogRetentionDays: number;
  /* 安全选项 */
  stepUpDisabled?: boolean;
  persistentSession?: boolean;
  /* 邀请奖励 */
  inviteRegisterReward?: number;
  inviteRewardAmount?: number;
  inviteDailyTop1?: number;
  inviteDailyTop2?: number;
  inviteDailyTop3?: number;
  /* 站点信息与首页展示 */
  siteName?: string;
  siteDescription?: string;
  siteLogoUrl?: string;
  siteHomepage?: string;
  heroBadge?: string;
  heroTitle?: string;
  heroSubtitle?: string;
  supportEmail?: string;
  icpNumber?: string;
  copyrightText?: string;
  githubUrl?: string;
  /* 登录方式 */
  oauthGithubEnabled?: boolean;
  oauthGoogleEnabled?: boolean;
  oauthGithubClientId?: string;
  oauthGoogleClientId?: string;
  oauthGithubSecretEnc?: string;
  oauthGoogleSecretEnc?: string;
  smtpEnabled?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpUsername?: string;
  smtpFrom?: string;
  smtpPassEnc?: string;
  /* 在线支付（易支付协议，兼容彩虹易支付 submit.php / mapi.php） */
  epayEnabled?: boolean;
  epayGateway?: string;
  epayPid?: string;
  epayKeyEnc?: string;
  epayChannels?: string[];
  epayMinAmount?: number;
  epayMaxAmount?: number;
  epayProductName?: string;
};

/* 审计日志保留天数：最低 30 天，最长 180 天，默认 30 天 */
export const AUDIT_RETENTION_MIN = 30;
export const AUDIT_RETENTION_MAX = 180;
export const AUDIT_RETENTION_DEFAULT = 30;

export function clampAuditRetentionDays(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return AUDIT_RETENTION_DEFAULT;
  return Math.min(AUDIT_RETENTION_MAX, Math.max(AUDIT_RETENTION_MIN, Math.round(n)));
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  chatBotModel: "agnes-3.0-flash",
  chatBotName: "Relay 助手",
  chatBotSystemPrompt: "",
  signupsEnabled: true,
  requireTosAcceptance: true,
  requireEmailVerification: true,
  privacyPolicyUrl: "/privacy.html",
  termsOfServiceUrl: "/terms.html",
  contentModerationEnabled: false,
  blocklist: [],
  logContentEnabled: false,
  defaultRpm: 60,
  defaultTpm: 100000,
  auditLogRetentionDays: AUDIT_RETENTION_DEFAULT,
  stepUpDisabled: false,
  persistentSession: false,
  siteName: "Relay",
  siteDescription: "部署在 EdgeOne 边缘的 AI API 网关，用统一 OpenAI 兼容接口接入、路由和派发多家大模型服务。",
  siteLogoUrl: "/logo.png",
  siteHomepage: "",
  heroBadge: "跑在 EdgeOne 全球边缘节点",
  heroTitle: "部署在 EdgeOne 边缘的合规 AI API 网关",
  heroSubtitle: "用统一 OpenAI 兼容接口，接入、路由和治理多家大模型服务。合法授权上游、透明计费、哈希链审计——面向开发者与企业的正规聚合分发平台。",
  supportEmail: "hackerxiaow@gmail.com",
  icpNumber: "待办理",
  copyrightText: "",
  githubUrl: "https://github.com/wimdaw/EdgeRelay",
  epayEnabled: false,
  epayGateway: "https://epay-pages.pages.dev",
  epayPid: "",
  epayChannels: ["alipay", "wxpay", "qqpay"],
  epayMinAmount: 1,
  epayMaxAmount: 5000,
  epayProductName: "API 额度充值",
};

export type RateLimits = { rpm: number; tpm: number; concurrency: number };

export type UpstreamRoute = {
  modelId: string;
  providerId: string;
  providerSlug: string;
  providerKind: string;
  baseUrl: string;
  /** 出站中转地址（空 = 直连）；该渠道的上游请求会经此中转发出 */
  egressUrl?: string | null;
  authScheme: string;
  extraHeaders: Record<string, string>;
  providerKeyId: string;
  encryptedKey: string;
  upstreamModel: string;
  priority: number;
  costWeight: number;
};

export type AuthedKey = {
  keyId: string;
  userId: string;
  userRole: "user" | "vip" | "admin" | "superadmin" | "finance" | "auditor";
  orgId: string | null;
  requiresSigning: boolean;
  ipWhitelist: string[] | null;
  modelWhitelist: string[] | null;
  limits: RateLimits;
};

export type UserRole = "user" | "vip" | "admin" | "superadmin" | "finance" | "auditor";

export const ROLE_HIERARCHY: Record<UserRole, number> = {
  superadmin: 100,
  admin: 50,
  finance: 30,
  auditor: 20,
  vip: 10,
  user: 1,
};

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  status: "active" | "suspended" | "banned";
  nickname?: string;
  bio?: string;
  avatarUrl?: string;
  inviteCode?: string;
  invitedBy?: string;
  signupRewards?: { self: number; inviter: number; paid?: boolean };
  emailVerifiedAt?: number;
  tosAcceptedAt?: number;
  privacyAcceptedAt?: number;
  stepUpUntil?: number;
  /** 密码最近一次变更时间（秒）。早于该时间创建的会话一律失效，用于改密/重置后踢掉其它设备 */
  passwordChangedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SessionRecord {
  id: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  ip?: string;
  userAgent?: string;
}

export interface ApiKeyRecord {
  id: string;
  userId: string;
  orgId?: string | null;
  name: string;
  keyHash: string;
  prefix: string;
  status: "active" | "revoked";
  quotaUsd?: number | null;
  spentUsd: number;
  expiresAt?: number | null;
  ipWhitelist?: string | null; // JSON array string
  modelWhitelist?: string | null; // JSON array string
  requiresSigning: number;
  createdAt: number;
  revokedAt?: number | null;
  lastUsedAt?: number | null;
}

export interface ProviderRecord {
  id: string;
  name: string;
  slug: string;
  kind: string; // openai_compat
  baseUrl: string;
  /** 出站中转地址（空 = 直连）。出口 IP 被上游限流的渠道填这里 */
  egressUrl?: string | null;
  authScheme: string; // bearer | x-api-key
  extraHeaders?: string | null; // JSON string
  status: "active" | "disabled";
  authorizationRef?: string | null;
  authorizationExpiresAt?: number | null;
  createdAt: number;
  /** 用户提交渠道：归属与审核溯源（管理员手工创建的渠道无此字段） */
  ownerUserId?: string | null;
  submissionId?: string | null;
}

/** 用户提交供应商的审核状态流转：pending →（超管审核）→ approved / rejected */
export type ProviderSubmissionStatus = "pending" | "approved" | "rejected";

/** 用户提交的供应商（独立于正式 providers 配置，审核通过才落地为 ProviderRecord） */
export interface ProviderSubmission {
  id: string;
  ownerUserId: string;
  ownerEmail?: string;
  name: string;
  slug: string;
  kind: string; // openai_compat | anthropic
  baseUrl: string;
  authScheme: string; // bearer | x-api-key
  extraHeaders?: string | null;
  /** 用户提交的上游密钥（AES-256-GCM 加密存储；审核通过才写入正式渠道 Key 池） */
  encryptedKey?: string | null;
  keyFingerprint?: string | null;
  status: ProviderSubmissionStatus;
  rejectionReason?: string | null;
  reviewerUserId?: string | null;
  reviewedAt?: number | null;
  /** 审核通过后落地的正式渠道 id */
  providerId?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 提交审核的站内信线程消息（1 个提交 = 1 个用户↔管理员线程） */
export interface ProviderSubmissionMessage {
  id: string;
  submissionId: string;
  fromUserId: string;
  fromEmail: string;
  fromRole: "user" | "admin";
  content: string;
  createdAt: number;
}

export interface ProviderKeyRecord {
  id: string;
  providerId: string;
  label: string;
  encryptedKey: string;
  /** 账号邮箱（仅管理端展示，OAuth 授权/刷新时解析，不写日志） */
  email?: string;
  keyFingerprint?: string | null;
  status: "active" | "disabled";
  createdAt: number;
}

export interface ModelRouteRecord {
  id: string;
  publicName: string;
  providerId: string;
  upstreamModel: string;
  priority: number;
  costWeight: number;
  maxContext?: number | null;
  enabled: number;
  createdAt: number;
}

export interface ModelPricingRecord {
  id: string;
  publicName: string;
  inputPerMillion: number;
  outputPerMillion: number;
  currency: string;
  rpmLimit?: number | null; // null/undefined = 继承全局；0 = 绝对不限流；>0 = 独立限流阈值
  createdAt: number;
}

export interface BalanceRecord {
  id: string;
  scope: string; // user:{id} | org:{id}
  available: number;
  frozen: number;
  currency: string;
  updatedAt: number;
}

export interface RedeemCodeRecord {
  id: string;
  code: string;
  amount: number;
  currency: string;
  autoVip: boolean;
  status: "unused" | "used" | "revoked";
  usedByUserId?: string | null;
  usedByEmail?: string | null;
  usedAt?: number | null;
  createdAt: number;
  createdById?: string | null;
  note?: string | null;
}

export interface LedgerEntryRecord {
  id: string;
  scope: string;
  userId?: string | null;
  type: "topup" | "hold" | "capture" | "release" | "refund" | "adjustment";
  amount: number;
  balanceAfter: number;
  requestId?: string | null;
  memo?: string | null;
  createdAt: number;
}

export interface UsageRecord {
  /** 服务端生成的执行 ID；同一次落库重试不变。 */
  id: string;
  /** 客户端追踪号，可重复，不用来计数或定位明细。 */
  requestId: string;
  userId: string;
  userEmail?: string | null;
  apiKeyId?: string | null;
  orgId?: string | null;
  publicModel: string;
  providerId?: string | null;
  upstreamModel?: string | null;
  status: string;
  httpStatus?: number | null;
  latencyMs?: number | null;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  currency: string;
  stream: number;
  errorCode?: string | null;
  attempts: number;
  ip?: string | null;
  createdAt: number;
}

export interface DailyUsageSummary {
  date: string;
  requests: number;
  successRequests: number;
  promptTokens: number;
  completionTokens: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  byModel: Record<string, { requests: number; promptTokens: number; completionTokens: number; costUsd: number }>;
  byProvider: Record<string, { requests: number; promptTokens: number; completionTokens: number }>;
}

export interface AuditLogRecord {
  id: string;
  actorUserId?: string | null;
  actorIp?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  meta?: string | null;
  prevHash?: string | null;
  hash: string;
  createdAt: number;
}

export interface ContentFlagRecord {
  id: string;
  userId: string;
  apiKeyId?: string | null;
  requestId?: string | null;
  publicModel?: string | null;
  rule: string;
  excerptHash?: string | null;
  excerptMasked?: string | null;
  status: "pending" | "cleared" | "confirmed" | "dismissed";
  reviewerId?: string | null;
  reviewNote?: string | null;
  createdAt: number;
  reviewedAt?: number | null;
}

export interface AppealRecord {
  id: string;
  userId: string;
  targetType: string;
  targetId?: string | null;
  reason: string;
  status: "pending" | "resolved" | "rejected";
  createdAt: number;
  resolvedAt?: number | null;
}
