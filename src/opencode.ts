import type { ProviderRecord } from "./types";

export const OPENCODE_FREE_NOTICE = "OpenCode 免费模型仅在官方客户端提供；EdgeRelay 不转发推理，也不需要上游密钥。";

export function isOpenCodeFree(p: { slug?: string; kind?: string | null }): boolean {
  return p.slug?.toLowerCase() === "opencode" || p.kind?.toLowerCase() === "opencode";
}

export function isRelayProviderActive(p: ProviderRecord): boolean {
  return p.status === "active" && !isOpenCodeFree(p);
}
