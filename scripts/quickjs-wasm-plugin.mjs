/**
 * esbuild 插件：把 QuickJS 的 WASM 内联进 Pages 产物。
 *
 * 为什么需要：
 *   @jitl/quickjs-wasmfile-release-asyncify 默认用 `fetch()` 加载
 *   emscripten-module.wasm。Cloudflare Pages 的 _worker.js 里没有可用的
 *   静态文件相对路径（fetch 相对 URL 会失败），必须把 WASM 变成字节数组
 *   随脚本一起发布。
 *
 * 做法：
 *   1. 把 `.wasm` 读成 base64，生成一个导出 Uint8Array 的虚拟模块；
 *   2. 把 `@jitl/quickjs-wasmfile-release-asyncify/emscripten-module`
 *      重定向到自写的 loader —— 它调用 emscripten 工厂并注入 wasmBinary。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = join(
  root,
  "node_modules",
  "@jitl",
  "quickjs-wasmfile-release-asyncify",
  "dist",
  "emscripten-module.wasm"
);

export function quickjsWasmInlinePlugin() {
  return {
    name: "quickjs-wasm-inline",
    setup(build) {
      // 1. 虚拟模块：wasm 字节
      build.onResolve({ filter: /^virtual:quickjs-wasm-binary$/ }, () => ({
        path: "quickjs-wasm-binary",
        namespace: "quickjs-wasm",
      }));

      build.onLoad({ filter: /.*/, namespace: "quickjs-wasm" }, () => {
        const base64 = readFileSync(WASM_PATH).toString("base64");
        return {
          contents: `
const B64 = ${JSON.stringify(base64)};
function decode(b64) {
  const bin = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
export const wasmBinary = decode(B64);
export default wasmBinary;
`,
          loader: "js",
          resolveDir: root,
        };
      });

      // 2. 把 emscripten-module 重定向到注入 wasmBinary 的 loader
      build.onResolve({ filter: /^@jitl\/quickjs-wasmfile-release-asyncify\/emscripten-module$/ }, () => ({
        path: "quickjs-emscripten-loader",
        namespace: "quickjs-wasm",
      }));

      build.onLoad({ filter: /^quickjs-emscripten-loader$/, namespace: "quickjs-wasm" }, () => ({
        contents: `
import { wasmBinary } from "virtual:quickjs-wasm-binary";
import factory from "@jitl/quickjs-wasmfile-release-asyncify/dist/emscripten-module.cloudflare.cjs";
export default function (moduleArg = {}) {
  return factory({ ...moduleArg, wasmBinary });
}
`,
        loader: "js",
        resolveDir: root,
      }));
    },
  };
}
