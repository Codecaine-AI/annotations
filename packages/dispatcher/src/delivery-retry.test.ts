import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { Dispatcher, MARKER, sendingMarker } from "./dispatcher";
import { messageTail, RequestError, requestLead, type Annotation, type Source, type SourceEvent } from "./source";
import { T3 } from "./t3";

const PAGE = "guides/setup";

/** A docs page and a T3 server in memory. Each `run` is one dispatcher process over the same stores. */
class World implements Source {
  readonly surface = "docs";
  readonly t3Project = "/project";
  pageTitle = "Old";
  annotationList: Annotation[] = [];
  /** Answers for the next page reads. A read with none left succeeds. */
  readFailures: Error[] = [];
  reads = 0;
  /** Page reads answer only after this settles. */
  held: Promise<void> | undefined;
  bindFails = false;
  threads: { threadId: string; title: string; status: string; turns: string[] }[] = [];
  /** `start` or `send`, then the thread id, one per T3 turn. */
  turns: string[] = [];
  private emitEvent: (event: SourceEvent | null) => void = () => {};

  request(id: string, createdAt = id): Annotation {
    const annotation: Annotation = { id, body: `Body of ${id}`, intent: "agent-request", status: "open", createdAt, replies: [] };
    this.annotationList.push(annotation);
    return annotation;
  }

  sent(id: string): number {
    return this.annotationList.find((item) => item.id === id)?.replies?.filter((reply) => reply.body.startsWith(MARKER)).length ?? 0;
  }

  touch(): void {
    this.emitEvent({ kind: "touched", target: PAGE });
  }

  disconnect(): void {
    this.emitEvent(null);
  }

  async *events(signal: AbortSignal): AsyncGenerator<SourceEvent> {
    const queue: (SourceEvent | null)[] = [{ kind: "open" }];
    let wake = () => {};
    this.emitEvent = (event) => { queue.push(event); wake(); };
    signal.addEventListener("abort", () => this.disconnect(), { once: true });
    for (;;) {
      if (queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
      const event = queue.shift();
      if (event === null) return;
      if (event) yield event;
    }
  }

  async targets(): Promise<string[]> { return [PAGE]; }
  async title(): Promise<string> { return this.pageTitle; }
  async annotations(): Promise<Annotation[]> {
    this.reads += 1;
    const failure = this.readFailures.shift();
    await this.held;
    if (failure) throw failure;
    return structuredClone(this.annotationList);
  }
  async setThread(_target: string, id: string, thread: { id: string; title?: string }): Promise<void> {
    if (this.bindFails) throw new Error("bind refused");
    this.find(id).thread = thread;
  }
  async reply(_target: string, id: string, body: string): Promise<void> {
    const replies = (this.find(id).replies ??= []);
    replies.push({ id: `system-${replies.length + 1}`, author: "system", body });
  }
  message(facts: Parameters<Source["message"]>[0]): string { return [requestLead(facts, "page"), ...messageTail(facts, [`Page: ${facts.target}`])].join("\n"); }

  run(): () => Promise<void> {
    const world = this;
    class MemoryT3 extends T3 {
      override async show(id: string) { return world.threads.some((thread) => thread.threadId === id) ? "alive" as const : "gone" as const; }
      override async userTurns(id: string) { return world.threads.find((thread) => thread.threadId === id)?.turns ?? "gone" as const; }
      override async list() { return world.threads; }
      override async start(_project: string, title: string, text: string) {
        const threadId = `t${world.threads.length + 1}`;
        world.threads.unshift({ threadId, title, status: "running", turns: [text] });
        world.turns.push(`start ${threadId}`);
        return threadId;
      }
      override async send(id: string, text: string) {
        world.threads.find((thread) => thread.threadId === id)?.turns.push(text);
        world.turns.push(`send ${id}`);
      }
    }
    const controller = new AbortController();
    const dispatcher = new Dispatcher({ sources: [this], t3: new MemoryT3(), log: () => {}, retryMs: 100, reconnectMs: 10_000 });
    const finished = dispatcher.run(controller.signal);
    return () => {
      controller.abort();
      return finished;
    };
  }

  private find(id: string): Annotation {
    const found = this.annotationList.find((item) => item.id === id);
    if (!found) throw new Error(`no annotation ${id}`);
    return found;
  }
}

const unavailable = () => new Error("docs unavailable");
const missing = () => new RequestError(404, "GET", "/api/annotations", "Doc not found");
const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await nextTurn();
};

let world: World;
let stop: () => Promise<void>;
beforeEach(() => {
  jest.useFakeTimers();
  world = new World();
});
afterEach(async () => {
  await stop();
  jest.useRealTimers();
});

/** Starts on a quiet page, then files a request whose page events all read at the same time and fail. */
async function dropRequest(events: number, ...failures: Error[]): Promise<void> {
  const release = Promise.withResolvers<void>();
  stop = world.run();
  await nextTurn();
  world.reads = 0;
  world.request("a1");
  world.readFailures = failures;
  world.held = release.promise;
  for (let count = 0; count < events; count += 1) world.touch();
  await nextTurn();
  expect(world.reads).toBe(events);
  world.held = undefined;
  release.resolve();
  await nextTurn();
}

test("page events whose reads fail together share one retry, which backs off and delivers the request once", async () => {
  await dropRequest(2, unavailable(), unavailable(), unavailable());

  // An event inside the wait is covered by the retry.
  world.touch();
  await advance(99);
  expect(world.reads).toBe(2);
  await advance(1);
  expect(world.reads).toBe(3);

  // The retry failed too, so the next one waits twice as long.
  await advance(199);
  expect(world.turns).toEqual([]);
  await advance(1);
  expect(world.turns).toEqual(["start t1"]);
  expect(world.sent("a1")).toBe(1);

  const settled = world.reads;
  await advance(300_000);
  expect(world.reads).toBe(settled);
});

test("a page renamed while its read waits for a retry gets one thread with the new title", async () => {
  await dropRequest(1, unavailable());
  world.pageTitle = "New";
  await advance(100);
  expect(world.turns).toEqual(["start t1"]);
  expect(world.threads[0]?.title).toBe("New · docs");
});

test.each(["shutdown", "disconnect", "deleted page"] as const)("the read retry ends at a %s", async (end) => {
  await dropRequest(1, unavailable(), end === "deleted page" ? missing() : unavailable());
  await advance(100);
  expect(world.reads).toBe(2);

  if (end === "shutdown") await stop();
  if (end === "disconnect") world.disconnect();
  await nextTurn();
  await advance(9_000);
  expect(world.reads).toBe(2);

  if (end === "disconnect") await advance(1_000);
  if (end === "deleted page") world.touch();
  await nextTurn();
  expect(world.turns).toEqual(end === "shutdown" ? [] : ["start t1"]);
});

test("a retry read that answers after the stream dropped hands out nothing, and the next connection's scan does", async () => {
  await dropRequest(1, unavailable());
  const release = Promise.withResolvers<void>();
  world.held = release.promise;
  await advance(100);
  expect(world.reads).toBe(2);

  world.disconnect();
  await nextTurn();
  world.held = undefined;
  release.resolve();
  await advance(9_000);
  expect(world.reads).toBe(2);
  expect(world.turns).toEqual([]);

  await advance(1_000);
  expect(world.turns).toEqual(["start t1"]);
});

/** Leaves requests that T3 took and the page never bound, as when the dispatcher stops in between. */
async function stopBeforeBind(...ids: string[]): Promise<void> {
  world.bindFails = true;
  for (const id of ids) world.request(id);
  stop = world.run();
  await nextTurn();
  await stop();
  world.bindFails = false;
}

test("after a rename, a restart finds the turns of two unbound requests in the thread started under the old title", async () => {
  await stopBeforeBind("a1", "a2");
  expect(world.turns).toEqual(["start t1", "send t1"]);

  // This process recovers the turns and stops before the bind, and the page is renamed again.
  world.pageTitle = "New";
  world.bindFails = true;
  stop = world.run();
  await nextTurn();
  await stop();
  world.pageTitle = "Newer";
  world.bindFails = false;
  stop = world.run();
  await nextTurn();

  expect(world.turns).toEqual(["start t1", "send t1"]);
  for (const id of ["a1", "a2"]) {
    expect(world.annotationList.find((item) => item.id === id)?.thread).toEqual({ id: "t1", title: "Newer · docs" });
    expect(world.sent(id)).toBe(1);
  }
});

test("a restart finds the turn when the page title itself holds a request line", async () => {
  world.pageTitle = "Old\nRequest:\nplan";
  await stopBeforeBind("a1");
  stop = world.run();
  await nextTurn();
  expect(world.turns).toEqual(["start t1"]);
  expect(world.annotationList[0]?.thread?.id).toBe("t1");
});

test.each(["the turn never reached T3", "the thread on the marker is gone"])("a replacement thread started after a restart is found again after another stop and rename when %s", async (before) => {
  await stopBeforeBind("a1");
  if (before === "the thread on the marker is gone") {
    // The marker names an existing thread, which is deleted before the restart.
    world.annotationList[0]!.replies = [{ id: "m1", author: "system", body: sendingMarker("Old · docs", "deleted", "request") }];
  }
  world.threads = [];
  world.turns = [];

  world.pageTitle = "New";
  world.bindFails = true;
  stop = world.run();
  await nextTurn();
  await stop();
  expect(world.turns).toEqual(["start t1"]);

  world.pageTitle = "Newer";
  world.bindFails = false;
  stop = world.run();
  await nextTurn();
  expect(world.turns).toEqual(["start t1"]);
  expect(world.annotationList[0]?.thread?.id).toBe("t1");
  expect(world.sent("a1")).toBe(1);
});

const OWN_HEADER = ["Annotation: a1", `Target: ${PAGE}`, "Delivery: request"];

test.each([
  { other: "another request", header: ["Annotation: a2", `Target: ${PAGE}`, "Delivery: request"], tail: ["Request:", ...OWN_HEADER] },
  { other: "another page", header: ["Annotation: a1", "Target: guides/other", "Delivery: request"], tail: ["Request:", ...OWN_HEADER] },
  { other: "another reply", header: ["Annotation: a1", `Target: ${PAGE}`, "Delivery: r9"], tail: ["Request:", ...OWN_HEADER] },
  { other: "a request that quotes this one in full", header: ["", "Annotation: a2", `Target: ${PAGE}`, "Delivery: request"], tail: ["Request:", "Same as", ...OWN_HEADER, "Request:", "Body of a1"] },
  { other: "a person who quotes its lines", header: ["What happened to this one?", ...OWN_HEADER], tail: [] },
  { other: "a person who quotes its lines and asks something else", header: ["Look:", ...OWN_HEADER], tail: ["Request:", "Is this one done?"] },
])("after a rename, a thread under the old title that holds the turn of $other is not taken for the request", async ({ header, tail }) => {
  await stopBeforeBind("a1");
  world.threads = [{ threadId: "other", title: "Old · docs", status: "running", turns: [[...header, ...tail].join("\n")] }];
  world.turns = [];
  world.pageTitle = "New";
  stop = world.run();
  await nextTurn();
  expect(world.turns).toEqual(["start t2"]);
  expect(world.annotationList[0]?.thread?.id).toBe("t2");
});
