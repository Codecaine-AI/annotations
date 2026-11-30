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

test("delivers JSON with an empty event type and filters named events", async () => {
  const stream = [
    "event: connected\n\n",
    'event:\ndata: {"id":"empty"}\n\n',
    'event: keepalive\nevent: \ndata: {"id":"reset"}\n\n',
    'event: keepalive\ndata: {"id":"named"}\n\n',
    'event:  \ndata: {"id":"space-name"}\n\n',
  ].join("");
  const url = `data:text/event-stream,${encodeURIComponent(stream)}`;
  const events = [];
  for await (const event of sseJson(url, "/events", {}, new AbortController().signal)) events.push(event);
  expect(events).toEqual([null, { id: "empty" }, { id: "reset" }]);
});

test("delivers unnamed JSON after an empty data field across chunks", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const chunks = [
        "event: connected\r\n\r\ndata:\r",
        '\ndata: {"id":"prefixed"}\r\n\r',
        '\nevent: keepalive\ndata:\ndata: {"id":"named"}\n\n',
        'data: []\n\ndata: {"id":"plain"}\n\ndata: {"id":"incomplete"}',
      ];
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  using fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream));
  const events = [];
  for await (const event of sseJson("https://example.invalid/events", "/events", {}, new AbortController().signal)) events.push(event);
  expect(events).toEqual([null, { id: "prefixed" }, { id: "plain" }]);
});

test.each([
  ["standalone CR", 'event: connected\r\rdata: {\rdata: "id":"a1"}\r\r'],
  ["mixed CR, LF and CRLF", 'event: connected\r\r\ndata: {\n' + 'data: "id":"a1"}\r\n\r'],
])("delivers %s frames and ignores the incomplete tail", async (_label, frames) => {
  const stream = frames + 'data: {"id":"unfinished"}\r';
  const url = `data:text/event-stream,${encodeURIComponent(stream)}`;
  const events = [];
  for await (const event of sseJson(url, "/events", {}, new AbortController().signal)) events.push(event);
  expect(events).toEqual([null, { id: "a1" }]);
});
