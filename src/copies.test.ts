import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import { Copies, type Thing } from "./copies.js";

const list: Thing<number[]> = {
  name: "list",
  apply: (value, change) => [...value, ...(change as number[])],
};
const plain: Thing<number> = { name: "plain" };

beforeEach(() => void vi.useFakeTimers({ now: 1000 }));
afterEach(() => void vi.useRealTimers());

function setup() {
  const changed = vi.fn();
  const heard = vi.fn();
  const copies = new Copies(() => defaults, Date.now, changed);
  return { copies, changed, heard };
}

describe("following", () => {
  it("states a thing once, however many follow it", () => {
    const { copies, changed, heard } = setup();
    copies.follow(list, heard);
    copies.follow(list, heard);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(copies.stated()).toEqual({ list: { version: undefined } });
  });

  it("keeps a copy for a while after the last follower leaves", () => {
    const { copies, changed, heard } = setup();
    const leave = [copies.follow(list, heard), copies.follow(list, heard)];
    copies.apply({ list: { value: [1] } });
    leave[0]?.();
    vi.advanceTimersByTime(defaults.lingerMs);
    expect(copies.get("list").value).toEqual([1]);
    leave[1]?.();
    leave[1]?.(); // leaving twice is harmless
    vi.advanceTimersByTime(defaults.lingerMs - 1);
    expect(copies.get("list").value).toEqual([1]);
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(copies.get("list").value).toBeUndefined();
    expect(copies.stated()).toEqual({});
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("goes on when someone follows again in time", () => {
    const { copies, changed, heard } = setup();
    copies.follow(list, heard)();
    copies.follow(list, heard);
    vi.advanceTimersByTime(defaults.lingerMs * 2);
    expect(copies.stated()).toHaveProperty("list");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("states only what is wanted while hidden", () => {
    const { copies, changed, heard } = setup();
    copies.follow(plain, heard);
    copies.follow({ ...list, whileHidden: true }, heard);
    copies.setHidden(true);
    copies.setHidden(true);
    expect(changed).toHaveBeenCalledTimes(3);
    expect(Object.keys(copies.stated())).toEqual(["list"]);
    copies.follow({ name: "quiet" }, heard);
    expect(changed).toHaveBeenCalledTimes(3);
    copies.follow({ ...plain, whileHidden: true }, heard);
    expect(changed).toHaveBeenCalledTimes(4);
    copies.setHidden(false);
    expect(Object.keys(copies.stated())).toEqual(["plain", "list", "quiet"]);
  });
});

it("stops stating a hidden thing when its last hidden follower leaves", () => {
  const { copies, changed, heard } = setup();
  copies.follow(plain, heard);
  const leave = copies.follow({ ...plain, whileHidden: true }, heard);
  copies.setHidden(true);
  changed.mockClear();
  leave();
  expect(changed).toHaveBeenCalledOnce();
  expect(copies.stated()).toEqual({});
});

describe("facts", () => {
  it("take effect together, before anyone hears of them", () => {
    const { copies } = setup();
    const seen: unknown[] = [];
    const look = () => seen.push([copies.get("list").value, copies.get("plain").value]);
    copies.follow(list, look);
    copies.follow(plain, look);
    copies.apply({ list: { value: [1], version: "a" }, plain: { value: 2 }, other: { value: 3 } });
    expect(seen).toEqual([
      [[1], 2],
      [[1], 2],
    ]);
    expect(copies.stated()).toEqual({ list: { version: "a" }, plain: { version: undefined } });
    expect(copies.get("other").value).toBeUndefined();
  });

  it("change a value, or say that it is still right", () => {
    const { copies, heard } = setup();
    copies.follow(list, heard);
    copies.apply({ list: { value: [1], version: "a" } });
    copies.apply({ list: { change: [2], version: "b" } });
    expect(copies.get("list")).toMatchObject({ value: [1, 2], trusted: true });
    copies.distrust(5);
    copies.apply({ list: { same: true } });
    expect(copies.get("list")).toEqual({
      value: [1, 2],
      trusted: true,
      problem: null,
      unconfirmedSince: null,
    });
    expect(copies.stated()).toEqual({ list: { version: "b" } });
    copies.apply({ list: { change: [3] } }); // the old version no longer names this value
    expect(copies.stated()).toEqual({ list: { version: undefined } });
  });

  it("keep the content of a failed thing, and clear a denied or missing one", () => {
    const { copies, heard } = setup();
    copies.follow(plain, heard);
    copies.apply({ plain: { value: 1, version: "a" } });
    copies.apply({ plain: { problem: { kind: "failed", detail: "upstream" } } });
    expect(copies.get("plain")).toMatchObject({
      value: 1,
      trusted: false,
      problem: { kind: "failed", detail: "upstream" },
    });
    expect(copies.stated()).toEqual({ plain: { version: "a" } });
    for (const kind of ["denied", "missing"] as const) {
      copies.apply({ plain: { value: 1, version: "a" } });
      expect(copies.get("plain").problem).toBeNull();
      copies.apply({ plain: { problem: { kind }, version: "z" } });
      expect(copies.get("plain")).toMatchObject({
        value: undefined,
        trusted: true,
        problem: { kind },
      });
      expect(copies.stated()).toEqual({ plain: { version: undefined } });
    }
  });
});

describe("wrong facts", () => {
  it.each([
    ["is malformed", { plain: {} }, "exactly one thing"],
    ["changes a thing without apply", { plain: { change: 1 } }, "no apply"],
  ])("forget the copy and apply nothing when one %s", (_name, bad, why) => {
    const { copies, heard } = setup();
    copies.follow(list, heard);
    copies.follow(plain, heard);
    copies.apply({ list: { value: [1], version: "a" }, plain: { value: 1, version: "a" } });
    heard.mockClear();
    expect(() => copies.apply({ list: { value: [2], version: "b" }, ...bad })).toThrow(why);
    expect(copies.get("list").value).toEqual([1]);
    expect(copies.get("plain").value).toBeUndefined();
    expect(copies.stated()).toEqual({ list: { version: "a" }, plain: { version: undefined } });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it.each([{ same: true as const }, { change: [1] }])("refuse %j without a copy", (fact) => {
    const { copies, heard } = setup();
    copies.follow(list, heard);
    expect(() => copies.apply({ list: fact })).toThrow("no copy");
  });
});

describe("null", () => {
  it("is a value, not nothing", () => {
    const { copies, heard } = setup();
    copies.follow(plain, heard);
    copies.apply({ plain: { value: null, version: "a" } });
    copies.apply({ plain: { same: true } });
    expect(copies.get("plain").value).toBeNull();
    expect(copies.stated()).toEqual({ plain: { version: "a" } });
  });
});

describe("trust", () => {
  it("ends when the server no longer vouches", () => {
    const { copies, heard } = setup();
    copies.follow(plain, heard);
    copies.apply({ plain: { value: 1 } });
    heard.mockClear();
    copies.distrust(900);
    copies.distrust(950);
    expect(copies.get("plain")).toMatchObject({ value: 1, trusted: false, unconfirmedSince: 900 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("outlives a new stream until the old one's next message was due", () => {
    const { copies, heard } = setup();
    copies.follow(plain, heard);
    copies.follow(list, heard);
    copies.apply({ plain: { value: 1 }, list: { value: [1] } });
    copies.begin(1500, 900);
    copies.apply({ list: { same: true } });
    vi.advanceTimersByTime(300);
    copies.begin(9000, 1200); // plain has not been answered since the first stream
    vi.advanceTimersByTime(199);
    expect(copies.get("plain").trusted).toBe(true);
    vi.advanceTimersByTime(1);
    expect(copies.get("plain")).toMatchObject({ trusted: false, unconfirmedSince: 900 });
    expect(copies.get("list").trusted).toBe(true);
    vi.advanceTimersByTime(7500);
    expect(copies.get("list")).toMatchObject({ trusted: false, unconfirmedSince: 1200 });
  });

  it("is given anew by an answer, whatever streams came between", () => {
    const { copies, heard } = setup();
    const leave = copies.follow(plain, heard);
    copies.apply({ plain: { value: 1 } });
    copies.begin(9000, 900);
    copies.begin(9500, 900);
    copies.apply({ plain: { same: true } });
    vi.advanceTimersByTime(8600);
    expect(copies.get("plain").trusted).toBe(true);
    copies.begin(20_000, 9600); // and it can run out again
    leave();
    vi.advanceTimersByTime(defaults.lingerMs);
    copies.follow(plain, heard);
    copies.apply({ plain: { value: 2 } });
    vi.advanceTimersByTime(20_000); // the dropped copy's end is not this one's
    expect(copies.get("plain").trusted).toBe(true);
    copies.begin(Date.now() + 10, Date.now());
    vi.advanceTimersByTime(10);
    expect(copies.get("plain").trusted).toBe(false);
  });

  it("is over with another identity, which sees nothing", () => {
    const { copies, heard } = setup();
    copies.follow(plain, heard);
    copies.apply({ plain: { value: 1, version: "a" } });
    copies.begin(1500, 900);
    heard.mockClear();
    copies.discard();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(copies.get("plain")).toMatchObject({ value: undefined, trusted: false });
    expect(copies.stated()).toEqual({ plain: { version: undefined } });
    copies.apply({ plain: { value: 2 } });
    vi.advanceTimersByTime(5000); // the old grace does not end the new trust
    expect(copies.get("plain").trusted).toBe(true);
  });
});
