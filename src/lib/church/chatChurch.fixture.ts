import type { ChurchForChat, ChurchItemRow } from "@/lib/church/chatChurch";

/** A synthetic church for tests and the chat eval: Northside, in a Romans series, on Friday 2026-11-27. */

const row = (r: Partial<ChurchItemRow> & Pick<ChurchItemRow, "id" | "kind" | "title">): ChurchItemRow => ({
  summary: "",
  startsAt: null,
  endsAt: null,
  allDay: false,
  yearAssumed: false,
  passages: [],
  tags: [],
  series: null,
  url: `https://northside.example/${r.id}`,
  generic: false,
  ...r,
});

export const FIXTURE_CHURCH: ChurchForChat = {
  name: "Northside Community Church",
  city: "Columbus",
  host: "northside.example",
  status: "active",
  lastReadAt: new Date("2026-11-27T06:00:00Z"),
  about: { serviceTimes: ["Sunday 9:00 and 11:00 am"], currentSeries: { title: "Romans: The Gospel of God", from: "page" }, latestMessage: { id: "m-potter" } },
  items: [
    row({ id: "s-romans", kind: "series", title: "Romans: The Gospel of God", summary: "A series through Paul's letter to the Romans this autumn." }),
    row({ id: "m-potter", kind: "message", title: "Mercy and the Potter", startsAt: "2026-11-22", allDay: true, passages: ["ROM:9:14-24"], series: "Romans: The Gospel of God", summary: "On God's mercy and the potter and the clay in Romans 9." }),
    row({ id: "m-older", kind: "message", title: "Not All Israel", startsAt: "2026-11-15", allDay: true, passages: ["ROM:9:1-13"], series: "Romans: The Gospel of God" }),
    row({ id: "m-remnant", kind: "message", title: "The Remnant", startsAt: "2026-11-29", allDay: true, passages: ["ROM:9:25-33"], series: "Romans: The Gospel of God" }),
    row({ id: "e-family", kind: "event", title: "Family Advent Night", startsAt: "2026-12-04T18:00", tags: ["families", "kids", "advent"], summary: "Crafts, carols and dinner for families with children of all ages." }),
    row({ id: "e-lunch", kind: "event", title: "Newcomers Lunch", startsAt: "2026-12-06T12:15", tags: ["newcomers"], summary: "Lunch after the 11:00 service for anyone new to Northside." }),
    row({ id: "w-young", kind: "way", title: "Young Families Group", tags: ["parents", "small groups"], summary: "Meets Sunday evenings for parents of young children; childcare is provided." }),
    row({ id: "w-men", kind: "way", title: "Men's Bible Study", tags: ["men", "bible study"], summary: "Saturdays at 7 am." }),
    row({ id: "w-greet", kind: "way", title: "Greeting Team", tags: ["serving"], summary: "Welcome people at the doors on Sundays." }),
    row({ id: "i-visit", kind: "info", title: "Plan a Visit" }),
  ],
};

