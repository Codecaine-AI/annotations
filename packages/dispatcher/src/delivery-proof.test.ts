import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { Dispatcher, MARKER, SENDING_MARKER, sendingMarker } from "./dispatcher";
import { messageTail, requestLead, type Annotation, type Source } from "./source";
import { T3 } from "./t3";

const PAGE = "guides/setup";
const TITLE = "Setup · docs";
const HEADER = `Annotation: a1\nTarget: ${PAGE}\nDelivery: r1`;

/** One page with a delivered request on thread t1, and the T3 server. `restart` stops the dispatcher and starts a new one. */
class World implements Source {
  readonly surface = "docs";
  readonly t3Project = "/project";
  readonly annotation: Annotation = {
    id: "a1", body: "Request", intent: "agent-request", status: "open", createdAt: "2026-12-01", thread: { id: "t1", title: TITLE },
    replies: [{ id: "m1", author: "system", body: `${MARKER} "${TITLE}" (t3-thread://v1/t1). Delivery: request.` }],
  };
  /** More requests on the page, handled before a1. */
  readonly others: Annotation[] = [];
  private readonly titles = new Map<string, string>();
  /** The next bind of this request fails. */
  bindFailsOnce: string | null = null;
  readonly threads = new Map<string, string[]>([["t1", ["First turn"]]]);
  /** `start` or `send`, then the thread id, one per turn that T3 took. */
  readonly turns: string[] = [];
  /** The process dies at this point: the call never returns. */
  dies: "before the send" | "before the bind" | null = null;
  sendFails = false;
  /** Announcements are saved, but their answer is lost. */
  answerLost = false;
  /** The next announcement is refused and not saved. */
  refusesOne = false;
  readonly log: string[] = [];
  pageTitle = "Setup";
  private stop: () => Promise<void> = async () => {};

  async *events(signal: AbortSignal) {
    yield { kind: "open" as const };
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  }
  async targets() { return [PAGE]; }
  async title() { return this.pageTitle; }
  async annotations() { return structuredClone([...this.others, this.annotation]); }
  async setThread(_target: string, id: string, thread: { id: string }) {
    if (this.bindFailsOnce === id) {
      this.bindFailsOnce = null;
      throw new Error("annotation store unavailable");
    }
    if (id === "a1" && this.dies === "before the bind") return new Promise<void>(() => {});
    this.find(id).thread = thread;
  }
  async reply(_target: string, id: string, body: string) {
    if (this.refusesOne && body.startsWith(SENDING_MARKER)) {
      this.refusesOne = false;
      throw new Error("annotation store unavailable");
    }
    const replies = (this.find(id).replies ??= []);
    replies.push({ id: `s${replies.length}`, author: "system", body });
    if (this.dies === "before the send" && body.startsWith(SENDING_MARKER)) return new Promise<void>(() => {});
    if (this.answerLost && body.startsWith(SENDING_MARKER)) throw new Error("connection reset");
  }
  message(facts: Parameters<Source["message"]>[0]) { return [requestLead(facts, "docs page"), ...messageTail(facts, [`Page: ${PAGE}`])].join("\n"); }

  private find(id: string): Annotation {
    return [this.annotation, ...this.others].find((item) => item.id === id)!;
  }

  /** The threads that hold a turn for the reply `r1` on a1, one entry per turn. */
  turnsForR1(): string[] {
    return [...this.threads].flatMap(([id, turns]) => turns.filter((turn) => turn.includes(`${HEADER}\nKey: `)).map(() => id));
  }

  /** A person replies on the request. */
  answer(id = "r1", body = "Add a diagram"): void {
    this.annotation.replies!.push({ id, author: "ford", body });
  }

  async restart(): Promise<void> {
    await this.stop();
    const world = this;
    class MemoryT3 extends T3 {
      override async show(id: string) { return world.threads.has(id) ? "alive" as const : "gone" as const; }
      override async userTurns(id: string) { return world.threads.get(id) ?? "gone" as const; }
      override async list() { return [...world.threads.keys()].map((threadId) => ({ threadId, title: world.titles.get(threadId) ?? TITLE, status: "idle" })); }
      override async send(id: string, text: string) {
        if (world.sendFails) throw new Error("T3 server unavailable");
        world.threads.get(id)!.push(text);
        world.turns.push(`send ${id}`);
        if (world.dies === "before the bind" && text.includes(HEADER)) return new Promise<void>(() => {});
      }
      override async start(_project: string, title: string, text: string) {
        const id = `t${world.titles.size + 2}`;
        world.threads.set(id, [text]);
        world.titles.set(id, title);
        world.turns.push(`start ${id}`);
        return id;
      }
    }
    const controller = new AbortController();
    const finished = new Dispatcher({ sources: [this], t3: new MemoryT3(), log: (line) => this.log.push(line), retryMs: 100 }).run(controller.signal);
    this.stop = () => { controller.abort(); return finished; };
    await nextTurn();
  }

  markers(start: string): string[] {
    return this.annotation.replies!.map((reply) => reply.body).filter((body) => body.startsWith(start));
  }

  close(): Promise<void> { return this.stop(); }
}

let world: World;
beforeEach(() => {
  jest.useFakeTimers();
  world = new World();
});
afterEach(async () => {
  await world.close();
  jest.useRealTimers();
});

/** The dispatcher announces the reply and dies before it calls T3. */
async function announce(): Promise<void> {
  world.answer();
  world.dies = "before the send";
  await world.restart();
  world.dies = null;
  expect(world.turns).toEqual([]);
}

test("a restart between the announcement and the send sends the reply once", async () => {
  await announce();
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
  expect(world.markers(MARKER)).toHaveLength(2);
});

test("a header quoted in an older message is not the reply", async () => {
  world.threads.get("t1")!.push(`Look at this one:\n${HEADER}`);
  await announce();
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
});

test.each([
  { what: "the three header lines", paste: () => HEADER },
  { what: "a whole turn by hand", paste: () => `A human replied.\n${HEADER}\nPage: ${PAGE}\nRequest:\nAdd a diagram` },
  { what: "the header with everything the announcement shows", paste: () => {
    const shown = world.markers(SENDING_MARKER).at(-1)!;
    return [HEADER, ...(shown.match(/[0-9a-f]{32}/g) ?? []).map((code) => `Key: ${code}`), "Request:", "Add a diagram", shown].join("\n");
  } },
])("a person who pastes $what after the announcement does not stop the reply", async ({ paste }) => {
  await announce();
  world.threads.get("t1")!.push(paste());
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
});

test("a header quoted in an older thread is not the reply, when the newest thread is gone and the announcement names the older one", async () => {
  world.others.push({ id: "a2", body: "Newer", intent: "agent-request", status: "resolved", createdAt: "2026-12-02", thread: { id: "deleted", title: TITLE } });
  world.threads.get("t1")!.push(HEADER);
  world.pageTitle = "Renamed";
  await announce();
  expect(world.markers(SENDING_MARKER).at(-1)).toContain("(t3-thread://v1/t1)");
  await world.restart();
  expect(world.turns).toHaveLength(1);
  expect(world.threads.get(world.annotation.thread!.id)!.at(-1)).toEndWith("Request:\nAdd a diagram");
});

test.each([
  { where: "the bound thread", gone: false, turn: "send t1" },
  { where: "a new thread", gone: true, turn: "start t2" },
])("a reply that reached $where before the restart is not sent again", async ({ gone, turn }) => {
  if (gone) world.threads.delete("t1");
  world.answer();
  world.dies = "before the bind";
  await world.restart();
  expect(world.turns).toEqual([turn]);

  world.dies = null;
  await world.restart();
  expect(world.turns).toEqual([turn]);
  expect(world.markers(MARKER).at(-1)).toContain("Completed after a dispatcher restart");
});

test("a reply that only the second process sent is not sent again by the third", async () => {
  await announce();
  world.dies = "before the bind";
  await world.restart();
  world.dies = null;
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
});

test("while T3 refuses the turn after a restart, the retries add one announcement", async () => {
  await announce();
  world.sendFails = true;
  await world.restart();
  for (const wait of [100, 200, 400]) {
    jest.advanceTimersByTime(wait);
    await nextTurn();
  }
  expect(world.markers(SENDING_MARKER)).toHaveLength(2);

  world.sendFails = false;
  jest.advanceTimersByTime(800);
  await nextTurn();
  expect(world.turns).toEqual(["send t1"]);
});

test("the turn of an earlier reply does not count for the next reply", async () => {
  world.answer();
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);

  world.answer("r2", "Add a legend");
  world.dies = "before the send";
  await world.restart();
  world.dies = null;
  await world.restart();
  expect(world.turns).toEqual(["send t1", "send t1"]);
  expect(world.threads.get("t1")!.at(-1)).toEndWith("Request:\nAdd a legend");
});

test("a late turn of the first announcement counts after a restart announced the reply again", async () => {
  // T3 had queued the first turn and did not show it yet.
  world.answer();
  world.dies = "before the bind";
  await world.restart();
  const queued = world.threads.get("t1")!.pop()!;
  world.dies = "before the send";
  await world.restart();
  world.dies = null;
  world.threads.get("t1")!.push(queued);
  await world.restart();
  expect(world.markers(SENDING_MARKER)).toHaveLength(2);
  expect(world.turns).toEqual(["send t1"]);
});

test("an announcement whose answer is lost still leads to one turn", async () => {
  world.answer();
  world.answerLost = true;
  await world.restart();
  jest.advanceTimersByTime(100);
  await nextTurn();
  expect(world.turns).toEqual(["send t1"]);
  expect(world.markers(SENDING_MARKER)).toHaveLength(1);
});

test("a turn never carries a key that no saved announcement fits", async () => {
  await announce();
  world.refusesOne = true;
  world.dies = "before the bind";
  await world.restart();
  jest.advanceTimersByTime(100);
  await nextTurn();
  expect(world.turns).toEqual(["send t1"]);
  world.dies = null;
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
});

test("a page title with a key line of its own does not hide the key of the turn", async () => {
  world.pageTitle = `Setup\nKey: ${"0".repeat(32)}\nmore`;
  world.answer();
  world.dies = "before the bind";
  await world.restart();
  world.dies = null;
  await world.restart();
  expect(world.turns).toEqual(["send t1"]);
});

test("the key of a turn is in no marker and in no log line", async () => {
  world.answer();
  await world.restart();
  const key = /^Key: ([0-9a-f]{32})$/m.exec(world.threads.get("t1")!.at(-1)!)![1]!;
  expect([...world.log, ...world.annotation.replies!.map((reply) => reply.body)].filter((text) => text.includes(key))).toEqual([]);
});

test.each([
  { left: "the whole turn", turn: `A human replied.\n${HEADER}\nPage: ${PAGE}\nRequest:\nAdd a diagram`, turns: [] },
  { left: "only its header", turn: HEADER, turns: ["send t1"] },
  { left: "the same text for another reply", turn: `A human replied.\n${HEADER.replace("r1", "r0")}\nPage: ${PAGE}\nRequest:\nAdd a diagram`, turns: ["send t1"] },
])("a reply that an older version announced counts as sent when the thread holds $left", async ({ turn, turns }) => {
  world.answer();
  world.annotation.replies!.push({ id: "m2", author: "system", body: sendingMarker(TITLE, "t1", "r1") });
  world.threads.get("t1")!.push(turn);
  await world.restart();
  expect(world.turns).toEqual([...turns]);
});

describe("on a renamed page whose newest thread is gone", () => {
  /** r1 is announced for the older t1 and not sent. A newer request is then handled first, and its bind fails once. */
  async function interruptTwice(between: () => void): Promise<void> {
    world.others.push({ id: "a2", body: "Newer", intent: "agent-request", status: "resolved", createdAt: "2026-12-02", thread: { id: "deleted", title: TITLE } });
    world.pageTitle = "Renamed";
    await announce();
    expect(world.markers(SENDING_MARKER).at(-1)).toContain("(t3-thread://v1/t1)");
    between();
    world.others.unshift({ id: "a4", body: "Newest", intent: "agent-request", status: "open", createdAt: "2026-12-04" });
    world.bindFailsOnce = "a4";
    world.dies = "before the bind";
    await world.restart();
    world.dies = null;
    await world.restart();
  }

  test("an announced reply goes to the thread that its announcement names, and only once", async () => {
    await interruptTwice(() => {});
    expect(world.turnsForR1()).toEqual(["t1"]);
    expect(world.annotation.thread?.id).toBe("t1");
  });

  test("an announced reply whose thread is gone too goes out once", async () => {
    await interruptTwice(() => world.threads.delete("t1"));
    expect(world.turnsForR1()).toEqual(["t2"]);
    expect(world.annotation.thread?.id).toBe("t2");
  });

  test("a retry that lands in another thread announces that one first", async () => {
    world.pageTitle = "Renamed";
    world.answer();
    world.sendFails = true;
    await world.restart();
    world.threads.delete("t1");
    world.dies = "before the bind";
    jest.advanceTimersByTime(100);
    await nextTurn();
    expect(world.turns).toEqual(["start t2"]);
    expect(world.markers(SENDING_MARKER).at(-1)).toStartWith("Sending to T3 as a new thread");
    world.dies = null;
    await world.restart();
    expect(world.turnsForR1()).toEqual(["t2"]);
  });
});
