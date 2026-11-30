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
