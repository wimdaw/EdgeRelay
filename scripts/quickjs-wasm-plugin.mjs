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
 *   2. 用 esbuild 的 `alias` 把 `@jitl/.../emscripten-module` 指向
 *      自写的 loader —— 它调用 emscripten 工厂并注入 wasmBinary。
 *
 * 注意 emscripten 工厂的导出形态：
 *   emscripten-module.mjs 默认导出工厂函数；.cjs 版本是 module.exports = factory
 *   （同时挂了 .default）。esbuild 在 platform:neutral 下对 CJS 的 default
 *   互操作容易把工厂当成普通对象，所以这里直接读 .mjs 版本。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PKG_DIR = join(root, "node_modules", "@jitl", "quickjs-wasmfile-release-asyncify", "dist");
const WASM_PATH = join(PKG_DIR, "emscripten-module.wasm");

export function quickjsWasmInlinePlugin() {
  return {
    name: "quickjs-wasm-inline",
    setup(build) {
      // 1. 虚拟模块：wasm 字节（base64 内联，避免运行时 fetch）
      build.onResolve({ filter: /^virtual:quickjs-wasm-binary$/ }, () => ({
        path: "quickjs-wasm-binary",
        namespace: "quickjs-wasm",
      }));

      // 注意过滤器必须精确匹配路径：esbuild 按注册顺序取第一个命中的 onLoad，
      // 用 /.*/ 会把下面自写 loader 也当成 wasm 字节返回（产物里退化成
      // default 导出 Uint8Array，运行时抛 "t is not a function"）。
      build.onLoad({ filter: /^quickjs-wasm-binary$/, namespace: "quickjs-wasm" }, () => {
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

      // 2. 自写 loader：注入 wasmBinary 后调用 emscripten 工厂
      build.onResolve(
        { filter: /^@jitl\/quickjs-wasmfile-release-asyncify\/emscripten-module$/ },
        () => ({ path: "quickjs-emscripten-loader", namespace: "quickjs-wasm" })
      );

      build.onLoad({ filter: /^quickjs-emscripten-loader$/, namespace: "quickjs-wasm" }, () => ({
        contents: `
import { wasmBinary } from "virtual:quickjs-wasm-binary";
import factory from ${JSON.stringify(join(PKG_DIR, "emscripten-module.browser.mjs"))};
// browser 变体没有 node:fs / node:module 依赖，且支持通过 wasmBinary 注入字节。
// 不要换成 emscripten-module.mjs：它在 Node 检测分支里 import("node:module")，
// Pages 产物中会残留无法解析的 Node 依赖。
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
