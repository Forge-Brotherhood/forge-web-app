# Home church, Phase 2: the church in conversation

What the iOS app and the web server add to the Phase 1 contract (`home-church-phase1-contract.md`) so the person's church can come into chat (church-connector-plan.md §15). Three things cross between them: `context.church` in each chat request, the `church_item` block, and an optional occasion line on three existing cards. `look_up_church` is answered on the server; the app never sees it.

## 1. `context.church` (sent by the app)

Every chat request (main chat, goal threads, the Bible reader) carries it inside `context` when the person's church record exists:

```json
{
  "context": {
    "today": "2026-11-27",
    "church": {
      "status": "has",
      "churchId": "6f1c0e2a-7a43-4c39-9f0b-0f6a9c2d1e55",
      "name": "Northside Community Church",
      "city": "Columbus",
      "involvement": "Most Sundays. Not in a group yet."
    }
  }
}
```

| Field | Rules |
|---|---|
| `status` | Required: `has`, `looking`, `not_now` or `none`. |
| `churchId` | Only with `has` and a matched church; at most 64 characters. The only field the server looks up. |
| `name` | At most 200 characters. Used when the church cannot be read. |
| `city` | At most 100 characters. |
| `involvement` | At most 300 characters, their own words. |

Leave out fields that are not set and leave out `church` when there is no record. Other fields (`placeId`, `keepPrivate`, `raise`, …) may be sent; the server ignores them. A request whose `church` breaks these rules is refused like any invalid context (400). Nothing in it is stored or logged.

What the server does with it: with `has` and a readable church it adds a headline of about 700 characters, roughly 170 tokens (name, city, their own words, current series, latest and next message with passages and item ids, and a reminder to name the source and to point sermon questions back to their pastor), and offers `look_up_church`; with `has` and a church it cannot read it says only what the person said; with `looking`, `not_now` or `none` it tells Lumen not to bring church up. Each request with `has` and a `churchId` marks the church as wanted; no user is recorded.

## 2. `church_item` block

The app opts in by listing `"church_item"` in `uiBlocks`. The model names an item it was given in this request (in the headline or by `look_up_church`); the server fills every fact from the stored item and refuses any other. Received as an ordinary `block` event:

```json
{
  "type": "block",
  "block": {
    "id": "block-1a2b3c4d-2",
    "kind": "church_item",
    "v": 1,
    "itemId": "3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6",
    "itemKind": "message",
    "kindLabel": "Message",
    "title": "Mercy and the Potter",
    "startsAt": "2026-11-22",
    "allDay": true,
    "passages": [
      { "ref_key": "ROM:9:14-24", "book_id": "ROM", "chapter": 9, "verse_start": 14, "verse_end": 24, "reference": "Romans 9:14-24" }
    ],
    "summary": "On God's mercy and the potter and the clay in Romans 9.",
    "url": "https://northside.example/sermons/mercy-and-the-potter",
    "source": "northside.example",
    "churchName": "Northside Community Church",
    "fallback_text": "Message at Northside Community Church: Mercy and the Potter. When: 2026-11-22. Romans 9:14-24. On God's mercy and the potter and the clay in Romans 9. From northside.example."
  }
}
```

| Field | Notes |
|---|---|
| `itemKind` | `series`, `message`, `event` or `way` (never `info`). |
| `kindLabel` | `Series`, `Message`, `Event` or `Get involved`. |
| `title` | Always present. `generic: true` is added when it is only a service name ("Sunday Service 11/29"). |
| `startsAt`, `endsAt` | Present only when known: `YYYY-MM-DD`, a local `YYYY-MM-DDTHH:MM` (the church's own time, no zone), or an instant with `Z`. `allDay` is true for a date without a time. `yearAssumed: true` when the church's page gave no year. |
| `passages` | Present only when the item has any; the same `RefLink` shape as other cards. |
| `summary`, `url`, `source` | Present only when known. `source` is the host the item was read from (the church's site, or e.g. `youtube.com`). |
| `churchName` | Always present. |

There is no place field: the reader does not store a location for an item (any place is in `summary`). Actions: **Open** opens `url`; **Not for me** sends "Not for me" as the person's reply.

## 3. Occasion line on `reading_card`, `prompt_card` and `prayer_card`

When the model offers one of these cards alongside something at the church, the card carries an optional `occasion`. The server checks the item was given to the model in this request (and, for a `reading_card`, that the reading is one of that item's passages or the chapter, or run of chapters, it is in), and writes the line:

```json
{ "occasion": { "itemId": "3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6", "line": "Alongside The Remnant at Northside Community Church" } }
```

The line reads "Alongside <title> at <church>" for a series or message ("Alongside the message at <church>" when the message's title is only a service name), and "For <title> at <church>" for an event or a way to get involved. The app shows `line` as given above or below the card; everything else on the card is unchanged. A card without an occasion has no `occasion` key.
