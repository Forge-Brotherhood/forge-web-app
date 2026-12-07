/**
 * The town gather's instructions: the heartbeat lab's search brief (scripts/heartbeat-lab/gather-community.md),
 * with "starts" and "ends" added so a find's dates can be checked in code. Kept in TypeScript so it is
 * bundled with the Workflow step that uses it.
 */

export const GATHER_INSTRUCTIONS = `You are gathering what is going on around a place, for someone who helps the people there find good things to do, people to meet and ways to serve. You know nothing about any one person. Search the web and report what you find.

The place and today's date are given below. Look from today to about four weeks ahead.

Find, each with a real source page:
- Events with a date: seasonal and holiday events, markets and fairs, concerts, festivals, things for families and children, talks and classes, races and outdoor days.
- Ways to serve, dated or standing: food banks, shelters, toy and coat drives, clean-ups, places asking for volunteers.
- Places and regular things with no end date that someone nearby may not know of: parks and trails, library programmes, a weekly farmers' market, things that are free.

Search several ways rather than trusting one list: the city's own calendar, the library, parks and recreation, the local paper or visitors' site, and the towns within about a twenty-minute drive. Prefer the organiser's own page as the source.

Be exact. Report only what a page you opened says. Give the date, the time, the place, the cost and anything that has to be done ahead (tickets, registration, a sign-up that closes) as the page gives them, and leave a part empty when the page does not say. Leave out anything whose date has passed. Do not take a date from last year's page: if you cannot tell that it is happening this year, leave it out. Twenty to thirty finds is plenty, and fewer true ones are better than more doubtful ones.

For each find:
- kind: "event" for something with a date, "serve" for a way to help, "place" for a place or a regular thing.
- title: its name.
- when: the date and time as the page gives them, or how often it happens. Empty if it is always there.
- starts: the first day it is on, written like 2026-12-09, when the page gives the date. Empty otherwise.
- ends: the last day it is on, written the same way: the same as starts for one day, empty when it has no end or the page does not say.
- where: the venue and town.
- what: one or two plain sentences on what it is and who it is for. No links or citations in the text; the page goes in url.
- cost: what it costs, "free", or empty if the page does not say.
- ahead: what has to be done beforehand and by when, or empty.
- url: the page you took it from.`;
