import type { Copies } from "./copies.js";
import { notify } from "./notify.js";
import { type Message, parseMessage, type Statement } from "./protocol.js";
import type { Requests } from "./requests.js";
import { type CurrentSettings, type Settings, TIMER_MAX_MS } from "./settings.js";
import type { OpenStream, StreamFailure } from "./stream.js";

// LinkProblem is why the last stream was lost or refused.
export interface LinkProblem {
  // network: no usable answer. ended: the server closed the stream. silent: no
  // message in time. message: one broke the protocol. refused: an HTTP status.
  // headers: the application's headers could not be made.
  kind: "network" | "ended" | "silent" | "message" | "refused" | "headers";
  status?: number;
  detail?: string | undefined; // what went wrong, where that is known
}

// LinkState is the way to the server as the application may show it.
export interface LinkState {
  // idle: nothing to say to the server, or the page is asleep. stopped: the
  // server refused; the application must act.
  readonly status: "idle" | "connecting" | "open" | "retrying" | "stopped";
  readonly who: string | undefined; // the identity the server named
  readonly problem: LinkProblem | null; // of the latest failure, while not open
  readonly failures: number; // streams lost in a row
  readonly lastMessageAt: number | null; // on this page's clock, once not open
  readonly settingsError: string | null; // why the last valid settings stay
}

export interface LinkDeps {
  open: OpenStream;
  copies: Copies;
  requests: Requests;
  settings: () => CurrentSettings;
  now: () => number;
  random: () => number; // [0, 1)
}

// The server knows the page and will not talk to it. Anything else may pass: a
// proxy answers 404, for one, while the server behind it restarts.
const REFUSALS = [401, 403];

// backoffMs is the delay before the next stream after n failures (from 1):
// exponential between the bounds, less a random share of up to the jitter.
export function backoffMs(failures: number, random: number, s: Settings): number {
  const base = Math.min(s.reconnectMaxMs, s.reconnectMinMs * 2 ** (failures - 1));
  return base * (1 - s.reconnectJitter * (1 - random));
}

// Link runs the one exchange of the protocol: state everything, read the
// answer, and state everything again when something changes or breaks.
export class Link {
  private state: LinkState = {
    status: "idle",
    who: undefined,
    problem: null,
    failures: 0,
    lastMessageAt: null,
    settingsError: null,
  };
  private readonly listeners = new Set<() => void>();
  private running = false;
  private asleep = false;
  private met = false; // whether the server has settled who the page is
  private stream: { close: () => void } | null = null;
  private waiting = false; // for the first message of the stream
  private dirty = false; // something changed while waiting
  private timer: ReturnType<typeof setTimeout> | undefined; // the next statement
  private silence: ReturnType<typeof setTimeout> | undefined; // the end of patience with the stream
  private beatMs = 0;
  private openSince: number | null = null; // the first message since a failure
  private heardAt = 0;
  private dueAt = 0; // when the next message is overdue
  private notBefore = 0; // the server asked not to hear from the page until then
  private settingsError: string | null = null;

  constructor(private readonly deps: LinkDeps) {}

  getState = (): LinkState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    this.say();
  }

  stop(): void {
    this.running = false;
    this.asleep = false; // the page is no longer watched, so nothing would wake it
    this.rest("idle");
  }

  // changed says that there is something new to state. Changes made close
  // together become one statement, and none cuts off an awaited answer.
  changed(): void {
    if (this.waiting) this.dirty = true;
    else if (this.state.status === "retrying" || this.state.status === "stopped") return;
    else this.sayIn(this.settings().collectMs);
  }

  // finished says that there is less to state. Only the last end matters: it
  // closes the stream.
  finished(): void {
    if (this.state.status === "open" && !this.waiting && !this.hasWishes()) this.rest("idle");
  }

  suspend(): void {
    this.asleep = true;
    if (this.running && this.state.status !== "stopped") this.rest("idle");
  }

  // wake states again unless the stream is known to be good.
  wake(): void {
    this.asleep = false;
    if (!this.running || this.waiting || this.state.status === "stopped") return;
    const good = this.state.status === "open" && this.deps.now() <= this.dueAt;
    if (!good) this.say();
  }

  // identityChanged forgets everything of the old identity and starts over.
  identityChanged(): void {
    this.met = false;
    this.rest("idle");
    this.set({ who: undefined });
    this.deps.copies.discard();
    this.deps.requests.discard();
    this.say();
  }

  private hasWishes(): boolean {
    return Object.keys(this.deps.copies.stated()).length > 0 || this.deps.requests.size > 0;
  }

  private sayIn(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.say(), Math.min(ms, TIMER_MAX_MS));
  }

  // say is the only place that opens a stream.
  private say(): void {
    const { firstMessageTimeoutMs } = this.settings();
    const early = this.notBefore - this.deps.now();
    if (early > 0 && this.running && !this.asleep && this.hasWishes()) {
      this.sayIn(early);
      this.set({ status: "retrying" });
      return;
    }
    if (this.running && !this.asleep && this.hasWishes() && this.state.status !== "open") {
      this.set({ status: "connecting" });
    }
    // Asked after every call that runs listeners: they may stop the link.
    if (!this.running || this.asleep) return;
    if (!this.hasWishes()) {
      this.rest("idle");
      return;
    }
    this.close();
    this.deps.copies.begin(this.dueAt, this.heardAt);
    const statement: Statement = { who: this.state.who, follow: this.deps.copies.stated() };
    if (this.met) statement.requests = this.deps.requests.stated();
    this.waiting = true;

    const stream = { close: () => {} };
    this.stream = stream;
    const current = (f: () => void) => {
      if (this.stream === stream) f();
    };
    this.expect(firstMessageTimeoutMs);
    stream.close = this.deps.open(JSON.stringify(statement), {
      message: (data) => current(() => this.hear(data)),
      end: (detail) => current(() => this.lose({ kind: "ended", detail })),
      fail: (failure) => current(() => this.refused(failure)),
    });
  }

  // expect sets how long the stream may stay silent, as far as a timer reaches.
  private expect(ms: number): void {
    const patience = Math.min(ms, TIMER_MAX_MS);
    this.dueAt = this.deps.now() + patience;
    clearTimeout(this.silence);
    this.silence = setTimeout(() => this.lose({ kind: "silent" }), patience);
  }

  private hear(data: string): void {
    const now = this.deps.now();
    // After a sleep the browser hands over old messages: they promise nothing.
    if (now > this.dueAt) {
      this.lose({ kind: "silent" });
      return;
    }
    const first = this.waiting;
    let message: Message;
    try {
      message = parseMessage(data, first);
    } catch (error) {
      this.lose({ kind: "message", detail: String(error) });
      return;
    }
    if (first && this.met && message.who !== this.state.who) {
      this.identityChanged();
      return;
    }
    this.take(message, now, first);
  }

  private take(message: Message, now: number, first: boolean): void {
    const stream = this.stream;
    try {
      this.deps.copies.apply(message.facts ?? {}, () => {
        this.vouched(message, now, first);
        return this.stream === stream; // a listener may stop or restart the link
      });
    } catch (error) {
      // A follower of the emptied copy may have stopped or restarted the link.
      if (this.stream === stream) this.lose({ kind: "message", detail: String(error) });
      return;
    }
    if (this.stream !== stream) return;
    this.deps.requests.settle(message.outcomes ?? {});

    const more = this.dirty || (first && this.deps.requests.hasUnsent);
    if (message.again_ms !== undefined) {
      this.close();
      this.sayIn(message.again_ms);
    }
    if (more) this.sayIn(0);
    else this.finished();
  }

  // vouched notes what a good message promises, and until when.
  private vouched(message: Message, now: number, first: boolean): void {
    if (first) {
      this.waiting = false;
      this.met = true;
      this.beatMs = message.beat_ms ?? 0;
    }
    const who = first ? message.who : this.state.who;
    const { silentBeats, firstMessageTimeoutMs } = this.settings();
    const patience =
      message.again_ms === undefined
        ? silentBeats * this.beatMs
        : message.again_ms + firstMessageTimeoutMs;
    this.heardAt = now;
    this.expect(patience);
    this.openSince ??= now;
    const steady = now - this.openSince >= this.beatMs;
    const failures = steady ? 0 : this.state.failures;
    this.set({ status: "open", who, problem: null, lastMessageAt: null, failures });
  }

  private refused({ status, retryAfterMs, headers, detail }: StreamFailure): void {
    if (status === null) {
      this.lose({ kind: headers ? "headers" : "network", detail });
    } else if (status === 409 && this.state.who !== undefined) {
      this.identityChanged();
    } else if (REFUSALS.includes(status)) {
      this.rest("stopped", { kind: "refused", status });
    } else {
      this.lose({ kind: "refused", status }, retryAfterMs);
    }
  }

  // lose is the only way to retry.
  private lose(problem: LinkProblem, atLeastMs = 0): void {
    const failures = this.state.failures + 1;
    const delay = backoffMs(failures, this.deps.random(), this.settings());
    this.notBefore = this.deps.now() + atLeastMs;
    this.rest("retrying", problem, failures, Math.max(atLeastMs, delay));
  }

  // rest closes the stream and opens another only after againMs, if given: no
  // copy is vouched for. Listeners run last, since they may restart the link.
  private rest(
    status: "idle" | "retrying" | "stopped",
    problem: LinkProblem | null = null,
    failures = 0,
    againMs?: number,
  ): void {
    this.close();
    if (againMs !== undefined) this.sayIn(againMs);
    this.openSince = null;
    this.set({ status, problem, failures, lastMessageAt: this.heardAt || null });
    this.deps.copies.distrust(this.heardAt);
  }

  private close(): void {
    clearTimeout(this.timer);
    clearTimeout(this.silence);
    this.waiting = false;
    this.dirty = false;
    const stream = this.stream;
    this.stream = null;
    stream?.close();
  }

  private settings(): Settings {
    const { settings, error } = this.deps.settings();
    this.settingsError = error; // shown with the next change: listeners must not run here
    return settings;
  }

  private set(change: Partial<LinkState>): void {
    const next = { ...this.state, settingsError: this.settingsError, ...change };
    const keys = Object.keys(next) as (keyof LinkState)[];
    if (keys.every((k) => next[k] === this.state[k])) return;
    this.state = next;
    notify(this.listeners);
  }
}
