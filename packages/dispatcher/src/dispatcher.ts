import type { Surface } from "./config";
import { checkOf, DISPATCHER_ACTOR, keyIn, newKey, REQUEST_DELIMITER, RequestError, targetLine, turnHeader, type Annotation, type AnnotationReply, type RequestFacts, type Source } from "./source";
import type { T3 } from "./t3";

/** Completion marker: the turn is in the thread and the annotation records which replies it carried. */
export const MARKER = "Sent to T3 thread";
/** In-flight marker, written before the T3 call, so a crash between the two leaves a record with the delivery's identity. */
export const SENDING_MARKER = "Sending to T3";

export type Role = "human" | "agent" | "system";

/** The annotation convention on every surface: `agent` and `system` are machine authors, everything else is a person. */
export function roleOf(author: string): Role {
  return author === "agent" || author === "system" ? author : "human";
}

/**
 * One turn for a thread. `delivered` is the delivery's identity on this
 * annotation: the id of the newest human reply it carries, or `request` when it
 * carries the annotation body alone.
 */
export type Delivery = { kind: "created" | "replied"; text: string; delivered: string };

/**
 * Where an annotation stands: nothing to do, a delivery with a `Sending`
 * marker and no `Sent` marker after it (`threadId` is set when the marker
 * named a thread, `checks` when its markers carry any), or the next delivery to
 * record and send.
 */
export type DeliveryState =
  | { kind: "idle" }
  | { kind: "in-flight"; delivery: Delivery; threadId: string | null; checks?: string[] }
  | { kind: "pending"; delivery: Delivery };

type Marker = { state: "sending" | "sent"; delivered: string | null; threadId: string | null; check?: string; index: number };

const THREAD_IN_MARKER = /^(?:Sent|Sending) to T3 thread ".*" \(t3-thread:\/\/v1\/([^)\s]+)\)\.$/s;
const CHECK_IN_MARKER = /^Sending to T3 (?:as a new )?thread ".*" check "([0-9a-f]{32})"(?: \(t3-thread:\/\/v1\/[^)\s]+\))?\.$/s;
const DELIVERY_IN_MARKER = /Delivery: (request|reply (\S+?))\.(?=$| Completed after a dispatcher restart:)/g;
const RECOVERY_NOTE = " Completed after a dispatcher restart: the thread already had this turn.";

function parseMarker(reply: AnnotationReply, index: number): Marker | null {
  if (roleOf(reply.author) !== "system") return null;
  const state = reply.body.startsWith(MARKER) ? "sent" : reply.body.startsWith(SENDING_MARKER) ? "sending" : null;
  if (!state) return null;
  // A cursorless marker ends at its thread link, even if its title contains delivery text.
  const body = reply.body.trimEnd();
  const cursorlessThread = THREAD_IN_MARKER.exec(body)?.[1];
  if (cursorlessThread) return { state, delivered: null, threadId: cursorlessThread, index };

  const delivery = Array.from(body.matchAll(DELIVERY_IN_MARKER)).at(-1);
  const delivered = delivery ? (delivery[1] === "request" ? "request" : (delivery[2] ?? null)) : null;
  const header = body.slice(0, delivery?.index).trimEnd();
  return { state, delivered, threadId: THREAD_IN_MARKER.exec(header)?.[1] ?? null, check: CHECK_IN_MARKER.exec(header)?.[1], index };
}

/** The index in `replies` through which `marker` says everything is delivered. A marker with no delivery (an old format) covers the replies before it. */
function deliveredIndex(replies: AnnotationReply[], marker: Marker): number {
  if (marker.delivered === null) return marker.index;
  if (marker.delivered === "request") return -1;
  const index = replies.findIndex((reply) => reply.id === marker.delivered);
  return index === -1 ? marker.index : index;
}

function humanReplies(replies: AnnotationReply[], after: number, through: number): AnnotationReply[] {
  return replies.slice(after + 1, through + 1).filter((reply) => roleOf(reply.author) === "human");
}

function deliveryText(kind: Delivery["kind"], annotation: Annotation, replies: AnnotationReply[]): string {
  const bodies = replies.map((reply) => reply.body);
  return (kind === "created" ? [annotation.body, ...bodies] : bodies).join("\n\n");
}

/**
 * The T3 thread title for a target: its own title, then the surface, such as
 * "Demo Spec · docs". The surface keeps a page and a board with the same title
 * in one T3 project on separate threads. Every marker, `t3 thread start`, the
 * annotation's thread binding and the `t3 thread list` match use this string.
 * Two pages can share a title, so the list match also needs a turn in the
 * thread that names the target.
 */
export function threadTitle(surface: Surface, title: string): string {
  return `${title} · ${surface}`;
}

function describeDelivery(delivered: string): string {
  return delivered === "request" ? "Delivery: request." : `Delivery: reply ${delivered}.`;
}

/** `check` sits before the link, where a version that does not know it reads it as a part of the title. */
export function sendingMarker(title: string, threadId: string | null, delivered: string, check?: string): string {
  const name = check ? `"${title}" check "${check}"` : `"${title}"`;
  return threadId
    ? `${SENDING_MARKER} thread ${name} (t3-thread://v1/${threadId}). ${describeDelivery(delivered)}`
    : `${SENDING_MARKER} as a new thread ${name}. ${describeDelivery(delivered)}`;
}

export function sentMarker(title: string, threadId: string, delivered: string, recovered: boolean): string {
  const note = recovered ? RECOVERY_NOTE : "";
  return `${MARKER} "${title}" (t3-thread://v1/${threadId}). ${describeDelivery(delivered)}${note}`;
}

/**
 * Where an annotation's requests stand, derived only from its own replies.
 *
 * Every dispatcher marker names the delivery it belongs to. The last `Sent`
 * marker says which replies are delivered: the one it names and everything
 * before it, or only the body for `request`. Human replies after that point
 * are pending, whatever agent replies or later markers surround them. A
 * `Sending` marker with no `Sent` after it is a delivery in flight.
 *
 * With no marker at all, an open request is new and its text is the body plus
 * any human replies so far. A resolved one without a marker was handled some
 * other way and is left alone. Canvas `applied` counts as handled too.
 */
export function deliveryState(annotation: Annotation): DeliveryState {
  const idle: DeliveryState = { kind: "idle" };
  if (annotation.intent !== "agent-request") return idle;
  const replies = annotation.replies ?? [];
  const markers = replies.map(parseMarker).filter((marker): marker is Marker => marker !== null);
  const lastSent = markers.findLast((marker) => marker.state === "sent") ?? null;
  const sending = markers.findLast((marker) => marker.state === "sending" && marker.index > (lastSent?.index ?? -1)) ?? null;
  if (!lastSent && !sending && annotation.status !== "open") return idle;
  const kind = lastSent ? "replied" : "created";
  const from = lastSent ? deliveredIndex(replies, lastSent) : -1;
  if (sending) {
    const text = deliveryText(kind, annotation, humanReplies(replies, from, deliveredIndex(replies, sending)));
    // A restart announces an unsent delivery again, and a turn for an earlier announcement can still show up.
    const checks = markers.flatMap((marker) => (marker.index > (lastSent?.index ?? -1) && marker.delivered === sending.delivered && marker.check ? [marker.check] : []));
    return {
      kind: "in-flight",
      delivery: { kind, text, delivered: sending.delivered ?? "request" },
      threadId: sending.threadId,
      ...(checks.length > 0 ? { checks } : {}),
    };
  }
  const fresh = humanReplies(replies, from, replies.length - 1);
  if (fresh.length === 0 && kind === "replied") return idle;
  return { kind: "pending", delivery: { kind, text: deliveryText(kind, annotation, fresh), delivered: fresh.at(-1)?.id ?? "request" } };
}

export type DispatcherDeps = {
  sources: Source[];
  t3: T3;
  log: (line: string) => void;
  /** Delay before a failed request is tried again. */
  retryMs?: number;
  /** Delay before the first reconnect when a stream drops. Doubles while the source stays down. */
  reconnectMs?: number;
};

type Key = string;
/** The pages of one stream connection whose read failed after a page event. `waiting` holds the ones with a retry timer. */
type PageRetries = { signal: AbortSignal; waiting: Set<string>; failures: Map<string, number> };
type Target = { source: Source; target: string; annotationId: string };
/** What this process knows about a delivery it wrote a `Sending` marker for. `accepted` holds the thread id once T3 took the turn. */
type Attempt = { delivered: string; accepted: string | null };
/**
 * Whether T3 has the turn: `unsent` means it does not, `accepted` that T3
 * took it from this process, and `recovered` that the thread already holds
 * the turn an earlier process sent before it stopped.
 */
type Handoff = { kind: "unsent"; threadId: string | null; key: string } | { kind: "accepted" | "recovered"; threadId: string };

const MAX_RETRY_MS = 5 * 60_000;
const MAX_RECONNECT_MS = 60_000;

const keyOf = (item: Target): Key => `${item.source.surface}\u0000${item.target}\u0000${item.annotationId}`;

/**
 * One loop: subscribe to every source's change stream, scan a source on every
 * (re)connect because no stream replays, and hand each pending request to its
 * target's T3 thread through one queue. All durable state lives in the
 * annotation stores.
 */
export class Dispatcher {
  private readonly queue = new Map<Key, Target>();
  /** Catalog lookups run outside the delivery queue. Repeated events share one preparation per annotation. */
  private readonly preparing = new Set<Key>();
  /** Consecutive failures per annotation, so a persistent error backs off instead of retrying every few seconds. */
  private readonly failures = new Map<Key, number>();
  /** The one retry timer per failed annotation. While it exists, new events for that annotation wait for it. */
  private readonly retries = new Map<Key, ReturnType<typeof setTimeout>>();
  /** Deliveries this process has written a `Sending` marker for and not completed. */
  private readonly attempts = new Map<Key, Attempt>();
  /** The key of the last delivery this process announced for an annotation. */
  private readonly keys = new Map<Key, string>();
  private draining = false;
  private signal: AbortSignal = new AbortController().signal;
  private readonly retryMs: number;
  private readonly reconnectMs: number;

  constructor(private readonly deps: DispatcherDeps) {
    this.retryMs = deps.retryMs ?? 5_000;
    this.reconnectMs = deps.reconnectMs ?? 2_000;
  }

  /** Runs until `signal` aborts. */
  async run(signal: AbortSignal): Promise<void> {
    this.signal = signal;
    try {
      await Promise.all(this.deps.sources.map((source) => this.follow(source, signal)));
    } finally {
      for (const timer of this.retries.values()) clearTimeout(timer);
      this.retries.clear();
      this.queue.clear();
      this.preparing.clear();
    }
  }

  /** Keeps one source's stream open, reconnecting with backoff while it is down. */
  private async follow(source: Source, signal: AbortSignal): Promise<void> {
    const log = (line: string) => this.deps.log(`[${source.surface}] ${line}`);
    let downs = 0;
    while (!signal.aborted) {
      const connection = new AbortController();
      const retrySignal = AbortSignal.any([signal, connection.signal]);
      const pageRetries: PageRetries = { signal: retrySignal, waiting: new Set(), failures: new Map() };
      try {
        for await (const event of source.events(signal)) {
          if (event.kind === "open") {
            downs = 0;
            log("stream open");
            void this.scanOnConnect(source, signal, retrySignal);
            continue;
          }
          if (event.kind === "touched") {
            void this.checkTouched(source, event.target, pageRetries);
            continue;
          }
          if (event.actor === DISPATCHER_ACTOR) continue;
          if (event.intent !== "agent-request") continue;
          if (event.change !== "created" && event.change !== "replied") continue;
          log(`event ${event.change} ${event.target} ${event.annotationId}${event.actor ? ` by ${event.actor}` : ""}`);
          this.enqueue({ source, target: event.target, annotationId: event.annotationId });
        }
        if (!signal.aborted) log("stream closed");
      } catch (error) {
        if (!signal.aborted) log(`stream error: ${message(error)}`);
      } finally {
        connection.abort();
      }
      downs += 1;
      if (!signal.aborted) await sleep(Math.min(this.reconnectMs * 2 ** (downs - 1), MAX_RECONNECT_MS), signal);
    }
  }

  /**
   * Reads a page that changed, and reads it again with backoff while the read
   * fails: the event was the only sign of its request. Events during the wait
   * are covered by the retry, so each page has one. It ends when the page is
   * gone or the connection closes, because the next connection scans every page.
   * A read that answers after that hands out nothing.
   */
  private async checkTouched(source: Source, target: string, { signal, waiting, failures }: PageRetries): Promise<void> {
    while (!waiting.has(target)) {
      try {
        await this.checkTarget(source, target, signal);
        failures.delete(target);
        return;
      } catch (error) {
        const gone = error instanceof RequestError && error.status === 404;
        if (gone) failures.delete(target);
        if (gone || signal.aborted || waiting.has(target)) {
          this.deps.log(`[${source.surface}] check ${target} failed: ${message(error)}`);
          return;
        }
        const failed = (failures.get(target) ?? 0) + 1;
        failures.set(target, failed);
        const delay = Math.min(this.retryMs * 2 ** (failed - 1), MAX_RETRY_MS);
        this.deps.log(`[${source.surface}] check ${target} failed (${failed}x), retry in ${delay}ms: ${message(error)}`);
        waiting.add(target);
        await sleep(delay, signal);
        waiting.delete(target);
        if (signal.aborted) return;
      }
    }
  }

  /** Finishes the initial inventory even if the stream closes. Only the active connection retries failed reads. */
  private async scanOnConnect(source: Source, runSignal: AbortSignal, retrySignal: AbortSignal): Promise<void> {
    let scanSignal = runSignal;
    let delay = Math.min(this.retryMs, MAX_RETRY_MS);
    let pending: string[] | undefined;
    while (!scanSignal.aborted) {
      try {
        pending ??= await source.targets();
        pending = await this.scanTargets(source, pending, scanSignal);
        if (pending.length === 0) return;
      } catch (error) {
        if (retrySignal.aborted) return;
        this.deps.log(`[${source.surface}] scan failed, retry in ${delay}ms: ${message(error)}`);
      }
      if (retrySignal.aborted) return;
      await sleep(delay, retrySignal);
      scanSignal = retrySignal;
      delay = Math.min(delay * 2, MAX_RETRY_MS);
    }
  }

  /** Enqueues pending work and returns only the targets whose reads failed. */
  private async scanTargets(source: Source, targets: string[], signal: AbortSignal): Promise<string[]> {
    const failed: string[] = [];
    let found = 0;
    const pool = 8;
    for (let index = 0; index < targets.length && !signal.aborted; index += pool) {
      // One unreadable target must not hide the targets after it.
      const counts = await Promise.all(
        targets.slice(index, index + pool).map((target) =>
          this.checkTarget(source, target, signal).catch((error) => {
            if (!signal.aborted) {
              failed.push(target);
              this.deps.log(`[${source.surface}] scan ${target} failed: ${message(error)}`);
            }
            return 0;
          }),
        ),
      );
      found += counts.reduce((sum, count) => sum + count, 0);
    }
    if (!signal.aborted) this.deps.log(`[${source.surface}] scan done: ${targets.length} targets, ${found} pending`);
    return failed;
  }

  /** Enqueues the target's annotations with a pending or in-flight delivery and returns how many there were. */
  private async checkTarget(source: Source, target: string, signal?: AbortSignal): Promise<number> {
    const annotations = await source.annotations(target);
    if (signal?.aborted) return 0;
    let found = 0;
    for (const annotation of annotations) {
      if (deliveryState(annotation).kind === "idle") continue;
      found += 1;
      this.enqueue({ source, target, annotationId: annotation.id });
    }
    return found;
  }

  /** Queues an attempt, unless the annotation is in backoff: then its scheduled attempt reads the new state. */
  private enqueue(item: Target): void {
    if (this.signal.aborted) return;
    const key = keyOf(item);
    if (this.retries.has(key)) {
      this.deps.log(`[${item.source.surface}] ${item.target} ${item.annotationId} changed, waiting for its retry`);
      return;
    }
    if (this.preparing.has(key)) return;
    this.queue.set(key, item);
    if (!this.draining) void this.drain();
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.queue.size > 0 && !this.signal.aborted) {
        const first = this.queue.entries().next();
        if (first.done) break;
        const [key, item] = first.value;
        this.queue.delete(key);
        try {
          const preparation = item.source.prepareTarget?.(item.target, this.signal);
          if (preparation) {
            this.prepare(key, item, preparation, this.signal);
            continue;
          }
          await this.dispatch(item);
          this.failures.delete(key);
        } catch (error) {
          this.retry(key, item, error, this.signal);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private prepare(key: Key, item: Target, preparation: Promise<boolean>, signal: AbortSignal): void {
    this.preparing.add(key);
    void preparation.then(
      (present) => {
        if (signal.aborted) return;
        this.preparing.delete(key);
        if (present) this.enqueue(item);
        else this.failures.delete(key);
      },
      (error) => {
        if (signal.aborted) return;
        this.preparing.delete(key);
        this.retry(key, item, error, signal);
      },
    );
  }

  private retry(key: Key, item: Target, error: unknown, signal: AbortSignal): void {
    if (signal.aborted) return;
    // Any event that arrived during this attempt is covered by the retry.
    this.queue.delete(key);
    const failures = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, failures);
    const delay = Math.min(this.retryMs * 2 ** (failures - 1), MAX_RETRY_MS);
    this.deps.log(`[${item.source.surface}] dispatch ${item.target} ${item.annotationId} failed (${failures}x), retry in ${delay}ms: ${message(error)}`);
    this.retries.set(
      key,
      setTimeout(() => {
        this.retries.delete(key);
        this.enqueue(item);
      }, delay),
    );
  }

  /**
   * Reads the annotation fresh and moves its delivery one step: completes a
   * delivery in flight, or records and sends the next pending one.
   *
   * Write order: the `Sending` marker goes down before the T3 call. The marker
   * is the only durable place for the delivery's identity, and a record that
   * exists before the send is what lets a restart decide "already handed to
   * T3" without a second turn. On restart, the thread's own user turns say
   * whether the send landed: the turn goes out only when the thread does not
   * hold it. A turn T3 queued but does not show yet can then arrive twice.
   */
  private async dispatch(item: Target): Promise<void> {
    const { source, target, annotationId } = item;
    const annotations = await source.annotations(target);
    const annotation = annotations.find((entry) => entry.id === annotationId);
    if (!annotation) return;
    const state = deliveryState(annotation);
    switch (state.kind) {
      case "idle":
        return;
      case "in-flight":
        await this.complete({ item, annotations, annotation, delivery: state.delivery, threadId: state.threadId, checks: state.checks });
        // A reply that landed while the delivery was in flight is pending now, so look again.
        this.enqueue(item);
        return;
      case "pending": {
        const title = await source.title(target);
        const existing = await this.threadForNewDelivery(source, target, annotations, title);
        const key = await this.announce(item, title, existing, state.delivery);
        this.attempts.set(keyOf(item), { delivered: state.delivery.delivered, accepted: null });
        return this.deliver({ item, annotation, title, delivery: state.delivery, handoff: { kind: "unsent", threadId: existing, key } });
      }
      default: {
        const _exhaustive: never = state;
        return _exhaustive;
      }
    }
  }

  /** Writes the `Sending` marker and returns the key that the turn must carry. */
  private async announce(item: Target, title: string, threadId: string | null, delivery: Delivery): Promise<string> {
    const key = newKey();
    // Before the write: its answer can be lost after the marker is saved, and the retry then needs this key.
    this.keys.set(keyOf(item), key);
    await item.source.reply(item.target, item.annotationId, sendingMarker(threadTitle(item.source.surface, title), threadId, delivery.delivered, checkOf(key)));
    return key;
  }

  /** Finishes a delivery whose `Sending` marker is on the annotation: the T3 call unless the thread already has the turn, then the studio writes. */
  private async complete(step: { item: Target; annotations: Annotation[]; annotation: Annotation; delivery: Delivery; threadId: string | null; checks?: string[] }): Promise<void> {
    const { item, annotations, annotation, delivery, threadId, checks } = step;
    const attempt = this.attempts.get(keyOf(item));
    const own = attempt?.delivered === delivery.delivered ? attempt : null;
    const title = await item.source.title(item.target);
    const finish = (handoff: Handoff) => this.deliver({ item, annotation, title, delivery, handoff });
    if (own?.accepted) return finish({ kind: "accepted", threadId: own.accepted });
    const live = await this.liveThread(item.source, item.target, annotations, title);
    if (!own) {
      // An earlier process wrote the marker and stopped before or after the T3 call. The thread named
      // on the marker, or the one a new-thread start made, holds the turn only if the call landed.
      // With `own`, this process saw its call fail, so the turn goes out now.
      const facts = this.facts(item, title, delivery);
      const isDelivery = (turn: string): boolean => {
        const key = keyIn(turn);
        // A marker of a version before the keys has no check. Then the whole turn must match.
        return checks ? key !== null && checks.includes(checkOf(key)) : isWholeTurn(turn, facts);
      };
      for (const candidate of new Set([threadId, live])) {
        if (!candidate) continue;
        const turns = await this.deps.t3.userTurns(candidate);
        const landed = turns !== "gone" && turns.some(isDelivery);
        if (landed) return finish({ kind: "recovered", threadId: candidate });
      }
    }
    // The turn goes to the thread on the marker while T3 has it: the page's other deliveries can move `live`.
    const destination = threadId && (await this.deps.t3.show(threadId)) === "alive" ? threadId : live;
    // A new announcement is needed for another destination, or a restart looks in the wrong place. It is
    // also needed when the marker of an earlier process has a check whose key is lost.
    const known = this.keys.get(keyOf(item));
    const reusable = destination === threadId && known && checks?.includes(checkOf(known));
    const key = reusable ? known : await this.announce(item, title, destination, delivery);
    return finish({ kind: "unsent", threadId: destination, key });
  }

  private facts(item: Target, title: string, delivery: Delivery): RequestFacts {
    return { kind: delivery.kind, target: item.target, title, annotationId: item.annotationId, delivered: delivery.delivered, text: delivery.text };
  }

  /** The T3 call when the turn is not there yet, then the thread bind and the `Sent` marker. */
  private async deliver(step: { item: Target; annotation: Annotation; title: string; delivery: Delivery; handoff: Handoff }): Promise<void> {
    const { item, annotation, title, delivery, handoff } = step;
    const { source, target, annotationId } = item;
    const { t3 } = this.deps;
    const log = (line: string) => this.deps.log(`[${source.surface}] ${line}`);
    const key = keyOf(item);
    const facts = { ...this.facts(item, title, delivery), ...(handoff.kind === "unsent" ? { key: handoff.key } : {}) };
    const thread = threadTitle(source.surface, title);
    let threadId: string;
    if (handoff.kind !== "unsent") {
      threadId = handoff.threadId;
    } else if (handoff.threadId) {
      threadId = handoff.threadId;
      await t3.send(threadId, source.message(facts));
      log(`sent ${delivery.kind} ${target} ${annotationId} -> thread ${threadId}`);
    } else {
      threadId = await t3.start(source.t3Project, thread, source.message(facts));
      log(`started thread ${threadId} "${thread}" for ${target} ${annotationId}`);
    }
    this.attempts.set(key, { delivered: delivery.delivered, accepted: threadId });
    if (annotation.thread?.id !== threadId) await source.setThread(target, annotationId, { id: threadId, title: thread });
    const recovered = handoff.kind === "recovered";
    await source.reply(target, annotationId, sentMarker(thread, threadId, delivery.delivered, recovered));
    if (recovered) log(`completed ${target} ${annotationId} -> thread ${threadId} after a restart`);
    this.attempts.delete(key);
    this.keys.delete(key);
  }

  /**
   * The thread for a delivery with no `Sending` marker yet: the newest bound
   * thread that T3 still has, else what `liveThread` finds.
   *
   * While another delivery on the target is open, `liveThread` decides first:
   * the open one can have a thread that nothing is bound to yet, and a bind to
   * an older thread would hide it. Before a new thread starts, the threads that
   * the open markers name are tried, or a restart could miss the new one.
   */
  private async threadForNewDelivery(source: Source, target: string, annotations: Annotation[], title: string): Promise<string | null> {
    const newestFirst = annotations.toSorted((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    const open = newestFirst.map(deliveryState).filter((state) => state.kind === "in-flight");
    if (open.length === 0) {
      return (await this.firstAlive(source, newestFirst.map((item) => item.thread?.id))) ?? this.liveThread(source, target, annotations, title);
    }
    return (await this.liveThread(source, target, annotations, title)) ?? this.firstAlive(source, open.map((state) => state.threadId));
  }

  /** The first of these threads that T3 still has. Only a thread that T3 reports missing is passed over. Any other failure throws. */
  private async firstAlive(source: Source, threadIds: (string | null | undefined)[]): Promise<string | null> {
    for (const threadId of new Set(threadIds)) {
      if (!threadId) continue;
      if ((await this.deps.t3.show(threadId)) === "alive") return threadId;
      this.deps.log(`[${source.surface}] thread ${threadId} is gone`);
    }
    return null;
  }

  /**
   * The target's thread id: the newest `thread` field among its annotations
   * when `t3 thread show` confirms it, else a thread in the source's project
   * with the target's thread title, surface suffix included, that holds a
   * turn naming the target.
   */
  private async liveThread(source: Source, target: string, annotations: Annotation[], title: string): Promise<string | null> {
    const newest = annotations
      .filter((item) => item.thread)
      .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0]?.thread;
    if (newest) {
      if ((await this.deps.t3.show(newest.id)) === "alive") return newest.id;
      this.deps.log(`[${source.surface}] thread ${newest.id} is gone`);
    }
    const wanted = threadTitle(source.surface, title);
    for (const thread of await this.deps.t3.list(source.t3Project)) {
      if (thread.title !== wanted) continue;
      const turns = await this.deps.t3.userTurns(thread.threadId);
      if (turns !== "gone" && turns.some((turn) => headerOf(turn).includes(targetLine(target)))) return thread.threadId;
    }
    return null;
  }
}

/** Whether the first header block in `turn` is this delivery's and it ends with the request text. T3 can trim the ends. */
function isWholeTurn(turn: string, facts: RequestFacts): boolean {
  const header = /^Annotation: .*\nTarget: .*\nDelivery: .*$/m.exec(turn)?.[0];
  return header === turnHeader(facts).join("\n") && turn.trimEnd().endsWith(`${REQUEST_DELIMITER}${facts.text}`.trimEnd());
}

/** A dispatcher turn's lines before `Request:`, so request text that copies a header line matches nothing. */
function headerOf(turn: string): string[] {
  return (turn.split(REQUEST_DELIMITER)[0] ?? "").split("\n");
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", done);
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
