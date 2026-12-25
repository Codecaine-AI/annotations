/** Lets a test wait for a condition on a fixture. The fixture calls `wake` after each change. */
export class Waiters {
  private waiters: { predicate: () => boolean; resolve: () => void }[] = [];

  /** Resolves when `predicate` holds, checked now and after every wake. */
  whenever(predicate: () => boolean): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ predicate, resolve }));
  }

  protected wake(): void {
    const ready = this.waiters.filter((waiter) => waiter.predicate());
    this.waiters = this.waiters.filter((waiter) => !ready.includes(waiter));
    for (const waiter of ready) waiter.resolve();
  }
}
