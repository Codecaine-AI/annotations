import { expect, test } from "bun:test";

import { deliveryState, sentMarker } from "./dispatcher";

test("a title containing delivery text leaves an already delivered reply idle", () => {
  const reply = { id: "r1", author: "ford", body: "Include the setup steps." };
  for (const recovered of [false, true]) {
    const body = sentMarker("Delivery: request. · docs", "thread-1", reply.id, recovered);
    const state = deliveryState({
      id: "a1",
      intent: "agent-request",
      status: "open",
      body: "Update the guide.",
      replies: [reply, { id: "m1", author: "system", body }],
    });
    expect(state).toEqual({ kind: "idle" });
  }
});

test("a historical recovered delivery leaves later human replies pending", () => {
  const state = deliveryState({
    id: "a1", intent: "agent-request", status: "open", body: "Initial request",
    replies: [
      { id: "r1", author: "ford", body: "Already sent" },
      { id: "r2", author: "ford", body: "Still pending" },
      { id: "m1", author: "system", body: 'Sent to T3 thread "Setup · docs" (t3-thread://v1/t1). Delivery: reply r1. Completed after a dispatcher restart: check that the thread received it.' },
    ],
  });
  expect(state).toMatchObject({ kind: "pending", delivery: { delivered: "r2", text: "Still pending" } });
});
