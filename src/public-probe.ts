import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIPv4 } from "node:net";

// 预检仅接受公网 HTTPS/443。固定已校验的 A 记录，避免连接时再次解析。
export function publicIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a,b,c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}

export async function probeHttps(raw: string, headers: Record<string,string>, timeoutMs: number): Promise<Response> {
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443") || u.hostname.startsWith("["))
    throw new Error("预检仅允许公网 HTTPS/443 地址");
  const signal = AbortSignal.timeout(timeoutMs);
  const ips = await Promise.race([
    lookup(u.hostname, { all: true, family: 4 }),
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("DNS 超时")), { once: true }))
  ]);
  if (!ips.length || !ips.every(x => publicIPv4(x.address))) throw new Error("预检仅允许公网地址");
  return new Promise<Response>((resolve, reject) => {
    const req = request(u, { headers, agent: false, signal, family: 4, lookup: (_host, opts, cb) => {
      if ((opts as any).all) (cb as any)(null, [ips[0]]);
      else cb(null, ips[0].address, 4);
    } }, res => {
      const chunks: Buffer[] = []; let bytes = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 512 * 1024) { req.destroy(new Error("预检响应过大")); return; }
        chunks.push(chunk);
      });
      res.on("end", () => {
        const status = res.statusCode || 502;
        resolve(new Response([204,205,304].includes(status) ? null : Buffer.concat(chunks).toString("utf8"), { status }));
      });
    });
    req.on("error", reject);
    req.end();
  });
}
