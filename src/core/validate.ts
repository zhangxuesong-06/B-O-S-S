/**
 * 信封校验与逐行解码（T01）。
 *
 * `assertEnvelope` 把适配器或存储读出的未知值收紧成 `PublicEvent`。
 * `NdjsonFramer` 把任意分片的字节流还原成完整的 NDJSON 消息；UTF-8
 * 多字节字符、CRLF、BOM 与坏 JSON 都有明确行为。
 */

import { StringDecoder } from "node:string_decoder";

import type {
  EventChannel,
  EventOrigin,
  PublicEvent,
  RequestKind,
  RequestRef,
  Route,
} from "./contracts.js";

export class ContractError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = "ContractError";
    this.code = code;
    this.path = path;
  }
}

function fail(code: string, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requiredRecord = (
  value: unknown,
  path: string,
): Record<string, unknown> =>
  isRecord(value) ? value : fail("ERR_TYPE", path, "must be an object");

const requiredString = (value: unknown, path: string): string => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "string") fail("ERR_TYPE", path, "must be a string");
  if (value.length === 0) fail("ERR_REQUIRED_FIELD", path, "must not be empty");
  return value;
};

const requiredInteger = (
  value: unknown,
  path: string,
  minimum: number,
): number => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail("ERR_TYPE", path, "must be an integer");
  }
  if (value < minimum) {
    fail("ERR_RANGE", path, `must be >= ${minimum}`);
  }
  return value;
};

const ORIGINS: ReadonlySet<string> = new Set([
  "user",
  "lead",
  "member",
  "scheduler",
  "host",
]);

const isOrigin = (value: unknown): value is EventOrigin =>
  typeof value === "string" && ORIGINS.has(value);

export function assertRoute(value: unknown, path = "route"): Route {
  const record = requiredRecord(value, path);
  return {
    projectId: requiredString(record.projectId, `${path}.projectId`),
    runId: requiredString(record.runId, `${path}.runId`),
    revision: requiredInteger(record.revision, `${path}.revision`, 1),
    nodeId: requiredString(record.nodeId, `${path}.nodeId`),
    attemptId: requiredString(record.attemptId, `${path}.attemptId`),
    sessionId: requiredString(record.sessionId, `${path}.sessionId`),
  };
}

export function assertRequestRef(
  value: unknown,
  path = "requestRef",
): RequestRef {
  const record = requiredRecord(value, path);
  const route = assertRoute(record, path);
  const kind = requiredString(record.kind, `${path}.kind`);
  if (kind !== "ask" && kind !== "permit") {
    fail("ERR_REQUEST_KIND", `${path}.kind`, "must be 'ask' or 'permit'");
  }
  return {
    ...route,
    kind,
    connectionEpoch: requiredInteger(
      record.connectionEpoch,
      `${path}.connectionEpoch`,
      0,
    ),
    nativeId: requiredString(record.nativeId, `${path}.nativeId`),
  };
}

/**
 * 原生请求的稳定键。原生编号不跨连接唯一，因此键必须包含完整路由、
 * 连接代次与请求种类；两个会话都用 7 时得到两个不同的键。
 */
export function requestKey(ref: RequestRef): string {
  const value = assertRequestRef(ref, "requestRef");
  return JSON.stringify([
    value.projectId,
    value.runId,
    value.revision,
    value.nodeId,
    value.attemptId,
    value.sessionId,
    value.kind,
    value.connectionEpoch,
    value.nativeId,
  ]);
}

const ROUTE_FIELDS = [
  "projectId",
  "runId",
  "revision",
  "nodeId",
  "attemptId",
  "sessionId",
] as const;

const sameRoute = (left: Route, right: Route): boolean =>
  ROUTE_FIELDS.every((field) => left[field] === right[field]);

const assertChannel = (value: unknown, path: string): EventChannel => {
  const record = requiredRecord(value, path);
  const kind = requiredString(record.kind, `${path}.kind`);
  if (kind === "project") {
    for (const field of [
      "runId",
      "revision",
      "nodeId",
      "attemptId",
      "sessionId",
      "route",
    ]) {
      if (field in record) {
        fail(
          "ERR_CHANNEL_SHAPE",
          `${path}.${field}`,
          "project channel carries only projectId",
        );
      }
    }
    return {
      kind: "project",
      projectId: requiredString(record.projectId, `${path}.projectId`),
    };
  }
  if (kind === "attempt") {
    return { kind: "attempt", route: assertRoute(record.route, `${path}.route`) };
  }
  return fail("ERR_CHANNEL_KIND", `${path}.kind`, "must be 'project' or 'attempt'");
};

/** 请求与许可事件必须带原调用引用；映射给出引用的请求种类。 */
const requestKindFor = (kind: string): RequestKind | "any" | null => {
  switch (kind) {
    case "request.ask":
    case "request.answer":
      return "ask";
    case "permission.request":
    case "permission.decision":
      return "permit";
    case "request.expired":
    case "permission.expired":
    case "request.created":
      return "any";
    default:
      return null;
  }
};

const requiresRequestRef = (kind: string): boolean =>
  kind.startsWith("request.") || kind.startsWith("permission.");

export function assertEnvelope(value: unknown): PublicEvent {
  const record = requiredRecord(value, "$");
  const eventId = requiredString(record.eventId, "eventId");
  const seq = requiredInteger(record.seq, "seq", 0);
  const time = requiredString(record.time, "time");
  if (Number.isNaN(Date.parse(time))) {
    fail("ERR_TIME", "time", "must be an ISO-8601 parseable timestamp");
  }
  if (!isOrigin(record.origin)) {
    fail("ERR_ORIGIN", "origin", "must be user, lead, member, scheduler or host");
  }
  const origin = record.origin;
  const kind = requiredString(record.kind, "kind");
  const payload = requiredRecord(record.payload, "payload");
  const channel = assertChannel(record.channel, "channel");

  if (requiresRequestRef(kind)) {
    if (channel.kind !== "attempt") {
      fail(
        "ERR_CHANNEL_ROUTE",
        "channel",
        "request and permission events belong to an attempt session",
      );
    }
    const ref = assertRequestRef(payload.requestRef, "payload.requestRef");
    if (!sameRoute(ref, channel.route)) {
      fail(
        "ERR_REQUEST_SCOPE",
        "payload.requestRef",
        "must repeat the event channel route exactly",
      );
    }
    const expected = requestKindFor(kind);
    if (expected !== null && expected !== "any" && ref.kind !== expected) {
      fail(
        "ERR_REQUEST_KIND",
        "payload.requestRef.kind",
        `${kind} requires a '${expected}' request`,
      );
    }
  } else if (payload.requestRef !== undefined) {
    const ref = assertRequestRef(payload.requestRef, "payload.requestRef");
    if (channel.kind !== "attempt" || !sameRoute(ref, channel.route)) {
      fail(
        "ERR_REQUEST_SCOPE",
        "payload.requestRef",
        "must repeat the event channel route exactly",
      );
    }
  }

  return { eventId, channel, seq, time, origin, kind, payload };
}

const MAX_LINE_CHARS = 16 * 1024 * 1024;

/**
 * 逐行 NDJSON 解码器。`push` 接受任意分片的字符串或字节；只有完整行
 * 才回调，跨分片的多字节 UTF-8 字符由 StringDecoder 保留。
 *
 * - 首个内容前的 UTF-8 BOM 被剥掉。
 * - CRLF 与空行被接受，空行不产生值。
 * - 非法 JSON 抛 `ContractError`，code 为 `ERR_EVENT_JSON`，path 为行号。
 * - 超长行抛 `ERR_EVENT_TOO_LARGE`，不会无限缓存。
 */
export class NdjsonFramer {
  readonly #onValue: (value: unknown) => void;
  readonly #decoder = new StringDecoder("utf8");
  #buffer = "";
  #lineNo = 0;
  #started = false;
  #ended = false;

  constructor(onValue: (value: unknown) => void) {
    this.#onValue = onValue;
  }

  push(chunk: string | Uint8Array): void {
    if (this.#ended) fail("ERR_FRAMER_CLOSED", "$", "push after end()");
    const text =
      typeof chunk === "string" ? chunk : this.#decoder.write(chunk);
    this.#append(text, false);
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#append(this.#decoder.end(), true);
    if (this.#buffer.length > 0) {
      this.#emitLine(this.#buffer);
      this.#buffer = "";
    }
  }

  #append(text: string, final: boolean): void {
    this.#buffer += text;
    if (!this.#started && this.#buffer.length > 0) {
      this.#started = true;
      if (this.#buffer.charCodeAt(0) === 0xfeff) {
        this.#buffer = this.#buffer.slice(1);
      }
    }
    let newline = this.#buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + 1);
      this.#emitLine(line);
      newline = this.#buffer.indexOf("\n");
    }
    if (!final && this.#buffer.length > MAX_LINE_CHARS) {
      fail(
        "ERR_EVENT_TOO_LARGE",
        `line ${this.#lineNo + 1}`,
        `exceeds ${MAX_LINE_CHARS} characters without a newline`,
      );
    }
  }

  #emitLine(rawLine: string): void {
    this.#lineNo += 1;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      fail("ERR_EVENT_JSON", `line ${this.#lineNo}`, detail);
    }
    this.#onValue(parsed);
  }
}

/** 一次性解码若干分片，返回全部 NDJSON 值。 */
export function decodeNdjsonChunks(
  chunks: Iterable<string | Uint8Array>,
): unknown[] {
  const values: unknown[] = [];
  const framer = new NdjsonFramer((value) => values.push(value));
  for (const chunk of chunks) framer.push(chunk);
  framer.end();
  return values;
}
