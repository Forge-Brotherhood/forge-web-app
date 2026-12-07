import type { ChurchItemRow } from "@/lib/church/chatChurch";
import type { TownItemRow } from "./clean";
import type { AroundChurch, AroundTown } from "./entries";

/** Invented churches, items and finds for the town tests. */

export const NOW = new Date("2026-12-07T15:00:00Z");

const item = (over: Partial<ChurchItemRow>): ChurchItemRow => ({ id: "x", kind: "event", title: "", summary: "", startsAt: null, endsAt: null, allDay: false, yearAssumed: false, passages: [], tags: [], series: null, url: null, generic: false, ...over });

export const CHURCH: AroundChurch = {
  id: "church-0001-aaaa",
  name: "Cedar Lane Fellowship",
  city: "Maple Hollow",
  host: "cedarlane.example.org",
  website: "https://cedarlane.example.org/",
  items: [
    item({ id: "evtcarols1234567", kind: "event", title: "Carols by Candlelight", summary: "An evening of carols.", startsAt: "2026-12-13T18:00", url: "https://cedarlane.example.org/events/carols" }),
    item({ id: "evtpast000000000", kind: "event", title: "Harvest Supper", startsAt: "2026-11-01" }),
    item({ id: "wayfoodpantry001", kind: "way", title: "Food Pantry Team", summary: "Sort and hand out food on Thursdays.", url: "https://cedarlane.example.org/serve/pantry" }),
    item({ id: "msgadvent0000001", kind: "message", title: "Waiting Well", startsAt: "2026-12-06", passages: ["ISA:40:1-11"], series: "Advent" }),
  ],
};

export const TOWN: AroundTown = { name: "Maple Hollow", region: "Ohio", country: "United States", lastGatheredAt: new Date("2026-12-07T09:00:00Z") };

const find = (over: Partial<TownItemRow>): TownItemRow => ({ id: "0".repeat(24), kind: "event", title: "", whenText: "", startsAt: null, endsAt: null, place: "", what: "", cost: "", ahead: "", url: "", foundAt: new Date("2026-12-07T09:00:00Z"), expiresAt: new Date("2026-12-31T00:00:00Z"), ...over });

export const FINDS: TownItemRow[] = [
  find({ id: "aaaa1111bbbb2222cccc3333", kind: "event", title: "Lantern Walk", whenText: "Saturday 12 December, 5pm", startsAt: "2026-12-12", endsAt: "2026-12-12", place: "Riverside Park", what: "A walk with lanterns for families", cost: "free", url: "https://parks.example.org/lantern-walk" }),
  find({ id: "dddd4444eeee5555ffff6666", kind: "serve", title: "Winter Coat Drive", whenText: "Drop-offs until 20 December", endsAt: "2026-12-20", place: "Maple Hollow Library", what: "Coats for children and adults", ahead: "Wash coats first", url: "https://help.example.org/coats" }),
  find({ id: "9999888877776666aaaabbbb", kind: "place", title: "Old Mill Trail", place: "North Road", what: "A flat three-mile loop", url: "https://parks.example.org/old-mill" }),
  find({ id: "pastpastpastpastpastpast", kind: "event", title: "Gone", expiresAt: new Date("2026-12-07T12:00:00Z"), url: "https://gone.example.org/" }),
];
