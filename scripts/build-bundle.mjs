/**
 * scripts/build-bundle.mjs
 * 使用 esbuild 打包云函数 bundle 到 cloud-functions/[[default]].js，
 * 并在 .edgeone/routes.json 中强制注入 ap-tokyo 节点与 120s 超时配置。
 */
import { mkdirSync, readFileSync, cpSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "cloud-functions");
const distDir = join(root, "dist");
const publicDir = join(root, "public");
const eoDir = join(root, ".edgeone");

mkdirSync(outDir, { recursive: true });
mkdirSync(distDir, { recursive: true });
mkdirSync(eoDir, { recursive: true });

console.log("[build-bundle] 开始编译 EdgeOne 云函数 bundle...");

await esbuild.build({
  entryPoints: [join(root, "src", "edgeone-entry.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  // @edgeone/pages-blob 必须打进 bundle：EdgeOne 只在「上传的函数文件」里把
  // {{PAGES_BLOB_DEPLOY_CREDENTIAL}} 替换成平台凭据。如果把它列为 external，
  // 产物里就只剩裸 import，占位符不在文件里，运行时 getStore() 拿不到凭据会抛
  // MISSING_ENVIRONMENT（见 edgeone.json 的 externalNodeModules 也不要加回来）。
  external: ["wreq-js", "@wreq-js/binding-linux-x64-gnu"],
  // ws 是 CommonJS 包，打包进 ESM 后其内部 require("stream"/"http"/...) 会变成
  // esbuild 的动态 require 桩并在纯 ESM 环境抛错。注入 createRequire 让这些
  // Node 内置模块在 EdgeOne Node 运行时正常解析。
  banner: {
    js: "import { createRequire as __edgeRelayCreateRequire } from 'node:module'; const require = __edgeRelayCreateRequire(import.meta.url);",
  },
  outfile: join(outDir, "[[default]].js"),
  logLevel: "warning",
  sourcemap: false,
  minify: true,
});

const bundlePath = join(outDir, "[[default]].js");
const bundleSource = readFileSync(bundlePath, "utf8");
const bundleSize = bundleSource.length;
console.log(`[build-bundle] 编译完成！产物路径: cloud-functions/[[default]].js (大小: ${(bundleSize / 1024).toFixed(1)} KiB)`);

// 部署期凭据注入检查：EdgeOne 只替换函数文件里的占位符，所以产物必须自带 SDK 与占位符。
// 这里在构建阶段就失败，避免又部署出一个「能跑 /health、但所有存储接口 500」的版本。
{
  const problems = [];
  if (bundleSource.includes("@edgeone/pages-blob")) {
    problems.push("产物里仍有裸 import \"@edgeone/pages-blob\"（被当成 external 了）");
  }
  if (!bundleSource.includes("PAGES_BLOB_DEPLOY_CREDENTIAL")) {
    problems.push("产物里没有 PAGES_BLOB_DEPLOY_CREDENTIAL 占位符，平台无法注入 Blob 凭据");
  }
  const edgeoneConfig = JSON.parse(readFileSync(join(root, "edgeone.json"), "utf8"));
  if ((edgeoneConfig.cloudFunctions?.externalNodeModules || []).includes("@edgeone/pages-blob")) {
    problems.push("edgeone.json 的 externalNodeModules 又把 @edgeone/pages-blob 加回来了");
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`[build-bundle] ✗ ${p}`);
    process.exit(1);
  }
  console.log("[build-bundle] ✓ Blob SDK 已内联，占位符可由平台注入");
}

// 1. 同步静态资产到 dist/，兼容 EdgeOne 控制台默认的 dist 输出目录
// 根 index.html 必须排除：否则 EdgeOne 的 filesystem 规则会优先命中静态文件，
// 绕过函数里的动态 SEO 渲染，导致首页先闪一下默认站点名再被前端改写。
cpSync(publicDir, distDir, { recursive: true });
rmSync(join(distDir, "index.html"), { force: true });
console.log("[build-bundle] 已同步静态资产至 dist/ 目录（根 index.html 交给函数动态渲染）");

// 2. 关键：强制生成 .edgeone/routes.json，在 conf 块中写入 ap-tokyo 与 maxDuration: 120
// 这是 EdgeOne 底层部署器解析节点调度与超时策略的最高优先级来源
const routesConfig = {
  version: 3,
  routes: [
    { src: "^/$", "server-name": "api-node" },
    { handle: "filesystem" },
    { src: "^/(.*)$", "server-name": "api-node" },
  ],
  conf: {
    cloudFunctions: {
      maxDuration: 120,
      regions: {
        overseas: ["ap-tokyo"],
      },
    },
  },
};

writeFileSync(join(eoDir, "routes.json"), JSON.stringify(routesConfig, null, 2), "utf8");
console.log(`[build-bundle] 已生成 .edgeone/routes.json，锁定 ap-tokyo 节点与 120s 超时`);
