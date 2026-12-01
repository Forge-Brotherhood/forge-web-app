# Home church, Phase 3: the church in the heartbeat

What the iOS app and the web server add to the Phase 1 and 2 contracts so the heartbeat can bring the person's church into their goals (church-connector-plan.md §16). Goal-tied posts only. Four things cross between them: the brief's `church`, an `occasion` on activities, ledger entries and posts, the `invite` activity type, and the `church_item` card it carries.

## 1. The brief's `church`

Optional and top-level, written by the phone when a church record exists. With `keepPrivate` the phone leaves it out of the brief it uploads for the server heartbeat and keeps it in the brief it sends with its own beat (`POST /api/heartbeat/beat`). The brief stays `v: 1`.

```json
"church": { "status": "has", "churchId": "6f1c0e2a-7a43-4c39-9f0b-0f6a9c2d1e55", "name": "Northside Community Church", "involvement": "Most Sundays. Not in a group yet.", "raise": true }
```

| Field | Rules |
|---|---|
| `status` | Required: `has`, `looking`, `not_now` or `none`. |
| `churchId` | With `has` and a matched church; at most 64 characters. |
| `name` | At most 200 characters. |
| `involvement` | At most 300 characters. |
| `raise` | Required boolean. False: the heartbeat never raises church news. |

A brief whose `church` breaks these rules is refused (400), like any invalid brief. The server never shows the model the brief's `church` as such: when church news may be raised it shows a CHURCH section built from the church's own items, and otherwise nothing of the church at all.

## 2. `occasion`

```json
"occasion": { "itemId": "3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6", "line": "Alongside The Nativity at Northside Community Church" }
```

`itemId` is required (at most 64 characters); `line` is optional (at most 200) and written only by the server, with the same function as Phase 2's card lines ("Alongside <title> at <church>" for a series or message, "For <title> at <church>" for an event or way).

- **On an activity** the server creates (`activities[].activity.occasion`) and **on a post** (`posts[].occasion`): both with `line`. Types that may carry one: `reading`, `reflection`, `prayer`, `people`, `check_in`, and every `invite`.
- **On the card**: a `reading_card`, `prompt_card` or `prayer_card` with an occasion also carries `occasion: { itemId, line }`, as in Phase 2. `people` and `check_in` cards show none.
- **On a ledger entry** (`goals[].activities[].occasion` in the brief): the phone keeps the activity's `occasion` (`line` may be dropped). An `invite`'s entry carries `occasion: { itemId }` from its card. The phone never trims away the newest entry with an occasion or an invite; the server's own copy of the brief keeps it too. "Last raised" is read from these entries: the newest one, by `postedAt` (else `scheduledFor`).

## 3. The `invite` activity

A new activity type, for every goal shape, posted only when a beat finds a fitting church item (never planned ahead).

```json
{
  "action": "create",
  "activity": {
    "id": "g-account:invite:2026-11-23",
    "goalId": "g-account",
    "type": "invite",
    "status": "posted",
    "scheduledFor": "2026-11-23",
    "expiresAt": "2026-11-26T04:59:59.000Z",
    "message": "Northside's site lists an evening for meeting the small group leaders and finding a group, which is close to what you said you were hoping for.",
    "card": {
      "id": "block-g-account:invite:2026-11-23",
      "kind": "church_item",
      "v": 1,
      "itemId": "e-groups",
      "itemKind": "event",
      "kindLabel": "Event",
      "title": "Small Groups Evening",
      "startsAt": "2026-12-03T19:00",
      "allDay": false,
      "summary": "An evening to meet the small group leaders and find a group that fits.",
      "url": "https://northside.example/e-groups",
      "source": "northside.example",
      "churchName": "Northside Community Church",
      "fallback_text": "Event at Northside Community Church: Small Groups Evening. When: 2026-12-03T19:00. An evening to meet the small group leaders and find a group that fits. From northside.example."
    },
    "postedAt": "2026-11-23T15:00:00.000Z",
    "occasion": { "itemId": "e-groups", "line": "For Small Groups Evening at Northside Community Church" }
  }
}
```

The card is the Phase 2 `church_item` block (Open, Not for me). It expires at the end of the local day two days after it is posted. It is done when the person opens it or answers Not for me. The item is an event still ahead or a way to get involved with no date.

## 4. What the server holds to

- A beat sees church items only when the brief's `church` has `status: "has"`, a `churchId` and `raise: true`; the church was read in the last 48 hours; the person is not in care or gentle mode; and no ledger entry with an occasion or an invite is from the last 7 days. Items already raised (any ledger entry with that `itemId`) in the last 60 days are not offered again.
- At most one church-led item (a post or plan item with an occasion, or an invite) per beat.
- A church-led post never carries `notify`, and its message holds no date, time, number, day of the week or relative day, and never says or suggests the person went, will go or missed anything.
- A `reading` with an occasion reads one of that item's passages. A planned `reading` cannot carry an occasion (its passage is chosen on the day); other planned types can, and keep it when posted.
- Loading the church marks it wanted; no user is recorded, and no log line or run record names the church.
