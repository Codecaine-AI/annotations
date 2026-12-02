// The browser check of the annotation mounts (PlaceComposer, FocusField,
// TrackTargets) and of the panel and popover in an Effect UI host. It bundles
// src/effect/mounts.browser.page.ts with Bun, serves it on a local port in
// 4850-4859 and drives it in Chromium.
//
// It proves: the panel and popover render as the host's children, take new
// props in place, reach the host's services and unmount with no DOM node,
// listener, timer or animation frame left, over many cycles; the popover
// sits below its anchor and the field has focus; TrackTargets follows the
// real pointer, reports a click and a Cmd-drag range, and leaves nothing when
// its Scope closes; and the panel's fibers all end with its Scope.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import "./mounts.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
// Under node_modules, so the page's bare imports resolve from the workspace.
const work = join(repo, "node_modules/.annotations-browser-check");

const probes = `
const live = new Map();
const ids = new WeakMap();
let nextId = 0;
const keyOf = (type, listener, options) => {
  if (listener === null || (typeof listener !== "function" && typeof listener !== "object")) return undefined;
  let id = ids.get(listener);
  if (id === undefined) ids.set(listener, (id = ++nextId));
  const capture = typeof options === "boolean" ? options : !!(options && options.capture);
  return type + "|" + id + "|" + capture;
};
const add = EventTarget.prototype.addEventListener;
const remove = EventTarget.prototype.removeEventListener;
EventTarget.prototype.addEventListener = function (type, listener, options) {
  const key = keyOf(type, listener, options);
  if (key !== undefined && !(this instanceof AbortSignal)) {
    let set = live.get(this);
    if (set === undefined) live.set(this, (set = new Set()));
    set.add(key);
  }
  return add.call(this, type, listener, options);
};
EventTarget.prototype.removeEventListener = function (type, listener, options) {
  const key = keyOf(type, listener, options);
  if (key !== undefined) live.get(this)?.delete(key);
  return remove.call(this, type, listener, options);
};
const timers = new Set();
const setT = globalThis.setTimeout, clearT = globalThis.clearTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const id = setT(() => { timers.delete(id); typeof fn === "function" && fn(...rest); }, ms); timers.add(id); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); return clearT(id); };
const setI = globalThis.setInterval, clearI = globalThis.clearInterval;
globalThis.setInterval = (...args) => { const id = setI(...args); timers.add(id); return id; };
globalThis.clearInterval = (id) => { timers.delete(id); return clearI(id); };
const frames = new Set();
const raf = globalThis.requestAnimationFrame.bind(globalThis), caf = globalThis.cancelAnimationFrame.bind(globalThis);
globalThis.requestAnimationFrame = (fn) => { const id = raf((t) => { frames.delete(id); fn(t); }); frames.add(id); return id; };
globalThis.cancelAnimationFrame = (id) => { frames.delete(id); caf(id); };
// Listeners on connected nodes, the document and the window: a removed node's listeners go with it.
globalThis.__probes = {
  listeners: () => { let n = 0; for (const [target, set] of live) if (target === window || target === document || (target instanceof Node && target.isConnected)) n += set.size; return n; },
  timers: () => timers.size,
  frames: () => frames.size,
};
`;

const page = `
import "./probes.js";
import { start } from ${JSON.stringify(join(repo, "src/effect/mounts.browser.page.ts"))};
start();
`;

let browser: Browser;
let server: Server;
let tab: Page;
const errors: Array<string> = [];

const listen = async (port: number): Promise<Server> => {
  const script = readFileSync(join(work, "dist/page.js"), "utf8");
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="host"></div><div id="effect"></div><script type="module" src="/page.js"></script></body></html>`;
  // node:http, not Bun.serve: the happy-dom preload replaces the global Response.
  const created = createServer((request, response) => {
    const js = request.url === "/page.js";
    response.writeHead(200, { "content-type": js ? "text/javascript" : "text/html" });
    response.end(js ? script : html);
  });
  await new Promise<void>((resolve, reject) => {
    created.once("error", reject);
    created.listen(port, "127.0.0.1", resolve);
  });
  return created;
};

beforeAll(async () => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  // Its own package.json: the package's "sideEffects": false would drop the probes import.
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "annotations-browser-check", private: true, sideEffects: true }));
  writeFileSync(join(work, "probes.js"), probes);
  writeFileSync(join(work, "page.ts"), page);
  const built = await Bun.build({
    entrypoints: [join(work, "page.ts")],
    outdir: join(work, "dist"),
    target: "browser",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  if (!built.success) throw new AggregateError(built.logs, "the browser check page did not build");
  let port = 4850;
  for (;;) {
    try {
      server = await listen(port);
      break;
    } catch (error) {
      if (port >= 4859) throw error;
      port++;
    }
  }
  browser = await chromium.launch();
  tab = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  tab.on("pageerror", (error) => errors.push(String(error)));
  tab.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await tab.goto(`http://127.0.0.1:${port}/`);
  await tab.waitForFunction(() => (globalThis as any).__t !== undefined);
  expect(errors).toEqual([]);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  rmSync(work, { recursive: true, force: true });
}, 30_000);

type Counts = { nodes: number; listeners: number; timers: number; frames: number };
const counts = (): Promise<Counts> =>
  tab.evaluate(() => ({
    nodes: document.querySelectorAll("*").length,
    listeners: (globalThis as any).__probes.listeners(),
    timers: (globalThis as any).__probes.timers(),
    frames: (globalThis as any).__probes.frames(),
  }));
const settled = async () => {
  await tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  return counts();
};
/** Runs `run` in the page with the page's handle, \`globalThis.__t\`. */
const t = <A>(run: (t: any) => A) => tab.evaluate(`(${run.toString()})(globalThis.__t)`) as Promise<Awaited<A>>;
const calls = () => t((t) => t.calls()) as Promise<Array<string>>;

/** Retries `check` until it passes or `timeout` ms pass: the page settles on its own clock. */
const eventually = async (check: () => Promise<void>, timeout = 5000) => {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
};

test("the panel and popover render in an Effect UI host, call the host back, and unmount with nothing left", async () => {
  await t((t) => t.mountHost());
  // The host root adds its delegated event listeners the first time a view uses each event type,
  // and keeps them for the root's life. One show and hide first, so the base holds them.
  await t((t) => t.show(true));
  await tab.locator("[data-annotation-composer] textarea").waitFor();
  await t((t) => t.show(false));
  const base = await settled();

  await t((t) => t.show(true));
  const panel = tab.locator("[data-plannotator=root]");
  await panel.waitFor();
  // No wrapper: the panel's root is the host grid's own child.
  expect(await panel.evaluate((node) => node.parentElement?.tagName)).toBe("MAIN");
  await panel.evaluate((node) => ((node as any).__mark = "same"));

  // The popover: below its anchor (bottom + 8), its stylesheet beside it, its field focused.
  const popover = tab.locator("[data-annotation-composer]");
  await popover.waitFor();
  await eventually(async () => expect(await popover.getAttribute("style")).toMatch(/top: ?148px/));
  expect(await tab.locator("style[data-annotation-ui=style]").count()).toBe(1);
  expect(await tab.evaluate(() => document.activeElement?.closest("[data-annotation-composer]") !== null)).toBe(true);
  await popover.locator("textarea").fill("Popover note");
  await popover.getByRole("button", { name: "Annotate" }).click();
  await eventually(async () => expect(await calls()).toContain("popover:agent-request:Popover note"));

  // The panel's composer files against the host's selection, and the host's new list renders in place.
  await panel.getByRole("button", { name: "Agent request" }).first().click();
  await panel.getByPlaceholder("Describe what you want an agent to do...").fill("  Rewrite it.  ");
  await panel.getByRole("button", { name: "Post annotation" }).click();
  await eventually(async () => expect(await calls()).toContain("add:intro:agent-request:Rewrite it."));
  await eventually(async () => expect(await calls()).toContain("clear"));
  await tab.getByText("Rewrite it.").waitFor();
  expect(await panel.evaluate((node) => (node as any).__mark)).toBe("same");

  // Run agent reports the host's failure; Resolve, focus and reply reach the host.
  await tab.locator("[data-plannotator-annotation-id=a2]").getByRole("button", { name: "Run agent" }).click();
  await tab.getByText("No agent here.").waitFor();
  await tab.getByRole("button", { name: "Block summary" }).click();
  await tab.locator("[data-plannotator-annotation-id=a1]").getByRole("button", { name: "Reply" }).click();
  expect(await tab.evaluate(() => document.activeElement?.closest("[data-plannotator-reply-composer]") !== null)).toBe(true);
  await tab.keyboard.type("On it.");
  await tab.keyboard.press("Control+Enter");
  await tab.locator("[data-annotation-reply-id=ra1]").waitFor();
  await tab.locator("[data-plannotator-annotation-id=a1]").getByRole("button", { name: "Resolve" }).click();
  await tab.locator("[data-plannotator-annotation-id=a1][data-plannotator-annotation-status=resolved]").waitFor();
  expect(await calls()).toEqual(expect.arrayContaining(["run:a2", "focus:summary", "reply:a1:On it.", "resolve:a1"]));
  expect(await tab.evaluate(() => (globalThis as any).__probes.listeners())).toBeGreaterThan(base.listeners);

  await t((t) => t.show(false));
  await eventually(async () => expect(await settled()).toEqual(base));

  // Twenty quick cycles leave nothing behind.
  for (let cycle = 0; cycle < 20; cycle++) {
    await t((t) => t.show(true));
    await tab.locator("[data-annotation-composer] textarea").waitFor();
    await t((t) => t.show(false));
  }
  await eventually(async () => expect(await settled()).toEqual(base));
  expect(errors).toEqual([]);
}, 120_000);

test("TrackTargets follows the pointer, reports a click and a Cmd-drag range, and leaves nothing when its Scope closes", async () => {
  const base = await settled();
  await t((t) => t.mountTargets());
  const first = tab.locator("[data-block=one]");
  await first.waitFor();
  expect(await tab.getByTestId("targets").getAttribute("data-annotation-targeting")).toBe("true");

  await first.hover();
  const chip = tab.locator("[data-annotation-ui=hover-chip]");
  await eventually(async () => expect(await chip.textContent()).toBe("Block one"));
  const ring = await tab.locator("[data-annotation-ui=hover-ring]").boundingBox();
  const box = (await first.boundingBox())!;
  expect(Math.round(ring!.y)).toBe(Math.round(box.y) - 3);
  expect(Math.round(ring!.width)).toBe(Math.round(box.width) + 6);

  await tab.locator("[data-block=two]").click();
  await eventually(async () => expect(await tab.getByTestId("reports").textContent()).toBe("target:Block two"));

  // A Cmd-drag over the first block's text reports the range.
  await tab.keyboard.down("Meta");
  await tab.mouse.move(box.x + 2, box.y + box.height / 2);
  await tab.mouse.down();
  await tab.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 });
  await tab.locator("[data-annotation-ui=drag-ring]").waitFor();
  await tab.mouse.up();
  await tab.keyboard.up("Meta");
  await eventually(async () => expect(await tab.getByTestId("reports").textContent()).toMatch(/^target:Block two\|range:Fir/));

  await t((t) => t.unmountTargets());
  expect(await tab.locator("[data-annotation-ui]").count()).toBe(0);
  await eventually(async () => expect(await settled()).toEqual(base));
  expect(errors).toEqual([]);
}, 60_000);

test("the Effect UI panel's fibers all end when its Scope closes", async () => {
  const result = await t((t) => t.directCycle());
  expect(result.drawn).toBe(1);
  expect(result.started).toBeGreaterThan(0);
  expect(result.live).toBe(0);
  expect(result.nodes).toBe(0);
}, 30_000);
