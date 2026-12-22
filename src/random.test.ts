import { afterEach, beforeEach, expect, it, vi } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import { Copies, type Thing } from "./copies.js";
import { Link } from "./link.js";
import type { Fact, Message, Statement } from "./protocol.js";
import { Requests } from "./requests.js";
import type { StreamHandlers } from "./stream.js";

// The library against a server that keeps the rules of PROTOCOL.md, over a
// network that delays, loses and cuts at random, while the server restarts and
// the user changes. Whatever happens, the page must not be wrong.

const BEAT = 1000;
const MAX_DELAY = 400;
const settings = {
  ...defaults,
  reconnectMinMs: 50,
  reconnectMaxMs: 500,
  firstMessageTimeoutMs: 1000,
};
const log: Thing<string[]> = {
  name: "log",
  apply: (value, change) => [...value, ...(change as string[])],
};

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

// mulberry32, so that a failing seed can be run again.
function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

interface Stream {
  user: string;
  version: number | null;
  asked: string[];
  on: StreamHandlers;
  arrives: number; // when the latest message arrives: they keep their order
}

class Server {
  user = "u0";
  readonly logs = new Map<string, string[]>();
  private readonly acted = new Set<string>();
  private readonly streams = new Set<Stream>();
  private epoch = 0;

  constructor(private readonly random: () => number) {
    setInterval(() => this.send({}), BEAT);
  }

  logOf = (user: string) => this.logs.get(user) ?? [];

  open = (body: string, on: StreamHandlers): (() => void) => {
    let closed = false;
    const guarded: StreamHandlers = {
      message: (m) => closed || on.message(m),
      end: () => closed || on.end(),
      fail: (f) => closed || on.fail(f),
    };
    const user = this.user;
    const lost = this.random() < 0.1;
    setTimeout(() => !lost && this.serve(JSON.parse(body), user, guarded), this.delay());
    return () => {
      closed = true;
    };
  };

  private delay = () => this.random() * MAX_DELAY;

  private serve(s: Statement, user: string, on: StreamHandlers): void {
    if (user !== this.user || (s.who !== undefined && s.who !== user)) {
      on.fail({ status: 409 });
      return;
    }
    const requests = s.requests ?? {};
    for (const [id, r] of Object.entries(requests)) {
      const key = `${user} ${id}`;
      if (this.acted.has(key)) continue;
      this.acted.add(key);
      this.logs.set(user, [...this.logOf(user), String(r.input)]);
    }
    const [epoch, version] = (s.follow?.log?.version ?? "").split(":").map(Number);
    const known = epoch === this.epoch && version !== undefined ? version : null;
    const stream = { user, version: known, asked: Object.keys(requests), on, arrives: 0 };
    this.streams.add(stream);
    this.send({ who: user, beat_ms: BEAT }, stream);
    this.send({});
  }

  private fact(stream: Stream): Fact {
    const all = this.logOf(stream.user);
    const version = `${this.epoch}:${all.length}`;
    const from = stream.version;
    stream.version = all.length;
    if (from === all.length) return { same: true };
    return from === null ? { version, value: all } : { version, change: all.slice(from) };
  }

  private send(base: Message, only?: Stream): void {
    for (const stream of only ? [only] : this.streams) {
      const outcomes = Object.fromEntries(
        stream.asked.map((id) => [id, { status: "done" as const }]),
      );
      const message = { ...base, facts: { log: this.fact(stream) }, outcomes };
      stream.arrives = Math.max(stream.arrives, Date.now() + this.delay());
      const text = JSON.stringify(message);
      setTimeout(() => stream.on.message(text), stream.arrives - Date.now());
    }
  }

  cut(): void {
    for (const stream of this.streams) setTimeout(() => stream.on.end(), this.delay());
    this.streams.clear();
  }

  restart(): void {
    this.epoch++;
    this.cut();
  }

  // signIn ends every stream of the user before.
  signIn(user: string): void {
    this.user = user;
    this.cut();
  }
}

function run(seed: number): number {
  const random = randomFrom(seed);
  const server = new Server(random);
  let ids = 0;
  const copies = new Copies(
    () => settings,
    Date.now,
    () => link.changed(),
  );
  const requests = new Requests(
    Date.now,
    () => `r${++ids}`,
    () => link.changed(),
    () => link.finished(),
  );
  const link: Link = new Link({
    open: server.open,
    copies,
    requests,
    settings: () => ({ settings, error: null }),
    now: Date.now,
    random,
  });
  const held = () => (copies.get("log").value ?? []) as string[];
  // Collected, not thrown: what a follower throws is not the library's error.
  const wrong: string[] = [];
  let checks = 0;
  const check = () => {
    checks++;
    const who = link.getState().who;
    const truth = who === undefined ? [] : server.logOf(who).slice(0, held().length);
    if (JSON.stringify(held()) !== JSON.stringify(truth)) wrong.push(`${who}: ${held()}`);
    if (link.getState().problem?.kind === "message") wrong.push("a good message was refused");
  };
  copies.follow(log, check);
  link.start();

  for (let i = 0; i < 60; i++) {
    const dice = random();
    if (dice < 0.5) {
      const owner = link.getState().who;
      const text = `${owner} ${i}`;
      void requests.add("append", text, 500 + random() * 5000);
    } else if (dice < 0.6) server.cut();
    else if (dice < 0.65) server.restart();
    else if (dice < 0.7) server.signIn(server.user === "u0" ? "u1" : "u0");
    else if (dice < 0.75) link.suspend();
    else link.wake();
    vi.advanceTimersByTime(random() * 800);
  }
  link.wake();
  vi.advanceTimersByTime(20_000);

  expect(wrong).toEqual([]);
  expect(checks).toBeGreaterThan(10);
  // The page has caught up, and nothing was done twice or as someone else.
  expect(link.getState()).toMatchObject({ status: "open", who: server.user });
  expect(copies.get("log")).toMatchObject({ trusted: true, value: server.logOf(server.user) });
  expect(requests.size).toBe(0);
  for (const [user, entries] of server.logs) {
    expect(new Set(entries).size).toBe(entries.length);
    for (const entry of entries) expect(entry).toMatch(new RegExp(`^(${user}|undefined) `));
  }
  link.stop();
  vi.clearAllTimers();
  return [...server.logs.values()].flat().length;
}

it("is never wrong, whatever the network does", () => {
  let acted = 0;
  for (let seed = 1; seed <= 200; seed++) {
    try {
      acted += run(seed);
    } catch (cause) {
      throw new Error(`seed ${seed}`, { cause });
    }
  }
  expect(acted).toBeGreaterThan(1000); // the runs did get something done
});
