# Church knowledge in chat: the `church_entry` block

What the web server and the iOS app agree on so Lumen can show one entry of the person's church's knowledge pages as a card (church-knowledge-phase2-plan.md §3). It adds one block to the home-church contracts (`home-church-phase2-contract.md`). Nothing new is sent by the app: `context.church` is unchanged, and `search_church` and `open_church_page` are answered on the server; the app never sees them.

## 1. Opting in

The app opts in by listing `"church_entry"` in `uiBlocks`. The server offers the card to the model only when the app listed it, and only for a church with a knowledge base. An app that does not list it never receives one.

## 2. The block

The model names an entry that `search_church` handed it in this request, by its `entryId`; the server refuses any other. Every field is copied from the church's saved page: the model writes none of it. It may pick `when`, `where` and `about` out of the entry, and the server keeps each only when its words are in the entry's `lines`. Received as an ordinary `block` event:

```json
{
  "type": "block",
  "block": {
    "id": "block-1a2b3c4d-2",
    "kind": "church_entry",
    "v": 1,
    "entryId": "ways-connect-group#4",
    "title": "Rock Bridge Walks",
    "lines": [
      "A walking group open to everyone.",
      "It meets in Dalton at 6:00 pm on the 1st and 3rd Tuesday of each month."
    ],
    "when": "6:00 pm on the 1st and 3rd Tuesday of each month",
    "where": "Dalton",
    "about": "A walking group open to everyone",
    "url": "https://rockbridge.cc/connect-group/rock-bridge-walks/",
    "source": "rockbridge.cc",
    "icon": "/api/church-icon/rockbridge.cc",
    "churchName": "Rock Bridge Community Church",
    "fallback_text": "At Rock Bridge Community Church: Rock Bridge Walks. A walking group open to everyone. It meets in Dalton at 6:00 pm on the 1st and 3rd Tuesday of each month. From rockbridge.cc."
  }
}
```

| Field | Notes |
|---|---|
| `entryId` | Always present. Names the entry for this conversation only (`page#n`); the app should not store it or look it up. |
| `title` | Always present: the entry's heading as the page gives it. |
| `lines` | Always present, 0 to 4 sentences as the church's site states them, in the page's order, without citations. Lumen's own readings ("Suits …") are never included. |
| `when` | Optional: when it meets or happens, a phrase of `lines`. |
| `where` | Optional: where, a phrase of `lines`. |
| `about` | Optional: a short phrase of `lines` saying what it is. |
| `url` | Present only when known: the entry's own page on the church's site, or else the first page it was read from. |
| `source` | Present only when known: the host of `url`, without `www.` (or the church's own site when there is no `url`). |
| `icon` | Present only when `source` is the church's own site: a path on this server to our copy of its icon (`/api/church-icon/<host>`), as answer sources give it. `church_item` carries it too. |
| `churchName` | Always present. |

The app shows `when`, `where` and `about` as rows when any is present, and `lines` when none is. There is at most one church card (`church_item` or `church_entry`) per reply.

Actions: **Open** opens `url` (hidden when there is no `url`); **Not for me** sends "Not for me" as the person's reply, as for `church_item`.

## 3. Shipping order

Ship the web server first. Until the app lists `"church_entry"` it gets no such block, so an older app is unaffected; an app that lists it but meets a newer `v` shows `fallback_text`.
