import { createHash, randomBytes } from "node:crypto";

import type { Surface } from "./config";

/**
 * What the dispatcher needs from one studio surface (docs, canvas, prompt):
 * its request events, its annotation store, and the first message a thread
 * gets. The pending rule, the thread lookup, the t3 calls and the backoff stay
 * in dispatcher.ts and are the same for every surface.
 */

/** The annotation fields the dispatcher reads. Docs, canvas and Prompt Kit annotations all have them. */
export type AnnotationReply = { id: string; author: string; body: string; createdAt?: string };
export type AnnotationThread = { id: string; title?: string };
export type Annotation = {
  id: string;
  body: string;
  intent: string;
  /** `open` means not yet handled. Canvas adds `applied`, which counts as handled. */
  status: string;
  createdAt?: string;
  replies?: AnnotationReply[];
  thread?: AnnotationThread;
};

export type AnnotationChange = "created" | "replied" | "resolved" | "thread";

export type SourceEvent =
  /** The stream is connected. The dispatcher scans, because no stream replays. */
  | { kind: "open" }
  /** One annotation changed on `target`. `actor` is the writer, when the surface reports one. */
  | { kind: "annotation"; target: string; annotationId: string; intent: string; change: AnnotationChange; actor?: string }
  /** Something on `target` changed with no annotation detail, such as a file written outside the API. */
  | { kind: "touched"; target: string };

export type RequestFacts = {
  kind: "created" | "replied";
  /** The source's own key for a page, board or prompt. */
  target: string;
  title: string;
  annotationId: string;
  /** The delivery's identity on the annotation: `request`, or the id of the newest human reply it carries. */
  delivered: string;
  text: string;
  /** Proves that the dispatcher sent this turn. See `newKey`. */
  key?: string;
};

export interface Source {
  /** Log prefix, queue namespace and thread title suffix. */
  readonly surface: Surface;
  /** The T3 project that owns this surface's targets. */
  readonly t3Project: string;
  /** One stream connection: re-reads the endpoint and token, yields `open` first. Returns when the stream closes. */
  events(signal: AbortSignal): AsyncGenerator<SourceEvent>;
  /** Every target to scan for pending requests. */
  targets(): Promise<string[]>;
  /** Optional lookup outside the delivery queue. Return undefined when ready, or resolve false when absent. */
  prepareTarget?(target: string, signal: AbortSignal): Promise<boolean> | undefined;
  annotations(target: string): Promise<Annotation[]>;
  /** The page, board or prompt title: the thread title. */
  title(target: string): Promise<string>;
  /** Binds the annotation to a T3 thread. */
  setThread(target: string, annotationId: string, thread: AnnotationThread): Promise<void>;
  /** Posts a `system` reply on the annotation. */
  reply(target: string, annotationId: string, body: string): Promise<void>;
  /** The thread's message: the first step, where the request is, and how to answer. */
  message(facts: RequestFacts): string;
}

/** `session_id` or `actor` on every write, so a surface that reports actors lets the dispatcher skip its own events. */
export const DISPATCHER_ACTOR = "dispatcher";
/** Author of the dispatcher's replies. Every studio renders "system" and "agent" as non-human. */
export const SYSTEM_AUTHOR = "system";

const REQUEST_LINE = "Request:";
/** The exact separator between dispatcher turn metadata and the request body, including historical turns. */
export const REQUEST_DELIMITER = `\n${REQUEST_LINE}\n`;

/** The message line that names the target. With the thread title's surface suffix, it is how the dispatcher finds a target's thread in T3. */
export function targetLine(target: string): string {
  return `Target: ${target}`;
}

/** The message lines that identify one delivery. After a restart the dispatcher looks for them in the thread to tell whether the turn landed. */
export function turnHeader(facts: Pick<RequestFacts, "annotationId" | "target" | "delivered">): string[] {
  return [`Annotation: ${facts.annotationId}`, targetLine(facts.target), `Delivery: ${facts.delivered}`];
}

/** What happened, in one line. `noun` names the kind of target. */
export function requestLead(facts: RequestFacts, noun: string): string {
  const verb = facts.kind === "created" ? "filed a request" : "replied";
  return `A human ${verb} on the ${noun} "${facts.title}" (${facts.target}).`;
}

/**
 * A key for one delivery. The turn carries it, and the `Sending` marker
 * carries only its check. Nobody can write the key before the turn is out, so
 * a turn with the right key is one that the dispatcher sent.
 */
export function newKey(): string {
  return randomBytes(16).toString("hex");
}

export function checkOf(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

/** The key that a turn carries right under its header, or null. A title or a request text can hold a key line too. */
export function keyIn(turn: string): string | null {
  return /^Delivery: .*\nKey: ([0-9a-f]{32})$/m.exec(turn)?.[1] ?? null;
}

/** The lines every thread message ends with. */
export function messageTail(facts: RequestFacts, where: string[]): string[] {
  return [
    "Replies with author \"agent\" stay in the studio and are not sent back to this thread. A human reply on the annotation reaches this thread as a new message.",
    "If your harness does not set T3CODE_THREAD_ID (Codex does not), pass this thread's id as thread_id to canvas_open, docs_begin or prompts_begin, so the action log joins your edits to this thread.",
    "",
    ...turnHeader(facts),
    ...(facts.key ? [`Key: ${facts.key}`] : []),
    ...where,
    REQUEST_LINE,
    facts.text,
  ];
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly route: string,
    detail: string,
  ) {
    super(`${method} ${route} -> ${status} ${detail}`);
  }
}

/**
 * One JSON request. `route` names the request in errors and must hold no
 * secret: the token goes only in `headers`.
 */
export async function requestJson<T>(
  url: string,
  route: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = init.method ?? "GET";
  const headers = { ...init.headers, ...(init.body === undefined ? {} : { "content-type": "application/json" }) };
  const response = await fetch(url, { method, headers, signal: init.signal, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new RequestError(response.status, method, route, text.slice(0, 300));
  }
  return (await response.json()) as T;
}

/**
 * An SSE stream as parsed JSON payloads. Yields `null` once when the server's
 * first frame arrives (the open signal), then each unnamed `data:` frame.
 * Named frames (connected, keepalive) and non-JSON data are skipped.
 */
export async function* sseJson(url: string, route: string, headers: Record<string, string>, signal: AbortSignal): AsyncGenerator<unknown> {
  const response = await fetch(url, { headers: { ...headers, accept: "text/event-stream" }, signal });
  if (!response.ok || !response.body) {
    throw new RequestError(response.status, "GET", route, (await response.text().catch(() => "")).slice(0, 300));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let endedWithCR = false;
  let opened = false;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      const text = decoder.decode(chunk.value, { stream: true });
      if (!text) continue;
      // A trailing CR already ended the line. Skip the LF if its pair arrives in this chunk.
      const start = endedWithCR && text.startsWith("\n") ? 1 : 0;
      endedWithCR = text.endsWith("\r");
      buffered += text.slice(start).replace(/\r\n?/g, "\n");
      let boundary: number;
      while ((boundary = buffered.indexOf("\n\n")) !== -1) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        if (!opened) {
          opened = true;
          yield null;
        }
        const payload = parseFrame(frame);
        if (payload !== undefined) yield payload;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parseFrame(frame: string): unknown {
  const data: string[] = [];
  let eventType = "";
  for (const line of frame.split("\n")) {
    if (line === "event" || line.startsWith("event:")) eventType = line.slice(6).replace(/^ /, "");
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (eventType) return undefined;
  const text = data.join("\n").trimStart();
  if (!text.startsWith("{")) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
