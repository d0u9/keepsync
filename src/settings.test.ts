import { expect, it } from "vitest";
import defaults from "../settings/default.json" with { type: "json" };
import { checkSettings, keepValid } from "./settings.js";

it("accepts the recommended settings", () => {
  expect(checkSettings(defaults)).toEqual(defaults);
});

it.each([
  ["reconnectMinMs", 0],
  ["reconnectMaxMs", 999], // below reconnectMinMs
  ["reconnectJitter", 1.1],
  ["reconnectJitter", -0.1],
  ["firstMessageTimeoutMs", Number.NaN],
  ["silentBeats", 0],
  ["hiddenDisconnectMs", 2 ** 31], // browsers would fire at once
  ["collectMs", -1],
  ["lingerMs", undefined],
  ["requestTimeoutMs", "1"],
])("refuses %s = %s", (name, value) => {
  expect(() => checkSettings({ ...defaults, [name]: value })).toThrow(name);
});

it("accepts each limit itself", () => {
  const max = 2 ** 31 - 1;
  const low = {
    reconnectMinMs: 1,
    reconnectMaxMs: 1,
    reconnectJitter: 0,
    firstMessageTimeoutMs: 1,
    silentBeats: 1,
    hiddenDisconnectMs: 0,
    collectMs: 0,
    lingerMs: 0,
    requestTimeoutMs: 1,
  };
  expect(() => checkSettings(low)).not.toThrow();
  expect(() =>
    checkSettings({ ...defaults, reconnectMaxMs: max, reconnectJitter: 1, lingerMs: max }),
  ).not.toThrow();
});

it("keeps the last valid settings when the application changes its object in place", () => {
  const answer = { ...defaults, collectMs: 7 };
  const current = keepValid(() => answer);
  answer.collectMs = -1;
  expect(current().settings.collectMs).toBe(7);
  expect(current().error).toContain("collectMs");
});

it("keeps the last valid settings, and says why", () => {
  let answer = { ...defaults, collectMs: 7 };
  const current = keepValid(() => answer);
  answer = { ...defaults, collectMs: 8 };
  expect(current()).toEqual({ settings: answer, error: null });
  answer = { ...defaults, collectMs: -1 };
  expect(current().settings.collectMs).toBe(8);
  expect(current().error).toContain("collectMs");
  answer = defaults;
  expect(current()).toEqual({ settings: defaults, error: null });
  expect(() => keepValid(() => ({ ...defaults, collectMs: -1 }))).toThrow("collectMs");
});
