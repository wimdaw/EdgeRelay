import { requireSecret } from "./secrets";
import { isIP } from "node:net";
/**
 * 认证与授权 (EdgeOne Pages + Blob)
 *  - 面向浏览器/后台：Cookie 会话（HMAC 签名）+ 基于角色的访问控制
 *  - 面向 API 调用方：Bearer sk-gw-* API Key（哈希查库）+ IP 白名单 + 模型白名单 + 可选签名校验
 *  - 管理接口强制二次验证（step-up，10 分钟有效期）
 */
import type { HandlerCtx, AuthedKey } from "./types";
import { ApiError, ErrorCode } from "./errors";
import { hmacHex, timingSafeEqualHex } from "./crypto";
import { getSettings } from "./settings";
import { getSession, getUserById, updateUser, syncUserVipStatus, deleteSession } from "./storage/db";

export type SessionUser = {
  id: string;
  email: string;
  role: "user" | "vip" | "admin" | "superadmin" | "finance" | "auditor";
  status: string;
};

/* ---------- Cookie 会话 ---------- */

function signedToken(secret: string, sid: string): Promise<string> {
  return hmacHex(secret, `sid:${sid}`).then((sig) => `${sid}.${sig}`);
}

export async function sessionCookie(resp: Response, secret: string, sid: string, maxAge = 604800): Promise<Response> {
  const token = await signedToken(secret, sid);
  const out = new Response(resp.body, resp);
  out.headers.append(
    "set-cookie",
    `gw_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`
  );
  return out;
}

export function clearCookie(resp: Response): Response {
  const out = new Response(resp.body, resp);
  out.headers.append("set-cookie", "gw_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
  return out;
}

export async function getSessionUser(c: HandlerCtx): Promise<SessionUser | null> {
  const cookie = c.req.header("cookie") ?? "";
  const m = cookie.match(/gw_session=([^;]+)/);
  if (!m) return null;
  const [sid, sig] = m[1]!.split(".");
  if (!sid || !sig) return null;
  const secret = requireSecret(c.env, "SESSION_SECRET");
  const expect = await hmacHex(secret, `sid:${sid}`);
  if (!(await timingSafeEqualHex(sig, expect))) return null;

  const session = await getSession(c.env, sid);
  if (!session) return null;

  const user = await getUserById(c.env, session.userId);
  if (!user || user.status !== "active") return null;

  // 改密 / 找回密码后，变更时间之前的会话全部作废（含其它设备），避免旧 Cookie 继续可用
  if (user.passwordChangedAt && session.createdAt < user.passwordChangedAt) {
    deleteSession(c.env, session.id).catch(() => {});
    return null;
  }

  let currentRole = user.role;
  if (currentRole === "user" || currentRole === "vip") {
    currentRole = (await syncUserVipStatus(c.env, user.id)) as SessionUser["role"];
  }

  return {
    id: user.id,
    email: user.email,
    role: currentRole,
    status: user.status,
  };
}

export async function requireUser(c: HandlerCtx): Promise<SessionUser> {
  const u = await getSessionUser(c);
  if (!u) throw new ApiError(401, ErrorCode.AUTH_REQUIRED, "未登录");
  return u;
}

export function requireRole(u: SessionUser, roles: SessionUser["role"][]): void {
  if (roles.includes(u.role)) return;
  // superadmin 是最高层级，天然满足任何角色要求（admin/auditor/finance 等）
  if (u.role === "superadmin") return;
  // admin 向下继承 vip/user 的普通用户能力
  if (u.role === "admin" && (roles.includes("vip") || roles.includes("user"))) return;
  throw new ApiError(403, ErrorCode.FORBIDDEN, "权限不足");
}

/** 管理接口二次验证：需要已登录且通过 step-up（支持就地核验管理员密码，或 10 分钟凭证有效） */
export async function requireAdminStepUp(c: HandlerCtx, providedPassword?: string): Promise<SessionUser> {
  const u = await requireUser(c);
  requireRole(u, ["superadmin", "admin"]);
  const settings = await getSettings(c.env);
  if (settings.stepUpDisabled) return u;

  const now = Math.floor(Date.now() / 1000);
  const user = await getUserById(c.env, u.id);
  if (!user) throw new ApiError(401, ErrorCode.AUTH_REQUIRED, "用户不存在");

  // 若前端操作携带了管理员密码，优先校验密码以实现即时二次验证
  if (providedPassword) {
    const { verifyPassword } = await import("./crypto");
    const ok = await verifyPassword(providedPassword, user.passwordHash);
    if (!ok) {
      throw new ApiError(401, ErrorCode.AUTH_INVALID, "管理员密码错误，验证失败");
    }
    const until = now + 600;
    await updateUser(c.env, u.id, { stepUpUntil: until });
    return u;
  }

  if (!user.stepUpUntil || user.stepUpUntil < now) {
    throw new ApiError(403, ErrorCode.STEP_UP_REQUIRED, "管理操作需要验证管理员密码", {
      stepUpUrl: "/api/auth/stepup",
    });
  }
  return u;
}

/* ---------- API Key 认证 ---------- */

export async function authenticateApiKey(c: HandlerCtx): Promise<AuthedKey> {
  const { authenticateSkGwKey } = await import("./api-auth");
  const { row, limits } = await authenticateSkGwKey(c);
  const owner = await getUserById(c.env, row.userId);
  if (!owner || owner.status !== "active") throw new ApiError(403, ErrorCode.FORBIDDEN, "账户不可用");
  const list = (s?: string | null) => {
    if (!s) return null;
    const value = JSON.parse(s);
    if (!Array.isArray(value) || !value.every(v => typeof v === "string")) throw new ApiError(403, ErrorCode.FORBIDDEN, "白名单配置无效");
    return value as string[];
  };
  return { keyId: row.id, userId: row.userId, userRole: owner.role, orgId: row.orgId || null, requiresSigning: !!row.requiresSigning, ipWhitelist: list(row.ipWhitelist), modelWhitelist: list(row.modelWhitelist), limits };
}

export function billingScope(userId: string, orgId?: string | null): string {
  return orgId ? `org:${orgId}` : `user:${userId}`;
}

export function clientIp(req: HandlerCtx["req"]): string {
  // EdgeOne replaces EO-Connecting-IP at ingress; client-supplied forwarding chains are not an identity.
  const ip = (req.header("eo-connecting-ip") || "").trim();
  return isIP(ip) ? ip : "unknown";
}
