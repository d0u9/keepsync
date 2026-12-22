// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import { createKeepSync, type KeepSync, type Thing } from "./index.js";
import { useCopy, useLink } from "./react.js";

let root: Root;
let box: HTMLElement;
let sync: KeepSync;
let out: ReadableStreamDefaultController<Uint8Array>;
let said: string[];

beforeEach(() => {
  said = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    said.push(String(init.body));
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        out = c;
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  });
  box = document.createElement("div");
  root = createRoot(box);
  sync = createKeepSync({ url: "/sync", settings: () => defaults });
  sync.start();
});
afterEach(() => {
  act(() => root.unmount());
  sync.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const answer = async (message: unknown) => {
  out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));
  await pass(0);
};

const a: Thing<string> = { name: "a" };
const b: Thing<string> = { name: "b" };
let renders = 0;
const Show = ({ thing }: { thing: Thing<string> }) => {
  renders++;
  return useCopy(sync, thing).value ?? "nothing";
};
const show = (thing: Thing<string>) =>
  act(() => root.render(createElement(StrictMode, null, createElement(Show, { thing }))));

it("useCopy follows a thing while it is shown", async () => {
  show(a);
  expect(box.textContent).toBe("nothing");
  await pass(defaults.collectMs);
  expect(said.map((s) => JSON.parse(s).follow)).toEqual([{ a: {} }]);
  await answer({ beat_ms: 60_000, facts: { a: { value: "one" } } });
  expect(box.textContent).toBe("one");

  renders = 0;
  await answer({});
  expect(renders).toBe(0); // a heartbeat changes nothing on the page

  show(b);
  expect(box.textContent).toBe("nothing");
  await pass(defaults.collectMs);
  await answer({ beat_ms: 60_000, facts: { a: { value: "two" }, b: { value: "bee" } } });
  expect(box.textContent).toBe("bee");

  act(() => root.render(null));
  await pass(defaults.lingerMs + defaults.collectMs);
  expect(sync.link.getState().status).toBe("idle");
});

it("useLink shows the way to the server", async () => {
  const Status = () => useLink(sync).status;
  act(() => root.render(createElement(Status)));
  expect(box.textContent).toBe("idle");
  sync.follow(a, () => {});
  await pass(defaults.collectMs);
  expect(box.textContent).toBe("connecting");
  await answer({ beat_ms: 60_000 });
  expect(box.textContent).toBe("open");
});
