import { expect, it } from "vitest";
import change from "../testdata/protocol/change.json" with { type: "json" };
import first from "../testdata/protocol/first.json" with { type: "json" };
import heartbeat from "../testdata/protocol/heartbeat.json" with { type: "json" };
import last from "../testdata/protocol/last.json" with { type: "json" };
import { checkFact, parseMessage } from "./protocol.js";

it.each([first, change, heartbeat, last])("accepts sample %#", (sample) => {
  const message = parseMessage(JSON.stringify(sample), false);
  expect(message).toEqual(sample);
  for (const fact of Object.values(message.facts ?? {}))
    expect(() => checkFact(fact)).not.toThrow();
});

it("ignores unknown fields", () => {
  expect(() => parseMessage('{"later":1}', false)).not.toThrow();
});

it("accepts being asked again at once", () => {
  expect(parseMessage('{"again_ms":0}', true)).toEqual({ again_ms: 0 });
});

it("needs a first message to say when the next one is due", () => {
  expect(() => parseMessage("{}", true)).toThrow("beat_ms");
  expect(() => parseMessage('{"beat_ms":1}', true)).not.toThrow();
  expect(() => parseMessage("{}", false)).not.toThrow();
});

it.each([
  "nonsense",
  "null",
  "[]",
  '"text"',
  '{"who":1}',
  '{"beat_ms":0}',
  '{"beat_ms":"1"}',
  '{"again_ms":-1}',
  '{"again_ms":"1"}',
  '{"facts":[]}',
  '{"outcomes":1}',
  '{"outcomes":{"a":1}}',
  '{"outcomes":{"a":{"status":"maybe"}}}',
])("refuses the message %s", (data) => {
  expect(() => parseMessage(data, false)).toThrow();
});

it.each([
  {},
  null,
  { value: 1, same: true },
  { same: false },
  { value: 1, version: 7 },
  { problem: {} },
  { problem: "denied" },
  { problem: { kind: "other" } },
])("refuses the fact %j", (fact) => {
  expect(() => checkFact(fact)).toThrow("keepsync message");
});

it.each([{ value: null }, { change: [] }, { same: true }, { problem: { kind: "missing" } }])(
  "accepts the fact %j",
  (fact) => {
    expect(() => checkFact(fact)).not.toThrow();
  },
);
