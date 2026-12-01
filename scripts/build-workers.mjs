/**
 * scripts/build-workers.mjs
 *
 * 把 edgeone 分支的 Hono 应用打包成 Cloudflare Workers 产物。
 *
 * 与 build-bundle.mjs（EdgeOne 版）的差异：
 *   - 入口换成 src/cloudflare-entry.ts（fetch 签名）
 *   - platform=neutral，不引入 Node 内置模块
 *   - 通过 alias 把 Node 专属实现替换成 Workers 版：
 *       ws           → src/vendor/ws-workers.ts
 *       src/smtp.ts  → src/smtp-workers.ts
 *       vendor/deflate → vendor/deflate-workers.ts
 *   - 原生模块（wreq-js 及其 binding）标记为 external，运行时 try/catch 降级
 *   - 产物输出到 dist-workers/index.js，供 wrangler 直接部署
 */
import { mkdirSync, rmSync, readFileSync, cpSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "dist-workers");
const distDir = join(root, "dist");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

console.log("[build-workers] 开始编译 Cloudflare Workers 产物...");

const aliasPlugin = {
  name: "cf-platform-alias",
  setup(build) {
    // ws → Workers 原生 WebSocket 兼容层
    build.onResolve({ filter: /^ws$/ }, () => ({
      path: resolve(root, "src/vendor/ws-workers.ts"),
    }));
    // smtp → worker-mailer 实现（原 smtp.ts 只是 Node 版的转发壳）
    build.onResolve({ filter: /(^|\/)smtp$/ }, (args) => {
      if (args.importer.includes("smtp-")) return undefined;
      return { path: resolve(root, "src/smtp-workers.ts") };
    });
    // deflate → CompressionStream 实现
    build.onResolve({ filter: /(^|\/)vendor\/deflate$/ }, () => ({
      path: resolve(root, "src/vendor/deflate-workers.ts"),
    }));
    // 原生模块：保留为 external，运行时 import 失败后由业务代码降级
    build.onResolve({ filter: /^(wreq-js|@wreq-js\/.*)$/ }, (args) => ({
      path: args.path,
      external: true,
    }));
    // EdgeOne 专属包：同理
    build.onResolve({ filter: /^@edgeone\/.*$/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

const result = await esbuild.build({
  entryPoints: [join(root, "src", "cloudflare-entry.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  // Workers 没有 process / Buffer 的完整实现，由 nodejs_compat 兜底；
  // 这里声明为外部由运行时提供，避免 esbuild 报错。
  mainFields: ["module", "main"],
  conditions: ["workerd", "worker", "browser"],
  external: [
    "node:*",
    "cloudflare:*",
    "wreq-js",
    "@wreq-js/*",
    "@edgeone/*",
  ],
  plugins: [aliasPlugin],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  outfile: join(outDir, "index.js"),
  logLevel: "warning",
  sourcemap: false,
  minify: true,
  metafile: true,
});

const outFile = join(outDir, "index.js");
const size = readFileSync(outFile).length;
console.log(`[build-workers] 编译完成: dist-workers/index.js (${(size / 1024).toFixed(1)} KiB)`);

// 检查产物里是否残留 Node 内置模块引用
const code = readFileSync(outFile, "utf8");
const suspicious = [];
for (const mod of ["node:tls", "node:zlib", "node:net", "node:dns", "node:fs"]) {
  if (code.includes(`"${mod}"`) || code.includes(`'${mod}'`)) suspicious.push(mod);
}
if (suspicious.length) {
  console.warn(`[build-workers] 警告：产物中仍引用 ${suspicious.join(", ")}`);
  console.warn("  这些由 nodejs_compat 提供兼容层，若运行时报错请检查 wrangler 配置。");
}

// 同步静态资源到 dist/（wrangler 的 assets.directory）
try {
  cpSync(join(root, "public"), distDir, { recursive: true });
  // 根 index.html 交给 Worker 动态渲染，避免静态文件抢在函数之前命中
  rmSync(join(distDir, "index.html"), { force: true });
  console.log("[build-workers] 静态资源已同步至 dist/");
} catch (e) {
  console.warn("[build-workers] 静态资源同步跳过:", e?.message);
}

// 生成部署提示
writeFileSync(
  join(outDir, "DEPLOY.txt"),
  [
    "Cloudflare Workers 部署步骤",
    "",
    "1. 创建 D1 数据库",
    "   npx wrangler d1 create edgerelay-db",
    "   → 把返回的 database_id 填入 wrangler.toml 的 [[d1_databases]]",
    "",
    "2. 初始化表结构",
    "   npx wrangler d1 execute edgerelay-db --remote --file=db/d1/0000_kv_store.sql",
    "",
    "3. 配置密钥",
    "   npx wrangler secret put ENCRYPTION_KEY",
    "   npx wrangler secret put SESSION_SECRET",
    "",
    "4. 部署",
    "   npx wrangler deploy",
    "",
  ].join("\n"),
  "utf8",
);
