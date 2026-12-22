import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchPage } from "./presence.js";

let doc: EventTarget & { visibilityState: string };
let win: EventTarget;

beforeEach(() => {
  vi.useFakeTimers();
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  win = new EventTarget();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const on = { hidden: vi.fn(), suspend: vi.fn(), wake: vi.fn() };
  return { on, stop: watchPage(on, () => 1000) };
}
function show(state: "visible" | "hidden") {
  doc.visibilityState = state;
  doc.dispatchEvent(new Event("visibilitychange"));
}
const pageshow = (persisted: boolean) =>
  win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));

it("reports a page hidden for long enough, then its return", () => {
  const { on } = setup();
  show("hidden");
  vi.advanceTimersByTime(999);
  expect(on.hidden).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(on.hidden.mock.calls).toEqual([[true]]);
  expect(on.wake).not.toHaveBeenCalled();
  show("visible");
  expect(on.hidden.mock.calls).toEqual([[true], [false]]);
  expect(on.wake).toHaveBeenCalledOnce();
});

it("does not report a page that is back in time", () => {
  const { on } = setup();
  show("hidden");
  show("visible");
  vi.advanceTimersByTime(1000);
  expect(on.hidden).not.toHaveBeenCalledWith(true);
});

it("reports a page opened in a background tab, not one opened in front", () => {
  const front = setup();
  expect(front.on.hidden).not.toHaveBeenCalled();
  expect(front.on.wake).not.toHaveBeenCalled();
  doc.visibilityState = "hidden";
  const back = setup();
  vi.advanceTimersByTime(1000);
  expect(back.on.hidden).toHaveBeenCalledWith(true);
  expect(front.on.hidden).not.toHaveBeenCalled();
});

it("reports freezing, and everything that may follow a gap", () => {
  const { on } = setup();
  doc.dispatchEvent(new Event("freeze"));
  expect(on.suspend).toHaveBeenCalledOnce();
  doc.dispatchEvent(new Event("resume"));
  win.dispatchEvent(new Event("online"));
  pageshow(false);
  expect(on.wake).toHaveBeenCalledTimes(2);
  pageshow(true);
  expect(on.wake).toHaveBeenCalledTimes(3);
});

it("is silent once stopped", () => {
  const { on, stop } = setup();
  show("hidden");
  stop();
  vi.advanceTimersByTime(1000);
  show("visible");
  for (const type of ["freeze", "resume"]) doc.dispatchEvent(new Event(type));
  win.dispatchEvent(new Event("online"));
  pageshow(true);
  expect(on.hidden).not.toHaveBeenCalled();
  expect(on.suspend).not.toHaveBeenCalled();
  expect(on.wake).not.toHaveBeenCalled();
});
