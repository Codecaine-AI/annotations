import { expect, test } from "bun:test";

import "../test/no-happy-dom";
import { FakeCanvasStudio } from "../test/fake-canvas-studio";
import { CanvasSource } from "./canvas";

test("a canvas reply rejects when its annotation is missing from the board", async () => {
  const studio = new FakeCanvasStudio({ flow: "Flow" });
  try {
    const source = new CanvasSource(studio.url, "/canvas");
    expect(await source.annotations("flow")).toEqual([]);
    await expect(source.reply("flow", "deleted", "Sending to T3")).rejects.toThrow();
  } finally {
    studio.stop();
  }
});
