const encoder = new TextEncoder();

export class SseFixture {
  private readonly subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private subscribeWaiters: (() => void)[] = [];

  subscribed(): Promise<void> {
    return new Promise((resolve) => this.subscribeWaiters.push(resolve));
  }

  response(): Response {
    let own: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        own = controller;
        this.subscribers.add(controller);
        controller.enqueue(encoder.encode("event: connected\ndata: ok\n\n"));
        const waiters = this.subscribeWaiters;
        this.subscribeWaiters = [];
        for (const resolve of waiters) resolve();
      },
      cancel: () => {
        this.subscribers.delete(own);
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  emit(event: object): void {
    const frame = encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
    for (const controller of this.subscribers) controller.enqueue(frame);
  }

  close({ clearSubscribers = false } = {}): void {
    for (const controller of this.subscribers) {
      try {
        controller.close();
      } catch {
        // already closed
      }
    }
    if (clearSubscribers) this.subscribers.clear();
  }
}
