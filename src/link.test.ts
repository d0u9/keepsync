import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import { Copies, type Thing } from "./copies.js";
import { backoffMs, Link } from "./link.js";
import type { Message, Statement } from "./protocol.js";
import { Requests } from "./requests.js";
import type { StreamFailure, StreamHandlers } from "./stream.js";

const thing: Thing<unknown> = { name: "a" };
const other: Thing<unknown> = { name: "b" };
const BEAT = 1000;
const LOST = BEAT * defaults.silentBeats;

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

// setup follows one thing and starts. Each opened stream records what the page
// stated and lets a test answer.
function setup({ follow = true } = {}) {
  const streams: { said: Statement; on: StreamHandlers; closed: boolean }[] = [];
  let n = 0;
  let settings = { settings: defaults, error: null as string | null };
  const copies = new Copies(
    () => defaults,
    Date.now,
    () => link.changed(),
  );
  const requests = new Requests(
    Date.now,
    () => `r${++n}`,
    () => link.changed(),
    () => link.finished(),
  );
  const link: Link = new Link({
    open: (statement, on) => {
      const stream = { said: JSON.parse(statement) as Statement, on, closed: false };
      streams.push(stream);
      return () => {
        stream.closed = true;
      };
    },
    copies,
    requests,
    settings: () => settings,
    now: Date.now,
    random: () => 1, // jitter takes nothing off
  });
  const leave = follow ? copies.follow(thing, () => {}) : () => {};
  const last = () => {
    const stream = streams.at(-1);
    if (!stream) throw new Error("no stream");
    return stream;
  };
  const say = (message: Message | string) =>
    last().on.message(typeof message === "string" ? message : JSON.stringify(message));
  const greet = (message: Message = {}) => say({ who: "u", beat_ms: BEAT, ...message });
  const fail = (failure: StreamFailure) => last().on.fail(failure);
  const status = () => link.getState().status;
  const setSettings = (s: typeof settings) => {
    settings = s;
  };
  link.start();
  return { link, copies, requests, streams, last, say, greet, fail, status, leave, setSettings };
}
const pass = (ms: number) => vi.advanceTimersByTime(ms);

describe("stating", () => {
  it("states what it follows, then the version it holds", () => {
    const { copies, streams, last, greet, status } = setup();
    expect(last().said).toEqual({ follow: { a: {} } });
    expect(status()).toBe("connecting");
    greet({ facts: { a: { value: 1, version: "v1" } } });
    expect(status()).toBe("open");
    copies.follow(other, () => {});
    pass(defaults.collectMs);
    expect(streams).toHaveLength(2);
    expect(streams[0]?.closed).toBe(true);
    expect(last().said).toEqual({
      who: "u",
      follow: { a: { version: "v1" }, b: {} },
      requests: {},
    });
    expect(status()).toBe("open"); // no flicker for a planned change
    expect(copies.get("a").trusted).toBe(true);
  });

  it("collects changes made close together", () => {
    const { copies, streams, last, greet } = setup();
    greet();
    copies.follow(other, () => {});
    pass(defaults.collectMs - 1);
    copies.follow({ name: "c" }, () => {});
    pass(defaults.collectMs - 1);
    expect(streams).toHaveLength(1);
    pass(1);
    expect(streams).toHaveLength(2);
    expect(Object.keys(last().said.follow ?? {})).toEqual(["a", "b", "c"]);
  });

  it("never cuts off an awaited answer, and states what changed after it", () => {
    const { copies, streams, last, greet } = setup();
    copies.follow(other, () => {});
    pass(defaults.firstMessageTimeoutMs - 1);
    expect(streams).toHaveLength(1);
    greet();
    pass(0);
    expect(streams).toHaveLength(2);
    expect(Object.keys(last().said.follow ?? {})).toEqual(["a", "b"]);
    greet();
    pass(BEAT);
    expect(streams).toHaveLength(2);
  });
});

describe("having nothing to say", () => {
  it("opens nothing with nothing to say, and closes after the last wish", () => {
    const quiet = setup({ follow: false });
    pass(60_000);
    expect(quiet.streams).toHaveLength(0);
    expect(quiet.status()).toBe("idle");

    const { greet, leave, streams, status } = setup();
    greet();
    leave();
    pass(defaults.lingerMs / 5);
    greet({});
    pass(defaults.lingerMs / 5);
    greet({});
    pass(defaults.lingerMs / 5);
    greet({});
    pass(defaults.lingerMs / 5);
    greet({});
    pass(defaults.lingerMs / 5 + defaults.collectMs);
    expect(streams).toHaveLength(1);
    expect(streams[0]?.closed).toBe(true);
    expect(status()).toBe("idle");
  });

  it("does nothing before start and after stop, and starts once", () => {
    const { link, copies, streams, greet } = setup();
    link.start();
    expect(streams).toHaveLength(1);
    greet({ facts: { a: { value: 1 } } });
    link.stop();
    expect(streams[0]?.closed).toBe(true);
    expect(copies.get("a")).toMatchObject({ value: 1, trusted: false });
    expect(link.getState()).toMatchObject({ status: "idle", lastMessageAt: 1_000_000 });
    copies.follow(other, () => {});
    link.wake();
    link.identityChanged();
    pass(60_000);
    expect(streams).toHaveLength(1);
    link.start();
    expect(streams).toHaveLength(2);
  });
});

describe("requests", () => {
  it("are stated only once the server has settled who the page is", async () => {
    const { requests, last, streams, greet, say } = setup({ follow: false });
    const outcome = requests.add("go", 1, 10_000);
    pass(defaults.collectMs);
    expect(last().said).toEqual({ follow: {} });
    greet();
    pass(0);
    expect(last().said).toMatchObject({ who: "u", requests: { r1: { do: "go", input: 1 } } });
    greet();
    say({ outcomes: { r1: { status: "done", output: 2 } } });
    expect(await outcome).toEqual({ status: "done", output: 2 });
    expect(last().closed).toBe(true); // nothing else to talk about
    expect(streams).toHaveLength(2);
  });

  it("are stated again until they have an outcome", () => {
    const { requests, last, greet } = setup();
    greet();
    requests.add("go", 1, 60_000);
    pass(defaults.collectMs);
    greet();
    last().on.end();
    pass(defaults.reconnectMinMs);
    expect(last().said.requests).toHaveProperty("r1");
  });

  it("show their effect before their outcome", async () => {
    const { copies, requests, greet, say } = setup();
    greet();
    const outcome = requests.add("go", 1, 60_000).then(() => copies.get("a").value);
    pass(defaults.collectMs);
    greet();
    say({ facts: { a: { value: "new" } }, outcomes: { r1: { status: "done" } } });
    expect(await outcome).toBe("new");
  });

  it("close the stream when the last one runs out of time", () => {
    const { requests, greet, last, status } = setup({ follow: false });
    requests.add("go", 1, 2500);
    pass(defaults.collectMs);
    greet();
    pass(0);
    greet();
    pass(2500);
    expect(last().closed).toBe(true);
    expect(status()).toBe("idle");
  });
});

describe("losing the stream", () => {
  it("retries with a growing delay", () => {
    const { link, streams, last, fail, copies } = setup();
    fail({ status: null });
    expect(link.getState()).toMatchObject({
      status: "retrying",
      failures: 1,
      problem: { kind: "network" },
    });
    copies.follow(other, () => {}); // does not shorten the wait
    pass(999);
    expect(streams).toHaveLength(1);
    pass(1);
    expect(streams).toHaveLength(2);
    expect(link.getState()).toMatchObject({ status: "connecting", problem: { kind: "network" } });
    fail({ status: 500 });
    expect(link.getState().problem).toEqual({ kind: "refused", status: 500 });
    pass(1999);
    expect(streams).toHaveLength(2);
    pass(1);
    expect(streams).toHaveLength(3);
    last().on.end();
    expect(link.getState()).toMatchObject({ failures: 3, problem: { kind: "ended" } });
  });

  it("waits as long as the server asks", () => {
    const { streams, fail } = setup();
    fail({ status: 503, retryAfterMs: 5000 });
    pass(4999);
    expect(streams).toHaveLength(1);
    pass(1);
    expect(streams).toHaveLength(2);
    fail({ status: 429, retryAfterMs: 1 });
    pass(1999);
    expect(streams).toHaveLength(2);
    pass(1);
    expect(streams).toHaveLength(3);
  });
});

describe("the wait for a retry", () => {
  it("does not shorten the wait a server asks for, whatever happens", () => {
    const { link, copies, streams, fail, status } = setup();
    fail({ status: 503, retryAfterMs: 60_000 });
    link.wake();
    expect(status()).toBe("retrying");
    link.suspend();
    link.wake();
    expect(status()).toBe("retrying");
    copies.follow(other, () => {});
    link.identityChanged();
    link.stop();
    link.start();
    pass(59_999);
    expect(streams).toHaveLength(1);
    pass(1);
    expect(streams).toHaveLength(2);
  });

  it("does not wait for the server with nothing to say", () => {
    const { leave, fail, status } = setup();
    fail({ status: 503, retryAfterMs: 60_000 });
    leave();
    pass(defaults.lingerMs);
    expect(status()).toBe("retrying");
    pass(60_000);
    expect(status()).toBe("idle");
  });

  it("says why, as far as that is known", () => {
    const { link, last, fail } = setup();
    fail({ status: null, detail: "offline" });
    expect(link.getState().problem).toEqual({ kind: "network", detail: "offline" });
    pass(1000);
    fail({ status: null, headers: true, detail: "no token" });
    expect(link.getState().problem).toEqual({ kind: "headers", detail: "no token" });
    pass(2000);
    last().on.end("cut");
    expect(link.getState().problem).toEqual({ kind: "ended", detail: "cut" });
  });

  it("starts the delay over only after a stream outlived a heartbeat", () => {
    const { link, last, greet, say } = setup();
    last().on.end();
    pass(1000);
    greet();
    expect(link.getState()).toMatchObject({ status: "open", failures: 1, problem: null });
    pass(BEAT - 1);
    say({});
    expect(link.getState().failures).toBe(1);
    last().on.end();
    expect(link.getState().failures).toBe(2);
    pass(2000);
    greet();
    expect(link.getState().failures).toBe(2);
    pass(BEAT);
    say({});
    expect(link.getState().failures).toBe(0);
  });
});

describe("a stream gone quiet or wrong", () => {
  it("gives up on silence", () => {
    const { link, greet, say, copies, last } = setup();
    pass(defaults.firstMessageTimeoutMs - 1);
    expect(link.getState().status).toBe("connecting");
    pass(1);
    expect(link.getState().problem).toEqual({ kind: "silent" });
    pass(1000);
    greet({ facts: { a: { value: 1 } } });
    pass(LOST - 1);
    say({});
    pass(LOST - 1);
    expect(copies.get("a").trusted).toBe(true);
    expect(link.getState().lastMessageAt).toBeNull();
    const heard = Date.now() - LOST + 1;
    pass(1);
    expect(last().closed).toBe(true);
    expect(copies.get("a")).toMatchObject({ trusted: false, unconfirmedSince: heard });
    expect(link.getState()).toMatchObject({ problem: { kind: "silent" }, lastMessageAt: heard });
  });

  it("does not believe messages that waited through a sleep", () => {
    const { link, greet, say, copies } = setup();
    greet({ facts: { a: { value: 1 } } });
    vi.setSystemTime(Date.now() + LOST); // no timer ran meanwhile
    say({});
    expect(link.getState().problem).toBeNull();
    vi.setSystemTime(Date.now() + LOST + 1);
    say({ facts: { a: { value: 2 } } });
    expect(copies.get("a").value).toBe(1);
    expect(link.getState().problem).toEqual({ kind: "silent" });
  });

  it("does not believe a first message that waited through a sleep", () => {
    const { link, copies, greet } = setup();
    vi.setSystemTime(Date.now() + defaults.firstMessageTimeoutMs + 1);
    greet({ facts: { a: { value: 1 } } });
    expect(copies.get("a").value).toBeUndefined();
    expect(link.getState().problem).toEqual({ kind: "silent" });
  });

  it.each([
    ["that is not JSON", "nonsense", "SyntaxError"],
    ["with a wrong fact", '{"facts":{"a":{}}}', "exactly one thing"],
  ])("drops the stream on a message %s", (_name, message, detail) => {
    const { link, greet, say } = setup();
    greet();
    say(message);
    expect(link.getState()).toMatchObject({ status: "retrying", problem: { kind: "message" } });
    expect(link.getState().problem?.detail).toContain(detail);
  });
});

describe("a message that breaks the protocol", () => {
  it("uses nothing of a message with a wrong fact", async () => {
    const { link, copies, requests, last, greet, say } = setup();
    copies.follow(other, () => {});
    greet({ who: "v", facts: { b: {} } }); // the first message settles nothing
    expect(link.getState()).toMatchObject({ who: undefined, lastMessageAt: null });
    void requests.add("go", 1, 60_000);
    pass(1000);
    expect(last().said).toEqual({ follow: { a: {}, b: {} } });
    greet({ facts: { a: { value: 1 } } });
    pass(0);
    greet({ facts: { a: { value: 1 } } });
    const good = Date.now();
    const heard = vi.fn();
    link.subscribe(() => heard(link.getState().status));
    pass(700);
    say({ facts: { b: {} } });
    expect(copies.get("a")).toMatchObject({ trusted: false, unconfirmedSince: good });
    expect(link.getState().lastMessageAt).toBe(good);
    expect(heard.mock.calls).toEqual([["retrying"]]);
  });

  it("waits longer each time for a server that does not stream and is wrong", () => {
    const { streams, say } = setup();
    for (const [n, delay] of [1000, 2000, 4000].entries()) {
      say({ again_ms: 1000, facts: { a: { change: 1 } } });
      pass(delay - 1);
      expect(streams).toHaveLength(n + 1);
      pass(1);
      expect(streams).toHaveLength(n + 2);
    }
  });

  it("drops a stream whose first message has no beat_ms", () => {
    const { link, say } = setup();
    say({ who: "u" });
    expect(link.getState().problem).toMatchObject({ kind: "message" });
  });
});

describe("stating again", () => {
  it("keeps trust no longer than the old stream gave it", () => {
    const { copies, greet } = setup();
    greet({ facts: { a: { value: 1 } } });
    pass(500);
    copies.follow(other, () => {});
    pass(defaults.collectMs);
    greet({ facts: { b: { value: 1 } } }); // says nothing about a
    pass(LOST - 501 - defaults.collectMs);
    greet({});
    expect(copies.get("a").trusted).toBe(true);
    pass(1);
    expect(copies.get("a").trusted).toBe(false);
    expect(copies.get("b").trusted).toBe(true);
  });

  it("states a change once, though the stream was lost while it waited", () => {
    const { copies, streams, last, greet } = setup();
    copies.follow(other, () => {});
    last().on.end();
    pass(1000);
    greet();
    pass(BEAT);
    expect(streams).toHaveLength(2);
  });

  it("takes no outcome from a message with a wrong fact", () => {
    const { requests, greet, say } = setup();
    greet();
    void requests.add("go", 1, 60_000);
    pass(defaults.collectMs);
    greet();
    say({ facts: { a: {} }, outcomes: { r1: { status: "done" } } });
    expect(requests.size).toBe(1);
  });
});

describe("a follower that throws", () => {
  it("harms neither the stream nor other followers, and its error is reported", () => {
    const { link, copies, greet } = setup();
    const report = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => {});
    const heard = vi.fn();
    const broken = () => {
      throw new Error("bug in the application");
    };
    copies.follow(thing, broken);
    copies.follow(thing, heard);
    link.subscribe(broken);
    link.subscribe(heard);
    greet({ facts: { a: { value: 1 } } });
    expect(link.getState()).toMatchObject({ status: "open", problem: null });
    expect(heard).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[0]?.[0]).toThrow("bug in the application");
    report.mockRestore();
  });
});

describe("a server that does not stream", () => {
  it("is asked again after the time it names", () => {
    const { copies, streams, last, say, status } = setup();
    say({ again_ms: 5000, facts: { a: { value: 1, version: "v" } } });
    expect(last().closed).toBe(true);
    last().on.end(); // of no interest any more
    pass(4999);
    expect(streams).toHaveLength(1);
    expect(status()).toBe("open");
    pass(1);
    expect(streams).toHaveLength(2);
    expect(last().said.follow).toEqual({ a: { version: "v" } });
    pass(defaults.firstMessageTimeoutMs - 1);
    expect(copies.get("a").trusted).toBe(true);
    pass(1);
    expect(copies.get("a").trusted).toBe(false);
  });

  it("is asked at once when something changes", () => {
    const { copies, streams, say } = setup();
    say({ again_ms: 5000 });
    copies.follow(other, () => {});
    pass(defaults.collectMs);
    expect(streams).toHaveLength(2);
  });
});

describe("identity", () => {
  it.each([401, 403])("stops on %s until the application acts", (code) => {
    const { link, copies, streams, fail, status } = setup();
    fail({ status: code });
    expect(link.getState()).toMatchObject({
      status: "stopped",
      problem: { kind: "refused", status: code },
    });
    copies.follow(other, () => {});
    link.wake();
    link.suspend();
    link.wake();
    pass(60_000);
    expect(status()).toBe("stopped");
    expect(streams).toHaveLength(1);
    link.identityChanged();
    expect(streams).toHaveLength(2);
  });

  it.each([400, 404, 408, 429, 500, 503])("retries on %s", (code) => {
    const { fail, status } = setup();
    fail({ status: code });
    expect(status()).toBe("retrying");
  });

  it.each([
    ["the server says so", (s: ReturnType<typeof setup>) => s.fail({ status: 409 })],
    ["another who answers", (s: ReturnType<typeof setup>) => s.greet({ who: "v" })],
    ["the application says so", (s: ReturnType<typeof setup>) => s.link.identityChanged()],
  ])("forgets everything when %s", async (_name, change) => {
    const s = setup();
    s.greet({ facts: { a: { value: "secret", version: "v1" } } });
    const outcome = s.requests.add("go", 1, 60_000);
    pass(defaults.collectMs);
    change(s);
    expect(await outcome).toEqual({ status: "unknown" });
    expect(s.copies.get("a").value).toBeUndefined();
    expect(s.last().said).toEqual({ follow: { a: {} } });
    expect(s.link.getState().who).toBeUndefined();
    s.greet({ who: "v", facts: { a: { value: "other" } } });
    expect(s.link.getState().who).toBe("v");
    expect(s.copies.get("a").value).toBe("other");
  });

  it("does not spin when a server answers 409 to a page without identity", () => {
    const { fail, status, streams } = setup();
    fail({ status: 409 });
    expect(status()).toBe("retrying");
    expect(streams).toHaveLength(1);
  });

  it("works with a server that names no identity", () => {
    const { requests, last, say } = setup();
    say({ beat_ms: BEAT });
    requests.add("go", 1, 60_000);
    pass(defaults.collectMs);
    expect(last().said.requests).toHaveProperty("r1");
    say({ beat_ms: BEAT, facts: { a: { value: 1 } } });
    expect(last().closed).toBe(false);
  });
});

describe("waking", () => {
  it("skips the wait for a retry", () => {
    const { link, streams, fail } = setup();
    fail({ status: null });
    link.wake();
    expect(streams).toHaveLength(2);
    link.wake(); // already asking
    pass(1000); // the old retry must not fire as well
    expect(streams).toHaveLength(2);
  });

  it("keeps a good stream and replaces an overdue one", () => {
    const { link, streams, greet } = setup();
    greet();
    vi.setSystemTime(Date.now() + LOST);
    link.wake();
    expect(streams).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    link.wake();
    expect(streams).toHaveLength(2);
  });

  it("follows suspending, during which nothing is said", () => {
    const { link, copies, streams, greet, status } = setup();
    greet({ facts: { a: { value: 1 } } });
    link.suspend();
    expect(streams[0]?.closed).toBe(true);
    expect(status()).toBe("idle");
    expect(copies.get("a").trusted).toBe(false);
    copies.follow(other, () => {});
    pass(60_000);
    expect(streams).toHaveLength(1);
    link.wake();
    expect(streams).toHaveLength(2);
  });
});

describe("listeners", () => {
  it("hear each change of state once, until they leave", () => {
    const { link, greet, say } = setup();
    const heard = vi.fn();
    const leave = link.subscribe(heard);
    greet();
    const calls = heard.mock.calls.length;
    say({});
    expect(heard).toHaveBeenCalledTimes(calls);
    leave();
    link.stop();
    expect(heard).toHaveBeenCalledTimes(calls);
  });

  it.each(["stop", "identityChanged"] as const)("may call %s at any time", (method) => {
    for (const wanted of ["connecting", "open", "retrying"]) {
      const { link, copies, streams, greet, last } = setup();
      let armed = true;
      link.subscribe(() => {
        if (!armed || link.getState().status !== wanted) return;
        armed = false;
        link[method]();
      });
      last().on.fail({ status: null });
      pass(1000);
      if (!last().closed) greet({ facts: { a: { value: "old identity" } } });
      if (wanted === "open") expect(copies.get("a").value).toBeUndefined();
      pass(120_000);
      expect(armed).toBe(false);
      expect(streams.filter((s) => !s.closed).length).toBeLessThanOrEqual(1);
      if (method === "stop") {
        expect(link.getState().status).toBe("idle");
        expect(streams.every((s) => s.closed)).toBe(true);
      }
    }
  });
});

it("lets a follower change the identity in the middle of a message", () => {
  const { link, copies, streams, say } = setup();
  let armed = true;
  copies.follow(thing, () => {
    if (!armed) return;
    armed = false;
    link.identityChanged();
  });
  say({ beat_ms: BEAT, again_ms: 1000, facts: { a: { value: 1 } } });
  expect(streams).toHaveLength(2);
  expect(streams[1]?.closed).toBe(false);
  expect(copies.get("a").value).toBeUndefined();
});

it("lets a follower act on the copy that a wrong fact emptied", () => {
  const stopped = setup({ follow: false });
  stopped.copies.follow(thing, () => stopped.link.stop());
  pass(defaults.collectMs);
  stopped.greet({ facts: { a: { change: 1 } } });
  expect(stopped.status()).toBe("idle");

  const changed = setup({ follow: false });
  let once = false;
  changed.copies.follow(thing, () => {
    if (once) return;
    once = true;
    changed.link.identityChanged();
  });
  pass(defaults.collectMs);
  changed.greet({ facts: { a: { change: 1 } } });
  expect(changed.streams).toHaveLength(2);
  expect(changed.last().closed).toBe(false);
  expect(changed.link.getState()).toMatchObject({ status: "connecting", failures: 0 });
});

it.each(["link", "copy"])("lets a listener of the %s start over when a stream is lost", (by) => {
  const { link, copies, streams, last, greet, status } = setup();
  greet({ facts: { a: { value: 1 } } });
  let armed = true;
  const act = () => {
    if (!armed || status() !== "retrying") return;
    armed = false;
    link.identityChanged();
  };
  if (by === "link") link.subscribe(act);
  else copies.follow(thing, act);
  last().on.end();
  expect(status()).toBe("connecting");
  pass(defaults.firstMessageTimeoutMs - 1);
  expect(streams).toHaveLength(2); // the awaited answer is not cut off
  expect(last().closed).toBe(false);
});

it("starts again after it was stopped while suspended", () => {
  const { link, streams } = setup();
  link.suspend();
  link.stop();
  link.start();
  expect(streams).toHaveLength(2);
});

it("trusts a copy across streams however far off the next message is", () => {
  const { copies, greet } = setup();
  greet({ beat_ms: 2 ** 31, facts: { a: { value: 1 } } });
  copies.follow(other, () => {});
  pass(defaults.collectMs);
  pass(1);
  expect(copies.get("a").trusted).toBe(true);
});

it("stays stopped when stopped by the news of refused settings", () => {
  const { link, greet, setSettings, streams } = setup();
  link.subscribe(() => link.getState().settingsError && link.stop());
  setSettings({ settings: defaults, error: "bad" });
  greet();
  pass(60_000);
  expect(link.getState().status).toBe("idle");
  expect(streams).toHaveLength(1);
});

it("counts failures anew for another identity", () => {
  const { link, fail } = setup();
  fail({ status: null });
  link.identityChanged();
  expect(link.getState()).toMatchObject({ status: "connecting", failures: 0, problem: null });
});

it("shows why settings were refused", () => {
  const { link, greet, setSettings } = setup();
  setSettings({ settings: defaults, error: "bad" });
  greet();
  expect(link.getState().settingsError).toBe("bad");
  setSettings({ settings: defaults, error: null });
  greet({});
  expect(link.getState().settingsError).toBeNull();
});

it("doubles the delay up to a limit and takes the jitter off", () => {
  const s = { ...defaults, reconnectMinMs: 100, reconnectMaxMs: 1000, reconnectJitter: 0 };
  expect([1, 2, 3, 4, 5].map((n) => backoffMs(n, 0, s))).toEqual([100, 200, 400, 800, 1000]);
  expect(backoffMs(1, 0.25, { ...s, reconnectJitter: 1 })).toBe(25);
  expect(backoffMs(1, 0, { ...s, reconnectJitter: 0.5 })).toBe(50);
});
