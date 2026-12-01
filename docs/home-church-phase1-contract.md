# Home church, Phase 1: the app–server contract

What the iOS app and the web server agree on for Phase 1 (church-connector-plan.md §14). Four things cross between them: the `find_church` client tool, the `church` chat event, the `church_card` block, and two routes. A church id only ever travels in a request body, never in an address.

## 1. `find_church` (client tool, answered by the app)

The model calls it when the person names their church. It reaches the app as a pending tool call in the chat's `done` event, like `get_life_context`.

Arguments (both optional):

```json
{ "name": "Northside Community", "near": "Columbus" }
```

The app answers with a Places Text Search (`places:searchText`, included type `church`, at most 5 results) and sends this JSON as the tool output in the follow-up request:

```json
{
  "places": [
    {
      "placeId": "ChIJ2eUgeAK6j4ARbn5u_wAGqWA",
      "name": "Northside Community Church",
      "address": "123 High St, Columbus, OH 43201, USA",
      "city": "Columbus",
      "region": "Ohio",
      "country": "US",
      "website": "https://northside.example/"
    }
  ]
}
```

| Field | From Places (New) | Required |
|---|---|---|
| `placeId` | `id` | yes |
| `name` | `displayName.text` | yes |
| `address` | `formattedAddress` | no |
| `city` | `addressComponents` of type `locality` (else `postal_town`), `longText` | no |
| `region` | `addressComponents` of type `administrative_area_level_1`, `longText` (the full name, e.g. "Ohio") | no |
| `country` | `addressComponents` of type `country`, `shortText` (ISO code) | no |
| `website` | `websiteUri` | no |

Leave a field out when Places has none. When the search finds nothing, the app sends `{ "places": [] }`. No key: `{ "error": "not_configured" }`. Any other failure: `{ "error": "failed" }`. The server treats every text field as free text up to its length limit; it assumes no codes or formats (`region` may be any name).

The server reads only the places in the follow-up request's `toolOutputs` whose `callId` belongs to a `find_church` call in the `history` it was sent. Limits: up to 10 places; `placeId` up to 300 characters, `name` 200, `address` 300, `city`/`region`/`country` 100, `website` 500. A place missing `placeId` or `name` is dropped; a website that is not a public http(s) address is left off the card.

## 2. `church` SSE event (from `update_home_church`)

When the person says their church situation changed, the model calls `update_home_church`. The server checks it and sends one event; it stores nothing.

```json
{ "type": "church", "action": "update", "status": "looking", "note": "We just moved to Tulsa." }
```

| `status` | Meaning | Suggested app action |
|---|---|---|
| `has` | They have a home church that could not be found by search. `note` carries what they said, including its name. | Status `has`, no `churchId`. |
| `looking` | They are looking for a church. | Status `looking`. |
| `not_now` | They do not want to think about it now. | Status `not_now`. |
| `none` | They left or stopped going; no home church now. | Store status `none` and clear the church fields (`churchId`, `placeId`, `name`, `city`, `website`). |

`note` is optional, at most 300 characters, one sentence in their words; the app may keep it as `involvement`. Confirming a church found by search never comes through this event: it comes from the card (below).

## 3. `church_card` block

The app opts in by listing `"church_card"` in the request's `uiBlocks`. The model names only a place: `{ "kind": "church_card", "placeId": "…", "mode": "confirm" }`. The server fills every fact from the `find_church` answer in the same request and refuses a place it did not see. The app receives it as an ordinary `block` event:

```json
{
  "type": "block",
  "block": {
    "id": "block-1a2b3c4d-1",
    "kind": "church_card",
    "v": 1,
    "mode": "confirm",
    "placeId": "ChIJ2eUgeAK6j4ARbn5u_wAGqWA",
    "name": "Northside Community Church",
    "address": "123 High St, Columbus, OH 43201, USA",
    "city": "Columbus",
    "region": "Ohio",
    "country": "US",
    "website": "https://northside.example/",
    "fallback_text": "Is this your church? Northside Community Church, 123 High St, Columbus, OH 43201, USA."
  }
}
```

`address`, `city`, `region`, `country` and `website` appear only when the search gave them. Actions: "This is my church" calls `POST /api/church/resolve` with the card's `name`, `website`, `city`, `region`, `country` and `placeId`, then writes the record (status `has`, `churchId`, `placeId`, `name`, `city`, `website`) and sends nothing to chat. "Not this one" sends that as the person's reply.

## 4. Routes (Clerk sign-in)

### `POST /api/church/resolve`

Request (`name` required, 1–200 characters; the rest optional; `website` must be a public http(s) address with no port or credentials):

```json
{ "name": "Northside Community Church", "website": "https://northside.example/", "city": "Columbus", "region": "Ohio", "country": "US", "placeId": "ChIJ2eUgeAK6j4ARbn5u_wAGqWA" }
```

Response:

```json
{ "churchId": "6f1c0e2a-7a43-4c39-9f0b-0f6a9c2d1e55", "status": "active" }
```

Finds the church by `placeId`, then by website host (without `www.`), else creates it; a found church only gets its blanks filled. `status` is `active` (has a website the server will read), `manual` (no website) or `unreadable`. A new or never-read active church is read right after the response. Errors: 400 `{ "error": "Invalid request data" }`, 401, 500.

### `POST /api/church/summary`

Request:

```json
{ "churchId": "6f1c0e2a-7a43-4c39-9f0b-0f6a9c2d1e55" }
```

Response:

```json
{
  "name": "Northside Community Church",
  "city": "Columbus",
  "serviceTimes": ["Sunday 9:00 and 11:00 am"],
  "status": "active",
  "lastReadAt": "2026-11-29T14:02:11.000Z",
  "reads": { "messages": true, "events": true, "groups": false },
  "currentSeries": { "title": "The Gospel of Matthew", "url": "https://northside.example/series/matthew", "from": "page" },
  "latestMessage": {
    "id": "3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6",
    "title": "Elect Exiles",
    "startsAt": "2026-11-22",
    "passages": ["1PE:1:1-2", "1PE:5:12"],
    "series": "Exposition of 1 Peter",
    "url": "https://northside.example/sermons/elect-exiles/"
  },
  "counts": { "series": 1, "message": 6, "event": 4, "way": 12, "info": 5 }
}
```

`lastReadAt` is null before the first read. `currentSeries` and `latestMessage` are left out when the reader found none. `currentSeries.from` is `page` (the church calls it current), `latestMessage` (the newest message's series) or `dates`; either object may carry `"stale": true` when the latest message is over three weeks old, and `latestMessage` carries `"generic": true` when its title is only a service name. `startsAt` is `YYYY-MM-DD`, a local `YYYY-MM-DDTHH:MM`, or an instant with `Z` from a video's start. `passages` are reading keys (`BOOK:CHAPTER`, `BOOK:FIRST-LAST`, `BOOK:CHAPTER:FIRST-LAST`). Reading the summary marks the church as wanted (no user is recorded). Errors: 400, 401, 404 `{ "error": "Not found" }`, 500.
