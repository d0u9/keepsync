// Settings are every tunable value of the library. The code holds no
// defaults; settings/default.json has recommended values to pass in.
export interface Settings {
  reconnectMinMs: number; // delay before the first reconnect
  reconnectMaxMs: number; // the delay doubles up to this
  reconnectJitter: number; // share of the delay that is random, 0 to 1
  firstMessageTimeoutMs: number; // wait for the first message of a stream
  silentBeats: number; // silent heartbeat intervals before a stream is lost
  hiddenDisconnectMs: number; // how long a hidden page keeps following
  collectMs: number; // changes this close together make one statement
  lingerMs: number; // how long a copy is kept once nobody follows it
  requestTimeoutMs: number; // a request's time, unless it sets its own
}

// Browsers fire a longer timer at once.
export const TIMER_MAX_MS = 2 ** 31 - 1;

// checkSettings returns valid settings and throws on the first bad value: a
// bad delay would otherwise reconnect without pause.
export function checkSettings(s: Settings): Settings {
  const ranges: [keyof Settings, number, number][] = [
    ["reconnectMinMs", 1, TIMER_MAX_MS],
    ["reconnectMaxMs", s.reconnectMinMs, TIMER_MAX_MS],
    ["reconnectJitter", 0, 1],
    ["firstMessageTimeoutMs", 1, TIMER_MAX_MS],
    ["silentBeats", 1, TIMER_MAX_MS],
    ["hiddenDisconnectMs", 0, TIMER_MAX_MS],
    ["collectMs", 0, TIMER_MAX_MS],
    ["lingerMs", 0, TIMER_MAX_MS],
    ["requestTimeoutMs", 1, TIMER_MAX_MS],
  ];
  for (const [name, min, max] of ranges) checkRange(name, s[name], min, max);
  return s;
}

export function checkRange(name: string, v: unknown, min: number, max: number): void {
  if (typeof v !== "number" || !(v >= min && v <= max)) {
    throw new RangeError(`keepsync settings: ${name} must be a number from ${min} to ${max}`);
  }
}

// CurrentSettings are the settings in force, and why the application's
// current answer was refused, or null.
export interface CurrentSettings {
  settings: Settings;
  error: string | null;
}

// keepValid asks for the settings at each call and keeps the last valid ones
// when the answer is bad, so bad settings cannot stop the page from
// reconnecting. It throws when the first answer is already bad.
export function keepValid(ask: () => Settings): () => CurrentSettings {
  // A copy, so that a later change to the application's object is checked too.
  const answer = () => checkSettings({ ...ask() });
  let settings = answer();
  return () => {
    try {
      settings = answer();
      return { settings, error: null };
    } catch (e) {
      return { settings, error: e instanceof Error ? e.message : String(e) };
    }
  };
}
