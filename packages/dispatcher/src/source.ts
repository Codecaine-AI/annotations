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

const REPLY_INSTRUCTIONS = 'Replies with author "agent" stay in the studio and are not sent back to this thread. A human reply on the annotation reaches this thread as a new message.';
const THREAD_ID_INSTRUCTIONS = "If your harness does not set T3CODE_THREAD_ID (Codex does not), pass this thread's id as thread_id to canvas_open, docs_begin or prompts_begin, so the action log joins your edits to this thread.";
const TURN_INTRO = /^(?:Call (?:canvas|docs|prompts)_capabilities first [^\n]*|Load the (?:canvas|docs-system|prompt-kit) skill before you start\.)\n\nA human (?:filed a request|replied) on the (board|docs page|prompt) "/;
const TURN_GUIDANCE = new Map([
  ["board", /" \(([^\n]+)\)\.\nOpen the board with canvas_open [^\n]*\n/g],
  ["docs page", /" \(([^\n]+)\)\.\nRead the page with the docs MCP tools,[^\n]*\n(?:To reply, [^\n]*\nWhen the request is done, [^\n]*\n)?/g],
  ["prompt", /" \(([^\n]+)\)\.\nFind the prompt with prompts_discover[^\n]*\n/g],
]);
const HEADER = /^(Annotation: [^\n]+\nTarget: [^\n]+\nDelivery: [^\n]+)(?=\n|$)/;
const TURN_BOUNDARY = `\n${REPLY_INSTRUCTIONS}\n${THREAD_ID_INSTRUCTIONS}\n\n`;
const TURN_LOCATION = /^(?:Page: [^\n]+|Board: [^\n]+(?:\nFile: [^\n]+)?|Prompt: [^\n]+(?:\nProject root: [^\n]+)?)$/;

/** Reads the identity from a single complete formatter boundary, or a plain historical header. */
export function turnHeaderLines(turn: string): string[] {
  const intro = TURN_INTRO.exec(turn);
  if (!intro) return HEADER.exec(turn)?.[1]?.split("\n") ?? [];

  const guidance = TURN_GUIDANCE.get(intro[1] ?? "");
  if (!guidance) return [];
  const afterIntro = turn.slice(intro[0].length);
  let header: string[] = [];
  // A title or body can quote even a complete boundary. Without the exact
  // expected turn, multiple valid interpretations cannot identify a delivery.
  for (const closing of afterIntro.matchAll(guidance)) {
    const target = closing[1];
    if (!target) continue;
    const boundary = closing.index + closing[0].length - 1;
    if (!afterIntro.startsWith(TURN_BOUNDARY, boundary)) continue;
    const tail = afterIntro.slice(boundary + TURN_BOUNDARY.length);
    const end = tail.indexOf(REQUEST_DELIMITER);
    if (end < 0) continue;
    const identity = HEADER.exec(tail)?.[1];
    if (!identity || !TURN_LOCATION.test(tail.slice(identity.length + 1, end))) continue;
    const fields = identity.split("\n");
    if (fields[1] !== targetLine(target)) continue;
    if (header.length) return [];
    header = fields;
  }
  return header;
}

/** The message line that names the target. With the thread title's surface suffix, it is how the dispatcher finds a target's thread in T3. */
export function targetLine(target: string): string {
  return `Target: ${target}`;
}

/** The message lines that identify one delivery. After a restart the dispatcher looks for them in the thread to tell whether the turn landed. */
export function turnHeader(facts: Pick<RequestFacts, "annotationId" | "target" | "delivered">): string[] {
  return [`Annotation: ${facts.annotationId}`, targetLine(facts.target), `Delivery: ${facts.delivered}`];
}

/** The lines every thread message ends with. */
export function messageTail(facts: RequestFacts, where: string[]): string[] {
  return [
    REPLY_INSTRUCTIONS,
    THREAD_ID_INSTRUCTIONS,
    "",
    ...turnHeader(facts),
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
): Promise<{ data: T; response: Response }> {
  const method = init.method ?? "GET";
  const headers = { ...init.headers, ...(init.body === undefined ? {} : { "content-type": "application/json" }) };
  const response = await fetch(url, { method, headers, signal: init.signal, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new RequestError(response.status, method, route, text.slice(0, 300));
  }
  return { data: (await response.json()) as T, response };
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
  const text = data.join("\n");
  if (!text.startsWith("{")) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
