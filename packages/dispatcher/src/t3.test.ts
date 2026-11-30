import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { T3 } from "./t3";

const t3 = new T3(join(import.meta.dir, "../test/bin/t3-show"));

describe.each(["show", "userTurns"] as const)("%s", (method) => {
  test.each(["missing", "deleted"])("reports a %s thread as gone", async (threadId) => {
    expect(await t3[method](threadId)).toBe("gone");
  });

  test("rejects a server failure", async () => {
    await expect(t3[method]("unavailable")).rejects.toThrow();
  });
});

test("show reports an active thread as alive", async () => {
  expect(await t3.show("active")).toBe("alive");
});

test("userTurns returns only user messages in order", async () => {
  expect(await t3.userTurns("active")).toEqual(["First request", "Follow-up"]);
});
