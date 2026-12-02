import { afterEach, expect, it } from "bun:test";
import { useEffect } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useAnnotations } from "../react/index";

afterEach(cleanup);

it.each(["runAgent", "undoPatch"] as const)(
  "%s reports busy while a host operation for the annotation is pending",
  async (operation) => {
    const pending: (() => void)[] = [];
    const host = async () => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return { ok: true as const, summary: "Applied", patchId: "patch", changedIds: [] };
    };
    const { result } = renderHook(() => useAnnotations({
      target: null,
      onAddAnnotation: async () => {},
      onResolveAnnotation: async () => {},
      onClearSelection: () => {},
      onRunAgent: host,
      onUndoPatch: host,
    }));
    const busy = () => (operation === "runAgent"
      ? result.current.runningAgentIds
      : result.current.undoingPatchIds).has("a");
    const start = () => operation === "runAgent"
      ? result.current.runAgent("a")
      : result.current.undoPatch("a", "patch");

    act(() => { void start(); void start(); });
    expect(busy()).toBe(true);
    const first = pending.shift()!;
    await act(async () => first());
    const busyAfterFirst = busy();
    const hasPendingOperation = pending.length > 0;
    await act(async () => { for (const finish of pending) finish(); });
    expect(busyAfterFirst).toBe(hasPendingOperation);
    expect(busy()).toBe(false);
  },
);

it("keeps busy-state observers idle when only the composer draft changes", () => {
  let notifications = 0;
  const { result } = renderHook(() => {
    const annotations = useAnnotations({
      target: null,
      onAddAnnotation: async () => {},
      onResolveAnnotation: async () => {},
      onClearSelection: () => {},
    });
    useEffect(() => {
      notifications++;
    }, [annotations.runningAgentIds, annotations.undoingPatchIds]);
    return annotations;
  });
  const before = notifications;
  act(() => result.current.setBody("draft"));
  expect(notifications).toBe(before);
});
