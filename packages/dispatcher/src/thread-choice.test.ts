import { afterEach, expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { Dispatcher, MARKER, sendingMarker } from "./dispatcher";
import type { Annotation, Source, SourceEvent } from "./source";
import { T3 } from "./t3";

const PAGE = "guides/setup";
const RETRY_MS = 100;

/**
 * Three requests on one page, a1 the oldest, each delivered and bound to its own thread. The page was renamed since.
 * `titled` holds live threads under the page's new title that no request is bound to, with their user turns. `bound` holds the turns of the bound ones.
 */
function setUp(threads: Record<string, "alive" | "gone" | "error">, titled: Record<string, string[]> = {}, bound: Record<string, string[]> = {}) {
  const annotations = Object.keys(threads).map((threadId, index): Annotation => ({
    id: `a${index + 1}`, body: `Request ${index + 1}`, intent: "agent-request", status: "open", createdAt: `2026-12-0${index + 1}`,
    thread: { id: threadId, title: "Old · docs" },
    replies: [{ id: `m${index + 1}`, author: "system", body: `${MARKER} "Old · docs" (t3-thread://v1/${threadId}). Delivery: request.` }],
  }));
  // The page does not list its requests by age.
  annotations.push(annotations.shift()!);
  const find = (id: string) => annotations.find((item) => item.id === id)!;
  const turns: string[] = [];
  let emit: (event: SourceEvent) => void = () => {};
  const source: Source = {
    surface: "docs",
    t3Project: "/project",
    async *events(signal) {
      const queue: SourceEvent[] = [{ kind: "open" }];
      let wake = () => {};
      emit = (event) => { queue.push(event); wake(); };
      signal.addEventListener("abort", () => wake(), { once: true });
      while (!signal.aborted) {
        const event = queue.shift();
        if (event) yield event;
        else await new Promise<void>((resolve) => { wake = resolve; });
      }
    },
    async targets() { return []; },
    async annotations() { return structuredClone(annotations); },
    async title() { return "New"; },
    async setThread(_target, id, thread) { find(id).thread = thread; },
    async reply(_target, id, body) { find(id).replies!.push({ id: `s${find(id).replies!.length}`, author: "system", body }); },
    message: (facts) => facts.text,
  };
  class MemoryT3 extends T3 {
    override async show(id: string) {
      const state = threads[id] ?? "gone";
      if (state === "error") throw new Error("T3 server unavailable");
      return state;
    }
    override async list() { return Object.keys(titled).map((threadId) => ({ threadId, title: "New · docs", status: "idle" })); }
    override async userTurns(id: string) { return titled[id] ?? bound[id] ?? []; }
    override async send(id: string, text: string) { turns.push(`send ${id}: ${text}`); }
    override async start(_project: string, _title: string, text: string) {
      threads.started = "alive";
      turns.push(`start: ${text}`);
      return "started";
    }
  }
  const controller = new AbortController();
  jest.useFakeTimers();
  const finished = new Dispatcher({ sources: [source], t3: new MemoryT3(), log: () => {}, retryMs: RETRY_MS }).run(controller.signal);
  stop = () => { controller.abort(); return finished; };
  /** People reply on these annotations at the same time. */
  const reply = async (...ids: string[]) => {
    for (const id of ids) find(id).replies!.push({ id: `r-${id}`, author: "ford", body: `Reply on ${id}` });
    await touch(...ids);
  };
  /** Events on these annotations arrive together. */
  const touch = async (...ids: string[]) => {
    await nextTurn();
    for (const id of ids) emit({ kind: "annotation", target: PAGE, annotationId: id, intent: "agent-request", change: "replied", actor: "ford" });
    await nextTurn();
  };
  return { turns, reply, touch, threads, find, bound: (id: string) => find(id).thread?.id };
}

let stop: () => Promise<void>;
afterEach(async () => {
  await stop();
  jest.useRealTimers();
});

test.each([
  { when: "the newest thread is alive", threads: { t1: "alive", t2: "alive", t3: "alive" }, turn: "send t3: Reply on a1", thread: "t3" },
  { when: "the newest thread is gone", threads: { t1: "alive", t2: "alive", t3: "gone" }, turn: "send t2: Reply on a1", thread: "t2" },
  { when: "only the oldest thread is left", threads: { t1: "alive", t2: "gone", t3: "gone" }, turn: "send t1: Reply on a1", thread: "t1" },
  { when: "every thread is gone", threads: { t1: "gone", t2: "gone", t3: "gone" }, turn: "start: Reply on a1", thread: "started" },
] as const)("a reply on a renamed page goes to $thread when $when", async ({ threads, turn, thread }) => {
  const page = setUp({ ...threads });
  await page.reply("a1");
  expect(page.turns).toEqual([turn]);
  expect(page.bound("a1")).toBe(thread);
});

test("when every bound thread is gone, a reply goes to the page's thread found by title", async () => {
  const page = setUp({ t1: "gone", t2: "gone", t3: "gone" }, { titled: [`Annotation: a9\nTarget: ${PAGE}\nDelivery: request\nRequest:\nEarlier`] });
  await page.reply("a1");
  expect(page.turns).toEqual(["send titled: Reply on a1"]);
});

test.each([
  { failing: "t3", threads: { t1: "alive", t2: "alive", t3: "error" } },
  { failing: "t2", threads: { t1: "alive", t2: "error", t3: "gone" } },
] as const)("an error on $failing is not a gone thread: the reply waits for the retry", async ({ failing, threads }) => {
  const page = setUp({ ...threads });
  await page.reply("a1");
  expect(page.turns).toEqual([]);

  page.threads[failing] = "alive";
  jest.advanceTimersByTime(RETRY_MS);
  await nextTurn();
  expect(page.turns).toEqual([`send ${failing}: Reply on a1`]);
});

/** What the dispatcher sends for the reply on a1. */
const HEADER = `Annotation: a1\nTarget: ${PAGE}\nDelivery: r-a1`;
const TURN = `A human replied on the page.\n${HEADER}\nPage: ${PAGE}\nRequest:\nReply on a1`;
const GONE = { t1: "alive", t2: "gone", t3: "gone" } as const;

/** Leaves a reply on a1 for a new thread, as when the dispatcher stops between its `Sending` marker and the bind. */
function interrupt(page: ReturnType<typeof setUp>): void {
  page.find("a1").replies!.push(
    { id: "r-a1", author: "ford", body: "Reply on a1" },
    { id: "m9", author: "system", body: sendingMarker("New · docs", null, "r-a1") },
  );
}

test("a restart finds the turn in a new thread that nothing is bound to yet, although an older thread is alive", async () => {
  const page = setUp({ ...GONE }, { fresh: [TURN] });
  interrupt(page);
  await page.touch("a1");
  expect(page.turns).toEqual([]);
  expect(page.bound("a1")).toBe("fresh");
});

test("a reply that is handled before an interrupted delivery does not hide the thread that has its turn", async () => {
  const page = setUp({ ...GONE }, { fresh: [TURN] });
  interrupt(page);
  page.find("a3").replies!.push({ id: "r-a3", author: "ford", body: "Reply on a3" });
  await page.touch("a3", "a1");
  expect(page.turns).toEqual(["send fresh: Reply on a3"]);
  expect(page.bound("a1")).toBe("fresh");
});

test.each<{ where: string; titled: Record<string, string[]>; older: string[] }>([
  { where: "a thread with the same title that starts with a comment", titled: { other: [`See this one.\nRequest:\n${HEADER}\nRequest:\nReply on a1`] }, older: [] },
  { where: "the older bound thread", titled: {}, older: ["Unrelated start", HEADER] },
])("a restart sends an unsent reply when its header is only quoted in $where", async ({ titled, older }) => {
  const page = setUp({ ...GONE }, titled, { t1: older });
  interrupt(page);
  await page.touch("a1");
  expect(page.turns).toEqual(["start: Reply on a1"]);
});

test.each<{ when: string; marker: string; titled: Record<string, string[]>; turn: string }>([
  { when: "a live thread has the page's title", marker: "t1", titled: { fresh: [`Annotation: a9\nTarget: ${PAGE}\nDelivery: request\nRequest:\nEarlier`] }, turn: "send fresh: Reply on a1" },
  { when: "the open delivery names a thread that is gone", marker: "t2", titled: {}, turn: "start: Reply on a1" },
])("while another delivery is open, a reply does not follow it when $when", async ({ marker, titled, turn }) => {
  const page = setUp({ ...GONE }, titled);
  page.find("a3").replies!.push(
    { id: "r-a3", author: "ford", body: "Reply on a3" },
    { id: "m8", author: "system", body: sendingMarker("New · docs", marker, "r-a3") },
  );
  await page.reply("a1");
  expect(page.turns).toEqual([turn]);
});

test("a restart sends an unsent reply to the older thread that its announcement names", async () => {
  const page = setUp({ t1: "alive", t2: "alive", t3: "gone" });
  page.find("a1").replies!.push(
    { id: "r-a1", author: "ford", body: "Reply on a1" },
    { id: "m9", author: "system", body: sendingMarker("New · docs", "t1", "r-a1") },
  );
  await page.touch("a1");
  expect(page.turns).toEqual(["send t1: Reply on a1"]);
});

test("a reply joins the thread of another delivery that is still open instead of a new one", async () => {
  // a3 went to the older t1, and its bind has not landed yet.
  const page = setUp({ ...GONE });
  page.find("a3").replies!.push(
    { id: "r-a3", author: "ford", body: "Reply on a3" },
    { id: "m8", author: "system", body: sendingMarker("New · docs", "t1", "r-a3") },
  );
  await page.reply("a1");
  expect(page.turns).toEqual(["send t1: Reply on a1"]);
});

test.each([
  { left: "one older thread", oldest: "alive", turns: ["send t1: Reply on a3", "send t1: Reply on a2"] },
  { left: "no thread", oldest: "gone", turns: ["start: Reply on a3", "send started: Reply on a2"] },
] as const)("two replies at the same time with $left share one thread", async ({ oldest, turns }) => {
  const page = setUp({ t1: oldest, t2: "gone", t3: "gone" });
  await page.reply("a3", "a2");
  expect(page.turns).toEqual([...turns]);
  expect(page.bound("a2")).toBe(page.bound("a3"));
});
