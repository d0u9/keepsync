// Wire types of the protocol (PROTOCOL.md). Both sides ignore unknown fields.

export interface Statement {
  who?: string | undefined;
  follow?: Record<string, { version?: string | undefined }>;
  requests?: Record<string, { do: string; input?: unknown; left_ms: number }>;
}

export interface Problem {
  // denied and missing clear the copy; failed keeps it, untrusted.
  kind: "denied" | "missing" | "failed";
  detail?: unknown;
}

// A Fact has exactly one of value, change, same and problem.
export interface Fact {
  version?: string;
  value?: unknown;
  change?: unknown;
  same?: true;
  problem?: Problem;
}

export interface WireOutcome {
  status: "done" | "refused";
  output?: unknown;
}

export interface Message {
  who?: string;
  beat_ms?: number;
  again_ms?: number;
  facts?: Record<string, Fact>;
  outcomes?: Record<string, WireOutcome>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new TypeError(`keepsync message: ${what}`);
}

// parseMessage reads one message and throws when it breaks the protocol. first
// says whether it is the first of its stream. A fact is checked by checkFact,
// where the thing it is about is known.
export function parseMessage(data: string, first: boolean): Message {
  const m: unknown = JSON.parse(data);
  check(isObject(m), "not an object");
  check(m.who === undefined || typeof m.who === "string", "who must be a string");
  check(m.beat_ms === undefined || (typeof m.beat_ms === "number" && m.beat_ms > 0), "bad beat_ms");
  check(
    m.again_ms === undefined || (typeof m.again_ms === "number" && m.again_ms >= 0),
    "bad again_ms",
  );
  check(
    !first || m.beat_ms !== undefined || m.again_ms !== undefined,
    "the first one needs beat_ms or again_ms",
  );
  check(m.facts === undefined || isObject(m.facts), "facts must be an object");
  check(m.outcomes === undefined || isObject(m.outcomes), "outcomes must be an object");
  for (const o of Object.values(m.outcomes ?? {})) {
    check(isObject(o) && (o.status === "done" || o.status === "refused"), "bad outcome");
  }
  return m as Message;
}

const FACT_KINDS = ["value", "change", "same", "problem"] as const;
const PROBLEM_KINDS: unknown[] = ["denied", "missing", "failed"] satisfies Problem["kind"][];

// checkFact throws unless f is one well-formed fact.
export function checkFact(f: unknown): asserts f is Fact {
  check(isObject(f), "a fact must be an object");
  check(FACT_KINDS.filter((k) => k in f).length === 1, "a fact must say exactly one thing");
  check(f.version === undefined || typeof f.version === "string", "version must be a string");
  check(!("same" in f) || f.same === true, "same must be true");
  check(
    !("problem" in f) || (isObject(f.problem) && PROBLEM_KINDS.includes(f.problem.kind)),
    "bad problem",
  );
}
