# Protocol

The contract between a page that uses keepsync and its server. Any server
language may implement it. The model behind it is
[docs/model.md](docs/model.md). The samples in `testdata/protocol/` are part of
the contract: this library reads them in its tests, and a server should check
itself against them.

Both sides ignore unknown fields.

## One exchange

The page states everything it owns. The server answers with what differs, and
keeps the answer open to say what changes.

```text
page    POST <url>   application/json      one statement
server  200          text/event-stream     messages, until either side ends it
```

There is no second kind of call. To follow something else, to request
something, to recover from a lost connection or to wake from sleep, the page
closes the stream and states everything again. The server therefore keeps no
record of a page between streams, and any instance may answer.

## Statement

```json
{
  "who": "u-81",
  "follow": {
    "orders/42": { "version": "a7" },
    "chat/9": {}
  },
  "requests": {
    "5f0c…": { "do": "cancel-order", "input": { "order": 42 }, "left_ms": 30000 }
  }
}
```

Following and requesting are the two wishes a page can state.

- `who`: the identity the server last named. Absent when it named none.
- `follow`: the things the page looks at, with the version of each copy it
  holds. A version is the server's own mark. The page only returns it.
- `requests`: what the page wants done, under random unique ids. `left_ms` is
  the time until the page withdraws it. The page repeats a request in every
  statement until it has an outcome or its time is over.

## Message

Each message is one SSE event: one `data:` line of JSON and an empty line.
There are no event names and no event ids. Every field is optional, and `{}`
is a heartbeat.

```json
{
  "who": "u-81",
  "beat_ms": 15000,
  "facts": {
    "orders/42": { "version": "a8", "value": { "state": "cancelled" } },
    "chat/9": { "version": "120", "change": [{ "text": "hi" }] }
  },
  "outcomes": { "5f0c…": { "status": "done" } }
}
```

- `who`: in the first message, when the server has identities. A visitor who
  has not signed in is an identity too.
- `beat_ms`: in the first message. The server sends something at least this
  often.
- `again_ms`: in the last message, when the server ends the stream on purpose.
  The page states again after this time. A server that cannot stream answers
  with one message and `again_ms`. An end without it is a lost connection.
- `facts`: followed things. Each has exactly one of:
  - `value`: the whole content.
  - `change`: what to apply to the copy the page holds. The application says
    how; adding to a list is one way.
  - `same`: `true` when the stated version is still right.
  - `problem`: `{ "kind", "detail" }`. `denied` and `missing` clear the copy.
    `failed` keeps the content, which is not trusted until the server answers
    for it again.
- `outcomes`: `done` or `refused`, with an optional `output`.

A message takes effect as a whole.

## What a message promises

Every message, a heartbeat included, says: you have been sent everything that
changed before this in the things I have answered for. A copy is trusted once
the server has answered for it on the current stream, until the next message is
overdue. When the page closes a good stream to state again, the copy stays
trusted until the old stream's next message would have been overdue.

## Status codes

| Status | The page |
| --- | --- |
| 200 | Reads the stream. |
| 401, 403 | Stops and tells the application. |
| 409 | The identity has changed: discards all copies and requests, then states again. |
| Any other, or no answer | States again after a growing delay, and not before `Retry-After`. |

## Rules for the page

1. Read only the newest stream. Close the old one before stating again.
2. While a statement waits for its first message, do not state again. Collect
   what changes and state it once that message has come or is overdue.
   Otherwise quick changes would cancel every answer before it arrives.
3. State no request before the first message has settled who the page is.
4. Discard all copies and requests when `who` changes, or when the application
   says that the user has.
5. When a message cannot be read or a fact cannot be applied, use nothing of
   it, drop the copy that fact is about, and treat the stream as lost.
6. When a request's time is over without an outcome, report it as `unsent` if
   no statement carried it, else as `unknown`: it may have been carried out.
7. Return to the shortest delay only after a stream has outlived one heartbeat.

## Rules for the server

Every server:

1. Send the first message at once, without waiting for slow things.
2. Answer for each followed thing, with `value` when its version is absent or
   not recognised, and again when it changes.
3. Send heartbeats, and do not let a proxy buffer the stream.
4. Accept only `application/json`, so that another site cannot post in the
   user's name.

A server with identities:

5. Refuse with 409 when `who` is not the identity of the request.
6. End a stream when its identity signs out or loses access.

A server that takes requests:

7. Act on an id at most once per identity, across all instances. Record the id
   before acting or together with the effect, never after.
8. Remember an id and its outcome for its `left_ms` plus the longest time a
   request may be delayed on its way.
9. Finish a request even when its stream closes. Send the outcome on any later
   stream whose statement names the id.
10. Send an outcome with or after the facts it changed, never before.

Requests are carried out in no promised order. An application that needs one
waits for an outcome before it makes the next request.

`version`, `same` and `change` are optional savings. Without them every
statement costs a full answer.

## Evidence

`src/random.test.ts` runs the library against a server that keeps these rules,
over a network that delays, loses and cuts at random, while the server restarts
and the user changes. The page's copy is never wrong, and no request is done
twice or as someone else.

## Limits

- A page states at most once per round trip, and each statement carries
  everything. Something that changes many times a second, such as a cursor,
  is out of scope for now.
- A long answer is not an outcome. The request creates a thing, and the page
  follows it.
