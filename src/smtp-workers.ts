/**
 * SMTP 发信 —— Cloudflare Workers 实现
 *
 * 基于 worker-mailer（https://github.com/zou-yu/worker-mailer），
 * 它使用 cloudflare:sockets 建 TCP 连接，不依赖 node:tls。
 *
 * 与原 Node 实现的差异与对齐：
 *   - 对外仍是 sendMail(cfg, mail) 的签名，上层路由无需改动
 *   - from 字段支持 "Name <addr>" 形式，自动拆分显示名与地址
 *   - 465 走隐式 TLS（secure: true），587 走 STARTTLS（startTls: true）
 *   - 发信失败抛错，与 Node 版一致，调用方已有 .catch 兜底
 */
import { WorkerMailer } from "worker-mailer";

export type SmtpConfig = {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
  fromName?: string;
};

/** 从 "Name <addr>" 或纯地址中拆出显示名与邮箱 */
function parseFrom(raw: string): { email: string; name: string } {
  const trimmed = String(raw || "").trim();
  const angle = trimmed.match(/<([^>]+)>/);
  const email = (angle ? angle[1] : trimmed).trim();
  const nameMatch = trimmed.match(/^([^<]+)</);
  const name = nameMatch ? nameMatch[1].trim() : "";
  return { email, name };
}

export async function sendMail(
  cfg: SmtpConfig,
  mail: { to: string; subject: string; text: string; html?: string; fromName?: string }
): Promise<void> {
  const host = (cfg.host || "").trim();
  if (!host) throw new Error("SMTP 配置缺少 host");

  const port = cfg.port || 465;
  const user = cfg.username.includes("@") ? cfg.username : cfg.from || cfg.username;
  const rawFrom = (cfg.from || user).trim();
  const parsed = parseFrom(rawFrom);
  const fromEmail = parsed.email;
  const fromName = (mail.fromName || cfg.fromName || parsed.name || "Relay AI").trim();

  // 465 = 隐式 TLS；587/25 = 明文起步再 STARTTLS
  const implicitTls = port === 465;

  const mailer = await WorkerMailer.connect({
    host,
    port,
    secure: implicitTls,
    startTls: !implicitTls,
    credentials: {
      username: user,
      password: cfg.password,
    },
    // 覆盖常见服务商：网易/QQ/企业邮都支持 LOGIN，部分只支持 PLAIN
    authType: ["plain", "login"],
    socketTimeoutMs: 20_000,
    responseTimeoutMs: 20_000,
    name: "edgerelay",
  });

  try {
    await mailer.send({
      from: { name: fromName, email: fromEmail },
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  } finally {
    // 及时释放 TCP 连接，Workers 每实例并发连接数有限
    try {
      await mailer.close();
    } catch {
      /* 已关闭 */
    }
  }
}
