export function requireSecret(env: any, name: "ENCRYPTION_KEY" | "SESSION_SECRET"): string {
  const value = env?.[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(name + " is not configured");
  return value;
}
