/**
 * deflate 压缩 —— Cloudflare Workers 实现
 *
 * Workers 没有 node:zlib，使用 Web 标准的 CompressionStream。
 * 注意：CompressionStream('deflate') 产出的是 zlib 封装格式（RFC 1950），
 * 与 zlib.deflateSync 一致，可直接用于 PNG 的 IDAT 块。
 */
export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  // 必须显式 copy：部分运行时要求独立的 ArrayBuffer
  const input = new Uint8Array(data);
  writer.write(input);
  writer.close();

  const chunks: Uint8Array[] = [];
  const reader = cs.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }

  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
