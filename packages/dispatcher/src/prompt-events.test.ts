import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { PromptSource } from "./prompt";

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
