# Home church, Phase 5: when there is no home church

What the iOS app and the web server add to the Phase 1 to 4 contracts (church-connector-plan.md §18). Nothing in this phase is stored on the server.

## 1. `context.church` adds `askedAt` and `invitedAt`

```json
"church": { "status": "not_now", "askedAt": "2026-09-25T12:00:00.000Z", "invitedAt": "2026-10-01T18:30:00.000Z" }
```

Both are ISO instants with a zone, sent only when set. No `church` at all means Lumen has never asked whether they have a church; Lumen may then ask once, in a live conversation (a prompt rule). The app sets `askedAt` on any `church` event, which ends the asking.

## 2. The `invited` event

When Lumen makes an invitation toward a church it calls the server tool `note_church_invitation {}` in the same turn. Accepted, the server sends:

```json
{ "type": "church", "action": "invited" }
```

No `status`. The app sets `invitedAt`, and creates a `not_now` record if none exists. The server refuses the tool, and sends nothing, when `invitedAt` is less than 60 days old, when the status is `has` or `looking`, or when it was already accepted once in the same request; Lumen is told not to invite then.

## 3. `find_church` near the person

`find_church { "near": "me" }` (no `name`) asks the phone for churches near where the person is. The phone asks for location (when in use) if it has not been decided, right then. Declined or unavailable:

```json
{ "error": "location_denied" }
```

and Lumen asks for a town instead. With a location the phone runs a Places Nearby Search (included type `church`, ranked by distance, at most 5) and answers in the Phase 1 shape, with no distances or coordinates:

```json
{ "places": [ { "placeId": "ChIJ…", "name": "Grace Chapel", "address": "120 S Main St, Tulsa, OK 74103, USA", "city": "Tulsa", "region": "Oklahoma", "country": "US", "website": "https://gracechapel.example/" } ] }
```

## 4. `church_list` block

The app opts in by listing `"church_list"` in `uiBlocks`. The model names 1 to 5 `placeIds` from the `find_church` answer in the same request; the server fills each place from that answer, keeps the model's order (the search's, nearest first), drops repeats, and refuses the card if any place was not in the answer. The app receives:

```json
{
  "type": "block",
  "block": {
    "id": "block-1a2b3c4d-1",
    "kind": "church_list",
    "v": 1,
    "places": [
      { "placeId": "ChIJ-grace", "name": "Grace Chapel", "address": "120 S Main St, Tulsa, OK 74103, USA", "city": "Tulsa", "region": "Oklahoma", "country": "US", "website": "https://gracechapel.example/" },
      { "placeId": "ChIJ-hope", "name": "Hope Community Church", "address": "2210 E 11th St, Tulsa, OK 74104, USA", "city": "Tulsa", "region": "Oklahoma", "country": "US" }
    ],
    "fallback_text": "Churches near you: Grace Chapel, 120 S Main St, Tulsa, OK 74103, USA; Hope Community Church, 2210 E 11th St, Tulsa, OK 74104, USA."
  }
}
```

Each place has the Phase 1 fields (`address`, `city`, `region`, `country`, `website` only when the search gave them). The app adds distances from the location it holds, labels it "From Google Maps, nearest first. Not a recommendation.", and a tap sends "Tell me about <name>" as the person's reply.

## 5. `preview_church` (server tool; nothing the app handles)

After "Tell me about <name>", Lumen may call `preview_church { placeId }`. The place is looked up in the `find_church` answers anywhere in the conversation the app sends (`history` and `toolOutputs`). If the church is already in the table and was read in the last 7 days, its stored reading is used; otherwise its public website is read once: the home page and one more page found by its link's name (visit, then events, then sermons), at most 6 requests and 2 model calls, given up after 45 seconds. It answers the model with service times, what the church says about itself and up to five current items. Nothing is stored for any church, and nothing records who asked. The chat shows its usual pending state while it runs; there is no new event.

## 6. A check-in without a goal

`schedule_activity` may leave out `goalId` only for `type: "check_in"` with a `note`, and only when `context.church.status` is `looking`. The `activity` event then has no `goalId` and its id is `general:check_in:<yyyy-MM-dd>`, so it lands in the general conversation (Phase 4):

```json
{ "type": "activity", "action": "schedule", "activity": { "id": "general:check_in:2026-11-28", "type": "check_in", "status": "planned", "scheduledFor": "2026-11-28", "expiresAt": "2026-11-30T23:59:59.000Z", "note": "Before Sunday: the visit to Grace Chapel" } }
```

On its day the heartbeat posts it in the general conversation (no `goalId`, reason `due`) when the brief's `church.status` is still `looking` and the brief has `general`. Its quick replies include "I'd like to make it my church"; when that is the reply, Lumen starts the Phase 1 confirm flow (`find_church`, then `church_card`).
