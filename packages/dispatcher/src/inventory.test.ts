import { expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { FakeDocs } from "../test/fake-docs-server";
import { useFakeT3 } from "../test/fake-t3";
import { Dispatcher, MARKER } from "./dispatcher";
import { DocsSource } from "./docs";
import type { Annotation, SourceEvent } from "./source";
import { T3 } from "./t3";

if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();

test.each(["recover", "abort"] as const)("startup inventory on a quiet stream can %s after a failure", async (outcome) => {
  const docs = new FakeDocs({ guide: "Guide" });
  const pending = docs.seed("guide", { body: "Update the guide", intent: "agent-request", author: "ford" });
  const t3 = useFakeT3();
  const controller = new AbortController();
  const quiet = Promise.withResolvers<void>();
  let connections = 0;
  let inventories = 0;
  class QuietSource extends DocsSource {
    override async *events(signal: AbortSignal): AsyncGenerator<SourceEvent> {
      connections++;
      yield { kind: "open" };
      quiet.resolve();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    override async targets(): Promise<string[]> {
      if (++inventories === 1) throw new Error("tree unavailable");
      return ["guide"];
    }
  }
  const dispatcher = new Dispatcher({
    sources: [new QuietSource(async () => ({ url: docs.url }), "/project")],
    t3: new T3("t3", { provider: "test", model: "test" }),
    log: () => {},
    retryMs: 100,
  });
  jest.useFakeTimers();
  const run = dispatcher.run(controller.signal);
  try {
    await quiet.promise;
    // Let the failed inventory settle before advancing the retry clock.
    await nextTurn();
    if (outcome === "abort") controller.abort();
    jest.advanceTimersByTime(100);
    await nextTurn();
    expect(inventories).toBe(outcome === "abort" ? 1 : 2);
    expect(connections).toBe(1);
    if (outcome === "recover") {
      await docs.whenever(() => docs.annotation(pending.id).replies?.some((r) => r.body.startsWith(MARKER)) === true);
      expect(t3.turnsFor(pending.id)).toHaveLength(1);
    }
  } finally {
    controller.abort();
    await run;
    jest.useRealTimers();
    docs.stop();
  }
});

test.each(["recover", "shutdown", "reconnect"] as const)("partial inventory on a quiet stream can %s after a target read fails", async (outcome) => {
  const docs = new FakeDocs({ flaky: "Flaky", healthy: "Healthy" });
  const flaky = docs.seed("flaky", { body: "Update the flaky page", intent: "agent-request", author: "ford" });
  const healthy = docs.seed("healthy", { body: "Update the healthy page", intent: "agent-request", author: "ford" });
  const t3 = useFakeT3();
  const controller = new AbortController();
  const disconnect = new AbortController();
  let connections = 0;
  let inventories = 0;
  let flakyReads = 0;

  class QuietSource extends DocsSource {
    override async *events(signal: AbortSignal): AsyncGenerator<SourceEvent> {
      const end = ++connections === 1 ? AbortSignal.any([signal, disconnect.signal]) : signal;
      yield { kind: "open" };
      if (!end.aborted) await new Promise<void>((resolve) => end.addEventListener("abort", () => resolve(), { once: true }));
    }
    override async targets(): Promise<string[]> {
      inventories++;
      return ["flaky", "healthy"];
    }
    override async annotations(target: string): Promise<Annotation[]> {
      if (target === "flaky" && ++flakyReads === 1) throw new Error("annotations unavailable");
      return super.annotations(target);
    }
  }

  const dispatcher = new Dispatcher({
    sources: [new QuietSource(async () => ({ url: docs.url }), "/project")],
    t3: new T3("t3", { provider: "test", model: "test" }),
    log: () => {},
    retryMs: 100,
    reconnectMs: 500,
  });
  const sent = (annotation: Annotation) =>
    docs.annotation(annotation.id).replies?.filter((reply) => reply.body.startsWith(MARKER)).length ?? 0;
  jest.useFakeTimers();
  const run = dispatcher.run(controller.signal);
  try {
    await docs.whenever(() => sent(healthy) === 1);
    expect(t3.turnsFor(healthy.id)).toHaveLength(1);
    expect(t3.turnsFor(flaky.id)).toHaveLength(0);
    expect(flakyReads).toBe(1);

    if (outcome === "shutdown") controller.abort();
    if (outcome === "reconnect") disconnect.abort();
    await nextTurn();
    jest.advanceTimersByTime(100);
    await nextTurn();

    if (outcome === "recover") {
      expect(flakyReads).toBeGreaterThan(1);
    } else {
      expect(flakyReads).toBe(1);
      expect(t3.turnsFor(flaky.id)).toHaveLength(0);
    }
    expect(inventories).toBe(1);
    expect(connections).toBe(1);
    expect(docs.annotationReads("healthy")).toBe(2);

    if (outcome === "reconnect") jest.advanceTimersByTime(400);
    if (outcome !== "shutdown") {
      await docs.whenever(() => sent(flaky) === 1);
      expect(flakyReads).toBe(3);
      expect(t3.turnsFor(flaky.id)).toHaveLength(1);
    }
    expect(sent(healthy)).toBe(1);
    expect(t3.turnsFor(healthy.id)).toHaveLength(1);
    expect(inventories).toBe(outcome === "reconnect" ? 2 : 1);
    expect(connections).toBe(outcome === "reconnect" ? 2 : 1);
  } finally {
    controller.abort();
    await run;
    jest.useRealTimers();
    docs.stop();
  }
});
