import type { Statement, WireOutcome } from "./protocol.js";

// Outcome is how a request ended. unsent: the server never saw it. unknown:
// it may have been carried out.
export type Outcome =
  { status: "done" | "refused"; output: unknown } | { status: "unsent" | "unknown" };

interface Pending {
  do: string;
  input: unknown;
  deadline: number;
  sent: boolean;
  timer: ReturnType<typeof setTimeout>;
  settle: (outcome: Outcome) => void;
}

// Requests owns what the page wants done, until each has an outcome or its
// time is over.
export class Requests {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly added: () => void,
    private readonly ended: () => void, // a request ran out of time
  ) {}

  add(name: string, input: unknown, timeoutMs: number): Promise<Outcome> {
    // A copy, so that a later change to input does not change the request.
    const own = input === undefined ? undefined : JSON.parse(JSON.stringify(input));
    return new Promise((settle) => {
      const id = this.newId();
      const timer = setTimeout(() => {
        this.giveUp(id);
        this.ended();
      }, timeoutMs);
      const deadline = this.now() + timeoutMs;
      this.pending.set(id, { do: name, input: own, deadline, sent: false, timer, settle });
      this.added();
    });
  }

  get size(): number {
    return this.pending.size;
  }

  get hasUnsent(): boolean {
    return [...this.pending.values()].some((p) => !p.sent);
  }

  // stated is the page's part of a statement about what it wants done. It
  // counts as sent from here on: nobody can tell how far it gets.
  stated(): NonNullable<Statement["requests"]> {
    const out: NonNullable<Statement["requests"]> = {};
    for (const [id, p] of this.pending) {
      const left = p.deadline - this.now();
      if (left <= 0) continue;
      p.sent = true;
      out[id] = { do: p.do, input: p.input, left_ms: left };
    }
    return out;
  }

  settle(outcomes: Record<string, WireOutcome>): void {
    for (const [id, o] of Object.entries(outcomes)) {
      this.take(id)?.settle({ status: o.status, output: o.output });
    }
  }

  // discard gives up on every request.
  discard(): void {
    for (const id of [...this.pending.keys()]) this.giveUp(id);
  }

  private giveUp(id: string): void {
    const p = this.take(id);
    p?.settle({ status: p.sent ? "unknown" : "unsent" });
  }

  private take(id: string): Pending | undefined {
    const p = this.pending.get(id);
    clearTimeout(p?.timer);
    this.pending.delete(id);
    return p;
  }
}
