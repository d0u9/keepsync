import { Copies, type Copy, type Thing } from "./copies.js";
import { Link, type LinkState } from "./link.js";
import { watchPage } from "./presence.js";
import { type Outcome, Requests } from "./requests.js";
import { checkRange, keepValid, type Settings, TIMER_MAX_MS } from "./settings.js";
import { fetchStream, type Headers } from "./stream.js";

export type { Copy, Thing } from "./copies.js";
export type { LinkProblem, LinkState } from "./link.js";
export type { Problem } from "./protocol.js";
export type { Outcome } from "./requests.js";
export type { Settings } from "./settings.js";

export interface KeepSyncOptions {
  url: string; // where the server takes statements
  // settings is asked at each use. A bad answer throws at the start; later it
  // keeps the last valid settings and shows in the link's settingsError.
  settings: () => Settings;
  // headers is asked for each statement, for example for Authorization.
  headers?: Headers;
}

export interface RequestOptions {
  timeoutMs?: number; // how long the page wants it; requestTimeoutMs if absent
}

export interface KeepSync {
  start(): void;
  // stop closes the link and gives up on open requests. Copies stay, untrusted.
  stop(): void;
  // follow keeps a copy of a thing until the returned function is called, and
  // calls listener on every change of it.
  follow<T>(thing: Thing<T>, listener: () => void): () => void;
  copy<T>(thing: Thing<T>): Copy<T>;
  // request asks the server to do something. The promise never rejects for
  // what the server or the network does.
  request(name: string, input?: unknown, options?: RequestOptions): Promise<Outcome>;
  // identityChanged must be called when the user signs in, out or over: it
  // empties every copy, gives up on open requests and starts over.
  identityChanged(): void;
  readonly link: {
    getState(): LinkState;
    subscribe(listener: () => void): () => void;
  };
}

// randomId needs no secure context, unlike crypto.randomUUID.
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// createKeepSync wires one page to one server, with the browser's network,
// clock and randomness. It throws when the first settings are invalid.
export function createKeepSync(options: KeepSyncOptions): KeepSync {
  const current = keepValid(options.settings);
  const settings = () => current().settings;
  const changed = () => link.changed();
  const copies = new Copies(settings, Date.now, changed);
  const requests = new Requests(Date.now, randomId, changed, () => link.finished());
  const link = new Link({
    open: fetchStream(options.url, options.headers ?? (() => ({}))),
    copies,
    requests,
    settings: current,
    now: Date.now,
    random: Math.random,
  });
  let unwatch: (() => void) | undefined;
  return {
    start() {
      unwatch ??= watchPage(
        {
          hidden: (hidden) => copies.setHidden(hidden),
          suspend: () => link.suspend(),
          wake: () => link.wake(),
        },
        () => settings().hiddenDisconnectMs,
      );
      link.start();
    },
    stop() {
      unwatch?.();
      unwatch = undefined;
      copies.setHidden(false); // nobody would report the page's return
      link.stop();
      requests.discard();
    },
    follow: (thing, listener) => copies.follow(thing, listener),
    copy: <T>(thing: Thing<T>) => copies.get(thing.name) as Copy<T>,
    async request(name, input, { timeoutMs = settings().requestTimeoutMs } = {}) {
      checkRange("timeoutMs", timeoutMs, 1, TIMER_MAX_MS);
      return requests.add(name, input, timeoutMs);
    },
    identityChanged: () => link.identityChanged(),
    link: { getState: link.getState, subscribe: link.subscribe },
  };
}
