/** 成员请求的原始内容与分类（T12）。 */

import type { RequestKind, RequestRef, Route } from "../core/contracts.js";

export interface OriginalRequest {
  kind: RequestKind;
  text: string;
  command?: string | null;
  scope?: string | null;
  nativeId?: string | null;
}

export function makeRequestRef(
  route: Route,
  kind: RequestKind,
  connectionEpoch: number,
  nativeId: string,
): RequestRef {
  return { ...route, kind, connectionEpoch, nativeId };
}

export function classifyRequest(original: OriginalRequest): RequestKind {
  return original.kind;
}
