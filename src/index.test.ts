import { afterEach, beforeEach, expect, it, vi } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import change from "../testdata/protocol/change.json" with { type: "json" };
import first from "../testdata/protocol/first.json" with { type: "json" };
import heartbeat from "../testdata/protocol/heartbeat.json" with { type: "json" };
import last from "../testdata/protocol/last.json" with { type: "json" };
import statement from "../testdata/protocol/statement.json" with { type: "json" };
import { createKeepSync, type Thing } from "./index.js";

// These run the protocol samples a server must also match (PROTOCOL.md)
// through the public entry point, down to fetch.

type Stream = ReadableStreamDefaultController<Uint8Array>;
let said: { url: string; init: RequestInit; out: Stream }[];

beforeEach(() => {
  said = [];
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start: (out) => void said.push({ url, init, out }),
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const answer = async (message: unknown) => {
  said.at(-1)?.out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));
  await pass(0);
};
const lastSaid = () => JSON.parse(String(said.at(-1)?.init.body));

const order: Thing<{ state: string }> = { name: "orders/42" };
const denied: Thing<unknown> = { name: "orders/43" };
const log: Thing<string[]> = {
  name: "log/9",
  apply: (value, change) => [...value, ...(change as string[])],
};

it("follows the protocol samples", async () => {
  const sync = createKeepSync({
    url: "/sync",
    settings: () => defaults,
    headers: () => ({ Authorization: "test" }),
  });
  const heard = vi.fn();
  sync.start();
  sync.follow(order, heard);
  await pass(defaults.collectMs);
  expect(said[0]?.url).toBe("/sync");
  expect(said[0]?.init.headers).toMatchObject({ Authorization: "test" });
  await answer({ ...first, facts: { "orders/42": { version: "7", value: { state: "open" } } } });
  expect(sync.copy(order)).toMatchObject({ value: { state: "open" }, trusted: true });
  expect(heard).toHaveBeenCalledTimes(1);

  sync.follow(log, heard);
  const outcome = sync.request("cancel-order", { order: 42 });
  await pass(defaults.collectMs);
  const [id] = Object.keys(lastSaid().requests);
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  const [sample] = Object.values(statement.requests);
  expect(lastSaid()).toEqual({
    ...statement,
    requests: { [String(id)]: { ...sample, left_ms: defaults.requestTimeoutMs - 20 } },
  });

  sync.follow(denied, heard);
  await answer(first);
  await pass(defaults.collectMs);
  await answer(first);
  expect(sync.copy(log).value).toEqual(["a", "b"]);
  expect(sync.copy(denied).problem).toEqual({ kind: "denied" });

  await answer({ ...change, outcomes: { [String(id)]: change.outcomes["0f0f0f0f"] } });
  expect(await outcome).toEqual({ status: "done", output: { refund: 5 } });
  expect(sync.copy(order).value).toEqual({ state: "cancelled" });
  expect(sync.copy(log).value).toEqual(["a", "b", "c"]);
  await answer(heartbeat);
  expect(sync.link.getState()).toMatchObject({ status: "open", who: "u-1" });
});

const create = () => createKeepSync({ url: "/sync", settings: () => defaults });

it("follows the sample of a server that does not stream", async () => {
  const sync = create();
  sync.start();
  sync.follow(order, () => {});
  await pass(defaults.collectMs);
  await answer(last);
  expect(sync.copy(order)).toMatchObject({ value: { state: "open" }, trusted: true });
  await pass(last.again_ms - 1);
  expect(said).toHaveLength(1);
  await pass(1);
  expect(said).toHaveLength(2);
  expect(lastSaid().follow).toEqual({ "orders/42": { version: "7" } });
});

it("closes for a hidden page and comes back with it", async () => {
  const sync = create();
  sync.follow(order, () => {});
  sync.start();
  sync.start();
  await pass(0);
  expect(said).toHaveLength(1);
  await answer({ beat_ms: 1_000_000 });
  Object.assign(document, { visibilityState: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(defaults.hiddenDisconnectMs + defaults.collectMs);
  expect(said[0]?.init.signal?.aborted).toBe(true);
  expect(sync.link.getState().status).toBe("idle");
  Object.assign(document, { visibilityState: "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(defaults.collectMs);
  expect(said).toHaveLength(2);
  document.dispatchEvent(new Event("freeze"));
  expect(said[1]?.init.signal?.aborted).toBe(true);
  document.dispatchEvent(new Event("resume"));
  await pass(0);
  expect(said).toHaveLength(3);
});

it("gives up on requests when stopped, and no longer watches the page", async () => {
  const sync = create();
  sync.start();
  const outcome = sync.request("go");
  sync.stop();
  expect(await outcome).toEqual({ status: "unsent" });
  sync.follow(order, () => {});
  window.dispatchEvent(new Event("online"));
  await pass(60_000);
  expect(said).toHaveLength(0);
  sync.start();
  await pass(0);
  expect(said).toHaveLength(1);
});

it("watches the page only between start and stop", () => {
  const sync = create();
  const add = vi.spyOn(document, "addEventListener");
  const remove = vi.spyOn(document, "removeEventListener");
  sync.start();
  const watched = add.mock.calls.length;
  sync.start();
  expect(add).toHaveBeenCalledTimes(watched);
  sync.stop();
  expect(remove).toHaveBeenCalledTimes(watched);
  sync.start();
  expect(add).toHaveBeenCalledTimes(watched * 2);
});

it("follows again when started after it was stopped in a hidden page", async () => {
  const sync = create();
  sync.start();
  sync.follow(order, () => {});
  Object.assign(document, { visibilityState: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(defaults.hiddenDisconnectMs + defaults.collectMs);
  sync.stop();
  Object.assign(document, { visibilityState: "visible" });
  const before = said.length;
  sync.start();
  await pass(0);
  expect(said).toHaveLength(before + 1);
});

it("lets a request set its own time", async () => {
  const sync = create();
  sync.start();
  const short = vi.fn();
  void sync.request("go", null, { timeoutMs: 50 }).then(short);
  const usual = vi.fn();
  void sync.request("go").then(usual);
  await pass(50);
  expect(short).toHaveBeenCalledWith({ status: "unsent" });
  await pass(defaults.requestTimeoutMs - 51);
  expect(usual).not.toHaveBeenCalled();
  await pass(1);
  expect(usual).toHaveBeenCalled();
  await expect(sync.request("go", null, { timeoutMs: 0 })).rejects.toThrow("timeoutMs");
  await expect(sync.request("go", 1n)).rejects.toThrow();
});

it("forgets the old identity when told", async () => {
  const sync = create();
  sync.start();
  sync.follow(order, () => {});
  await pass(defaults.collectMs);
  await answer({ ...first, facts: { "orders/42": { value: { state: "open" } } } });
  sync.identityChanged();
  expect(sync.copy(order).value).toBeUndefined();
  await pass(0);
  expect(lastSaid()).not.toHaveProperty("who");
});

it("refuses bad settings at the start", () => {
  const settings = () => ({ ...defaults, reconnectMinMs: 0 });
  expect(() => createKeepSync({ url: "/sync", settings })).toThrow("reconnectMinMs");
});
