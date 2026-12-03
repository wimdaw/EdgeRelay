/**
 * esbuild 插件：让 QuickJS 的 WASM 能在 Cloudflare Workers/Pages 里跑起来。
 *
 * 为什么不能用"内联字节 + wasmBinary"：
 *   实测 workerd（wrangler pages dev 与线上一致）完全禁止运行时编译 WASM ——
 *   WebAssembly.compile / instantiate / new WebAssembly.Module 一律报
 *   "Wasm code generation disallowed by embedder"。
 *   唯一允许的是**静态 import 一个 .wasm 文件**：wrangler 在打包期把它预编译成
 *   WebAssembly.Module，运行时直接 new WebAssembly.Instance 即可。
 *
 * 做法：
 *   1. 把 emscripten-module.browser.mjs 的 import.meta.url 换掉 —— Pages 的
 *      _worker.js 里它不是合法绝对 URL，new URL() 会抛 "Invalid URL string."；
 *   2. 把 `@jitl/.../emscripten-module` 重定向到自写 loader：静态 import wasm
 *      拿到预编译 Module，再通过 emscripten 的 instantiateWasm 钩子注入，
 *      完全绕开运行时编译。
 *
 * 配套要求（见 scripts/build-pages.mjs）：wasm 文件必须作为静态资源与
 * _worker.js 同级交付，wrangler 才能解析那条 import。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PKG_DIR = join(root, "node_modules", "@jitl", "quickjs-wasmfile-release-asyncify", "dist");
export const QUICKJS_WASM_PATH = join(PKG_DIR, "emscripten-module.wasm");
const BROWSER_MODULE_PATH = join(PKG_DIR, "emscripten-module.browser.mjs");
/** 产物里 wasm 的相对位置（与 _worker.js 同级） */
export const QUICKJS_WASM_FILENAME = "emscripten-module.wasm";

export function quickjsWasmInlinePlugin() {
  return {
    name: "quickjs-wasm-static",
    setup(build) {
      // 0. `import x from "*.wasm"` 原样保留，交给 wrangler 处理
      build.onResolve({ filter: /\.wasm$/ }, (args) => ({ path: args.path, external: true }));

      // 1. emscripten 主模块：替换 import.meta.url
      build.onLoad({ filter: /emscripten-module\.browser\.mjs$/ }, () => {
        const source = readFileSync(BROWSER_MODULE_PATH, "utf8").replaceAll(
          "import.meta.url",
          JSON.stringify("https://quickjs.invalid/emscripten-module.wasm")
        );
        return { contents: source, loader: "js", resolveDir: dirname(BROWSER_MODULE_PATH) };
      });

      // 2. 自写 loader：静态 import wasm → 预编译 Module → instantiateWasm
      build.onResolve(
        { filter: /^@jitl\/quickjs-wasmfile-release-asyncify\/emscripten-module$/ },
        () => ({ path: "quickjs-emscripten-loader", namespace: "quickjs-wasm" })
      );

      build.onLoad({ filter: /^quickjs-emscripten-loader$/, namespace: "quickjs-wasm" }, () => ({
        contents: `
import factory from ${JSON.stringify(BROWSER_MODULE_PATH)};
import wasmModule from "./${QUICKJS_WASM_FILENAME}";

// workerd 只允许"静态 import 的预编译 WASM"，运行时编译被禁。
// wasmModule 已经是 WebAssembly.Module，直接交给 emscripten 的 instantiateWasm。
export default function (moduleArg = {}) {
  return factory({
    ...moduleArg,
    instantiateWasm(imports, receiveInstance) {
      const instance = new WebAssembly.Instance(wasmModule, imports);
      receiveInstance(instance, wasmModule);
    },
  });
}
`,
        loader: "js",
        resolveDir: root,
      }));
    },
  };
}
