import { expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { sseJson } from "./source";

if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();

test("CRLF event frames deliver the same open and change signals as LF frames", async () => {
  const change = { annotationId: "a1", change: "created" };
  for (const newline of ["\n", "\r\n"]) {
    const stream = ["event: connected", "data: {}", "", `data: ${JSON.stringify(change)}`, "", ""].join(newline);
    const url = `data:text/event-stream,${encodeURIComponent(stream)}`;
    const events = [];
    for await (const event of sseJson(url, "/events", {}, new AbortController().signal)) events.push(event);
    expect(events).toEqual([null, change]);
  }
});

test("delivers events when CRLF frame delimiters cross chunk boundaries", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of ["event: connected\r", "\n\r", '\ndata: {"id":"a1"}\r', "\n\r", "\n"]) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  using fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream));
  const events = [];
  for await (const event of sseJson("https://example.invalid/events", "/events", {}, new AbortController().signal)) events.push(event);
  expect(events).toEqual([null, { id: "a1" }]);
});
