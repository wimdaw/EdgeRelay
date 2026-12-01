/**
 * `ws` 包在 Cloudflare Workers 上的兼容实现
 *
 * Workers 没有 `ws` 那套 Node 事件式 API，客户端 WebSocket 只能通过
 * `fetch(url, { headers: { Upgrade: 'websocket' } })` 升级得到，
 * 再调 `resp.webSocket.accept()` 接管。
 *
 * 本模块提供一个与 `ws` 用法兼容的 WebSocket 类，覆盖项目里实际用到的子集：
 *   - new WebSocket(url, { headers, handshakeTimeout, perMessageDeflate })
 *   - ws.readyState / WebSocket.OPEN / CLOSED / CONNECTING
 *   - ws.send(data, { binary })  （连接未就绪时自动排队）
 *   - ws.on / once / off / removeAllListeners
 *   - ws.close() / ws.terminate()
 *
 * 事件名与 `ws` 一致：open / message / close / error
 */

type Listener = (...args: any[]) => void;

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

export interface WsOptions {
  headers?: Record<string, string>;
  handshakeTimeout?: number;
  perMessageDeflate?: boolean;
  [key: string]: unknown;
}

/** 极简事件发射器，语义对齐 Node 的 EventEmitter 子集 */
class Emitter {
  private listeners = new Map<string, Listener[]>();

  on(event: string, fn: Listener): this {
    const list = this.listeners.get(event) || [];
    list.push(fn);
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, fn: Listener): this {
    const wrap = (...args: any[]) => {
      this.off(event, wrap);
      fn(...args);
    };
    return this.on(event, wrap);
  }

  off(event: string, fn: Listener): this {
    const list = this.listeners.get(event);
    if (!list) return this;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
    return this;
  }

  removeAllListeners(event?: string): this {
    if (event) this.listeners.delete(event);
    else this.listeners.clear();
    return this;
  }

  protected emit(event: string, ...args: any[]): void {
    const list = this.listeners.get(event);
    if (!list || !list.length) return;
    // 复制一份，避免回调里增删监听器影响本轮遍历
    for (const fn of list.slice()) {
      try {
        fn(...args);
      } catch (err) {
        // 单个监听器抛错不应打断其他监听器
        console.error(`[ws-shim] listener error on "${event}":`, err);
      }
    }
  }
}

/**
 * Workers 上原生 WebSocket 只接受 ArrayBuffer / string / ArrayBufferView。
 * `ws` 的第二个参数 { binary: true } 在原生实现里不需要，这里直接忽略。
 */
function toPayload(data: unknown): string | ArrayBuffer | ArrayBufferView {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return data;
  // Uint8Array 之外的 TypedArray 也统一转成 ArrayBufferView
  return String(data);
}

export default class WorkersWebSocket extends Emitter {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;

  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;

  readyState: number = CONNECTING;

  private native: any = null;
  private sendQueue: Array<string | ArrayBuffer | ArrayBufferView> = [];
  private closed = false;

  constructor(url: string, options: WsOptions = {}) {
    super();
    void this.connect(url, options);
  }

  private async connect(url: string, options: WsOptions): Promise<void> {
    const timeoutMs = options.handshakeTimeout ?? 20_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        ...(options.headers || {}),
        Upgrade: 'websocket',
      };

      const resp = await fetch(url, { headers, signal: controller.signal });

      // Workers 通过 resp.webSocket 暴露已升级的连接
      const socket = (resp as any).webSocket;
      if (!socket) {
        throw new Error(`WebSocket upgrade failed: HTTP ${resp.status}`);
      }

      socket.accept();
      this.native = socket;
      this.readyState = OPEN;

      socket.addEventListener('message', (ev: any) => {
        this.emit('message', ev.data);
      });

      socket.addEventListener('close', (ev: any) => {
        this.readyState = CLOSED;
        this.closed = true;
        this.emit('close', ev?.code ?? 1000, ev?.reason ?? '');
      });

      socket.addEventListener('error', (ev: any) => {
        this.emit('error', ev?.error ?? new Error('websocket error'));
      });

      this.emit('open');

      // 冲刷连接建立前排队的消息
      for (const item of this.sendQueue) {
        try {
          this.native.send(item);
        } catch {
          /* 连接已断，丢弃 */
        }
      }
      this.sendQueue = [];
    } catch (err: any) {
      this.readyState = CLOSED;
      this.closed = true;
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
      this.emit('close', 1006, err?.message ?? 'connect failed');
    } finally {
      clearTimeout(timer);
    }
  }

  send(data: unknown, _options?: { binary?: boolean }): void {
    if (this.closed) return;
    const payload = toPayload(data);
    if (this.readyState === OPEN && this.native) {
      try {
        this.native.send(payload);
        return;
      } catch (err: any) {
        this.emit('error', err instanceof Error ? err : new Error(String(err)));
        return;
      }
    }
    this.sendQueue.push(payload);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.readyState = CLOSING;
    try {
      this.native?.close(code, reason);
    } catch {
      /* ignore */
    }
    this.closed = true;
    this.readyState = CLOSED;
  }

  /** `ws` 的 terminate：强制断开，不发关闭帧 */
  terminate(): void {
    if (this.closed) return;
    try {
      this.native?.close(1006, 'terminate');
    } catch {
      /* ignore */
    }
    this.closed = true;
    this.readyState = CLOSED;
  }
}
