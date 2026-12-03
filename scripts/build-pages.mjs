/**
 * scripts/build-pages.mjs
 *
 * 构建 Cloudflare Pages 产物。
 *
 * Pages 的目录约定（Git 集成 / Direct Upload 都适用）：
 *   输出目录/
 *     _worker.js      ← Pages Functions 的 Worker 入口（ESM，default export { fetch }）
 *     assets/...      ← 静态资源
 *     index.html      ← 可选，交给 Worker 动态渲染时不放
 *
 * 与 Workers 部署的区别：
 *   - 入口文件名固定为 `_worker.js`
 *   - 不生成 wrangler.toml 的 main 字段，由 Pages 自动识别
 *   - D1 / 环境变量在 Pages 项目设置里绑定，不写在配置文件
 *
 * 平台适配（Node 专属 API → Workers 版）与 Workers 构建一致：
 *   ws           → src/vendor/ws-workers.ts
 *   src/smtp.ts  → src/smtp-workers.ts
 *   vendor/deflate → vendor/deflate-workers.ts
 */
import { mkdirSync, rmSync, readFileSync, cpSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import {
  quickjsWasmInlinePlugin,
  QUICKJS_WASM_PATH,
  QUICKJS_WASM_FILENAME,
} from "./quickjs-wasm-plugin.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "dist-pages");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

console.log("[build-pages] 开始编译 Cloudflare Pages 产物...");

const aliasPlugin = {
  name: "cf-platform-alias",
  setup(build) {
    // ws → Pages 运行时原生 WebSocket 兼容层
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
    build.onResolve({ filter: /^@edgeone\/.*$/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

await esbuild.build({
  entryPoints: [join(root, "src", "cloudflare-entry.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  mainFields: ["module", "main"],
  conditions: ["workerd", "worker", "browser"],
  external: ["node:*", "cloudflare:*", "wreq-js", "@wreq-js/*", "@edgeone/*"],
  plugins: [aliasPlugin, quickjsWasmInlinePlugin()],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  // Pages 要求入口文件名固定为 _worker.js
  outfile: join(outDir, "_worker.js"),
  logLevel: "warning",
  sourcemap: false,
  minify: true,
});

const size = readFileSync(join(outDir, "_worker.js")).length;
console.log(`[build-pages] 编译完成: dist-pages/_worker.js (${(size / 1024).toFixed(1)} KiB)`);

/*
 * QuickJS 的 WASM 必须与 _worker.js 同级交付：
 * workerd 禁止运行时编译 wasm，只接受静态 import 的预编译模块，
 * 而那条 import 由 wrangler 在部署时按相对路径解析。
 */
cpSync(QUICKJS_WASM_PATH, join(outDir, QUICKJS_WASM_FILENAME));
console.log(`[build-pages] QuickJS wasm 已随产物交付: ${QUICKJS_WASM_FILENAME}`);

// 残留检查
const code = readFileSync(join(outDir, "_worker.js"), "utf8");
const suspicious = [];
for (const mod of ["node:tls", "node:zlib", "node:net", "node:dns", "node:fs"]) {
  if (code.includes(`"${mod}"`) || code.includes(`'${mod}'`)) suspicious.push(mod);
}
if (suspicious.length) {
  console.warn(`[build-pages] 提示：产物中引用 ${suspicious.join(", ")}`);
  console.warn("  这些均为动态 import + try/catch 降级路径，由 nodejs_compat 兜底。");
}

// 同步静态资源
try {
  cpSync(join(root, "public"), outDir, { recursive: true });
  // 根 index.html 交给 Worker 动态渲染（做 SEO 与品牌注入），
  // 避免静态文件在 Functions 之前命中
  const rootHtml = join(outDir, "index.html");
  if (existsSync(rootHtml)) rmSync(rootHtml, { force: true });
  console.log("[build-pages] 静态资源已同步");
} catch (e) {
  console.warn("[build-pages] 静态资源同步跳过:", e?.message);
}

writeFileSync(
  join(outDir, "DEPLOY.txt"),
  [
    "Cloudflare Pages 部署",
    "",
    "方式一：Direct Upload（CI 用）",
    "  npx wrangler pages deploy dist-pages --project-name=relay-ai --branch=pages",
    "",
    "方式二：Git 集成（控制台连接仓库）",
    "  Build command:      npm run build:pages",
    "  Build output dir:   dist-pages",
    "",
    "项目设置里需绑定：",
    "  D1 数据库   DB   → edgerelay-db",
    "  环境变量    ENCRYPTION_KEY / SESSION_SECRET / BILLING_CURRENCY",
    "",
  ].join("\n"),
  "utf8",
);
