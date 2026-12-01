/**
 * SMTP 发信（平台自适应）
 *
 * 两种实现：
 *   - Node / EdgeOne：src/smtp-node.ts，基于 node:tls 手写 SMTP 会话
 *   - Cloudflare Workers：worker-mailer，基于 cloudflare:sockets（TCP）
 *
 * 选择方式：esbuild 构建 Workers 产物时用 alias 把本文件替换为 smtp-workers.ts。
 * 源码里统一 import { sendMail } from "../smtp"，上层调用点无需改动。
 *
 * 之所以不在这里做运行时判断：`node:tls` 是静态 import，
 * 一旦进入 Workers 打包图就会报错，必须在打包期就分叉。
 */
export { sendMail } from "./smtp-node";
export type { SmtpConfig } from "./smtp-node";
