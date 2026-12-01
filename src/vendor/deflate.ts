/**
 * deflate 压缩（平台自适应）
 *
 * Node / EdgeOne：node:zlib 的 deflateSync（同步，最快）
 * Cloudflare Workers：CompressionStream('deflate')（Web 标准，异步）
 *
 * Workers 构建时由 esbuild alias 把本文件替换为 deflate-workers.ts。
 * 调用方统一 `await deflate(bytes)`，两种实现签名一致。
 */
import { deflateSync } from "node:zlib";

/** 压缩为 zlib 格式（带 zlib 头，PNG IDAT 要求） */
export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(deflateSync(data, { level: 6 }));
}
