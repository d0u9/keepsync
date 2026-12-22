import { notify } from "./notify.js";
import { checkFact, type Fact, type Problem, type Statement } from "./protocol.js";
import type { Settings } from "./settings.js";

// Thing names something the server owns, and says how the page uses it.
// Define things outside of render functions, so that they keep their identity.
export interface Thing<T> {
  name: string;
  // apply makes the new value from a change; needed when the server sends
  // changes for this thing.
  apply?: (value: T, change: unknown) => T;
  // whileHidden keeps following when the page is hidden.
  whileHidden?: boolean;
}

// Copy is what the page holds of a thing. It is immutable: every change makes
// a new object.
export interface Copy<T> {
  readonly value: T | undefined; // undefined until the server sends one
  readonly trusted: boolean; // whether the server vouches for it now
  readonly problem: Problem | null;
  // unconfirmedSince is when the server last vouched for a copy that lost its
  // trust, on this page's clock in ms.
  readonly unconfirmedSince: number | null;
}

const EMPTY: Copy<never> = {
  value: undefined,
  trusted: false,
  problem: null,
  unconfirmedSince: null,
};

interface Entry {
  copy: Copy<unknown>;
  version: string | undefined;
  apply: Thing<unknown>["apply"];
  followers: Map<() => void, boolean>; // listener to whileHidden
  linger: ReturnType<typeof setTimeout> | undefined; // drops the entry once nobody follows it
  grace: ReturnType<typeof setTimeout> | undefined; // ends trust that an earlier stream gave
}

// Copies owns every copy and who follows it. Only facts change a value.
export class Copies {
  private readonly entries = new Map<string, Entry>();
  private hidden = false;

  constructor(
    private readonly settings: () => Settings,
    private readonly now: () => number,
    private readonly changed: () => void, // what the page follows has changed
  ) {}

  get(name: string): Copy<unknown> {
    return this.entries.get(name)?.copy ?? EMPTY;
  }

  // follow calls listener on every change of the copy until the returned
  // function is called.
  follow<T>(thing: Thing<T>, listener: () => void): () => void {
    const before = this.isStated(this.entries.get(thing.name));
    const entry = this.entries.get(thing.name) ?? this.create(thing.name);
    clearTimeout(entry.linger);
    const key = () => listener(); // the same listener may follow twice
    entry.followers.set(key, thing.whileHidden === true);
    if (thing.apply) entry.apply = thing.apply as Thing<unknown>["apply"];
    if (!before && this.isStated(entry)) this.changed();
    return () => {
      const stated = this.isStated(entry);
      if (!entry.followers.delete(key)) return;
      if (stated && !this.isStated(entry)) this.changed();
      if (entry.followers.size > 0) return;
      entry.linger = setTimeout(() => this.drop(thing.name), this.settings().lingerMs);
    };
  }

  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.changed();
  }

  // stated is the page's part of a statement about what it follows.
  stated(): NonNullable<Statement["follow"]> {
    const out: NonNullable<Statement["follow"]> = {};
    for (const [name, e] of this.entries) {
      if (this.isStated(e)) out[name] = { version: e.version };
    }
    return out;
  }

  // begin starts a new stream. Trust in a copy outlives the change of stream
  // until the given time, when the old stream's next message was due.
  begin(until: number, confirmedAt: number): void {
    for (const e of this.entries.values()) {
      if (!e.copy.trusted || e.grace !== undefined) continue;
      e.grace = setTimeout(() => this.distrustOne(e, confirmedAt), until - this.now());
    }
  }

  // apply takes the facts of one message, all or none. It throws when one of
  // them is wrong, and forgets that copy, so that the next answer is whole.
  // accepted runs once all are known to be right, before any copy changes, and
  // returns whether they are still wanted.
  apply(facts: Record<string, Fact>, accepted: () => boolean = () => true): void {
    const next: [Entry, Copy<unknown>, string | undefined][] = [];
    for (const [name, fact] of Object.entries(facts)) {
      const e = this.entries.get(name);
      if (!e) continue;
      try {
        next.push([e, nextCopy(e, fact), "same" in fact ? e.version : fact.version]);
      } catch (error) {
        this.reset(e);
        this.notify([e]);
        throw error;
      }
    }
    if (!accepted()) return;
    for (const [e, copy, version] of next) {
      clearTimeout(e.grace);
      e.grace = undefined;
      e.copy = copy;
      const cleared = copy.value === undefined;
      e.version = copy.problem && !cleared ? e.version : cleared ? undefined : version;
    }
    this.notify(next.map(([e]) => e));
  }

  // distrust says that the server no longer vouches for any copy.
  distrust(confirmedAt: number): void {
    for (const e of this.entries.values()) this.distrustOne(e, confirmedAt);
  }

  // discard empties every copy, for another identity. Followers stay.
  discard(): void {
    for (const e of this.entries.values()) this.reset(e);
    this.notify([...this.entries.values()]);
  }

  private create(name: string): Entry {
    const entry: Entry = {
      copy: EMPTY,
      version: undefined,
      apply: undefined,
      followers: new Map(),
      linger: undefined,
      grace: undefined,
    };
    this.entries.set(name, entry);
    return entry;
  }

  private isStated(e: Entry | undefined): boolean {
    if (!e) return false;
    return !this.hidden || [...e.followers.values()].includes(true);
  }

  private drop(name: string): void {
    this.entries.delete(name);
    this.changed();
  }

  private reset(e: Entry): void {
    e.copy = EMPTY;
    e.version = undefined;
  }

  private distrustOne(e: Entry, confirmedAt: number): void {
    if (!e.copy.trusted) return;
    e.copy = { ...e.copy, trusted: false, unconfirmedSince: confirmedAt };
    this.notify([e]);
  }

  private notify(entries: Entry[]): void {
    for (const e of entries) notify(e.followers.keys());
  }
}

// nextCopy is the copy after a fact. It throws when the fact cannot apply.
function nextCopy(e: Entry, fact: Fact): Copy<unknown> {
  checkFact(fact);
  const { value } = e.copy;
  if (fact.problem) {
    return fact.problem.kind === "failed"
      ? { ...e.copy, trusted: false, problem: fact.problem }
      : { ...EMPTY, trusted: true, problem: fact.problem };
  }
  if ("value" in fact) return { ...EMPTY, value: fact.value, trusted: true };
  if (value === undefined) throw new TypeError("keepsync message: no copy to change or keep");
  if (fact.same) return { ...EMPTY, value, trusted: true };
  if (!e.apply) throw new TypeError("keepsync: the thing has no apply for a change");
  return { ...EMPTY, value: e.apply(value, fact.change), trusted: true };
}
