# Home connections, Phase 1: an invite can carry an entry from the church's pages

Plan: `Forge/home-connections-proposal.md` §3 "Phase 1". Builds on the Phase 3 church contract (`home-church-phase3-contract.md`) and the `church_entry` card (`church-knowledge-chat-contract.md`).

## 1. What changes for the phone

An `invite` posted by the heartbeat may now carry a `church_entry` card in place of a `church_item` card. Nothing is added to the activity record.

```json
{
  "id": "g-pray-together:invite:2026-11-23",
  "goalId": "g-pray-together",
  "type": "invite",
  "status": "posted",
  "scheduledFor": "2026-11-23",
  "expiresAt": "2026-11-26T04:59:59.000Z",
  "message": "Northside's site lists a prayer gathering in its chapel that is open to anyone, which is close to what you said about wanting to pray with others.",
  "card": {
    "id": "block-g-pray-together:invite:2026-11-23",
    "kind": "church_entry",
    "v": 1,
    "entryId": "ways-to-belong#fbc7b598d11d",
    "title": "Wednesday Morning Prayer",
    "lines": ["A weekly gathering in the chapel to pray together for the church and the city, open to anyone.", "Meets Wednesdays at 6:30 AM."],
    "url": "https://northside.example/prayer/",
    "source": "northside.example",
    "churchName": "Northside Community Church",
    "fallback_text": "At Northside Community Church: Wednesday Morning Prayer. ..."
  },
  "postedAt": "2026-11-23T15:00:00.000Z",
  "occasion": { "itemId": "ways-to-belong#fbc7b598d11d", "line": "For Wednesday Morning Prayer at Northside Community Church" }
}
```

- The card is the chat's `church_entry` block. The heartbeat never fills `when`, `where` or `about`; `lines` are the entry's checked sentences only.
- An entry's invite is always in a goal's thread (it has a `goalId`), never in the general conversation.
- `occasion.itemId` is the entry's **stable key** (`<page file>#<hash>`, at most 64 characters), the same value as the card's `entryId`. It is in `itemId` so the ledger keeps it with no change on the phone: the phone already keeps `occasion.itemId` (clipped to 64) and protects the newest entry with an occasion from trimming.

## 2. What the phone needs to do

- Home's invite item accepts a `church_entry` card as well as a `church_item` card: goal chip from `goalId`, church chip from the card's `churchName`, title from the card, body from `message` (as Phase 0 does for `church_item`).
- Keep sending the activity's `occasion` back in the ledger as today. Do not replace `itemId` with anything from the card.

## 3. What the server holds to

- The church's pages are searched only on a beat that is already calling the model (so Plus only, within the daily cap), while church news may be raised (not care or gentle mode, a read in the last 48 hours, `raise` on, nothing raised in the last 7 days), and only for goals a post could still go to.
- The search text is the goal's title and why, embedded for that beat only, never logged or stored. Nothing from notes, journal, season or "carrying" is used.
- At most two entries per goal, above a similarity floor, current (ended entries are dropped), not raised in the last 60 days (by stable key), and with at least one checked line.
- Every Phase 3 church rule applies to entries unchanged: one church item or entry per beat, no `notify`, no date, time, number or day in the message, nothing about whether they went.
- When the church's directories are only partly read (`coverage`), no message may say or suggest the entry is the only one, or all there is.
