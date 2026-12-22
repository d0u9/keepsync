# The model

`PROTOCOL.md` puts it on the wire.

> The page and the server each own some things. keepsync keeps a copy the
> other side can trust.

keepsync is a general library for page communication. No application, its
data or its server shapes this model.

## Ownership

Everything has exactly one owner. The owner holds the truth and the other side
holds a copy. Only the owner changes a thing.

- **The server owns facts**: an order, a price, a chat history.
- **The page owns wishes**: what it is looking at, what it wants done, where
  its cursor is.

A request is not a separate mechanism. "I want order 42 cancelled" is a wish
of the page. "Order 42 is cancelled" is a fact of the server. Each is synced to
the other side, and the request is complete.

A thing that several parties may change belongs to the server. Each party
states a wish.

## Reconciling

There is one action. When a page connects, it states its wishes and the copies
it holds, and the server sends what differs. The first connection, a reconnect
and waking from sleep are the same action.

## What follows

- **A copy says whether it can be trusted.** Losing the connection does not
  change its content, only the trust in it.
- **A request survives a lost connection.** The wish is stated again under the
  same id, and the server does not act on it twice.
- **An old request does not run by surprise.** A wish has a deadline, and the
  page withdraws it then.
- **What nobody looks at is not sent.** No wish names it.
- **A closed page leaves nothing behind.** Its wishes end with their owner.
  Facts stay on the server.
- **Copies belong to an identity.** When the identity changes, all of them are
  discarded.

## Limits

- The server must remember the ids it has acted on. Without that, a repeated
  wish may be carried out twice.
- Out of scope: signing in, large uploads, audio and video.
