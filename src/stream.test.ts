import { afterEach, expect, it, vi } from "vitest";
import { fetchStream } from "./stream.js";

afterEach(() => void vi.unstubAllGlobals());

const settle = () => new Promise((r) => setTimeout(r));
const sse = { headers: { "Content-Type": "text/event-stream; charset=utf-8" } };

// serve answers every fetch with response and records what happens.
function serve(response: () => Response | Promise<Response>, headers = {}) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => response());
  vi.stubGlobal("fetch", fetch);
  const on = { message: vi.fn(), end: vi.fn(), fail: vi.fn() };
  const close = fetchStream("/sync", () => headers)('{"a":1}', on);
  return { fetch, on, close };
}

function body() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => {
      out = c;
    },
  });
  const send = async (text: string | Uint8Array) => {
    out.enqueue(typeof text === "string" ? new TextEncoder().encode(text) : text);
    await settle();
  };
  return { stream, send, end: () => out.close(), fail: () => out.error(new Error("cut")) };
}

it("posts the statement as JSON, with the application's headers", async () => {
  const { fetch } = serve(() => new Response("", sse), { Authorization: "test" });
  await settle();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[0]).toBe("/sync");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    body: '{"a":1}',
    cache: "no-store",
    headers: {
      Authorization: "test",
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
  });
});

it("reads events however they are cut", async () => {
  const b = body();
  const { on } = serve(() => new Response(b.stream, sse));
  await b.send(': note\n\ndata: {"a"');
  expect(on.message).not.toHaveBeenCalled();
  await b.send(":1}\n\ndata:two\r\n\r\nid: 3\ndata: x\ndata: y\n\n");
  const bytes = new TextEncoder().encode("data: é\n\n");
  await b.send(bytes.slice(0, 7)); // in the middle of a character
  await b.send(bytes.slice(7));
  expect(on.message.mock.calls.map(([m]) => m.trim())).toEqual(['{"a":1}', "two", "x\n y", "é"]);
  await b.send("data: unfinished\n");
  b.end();
  await settle();
  expect(on.message).toHaveBeenCalledTimes(4);
  expect(on.end).toHaveBeenCalledOnce();
  expect(on.fail).not.toHaveBeenCalled();
});

it("ends when the stream breaks", async () => {
  const b = body();
  const { on } = serve(() => new Response(b.stream, sse));
  await settle();
  b.fail();
  await settle();
  expect(on.end.mock.calls).toEqual([["Error: cut"]]);
});

it.each([
  ["a status", () => new Response("", { status: 401 }), { status: 401 }],
  [
    "a wait in seconds",
    () => new Response("", { status: 503, headers: { "Retry-After": "7" } }),
    { status: 503, retryAfterMs: 7000 },
  ],
  [
    "a wait that makes no sense",
    () => new Response("", { status: 429, headers: { "Retry-After": "soon" } }),
    { status: 429 },
  ],
  [
    "another page",
    () => new Response("<html>"),
    {
      status: null,
      detail: 'the answer is not an event stream but "text/plain;charset=UTF-8"',
    },
  ],
  [
    "no network",
    () => Promise.reject(new Error("offline")),
    { status: null, detail: "Error: offline" },
  ],
])("fails with %s", async (name, response, failure) => {
  const { on, fetch } = serve(response);
  await settle();
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(name !== "no network");
  expect(on.fail.mock.calls).toEqual([[failure]]);
  expect(on.end).not.toHaveBeenCalled();
});

it("counts a Retry-After date from now, never below zero", async () => {
  const at = (ms: number) => ({ "Retry-After": new Date(Date.now() + ms).toUTCString() });
  const later = serve(() => new Response("", { status: 503, headers: at(60_000) }));
  await settle();
  const wait = later.on.fail.mock.calls[0]?.[0].retryAfterMs;
  expect(wait).toBeGreaterThan(55_000);
  expect(wait).toBeLessThanOrEqual(60_000);
  const past = serve(() => new Response("", { status: 503, headers: at(-60_000) }));
  await settle();
  expect(past.on.fail).toHaveBeenCalledWith({ status: 503, retryAfterMs: 0 });
});

it("fails when the headers cannot be made", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const on = { message: vi.fn(), end: vi.fn(), fail: vi.fn() };
  fetchStream("/sync", () => Promise.reject(new Error("no token")))("{}", on);
  await settle();
  expect(on.fail.mock.calls).toEqual([
    [{ status: null, headers: true, detail: "Error: no token" }],
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it("says nothing once closed", async () => {
  const b = body();
  const { on, close, fetch } = serve(() => new Response(b.stream, sse));
  await settle();
  close();
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  await b.send("data: late\n\n");
  b.end();
  const failing = serve(() => new Response("", { status: 500 }));
  failing.close();
  const offline = serve(() => Promise.reject(new Error("offline")));
  offline.close();
  await settle();
  for (const h of [on, failing.on, offline.on]) {
    expect(h.message).not.toHaveBeenCalled();
    expect(h.end).not.toHaveBeenCalled();
    expect(h.fail).not.toHaveBeenCalled();
  }
});
