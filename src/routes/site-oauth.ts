import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { randomBytes, createHash } from "node:crypto";
import type { Env } from "../types";
import { ApiError, ErrorCode, errorResponse } from "../errors";
import { uuid, decryptSecret, hashPassword, timingSafeEqualHex } from "../crypto";
import { sessionCookie } from "../auth";
import { requireSecret } from "../secrets";
import { assertTosAccepted, getSettings } from "../settings";
import { createSession, createUser, getUserByEmail, hasAnyUser } from "../storage/db";
import { getKV } from "../storage/blob-store";
import { audit } from "../audit";

export const siteOAuth = new Hono<{ Bindings:Env }>();
const configs = {
  github:{ authorize:"https://github.com/login/oauth/authorize", token:"https://github.com/login/oauth/access_token", scope:"read:user user:email" },
  google:{ authorize:"https://accounts.google.com/o/oauth2/v2/auth", token:"https://oauth2.googleapis.com/token", scope:"openid email profile" },
} as const;
const stateCookie = (value: string, age: number) => "__Host-relay_oauth=" + value + "; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + age;

async function identityJson(url: string, init: RequestInit) {
  const r = await fetch(url,{...init,signal:AbortSignal.timeout(15000),redirect:"error"});
  if (!r.ok) throw new ApiError(401,ErrorCode.AUTH_INVALID,"第三方身份验证失败");
  return r.json() as Promise<any>;
}

siteOAuth.get("/",async c => {
  try {
    const env = c.env, s = await getSettings(env), q = c.req.query();
    if (q.provider !== "github" && q.provider !== "google") throw new ApiError(400,ErrorCode.BAD_REQUEST,"登录渠道无效");
    const provider = q.provider, cfg = configs[provider], github = provider === "github";
    if (!(github?s.oauthGithubEnabled:s.oauthGoogleEnabled)) throw new ApiError(404,ErrorCode.NOT_FOUND,"该登录方式未启用");
    const client = github?s.oauthGithubClientId:s.oauthGoogleClientId, enc = github?s.oauthGithubSecretEnc:s.oauthGoogleSecretEnc;
    if (!client || !enc) throw new ApiError(503,ErrorCode.INTERNAL,"第三方登录尚未配置完整");
    const origin = new URL(String(env.PUBLIC_BASE_URL || "https://relay.own.cloudns.nz"));
    if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("Invalid OAuth origin");
    const redirect = origin.origin + "/api/auth/oauth?provider=" + provider + "&callback=1";
    const kv = getKV(env);
    if (q.callback !== "1") {
      const state = randomBytes(32).toString("hex"), verifier = randomBytes(48).toString("base64url");
      await kv.put("site-oauth:"+state,JSON.stringify({provider,verifier,consent:q.consent==="1"}),{expirationTtl:600});
      const u = new URL(cfg.authorize);
      u.search = new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:"code",scope:cfg.scope,state,
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}).toString();
      return new Response(null,{status:302,headers:{location:u.href,"cache-control":"no-store","set-cookie":stateCookie(state,600)}});
    }
    if (!q.code || !/^[0-9a-f]{64}$/.test(q.state||"") || !(await timingSafeEqualHex(q.state,getCookie(c,"__Host-relay_oauth")||"")))
      throw new ApiError(400,ErrorCode.AUTH_INVALID,"第三方登录状态已过期");
    const saved = JSON.parse(await kv.get("site-oauth:"+q.state) || "null");
    if (saved?.provider !== provider) throw new ApiError(400,ErrorCode.AUTH_INVALID,"第三方登录状态无效");
    await kv.delete("site-oauth:"+q.state);
    const token = await identityJson(cfg.token,{method:"POST",headers:{accept:"application/json"},body:new URLSearchParams({
      client_id:client,client_secret:await decryptSecret(env,enc),code:q.code,code_verifier:saved.verifier,redirect_uri:redirect,grant_type:"authorization_code"
    })});
    if (typeof token.access_token !== "string") throw new ApiError(401,ErrorCode.AUTH_INVALID,"第三方未签发访问凭据");
    const headers = { authorization:"Bearer "+token.access_token,accept:"application/json","user-agent":"EdgeRelay" };
    const profile = await identityJson(github?"https://api.github.com/user/emails":"https://openidconnect.googleapis.com/v1/userinfo",{headers});
    const verified = github ? (Array.isArray(profile) && profile.find(x=>x.primary === true && x.verified === true)?.email)
      : (profile.email_verified === true && profile.email);
    if (typeof verified !== "string" || !/^\S+@\S+\.\S+$/.test(verified)) throw new ApiError(401,ErrorCode.AUTH_INVALID,"未获得已验证邮箱");
    const email = verified.trim().toLowerCase(), now = Math.floor(Date.now()/1000);
    let user = await getUserByEmail(env,email);
    if (!user) {
      if (!(await hasAnyUser(env))) throw new ApiError(403,ErrorCode.FORBIDDEN,"请先完成站点初始化");
      assertTosAccepted({tosAccepted:saved.consent,privacyAccepted:saved.consent},s);
      const id = uuid();
      user = await createUser(env,{id,email,emailVerifiedAt:now,passwordHash:await hashPassword(randomBytes(48).toString("hex")),role:"user",status:"active",
        inviteCode:id.replace(/-/g,"").slice(0,12).toUpperCase(),tosAcceptedAt:saved.consent?now:undefined,privacyAcceptedAt:saved.consent?now:undefined,createdAt:now,updatedAt:now});
    } else if (!user.emailVerifiedAt) {
      throw new ApiError(403,ErrorCode.FORBIDDEN,"已有账号请先用邮箱验证码登录一次，验证后即可使用第三方登录");
    }
    if (user.status !== "active") throw new ApiError(403,ErrorCode.FORBIDDEN,"账户不可用");
    const sid=uuid(), maxAge=s.persistentSession?315360000:604800;
    await createSession(env,{id:sid,userId:user.id,createdAt:now,expiresAt:now+maxAge});
    await audit({env,req:c.req as any},{actorUserId:user.id,action:"auth.oauth_login",meta:{provider}});
    const r = new Response(null,{status:302,headers:{location:"/dashboard","cache-control":"no-store","set-cookie":stateCookie("",0)}});
    return sessionCookie(r,requireSecret(env,"SESSION_SECRET"),sid,maxAge);
  } catch (e) { return errorResponse(c,e); }
});
