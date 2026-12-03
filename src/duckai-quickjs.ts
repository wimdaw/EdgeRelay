/**
 * Duck.ai 挑战求解（QuickJS/WASM 后端）
 *
 * 背景：
 *   duck.ai 的 /duckchat/v1/chat 要求带 x-vqd-hash-1，其值是上游下发的一段
 *   混淆 JS 的执行结果（server_hashes / client_hashes / meta.debug）。这段脚本
 *   每次请求都不同，只能真实执行才能算出正确的 debug 校验值——静态构造会被
 *   上游以 400 ERR_BAD_REQUEST 拒绝。
 *
 * 为什么需要这个模块：
 *   - EdgeOne 是 Node 运行时，可以直接 new Function 执行；
 *   - Cloudflare Workers/Pages 默认禁止从字符串生成代码
 *     （"Code generation from strings disallowed for this context"），
 *     而 Pages 又不接受 unsafe-eval 兼容标志（部署会被直接拒绝）。
 *   因此 Workers 侧改用 QuickJS 编译成的 WASM 解释器：WASM 是预编译字节码，
 *   不触发 V8 的 eval 限制，等价于「自带一个 JS 引擎」。
 *
 * 设计要点：
 *   - QuickJS 实例按需创建、用完即弃，避免跨请求共享可变状态；
 *   - 挑战脚本是 async IIFE，QuickJS 的同步变体不会自动跑微任务队列，
 *     所以用 asyncify 变体 + 手动 executePendingJobs 驱动；
 *   - stubs 仍复用 CHALLENGE_STUBS（提供 document/window/navigator 等伪全局），
 *     只是执行环境从 V8 换成 QuickJS。
 */
import { newQuickJSAsyncWASMModuleFromVariant, type QuickJSAsyncWASMModule } from "quickjs-emscripten-core";
import releaseAsyncVariant from "@jitl/quickjs-wasmfile-release-asyncify";

/** QuickJS 模块只需初始化一次（WASM 编译成本高） */
let modulePromise: Promise<QuickJSAsyncWASMModule> | null = null;

function getQuickJSModule(): Promise<QuickJSAsyncWASMModule> {
  if (!modulePromise) {
    modulePromise = newQuickJSAsyncWASMModuleFromVariant(releaseAsyncVariant);
  }
  return modulePromise;
}

/** QuickJS 里没有 atob/btoa，挑战脚本会用到 */
const BASE64_POLYFILL = `
  globalThis.atob = (s) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    s = String(s).replace(/[^A-Za-z0-9+/]/g, '');
    for (let i = 0; i < s.length; i += 4) {
      const c1 = chars.indexOf(s[i]), c2 = chars.indexOf(s[i + 1]);
      const c3 = chars.indexOf(s[i + 2]), c4 = chars.indexOf(s[i + 3]);
      out += String.fromCharCode((c1 << 2) | (c2 >> 4));
      if (c3 !== -1) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
      if (c4 !== -1) out += String.fromCharCode(((c3 & 3) << 6) | c4);
    }
    return out;
  };
  globalThis.btoa = (s) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < s.length; i += 3) {
      const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
      out += chars[a >> 2];
      out += chars[((a & 3) << 4) | (isNaN(b) ? 0 : b >> 4)];
      out += isNaN(b) ? '=' : chars[((b & 15) << 2) | (isNaN(c) ? 0 : c >> 6)];
      out += isNaN(c) ? '=' : chars[c & 63];
    }
    return out;
  };
  'ok';
`;

/** 微任务驱动上限：挑战脚本正常 1~3 轮就完成，留足余量但不无限循环 */
const MAX_JOB_ROUNDS = 200;
const MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * 在 QuickJS 里执行 stubs + 挑战脚本，返回脚本产出的对象。
 *
 * @param stubs       已注入 UA / HTML_LOOKUP 的伪浏览器环境
 * @param challengeJs 上游下发的挑战脚本（async IIFE 形态）
 */
export async function runChallengeInQuickJS(
  stubs: string,
  challengeJs: string
): Promise<Record<string, unknown>> {
  const QuickJS = await getQuickJSModule();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  const vm = runtime.newContext();

  try {
    await vm.evalCodeAsync(BASE64_POLYFILL);

    // 把结果写进全局变量，再靠 executePendingJobs 推动微任务队列。
    // 不直接 await evalCodeAsync 的返回值，是因为 asyncify 变体下拿到的仍是
    // 未 settle 的 Promise 句柄（dump 出来是 {type:"pending"}）。
    const started = await vm.evalCodeAsync(`
      globalThis.__RESULT__ = undefined;
      globalThis.__DONE__ = false;
      (async function () { "use strict";
${stubs}
        try {
          const v = await (
${challengeJs}
          );
          globalThis.__RESULT__ = JSON.stringify(v);
        } catch (e) {
          globalThis.__RESULT__ = JSON.stringify({ __error: String((e && e.message) || e) });
        }
        globalThis.__DONE__ = true;
      })();
      'started';
    `);
    if (started.error) {
      const detail = vm.dump(started.error);
      started.error.dispose?.();
      throw new Error(`Duck.ai challenge 初始化失败: ${JSON.stringify(detail).slice(0, 200)}`);
    }
    (started as { value: { dispose?: () => void } }).value.dispose?.();

    for (let round = 0; round < MAX_JOB_ROUNDS; round++) {
      await runtime.executePendingJobs();
      const probe = await vm.evalCodeAsync(
        `JSON.stringify({ d: globalThis.__DONE__, r: globalThis.__RESULT__ ?? null })`
      );
      if (probe.error) {
        const detail = vm.dump(probe.error);
        probe.error.dispose?.();
        throw new Error(`Duck.ai challenge 执行异常: ${JSON.stringify(detail).slice(0, 200)}`);
      }
      const probeValue = (probe as { value: { dispose?: () => void } }).value;
      const state = JSON.parse(vm.dump(probeValue as never) as string) as { d: boolean; r: string | null };
      probeValue.dispose?.();

      if (state.d) {
        if (!state.r) throw new Error("Duck.ai challenge 未返回结果");
        const parsed = JSON.parse(state.r) as Record<string, unknown>;
        if (parsed.__error) throw new Error(`Duck.ai challenge 脚本报错: ${parsed.__error}`);
        return parsed;
      }
    }

    throw new Error(`Duck.ai challenge 未在 ${MAX_JOB_ROUNDS} 轮内完成`);
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}
