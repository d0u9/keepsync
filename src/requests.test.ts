import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Requests } from "./requests.js";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

function setup() {
  let n = 0;
  const added = vi.fn();
  const ended = vi.fn();
  const requests = new Requests(Date.now, () => `r${++n}`, added, ended);
  return { requests, added, ended };
}

it("states a request until it has an outcome", async () => {
  const { requests, added, ended } = setup();
  const input = { order: 42 };
  const outcome = requests.add("cancel", input, 1000);
  input.order = 43; // too late to change the request
  expect(added).toHaveBeenCalledOnce();
  expect(requests.hasUnsent).toBe(true);
  vi.advanceTimersByTime(400);
  const stated = { r1: { do: "cancel", input: { order: 42 }, left_ms: 600 } };
  expect(requests.stated()).toEqual(stated);
  expect(requests.stated()).toEqual(stated);
  expect(requests.hasUnsent).toBe(false);
  requests.settle({ r1: { status: "done", output: 5 }, r9: { status: "done" } });
  expect(await outcome).toEqual({ status: "done", output: 5 });
  expect(requests.stated()).toEqual({});
  vi.advanceTimersByTime(1000);
  expect(ended).not.toHaveBeenCalled();
});

it("passes a refusal on", async () => {
  const { requests } = setup();
  const outcome = requests.add("cancel", undefined, 1000);
  requests.settle({ r1: { status: "refused", output: "too late" } });
  expect(await outcome).toEqual({ status: "refused", output: "too late" });
});

it.each([
  ["unsent", false],
  ["unknown", true],
])("is %s when its time is over and stated is %s", async (status, stated) => {
  const { requests, ended } = setup();
  const outcome = requests.add("cancel", undefined, 1000);
  if (stated) requests.stated();
  vi.advanceTimersByTime(1000);
  expect(await outcome).toEqual({ status });
  expect(requests.size).toBe(0);
  expect(ended).toHaveBeenCalledOnce();
});

it("does not state a request whose time is over", () => {
  const { requests } = setup();
  requests.add("cancel", undefined, 1000);
  vi.setSystemTime(1000); // the clock ran on in a sleep, and no timer fired
  expect(requests.stated()).toEqual({});
  expect(requests.hasUnsent).toBe(true);
});

it("gives up on all when discarded", async () => {
  const { requests, ended } = setup();
  const first = requests.add("a", undefined, 1000);
  requests.stated();
  const second = requests.add("b", undefined, 1000);
  requests.discard();
  expect([await first, await second]).toEqual([{ status: "unknown" }, { status: "unsent" }]);
  expect(ended).not.toHaveBeenCalled();
});

it("refuses input that is not JSON at once", () => {
  const { requests, added } = setup();
  expect(() => requests.add("a", 1n, 1000)).toThrow();
  expect(added).not.toHaveBeenCalled();
});
