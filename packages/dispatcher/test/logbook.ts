import { Waiters } from "./waiters";

/** The dispatcher's log lines, for tests that wait on what it decided without a store change to show for it. */
export class Logbook extends Waiters {
  readonly lines: string[] = [];

  readonly log = (line: string): void => {
    this.lines.push(line);
    this.wake();
  };

  /** How many lines contain `text`. */
  count(text: string): number {
    return this.lines.filter((line) => line.includes(text)).length;
  }
}
