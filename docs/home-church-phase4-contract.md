# Home church, Phase 4: the general conversation and church moves outside goals

What the iOS app and the web server add to the Phase 1 to 3 contracts (church-connector-plan.md §17). Church-led posts still never notify, so the push payload does not change.

## 1. The brief's `general`

Optional and top-level, present only when the general conversation exists. Left out of the brief uploaded for the server heartbeat when the church is kept on the phone (`keepPrivate`), and kept in the phone's own beat. The brief stays `v: 1`.

```json
"general": {
  "thread": { "summary": "Lumen offered a study of The Nativity.", "turns": [{ "role": "assistant", "content": "Northside's site lists a new series called The Nativity…", "at": "2026-11-28T15:00:00.000Z" }] },
  "activities": [{ "id": "general:companion:2026-11-28", "type": "companion", "status": "posted", "scheduledFor": "2026-11-28", "expiresAt": "2026-12-06T04:59:59.000Z", "postedAt": "2026-11-28T15:00:00.000Z", "occasion": { "itemId": "s-nativity" } }],
  "openLoops": []
}
```

The shapes and limits are a goal file's: `thread.summary` at most 1500 characters, at most 12 `turns` (`content` at most 600), at most 20 `activities` (ledger entries, `occasion` included), at most 5 `openLoops`. The server's own copy of the brief (server heartbeat) adds what it posts there, and creates `general` the first time it posts there.

## 2. Posts, plan items, activities and outbox items without `goalId`

No `goalId` means the general conversation. Its ids are `general:<type>:<yyyy-MM-dd>`. Only church moves are posted there, and nothing is planned there:

| Move | Type | When |
|---|---|---|
| Read ahead | `reading` with `occasion` (the next message) | Friday 17:00 to Sunday 09:00 local, when the next message's passage is known. The reading is that passage, or the chapter it is in. |
| Stay with Sunday | `reflection` with `occasion` (the latest message) | Sunday 13:00 to Tuesday 23:59 local, when the latest message is known. |
| A prayer | `prayer` with `occasion` | Whenever church news may be raised. |
| An invitation | `invite` (Phase 3) | Whenever church news may be raised. |
| Companion study | `companion` | Below. |

A general post's `reason` is `rhythm`. Its card is the same as in a goal thread, except that a `reading_card` or `prompt_card` in the general conversation has no `goalId`. Example post:

```json
{
  "id": "general:reading:2026-11-28",
  "activityId": "general:reading:2026-11-28",
  "message": "Northside's next message is in Luke 1, where an angel comes to Zechariah in the temple.",
  "card": { "id": "block-general:reading:2026-11-28", "kind": "reading_card", "v": 1, "hydrate": true, "ref_key": "LUK:1:5-25", "reference": "Luke 1:5-25", "activityId": "general:reading:2026-11-28", "occasion": { "itemId": "m-zechariah", "line": "Alongside A Promise in the Temple at Northside Community Church" }, "fallback_text": "Reading: Luke 1:5-25." },
  "reason": "rhythm",
  "occasion": { "itemId": "m-zechariah", "line": "Alongside A Promise in the Temple at Northside Community Church" }
}
```

The weekly budget is shared: at most one church-led post or plan item in a beat, and none within 7 days of the newest ledger entry with an occasion, an `invite` or a `companion`, counting goal threads and the general conversation together. A church item that fits a goal goes to that goal's thread first.

A beat runs with no goals at all when church news may be raised and a move is timely (a Sunday window with its message, or a companion study). Otherwise a beat with no goals asks the model nothing.

## 3. The `companion` activity

Payload `{ "itemId": "<series id>" }`, posted only in the general conversation, never planned. It stays on offer 7 days (it expires at the end of the local day seven days after it is posted), and a reply does not close it: it is done when the person accepts or declines the proposal.

It is offered for a series that starts within 10 days or started in the last 7 (the series' own date, else its first message's), never twice for one series, and only when code can build its reading: the series' known message passages when there are at least two, in the order they are preached, else the book the series is named for ("Romans: The Gospel of God" is `ROM`). The card is the existing `goal_proposal`, built by the server with the series as its `occasion`:

```json
{
  "id": "block-general:companion:2026-11-28",
  "kind": "goal_proposal",
  "v": 1,
  "hydrate": true,
  "title": "Read through The Nativity",
  "shape": "finish",
  "category": "reading",
  "how": "Read the passages of the series alongside Northside Community Church.",
  "reading": { "passages": ["LUK:1:5-25", "LUK:1:26-38"] },
  "occasion": { "itemId": "s-nativity", "line": "Alongside The Nativity at Northside Community Church" },
  "fallback_text": "Goal suggestion: Read through The Nativity. Read the passages of the series alongside Northside Community Church."
}
```

With a book instead: `"reading": { "books": ["ROM"] }`. Accepting it makes a Finish goal with its own thread; the goal keeps `occasion.itemId`. The activity and its ledger entry carry `occasion: { itemId }` (the activity also has `line`).

## 4. Chat from the general conversation

A chat request from the general conversation carries, beside the usual fields:

```json
"generalThread": {
  "summary": "Lumen offered a study of The Nativity.",
  "turns": [{ "role": "assistant", "content": "Northside's site lists a new series called The Nativity…", "at": "2026-11-28T15:00:00.000Z" }]
}
```

`summary` at most 2000 characters; at most 12 `turns`, each `{ role: "user" | "assistant", content ≤ 600, at: ISO instant }`: the last turns before the message being sent. The tools are the main chat's. Nothing in it is stored.
