import { expect, jest, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scheduler } from "node:timers/promises";

import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { Dispatcher, MARKER } from "./dispatcher";
import { PromptSource } from "./prompt";
import type { Annotation } from "./source";
import { T3 } from "./t3";

if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();

test("a new prompt request survives a temporary catalog failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "prompt-events-"));
  const path = "prompts/new.prompt.json";
  const service = "http://prompt.invalid";
  const change = { annotationId: "a1", change: "created" as const, intent: "agent-request", actor: "ford" };
  const event = { root, path, ...change };
  let published = false;
  let unavailable = true;
  const transport: { fetch(url: string | URL | Request, init?: RequestInit): Promise<Response> } = globalThis;
  const fetchMock = spyOn(transport, "fetch").mockImplementation(async (url) => {
    if (String(url) === service + "/api/events") {
      published = true;
      return new Response(`event: connected\n\ndata: ${JSON.stringify(event)}\n\n`);
    }
    if (String(url) !== service + "/rpc") throw new Error(`Unexpected URL: ${url}`);
    if (published && unavailable) {
      unavailable = false;
      return new Response("catalog unavailable", { status: 503 });
    }
    const prompts = published ? [{ title: "New", target: { promptPath: path } }] : [];
    return Response.json({ structuredContent: { projects: [{ root, prompts }] } });
  });
  try {
    const stateFile = join(root, "daemon.json");
    await Bun.write(stateFile, JSON.stringify({ url: service, token: "fixture" }));
    const source = new PromptSource(stateFile, root, root);
    expect(await source.targets()).toEqual([]);
    const events = [];
    for await (const item of source.events(new AbortController().signal)) events.push(item);

    const target = join(root, path);
    expect(await source.targets()).toEqual([target]);
    expect(events).toContainEqual({ kind: "annotation", target, ...change });
  } finally {
    fetchMock.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

async function withHeldCatalog(check: (fixture: {
  abort: AbortController;
  run: Promise<void>;
  turns: string[];
  held: Promise<void>;
  wasCancelled: () => boolean;
  release: () => void;
  releaseSnapshot: (...paths: string[]) => void;
  publish: (path: string) => void;
  knownReceived: Promise<void>;
  laterReceived: Promise<void>;
  repeatedFresh: Promise<void>;
  freshSent: Promise<void>;
  retryLogs: string[];
}) => Promise<void>, failLaterLookup = false): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "prompt-queue-"));
  const service = "http://prompt.invalid";
  const stateFile = join(root, "daemon.json");
  const abort = new AbortController();
  const encoder = new TextEncoder();
  const scanned = Promise.withResolvers<void>();
  const knownReceived = Promise.withResolvers<void>();
  const laterReceived = Promise.withResolvers<void>();
  const freshSent = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const repeatedFresh = Promise.withResolvers<void>();
  let freshEvents = 0;
  let cancelled = false;
  const catalog = Promise.withResolvers<Response>();
  const stream = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const annotations = new Map<string, Annotation>();
  const retryLogs: string[] = [];
  let discoveries = 0;

  function result(paths: string[]) {
    const prompts = paths.map((path) => ({ title: path, target: { promptPath: path } }));
    return Response.json({ structuredContent: { projects: [{ root, prompts }] } });
  }

  const transport: { fetch(url: string | URL | Request, init?: RequestInit): Promise<Response> } = globalThis;
  const fetchMock = spyOn(transport, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== service) throw new Error(`Unexpected URL: ${url}`);
    if (url.pathname === "/api/events") {
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
          controller.enqueue(encoder.encode("event: connected\n\n"));
          stream.resolve(controller);
        },
      }));
    }
    if (url.pathname === "/rpc") {
      discoveries += 1;
      if (discoveries === 1) return result(["known"]);
      if (discoveries === 2) return new Response("catalog unavailable", { status: 503 });
      if (discoveries === 3) {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => {
          cancelled = true;
          catalog.reject(signal.reason);
        }, { once: true });
        held.resolve();
        return catalog.promise;
      }
      if (failLaterLookup && discoveries === 4) return new Response("catalog unavailable", { status: 503 });
      return result(failLaterLookup ? ["known", "fresh", "later"] : ["known", "fresh"]);
    }

    const annotation = annotations.get(url.searchParams.get("path") ?? "");
    if (url.pathname === "/api/annotations") return Response.json({ annotations: annotation ? [annotation] : [] });
    if (!annotation) throw new Error(`Unexpected annotation write: ${url}`);
    if (url.pathname.endsWith("/thread")) {
      annotation.thread = JSON.parse(String(init?.body)).thread;
      return Response.json({});
    }
    if (url.pathname.endsWith("/replies")) {
      const { body, author } = JSON.parse(String(init?.body));
      const replies = annotation.replies ??= [];
      replies.push({ id: String(replies.length), body, author });
      if (annotation.id === "fresh" && body.startsWith(MARKER)) freshSent.resolve();
      return Response.json({});
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const t3 = new RecordingT3("/dev/null");
  const dispatcher = new Dispatcher({
    sources: [new PromptSource(stateFile, root, "fixture")],
    t3,
    retryMs: 0,
    log(line) {
      if (line.includes("scan done")) scanned.resolve();
      if (line.includes(`event created ${join(root, "known")} known`)) knownReceived.resolve();
      if (line.includes(`event created ${join(root, "later")} later`)) laterReceived.resolve();
      if (line.includes(`event created ${join(root, "fresh")} fresh`) && ++freshEvents === 2) repeatedFresh.resolve();
      if (line.includes("retry in")) retryLogs.push(line);
    },
  });

  let run: Promise<void> | undefined;
  const release = () => catalog.resolve(new Response("catalog still unavailable", { status: 503 }));
  try {
    await Bun.write(stateFile, JSON.stringify({ url: service, token: "fixture" }));
    run = dispatcher.run(abort.signal);
    await scanned.promise;
    const controller = await stream.promise;
    await check({
      abort, run, held: held.promise, wasCancelled: () => cancelled, release, turns: t3.turns,
      releaseSnapshot: (...paths) => catalog.resolve(result(paths)),
      repeatedFresh: repeatedFresh.promise,
      knownReceived: knownReceived.promise, laterReceived: laterReceived.promise, freshSent: freshSent.promise, retryLogs,
      publish(path) {
        if (!annotations.has(path)) annotations.set(path, { id: path, body: path, intent: "agent-request", status: "open" });
        const event = { root, path, annotationId: path, change: "created", intent: "agent-request", actor: "ford" };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      },
    });
  } finally {
    abort.abort();
    release();
    await run;
    await scheduler.yield();
    fetchMock.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

class RecordingT3 extends T3 {
  readonly turns: string[] = [];

  override async list() { return []; }

  override async start(_project: string, title: string) {
    this.turns.push(title);
    return title;
  }

  override async show(): Promise<"alive"> { return "alive"; }

  override async send(threadId: string) { this.turns.push(threadId); }
}

test("a held catalog lookup lets a received known prompt dispatch and retries the new prompt once", async () => {
  await withHeldCatalog(async (fixture) => {
    fixture.publish("fresh");
    await fixture.held;
    fixture.publish("known");
    await fixture.knownReceived;
    // Let the ready in-process requests finish while the catalog promise stays held.
    await scheduler.yield();

    expect(fixture.turns).toEqual(["known · prompt"]);
    fixture.release();
    await fixture.freshSent;
    expect(fixture.retryLogs).toHaveLength(1);

    fixture.publish("fresh");
    await scheduler.yield();
    expect(fixture.turns).toEqual(["known · prompt", "fresh · prompt"]);
  });
});

test("shutdown cancels held catalog discovery without another retry or a T3 turn", async () => {
  await withHeldCatalog(async (fixture) => {
    fixture.publish("fresh");
    await fixture.held;
    fixture.abort.abort();
    await fixture.run;
    await scheduler.yield();

    expect(fixture.wasCancelled()).toBe(true);
    fixture.release();
    await scheduler.yield();
    expect(fixture.turns).toEqual([]);
    expect(fixture.retryLogs).toEqual([]);
  });
});

test("a late catalog snapshot keeps the prompt discovered by a repeated event", async () => {
  await withHeldCatalog(async (fixture) => {
    fixture.publish("fresh");
    await fixture.held;
    fixture.publish("fresh");
    await fixture.repeatedFresh;
    fixture.releaseSnapshot("known");
    await scheduler.yield();

    expect(fixture.turns).toEqual(["fresh · prompt"]);
  });
});

test("two cold prompt requests each reach T3 once after sharing an older catalog lookup", async () => {
  jest.useFakeTimers();
  try {
    await withHeldCatalog(async (fixture) => {
      fixture.publish("fresh");
      await fixture.held;
      fixture.publish("later");
      await fixture.laterReceived;

      fixture.releaseSnapshot("known", "fresh");
      await scheduler.yield();
      jest.advanceTimersByTime(100);
      await scheduler.yield();

      expect([...fixture.turns].sort()).toEqual(["fresh · prompt", "later · prompt"]);
    }, true);
  } finally {
    jest.useRealTimers();
  }
});
