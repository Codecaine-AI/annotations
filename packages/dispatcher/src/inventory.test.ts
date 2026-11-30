import { expect, jest, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { FakeDocs } from "../test/fake-docs-server";
import { useFakeT3 } from "../test/fake-t3";
import { Dispatcher, MARKER } from "./dispatcher";
import { DocsSource } from "./docs";
import type { SourceEvent } from "./source";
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
