import type { PlatformSettings } from "./types";
import { ApiError, ErrorCode } from "./errors";

const flags = ["signupsEnabled","requireTosAcceptance","requireEmailVerification","contentModerationEnabled","logContentEnabled","stepUpDisabled","persistentSession"];
const numbers = ["defaultRpm","defaultTpm","auditLogRetentionDays","inviteRegisterReward","inviteRewardAmount","inviteDailyTop1","inviteDailyTop2","inviteDailyTop3"];
const strings = ["privacyPolicyUrl","termsOfServiceUrl","siteName","siteDescription","siteLogoUrl","siteHomepage","heroBadge","heroTitle","heroSubtitle","supportEmail","icpNumber","copyrightText","githubUrl","chatBotModel","chatBotName","chatBotSystemPrompt","MODERATION_API_URL"];

export function editableSettings(source: Record<string, unknown>, validate = false): Partial<PlatformSettings> {
  const out: Record<string, unknown> = {};
  for (const k of [...flags, ...numbers, ...strings, "blocklist"]) {
    const value = source[k];
    if (value === undefined) continue;
    const ok = flags.includes(k) ? typeof value === "boolean" : numbers.includes(k) ? typeof value === "number" && Number.isFinite(value) && value >= 0 : k === "blocklist" ? Array.isArray(value) && value.every(v => typeof v === "string") : typeof value === "string";
    if (ok) out[k] = value;
    else if (validate) throw new ApiError(400, ErrorCode.BAD_REQUEST, "设置字段值不合法：" + k);
  }
  return out;
}

// 只记录标识与枚举，不记录调用方提交的凭据、自由文本、数组或嵌套对象。
export function adminAuditMeta(payload: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of ["id", "providerId", "userId", "keyId", "enabled", "count"]) {
    const v = payload[k];
    if (typeof v === "boolean" || typeof v === "number" || (typeof v === "string" && /^[a-z0-9_-]{1,64}$/i.test(v))) out[k] = v;
  }
  return out;
}

export function visibleAuditMeta(action: string, meta?: string | null): string | null {
  if (!action.startsWith("admin.") || !meta) return meta || null;
  try { return JSON.stringify(adminAuditMeta(JSON.parse(meta))); } catch { return null; }
}
