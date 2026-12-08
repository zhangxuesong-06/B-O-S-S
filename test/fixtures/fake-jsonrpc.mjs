/**
 * 合成 JSON-RPC 传输（T04/T05 夹具）。
 *
 * 记录客户端请求、通知和服务端请求回执；可主动发出服务端请求或通知。
 * 不连接真实进程，用于固定应答与重号路由测试。
 */
export class FakeJsonRpcTransport {
  constructor(name) {
    this.name = name;
    this.requests = [];
    this.notifications = [];
    this.serverResponses = [];
    this.requestHandlers = [];
    this.notificationHandlers = [];
    this.closed = false;
    this.counts = { turn: 0, session: 0 };
  }

  async request(method, params) {
    this.requests.push({ method, params });
    switch (method) {
      case "initialize":
        return { userAgent: `fake-${this.name}`, protocolVersion: 1 };
      case "thread/start":
        return { thread: { id: `thr_${this.name}` } };
      case "thread/resume":
        return { thread: { id: params?.threadId ?? `thr_${this.name}` } };
      case "turn/start": {
        this.counts.turn += 1;
        return { turn: { id: `turn_${this.name}_${this.counts.turn}` } };
      }
      case "turn/interrupt":
        return {};
      case "session/new": {
        this.counts.session += 1;
        return { sessionId: `native_${this.name}_${this.counts.session}` };
      }
      case "session/load":
        return { sessionId: params?.sessionId ?? `native_${this.name}` };
      case "session/set_config_option":
        return {
          configOptions: [{ id: "model", currentValue: params?.value }],
        };
      case "session/prompt":
        return { stopReason: "end_turn" };
      default:
        return {};
    }
  }

  notify(method, params) {
    this.notifications.push({ method, params });
  }

  onRequest(handler) {
    this.requestHandlers.push(handler);
    return () => {
      this.requestHandlers = this.requestHandlers.filter(
        (candidate) => candidate !== handler,
      );
    };
  }

  onNotification(handler) {
    this.notificationHandlers.push(handler);
    return () => {
      this.notificationHandlers = this.notificationHandlers.filter(
        (candidate) => candidate !== handler,
      );
    };
  }

  /** 发出服务端请求并等待适配器回传结果。 */
  async emitServerRequest(id, method, params) {
    const responses = await Promise.all(
      this.requestHandlers.map((handler) => handler({ id, method, params })),
    );
    const response = responses[0];
    this.serverResponses.push({ id, method, params, response });
    return response;
  }

  emitNotification(method, params) {
    for (const handler of this.notificationHandlers) {
      handler({ method, params });
    }
  }

  async close() {
    this.closed = true;
  }
}

/** 读取下一个事件；超时按失败处理，避免测试挂死。 */
export async function nextEvent(iterable, label, timeoutMs = 3000) {
  const iterator = iterable[Symbol.asyncIterator]();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), timeoutMs);
  });
  try {
    const result = await Promise.race([iterator.next(), timeout]);
    if (result.done) throw new Error(`event stream closed: ${label}`);
    return result.value;
  } finally {
    clearTimeout(timer);
  }
}

export function loadJsonLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}
