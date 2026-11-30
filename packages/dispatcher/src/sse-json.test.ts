import { expect, test } from "bun:test";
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
