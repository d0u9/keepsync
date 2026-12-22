# keepsync

The page and the server each own some things. keepsync keeps a copy the other
side can trust.

- The server owns facts: an order, a price, a chat history. The page follows
  them, and each copy says whether it can be trusted right now.
- The page owns wishes: what it follows, and what it wants done. A request
  survives a lost connection and is not done twice.

It knows nothing about what the data means. [The model](docs/model.md) explains
the idea, and [PROTOCOL.md](PROTOCOL.md) is what the server implements.

```ts
import { createKeepSync, type Thing } from "@d0u9/keepsync";
import defaults from "@d0u9/keepsync/settings/default.json";

const sync = createKeepSync({ url: "/sync", settings: () => defaults });
sync.start();

const order: Thing<Order> = { name: "orders/42" };
const chat: Thing<Line[]> = {
  name: "chat/9",
  // Only for things whose changes the server sends instead of the whole.
  apply: (lines, change) => [...lines, ...(change as Line[])],
  whileHidden: true, // follow in a hidden page too
};

const leave = sync.follow(order, () => {
  const { value, trusted, problem } = sync.copy(order);
});

const outcome = await sync.request("cancel-order", { order: 42 });
```

With React, define things outside of the component or memoize them:

```tsx
import { useCopy, useLink } from "@d0u9/keepsync/react";

const { value, trusted, problem, unconfirmedSince } = useCopy(sync, order);
const { status, problem: linkProblem, lastMessageAt } = useLink(sync);
```

## Outcomes

| `status` | Meaning |
| --- | --- |
| `done`, `refused` | The server's answer, with its `output`. |
| `unsent` | It never left the page. Asking again is safe. |
| `unknown` | It may have been done. Look at the facts before asking again. |

## Identity

Call `sync.identityChanged()` whenever the user signs in, out or over. It
empties every copy, gives up on open requests and starts over. When the server
answers 401 or 403, `status` is `stopped` until then. Any other failure is
retried. Pass `headers` to send a token; cookies go along by themselves.

## Settings

Every delay and count is a setting, listed in
[src/settings.ts](src/settings.ts). The code has no defaults: pass your own
values, or start from `settings/default.json`. `settings` is asked at each use.
A bad value at the start throws an error that names it. A later one is refused:
the last valid settings stay in force and `settingsError` in the link's state
names it.

## Failures

While the link is not open, its `problem` says why the last stream was lost:
`kind`, and `detail` where more is known. `headers` means that your `headers`
function failed, and `network` that no usable answer came.

## Develop

```sh
npm ci
npm run check
```

To try local changes in an application, run `npm link ../keepsync` there and
`npm run build -- --watch` here. The application's bundler must dedupe `react`.
