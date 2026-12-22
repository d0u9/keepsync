# Ownership table

Look here before writing a helper, a loop or a type. `src/rules.test.ts` checks
that this table and the code name the same things.

| To do | Use | Not |
| --- | --- | --- |
| Wire a page | `createKeepSync` in `src/index.ts` | Building `Link` and `Copies` in an application |
| Change a copy or its trust | `Copies` in `src/copies.ts`, called by the link | Any other writer |
| Track what the page wants done | `Requests` in `src/requests.ts` | A pending list elsewhere |
| State, retry, or judge a stream | `Link` in `src/link.ts` | A second timer or stream |
| Talk to the network | `fetchStream` in `src/stream.ts` | `fetch` or `EventSource` elsewhere |
| Call listeners | `notify` in `src/notify.ts` | A loop over listeners |
| React to page state | `watchPage` in `src/presence.ts` | Listeners elsewhere |
| Check a message or a fact | `parseMessage` and `checkFact` in `src/protocol.ts` | A check where it is used |
| Add or check a setting | `checkSettings` in `src/settings.ts` | A constant, or a fallback at the call site |
| Use the application's settings | `keepValid` in `src/settings.ts` | Calling `options.settings` elsewhere |
| Bind React | `useCopy` and `useLink` in `src/react.ts` | A subscription in a component |
| Check a time an application passes in | `checkRange` in `src/settings.ts` | A comparison where it is used |
| Compute the delay before a retry | `backoffMs` in `src/link.ts` | A second formula |
| Limit a timer | `TIMER_MAX_MS` in `src/settings.ts` | The number itself |
