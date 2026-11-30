import { expect, test } from "bun:test";

import { deliveryState, sendingMarker, sentMarker } from "./dispatcher";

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

test.each(["", " ", "\r\n", " \n"])("a saved delivery cursor leaves the next reply pending with suffix %j", (suffix) => {
  const delivered = { id: "r1", author: "ford", body: "Already sent" };
  const pending = { id: "r2", author: "ford", body: "Still pending" };
  const body = sentMarker("Setup · docs", "saved-thread", delivered.id, false) + suffix;
  const state = deliveryState({
    id: "a1", intent: "agent-request", status: "open", body: "Initial request",
    replies: [delivered, pending, { id: "m1", author: "system", body }],
  });
  expect(state).toEqual({ kind: "pending", delivery: { kind: "replied", delivered: "r2", text: "Still pending" } });
});

test("a padded in-flight cursor keeps its thread link and leaves later replies out of the turn", () => {
  const state = deliveryState({
    id: "a1", intent: "agent-request", status: "open", body: "Initial request",
    replies: [
      { id: "r1.2", author: "ford", body: "First reply" },
      { id: "r3", author: "ford", body: "Next reply" },
      { id: "m1", author: "system", body: sendingMarker("Setup · docs", "saved-thread", "r1.2") + " \r\n" },
    ],
  });
  expect(state).toEqual({
    kind: "in-flight",
    delivery: { kind: "created", delivered: "r1.2", text: "Initial request\n\nFirst reply" },
    threadId: "saved-thread",
  });
});

const titleWithThreadLink = 'See (t3-thread://v1/related-thread) and " (t3-thread://v1/quoted-thread). Delivery: request. Completed after a dispatcher restart:\nSetup · docs';

test.each([
  {
    format: "existing thread",
    body: sendingMarker(titleWithThreadLink, "saved-thread", "request"),
    threadId: "saved-thread",
  },
  {
    format: "new thread",
    body: sendingMarker(titleWithThreadLink, null, "request"),
    threadId: null,
  },
  {
    format: "legacy marker without a delivery cursor",
    body: `Sending to T3 thread "${titleWithThreadLink}" (t3-thread://v1/legacy-thread).`,
    threadId: "legacy-thread",
  },
])("recovers the saved thread ID for $format when the title contains thread links", ({ body, threadId }) => {
  const state = deliveryState({
    id: "a1",
    intent: "agent-request",
    status: "open",
    body: "Update the guide.",
    replies: [{ id: "m1", author: "system", body }],
  });
  expect(state).toMatchObject({ kind: "in-flight", threadId });
});

const titleWithDeliveryCursor = "Delivery: reply r1. Completed after a dispatcher restart: Setup · docs";

test.each([
  {
    marker: "Sent to T3 thread",
    expected: { kind: "idle" },
  },
  {
    marker: "Sending to T3 thread",
    expected: {
      kind: "in-flight",
      delivery: { kind: "created", delivered: "request", text: "Update the guide.\n\nFirst reply\n\nSecond reply" },
      threadId: "saved-thread",
    },
  },
])("uses marker position for cursorless $marker even when its title names a reply", ({ marker, expected }) => {
  const state = deliveryState({
    id: "a1",
    intent: "agent-request",
    status: "open",
    body: "Update the guide.",
    replies: [
      { id: "r1", author: "ford", body: "First reply" },
      { id: "r2", author: "ford", body: "Second reply" },
      { id: "m1", author: "system", body: `${marker} "${titleWithDeliveryCursor}" (t3-thread://v1/saved-thread).` },
    ],
  });
  expect(state).toEqual(expected);
});
