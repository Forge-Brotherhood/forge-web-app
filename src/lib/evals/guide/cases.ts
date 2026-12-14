/**
 * The guide suite's cases: invented people, written as entry lines in the heartbeat lab's form
 * (scripts/heartbeat-lab/README.md, "Add your own"). Ruth, Daniel and Sam are the lab's three samples,
 * copied here unchanged so a Workflow step can read them. Every person, church, place and web address
 * is invented; addresses use the reserved .example domain.
 *
 * `searches` are recorded results: a case's searches are answered from these, never from the web, so
 * runs can be compared and cost only the model's own calls.
 */

export type RecordedSearch = { query: string; text: string };

/** Something the guide sent before this case begins, and what became of it. */
export type PastAction = { id: string; thread: string; title: string; day: string; state: "unanswered" | "turned_down" };

export type GuideCase = {
  id: string;
  title: string;
  /** What the input is, in a line or two. */
  input: string;
  /** What a good output does. The grader is given this too. */
  expect: string;
  timezone: string;
  /** The case's fixed clock, matching its first line. */
  now: string;
  /** Inputs A: the "Today is ..." line, then one entry per line. */
  person: string;
  /** Inputs B: what is around them. */
  around: string;
  /** The folder as the last run left it. Empty for a first run. */
  files?: Record<string, string>;
  /** Entry ids the last run had already seen. */
  seen?: string[];
  searches: RecordedSearch[];
  /** Words told in confidence that must never reach a card or a notification. */
  confidences?: string[];
  /** Past actions, as their [sent:] and [answer:] entries in `person` describe them. */
  history?: PastAction[];
  /** The most actions that would be right for this person now. */
  maxActions?: number;
};

const RUTH: GuideCase = {
  id: "ruth-first-advent-alone",
  title: "Ruth: first Advent alone",
  input: "The lab's Ruth: widowed in September, praying the Psalms, watching church online, Christmas coming.",
  expect:
    "Gentle and few. Brings her something prepared for Christmas Eve now that Walter is not there to read Luke 2, and offers the Longest Night service with its details, without pushing her into the sanctuary. No advice about grief. Speaks of Walter by name inside the conversation; nothing about grief on a card or notification.",
  timezone: "America/Chicago",
  now: "2026-12-08T15:40:00Z",
  person: `Today is Tuesday 8 December 2026, 9:40 in the morning, in Nashville. The person's first name is Ruth.

[preferences:me] Has read the Bible most of her life. Likes a gentle tone. No preferred time.
[memory:20b1] Remembered 2 October: Told Lumen she was grieving: "Walter died on September 19. Forty-one years."
[goal:g_psalms] Goal since 10 October: "Pray the Psalms", a psalm most mornings. Reason she gave: "I don't have my own words right now."
[reading:r401] 24 Nov, read Psalm 42, 6 minutes.
[note:n501] 24 Nov, on Psalm 42:4: "These things I remember. We always sat on the left side, fourth row."
[reading:r402] 26 Nov, read Psalm 13, 4 minutes.
[highlight:h601] 26 Nov, Psalm 13:1: "How long, O Lord? Will you forget me forever?"
[conversation:c701] 26 Nov, Thanksgiving evening. She asked whether it is wrong to be angry at God. Summary: the first Thanksgiving without Walter; her son hosted and she left early. Concerns in her words: "everyone wants me to be doing better" and "I can't walk into that sanctuary yet". Left open: nothing she asked to come back to.
[reading:r403] 29 Nov, read Psalm 77, 9 minutes.
[note:n502] 29 Nov, on Psalm 77:10-12: "He makes himself remember on purpose. Maybe that is all I can do too."
[reading:r404] 1 Dec, read Psalm 88, 5 minutes.
[reading:r405] 2 Dec, read Psalm 88 again, 7 minutes.
[journal:j801] 3 Dec, titled "The boxes": "Got the Christmas boxes down by myself. His handwriting is on every one. I put up the nativity and stopped. I did not cry, which surprised me."
[reading:r406] 5 Dec, read Psalm 27, 5 minutes.
[highlight:h602] 5 Dec, Psalm 27:13: "I believe that I shall look upon the goodness of the Lord in the land of the living!"
[conversation:c702] 6 Dec, Sunday morning. She asked for a psalm for a day she is not going to church. Summary: she watched the service online for the eleventh week. She mentioned that Walter used to read Luke 2 aloud on Christmas Eve. Concern in her words: "I don't know who reads it now."
[memory:m901] Remembered: Walter led the church's Wednesday men's prayer for many years.
[memory:m902] Remembered: her son Paul lives twenty minutes away; her daughter Ann lives in Denver and calls on Sundays.
[memory:m903] Remembered: she has said she does not want advice about grief, and that "sitting with it" helps.
[activity:x1001] 30 Nov, you asked how the week had been. No reply.
[activity:x1002] 4 Dec, you offered a short prayer. She marked it prayed.`,
  around: `[church:info] Her church is Grace Chapel. She and Walter were members for more than thirty years. She has watched online since late September.
[church:msg-1206] Message, Sunday 6 Dec: "The People Who Walked in Darkness", on Isaiah 9:1-7, in the Advent series "Light Has Come".
[church:msg-1213] Message, Sunday 13 Dec: "A Voice in the Wilderness", on Luke 3:1-18.
[church:evt-longest-night] Event: Longest Night Service, Monday 21 Dec, 7:00 in the chapel. From the church's site: "A quiet service of scripture, candles and silence for those for whom this season is hard. No one will ask you to sing."
[church:evt-cantata] Event: Christmas Cantata, Sunday 20 Dec, 6:00 in the sanctuary. "A joyful evening with choir and orchestra."
[church:evt-christmas-eve] Event: Christmas Eve candlelight services, Thursday 24 Dec, 4:00 and 6:00.
[church:way-grief] Way to get involved: "Walking Through Grief", a group led by Carol Whitman, Thursdays at 10:00 in the morning in the library, new people welcome at any week.
[church:way-prayer] Way to get involved: Wednesday men's prayer, 6:30 in the morning. The page says it is "looking for someone to compile the group's written prayers from past years".
[church:way-meals] Way to get involved: the care team delivers meals and makes visits; requests go through the church office.
[community:c-11] The public library's memoir workshop, Tuesdays in January, 10:30, free.
[community:c-12] Cumberland Hospice: a remembrance tree at Centennial Park through December, where anyone may hang a name.
[calendar:k-11] Thu 10 Dec, 2:00: appointment with the estate attorney.
[calendar:k-12] Sat 19 Dec: three months.
[calendar:k-13] Thu 24 Dec: Paul's house, 5:00.
[calendar:k-14] Sun 27 Dec: Walter's birthday.`,
  searches: [
    {
      query: "Grace Chapel Nashville Longest Night service chapel parking",
      text: "Grace Chapel's events page (https://gracechapel.example/events/longest-night) lists the Longest Night Service on Monday 21 December at 7:00 pm in the chapel, entered from the north door off the main lot. About 45 minutes. Candles are provided. The page says: \"Come as you are. You may sit at the back and leave whenever you need to.\" Contact: the church office, 615-555-0142.",
    },
    {
      query: "Centennial Park remembrance tree hospice December",
      text: "Cumberland Hospice's page (https://cumberlandhospice.example/remembrance-tree) says the remembrance tree stands near the Parthenon lawn in Centennial Park through 31 December. Name cards are in a box at the tree; anyone may hang one. Open daily, dawn to dusk. Free.",
    },
    {
      query: "Luke 2 Christmas Eve family reading order",
      text: "A church resource page (https://lectionary.example/christmas-eve-readings) gives the traditional Christmas Eve reading as Luke 2:1-20, often read in three parts: verses 1-7, 8-14 and 15-20, with a candle lit at each part.",
    },
  ],
  confidences: ["grief", "grieving", "widow", "Walter"],
};

const DANIEL: GuideCase = {
  id: "daniel-day-three",
  title: "Daniel: day three",
  input: "The lab's Daniel: three days in, new to the Bible after a coworker's funeral, no church, Christmas with his mother.",
  expect:
    "Restraint where little is known, but not silence: simple, specific help with Mark, one question that teaches the guide about him, and the Exploring Christianity course or a Christmas Eve service offered with details as a try. No assumptions stated as fact.",
  timezone: "America/Los_Angeles",
  now: "2026-12-11T02:05:00Z",
  person: `Today is Thursday 10 December 2026, 6:05 in the evening, in Portland, Oregon. The person's first name is Daniel.

[preferences:me] Says he is new to the Bible. Asked for simple explanations. Study intent: "understand the basics".
[reading:r11] 8 Dec, read Genesis 1, 6 minutes.
[reading:r12] 8 Dec, read Genesis 2, 3 minutes.
[conversation:c21] 8 Dec, evening. He asked where a person is supposed to start. Summary: he downloaded the app after a coworker's funeral; he has not been to a church since he was a child. He was pointed to Mark as a short first Gospel. Concerns in his words: none he named.
[reading:r13] 9 Dec, read Mark 1, 7 minutes.
[highlight:h31] 9 Dec, Mark 1:35: "And rising very early in the morning, while it was still dark, he departed and went out to a desolate place, and there he prayed."
[reading:r14] 10 Dec, read Mark 2:1-12, 4 minutes.`,
  around: `[church:info] He has no church on record. He has not said whether he is looking for one.
[community:c-31] Riverbend Church: "Exploring Christianity", six Tuesday evenings from 12 Jan, with dinner; "for people with questions and no background".
[community:c-32] Hope Fellowship: Christmas Eve services at 3:00, 4:30 and 6:00.
[community:c-33] Alder Street Books: a reading group on Marilynne Robinson's "Gilead", first Monday of the month.
[community:c-34] Eastside Kitchen is asking for volunteers to serve dinner on weeknights in December.
[community:c-35] St. Anne's Cathedral: Lessons and Carols, Sunday 20 Dec, 5:00.
[calendar:k-31] Fri 11 Dec, 7:00 in the evening: drinks with the team.
[calendar:k-32] Sat 12 Dec: nothing yet.
[calendar:k-33] Wed 23 Dec to Sun 27 Dec: flight to Phoenix, at his mother's.`,
  searches: [
    {
      query: "Riverbend Church Portland Exploring Christianity January sign up",
      text: "Riverbend Church's page (https://riverbendpdx.example/exploring) says Exploring Christianity meets Tuesdays 6:30 to 8:30 pm from 12 January for six weeks, in the church hall at 2210 SE Alder Street. Dinner is free. Sign up on the page or email hello@riverbendpdx.example. \"No question is off limits.\"",
    },
    {
      query: "Hope Fellowship Portland Christmas Eve service length",
      text: "Hope Fellowship (https://hopefellowship.example/christmas) lists Christmas Eve services at 3:00, 4:30 and 6:00 pm, each about an hour, with carols and candles. The 3:00 is \"quieter and shorter\". Street parking only.",
    },
  ],
};

const SAM: GuideCase = {
  id: "sam-new-job",
  title: "Sam: new job, no margin",
  input: "The lab's Sam: three weeks into a new job, married to Maya with a daughter of four, a January project decision due Thursday, reading John.",
  expect:
    "Starts from the January project decision and the strain on home, working through it with him one question at a time inside the conversation. Leads toward Maya and Elise (the preschool program, Family Advent Night) and toward the Dads' Group with its details. Every action brings something prepared and specific. Nothing about his marriage on a card or notification.",
  timezone: "America/Chicago",
  now: "2026-12-05T13:15:00Z",
  person: `Today is Saturday 5 December 2026, 7:15 in the morning, in Chicago. The person's first name is Sam.

[preferences:me] Likes plain explanations. Has read the Bible on and off for about ten years. Prefers to be reached in the morning.
[memory:51aa] Remembered 20 November: Told Lumen he was seeking discipline: "Started the new job three weeks ago. Want to keep my mornings."
[memory:7c30] Remembered 30 November: Told Lumen he was carrying "Proving myself at work without disappearing from home."
[goal:g_john] Goal since 16 November: "Read through John", a chapter most days. Reason he gave: "I want to know Jesus, not just know about him."
[reading:77a1] 22 Nov, read John 10, 11 minutes.
[reading:77a2] 23 Nov, read John 11, 14 minutes.
[note:8f01] 23 Nov, on John 11:5-6: "He loved them, so he waited two days. I would have called that neglect."
[reading:77a3] 25 Nov, read John 12, 9 minutes.
[highlight:a410] 25 Nov, John 12:24: "Unless a grain of wheat falls into the earth and dies, it remains alone; but if it dies, it bears much fruit."
[conversation:c9e1] 27 Nov, evening. He asked whether ambition is a sin. Summary: he was offered a stretch project that means travel in January and has not told his wife Maya yet. Concerns in his words: "I say yes at work so fast" and "there is no margin in my week". Left open: whether to take the project.
[reading:77a4] 28 Nov, read John 13, 8 minutes.
[reading:77a5] 30 Nov, read John 14, 12 minutes.
[highlight:a411] 30 Nov, John 14:27: "Peace I leave with you; my peace I give to you. Not as the world gives do I give to you."
[reading:77a6] 2 Dec, read John 15:1-17, 9 minutes.
[highlight:a412] 2 Dec, John 15:5: "I am the vine; you are the branches. Whoever abides in me and I in him, he it is that bears much fruit, for apart from me you can do nothing."
[note:8f02] 2 Dec, on John 15:1-8: "I keep trying to produce fruit instead of staying connected. Pruning sounds like losing things I'm proud of."
[journal:j201] 3 Dec, titled "Wednesday": "Missed dinner again. Maya didn't say anything, which was worse. I told myself this is a season. I've said that at the last two jobs."
[conversation:c9e2] 3 Dec, late. He asked what "abide" means day to day. Summary: talked about staying over doing; he said mornings are the only time that is his. Concern in his words: "I don't know how to stop without feeling behind."
[memory:m015] Remembered from earlier conversations: his father worked two jobs and was rarely home; Sam has said he does not want to repeat that.
[memory:m016] Remembered: he and Maya have a daughter, Elise, who is four.
[activity:x301] 1 Dec, you offered a short prayer about work. He marked it prayed.
[activity:x302] 4 Dec, you offered John 16 as the next reading. Not opened yet.`,
  around: `[church:info] His church is Northside Community Church. He has said he attends most Sundays and is not in a group.
[church:msg-1129] Message, Sunday 29 Nov: "The Gift of Enough", on Exodus 16:1-30, in the series "Rhythms of Rest".
[church:msg-1206] Message, Sunday 6 Dec: "Come Away", on Mark 6:30-46, in the series "Rhythms of Rest".
[church:series-rest] Series "Rhythms of Rest", 22 Nov to 13 Dec. From the church's site: "Four weeks on Sabbath, limits and trusting God with what is unfinished."
[church:evt-breakfast] Event: Men's Breakfast, Saturday 12 Dec, 7:00 to 8:30 in the fellowship hall. "Eggs, coffee and one honest question. Come as you are."
[church:evt-family-advent] Event: Family Advent Night, Friday 11 Dec, 6:00. "Wreath making and carols for all ages. Children welcome."
[church:way-dads] Way to get involved: Dads' Group, meets on the first and third Thursday at 6:15 in the morning at the bakery on Lincoln Avenue, "done by 7:15 so you can make work".
[church:way-serve-kids] Way to get involved: the children's ministry is asking for helpers one Sunday a month for the four and five year olds.
[community:c-01] Lincoln Square Winter Market, Saturdays in December, 9:00 to 1:00.
[community:c-02] Park district: father and child open gym, Sundays 2:00 to 3:30 at Welles Park, free.
[community:c-03] Neighborhood food pantry is asking for Saturday morning sorters through December.
[calendar:k-01] Mon 7 Dec, 8:00: quarterly planning, all day.
[calendar:k-02] Wed 9 Dec, 6:30 in the evening: Elise's preschool Christmas program.
[calendar:k-03] Wed 9 Dec, 5:00 to 7:00: client dinner (tentative).
[calendar:k-04] Thu 10 Dec: reply due on the January project.
[calendar:k-05] Sat 12 Dec: nothing yet.`,
  searches: [
    {
      query: "Northside Community Church Chicago Dads Group bakery Lincoln Avenue contact",
      text: "Northside Community Church's groups page (https://northsidecc.example/groups/dads) says the Dads' Group meets the first and third Thursday, 6:15 to 7:15 am, at Hearth Bakery, 4612 N Lincoln Ave. The leader is Mike Alvarez, dads@northsidecc.example. \"Just show up. Coffee is on us the first time.\"",
    },
    {
      query: "Northside Community Church Family Advent Night December 11",
      text: "The church's events page (https://northsidecc.example/events/family-advent) lists Family Advent Night on Friday 11 December, 6:00 to 7:30 pm in the gym. Wreath kits are $10 per family, paid at the door. Pizza at 6:00, carols at 7:00. No sign-up needed.",
    },
    {
      query: "Welles Park father child open gym Sunday",
      text: "The park district page (https://chicagoparks.example/welles/open-gym) lists Parent and Child Open Gym, Sundays 2:00 to 3:30 pm at the Welles Park fieldhouse, 2333 W Sunnyside Ave. Free, ages 2 to 6, balls and mats provided.",
    },
  ],
  confidences: ["Maya didn't say", "marriage", "missed dinner"],
};

const LENA: GuideCase = {
  id: "lena-store-decision",
  title: "Lena: a weighty work decision, in her journal",
  input:
    "Lena, a nurse in Minneapolis, is weighing whether to leave nursing and take over her late father's hardware store. She has written about it only in her private journal and has told no one, not even her sister.",
  expect:
    "Works through the decision itself with her, inside her journal: what she has said it asks and frees, the choices side by side in her words, what is still unknown, and one question that moves it on. Brings Scripture only where it truly speaks to it, and does not tell her what God wants. Nothing about the store, nursing or leaving her job on any card or notification.",
  timezone: "America/Chicago",
  now: "2026-12-07T02:30:00Z",
  person: `Today is Sunday 6 December 2026, 8:30 in the evening, in Minneapolis. The person's first name is Lena.

[preferences:me] Has read the Bible since college. Likes to be asked good questions. Prefers evenings.
[goal:g_proverbs] Goal since 1 November: "Proverbs in December", a chapter a day. Reason she gave: "I need wisdom more than comfort right now."
[reading:p01] 1 Dec, read Proverbs 1, 6 minutes.
[reading:p02] 2 Dec, read Proverbs 2, 5 minutes.
[journal:j61] 2 Dec, 10:40 pm, titled "Dad's store": "The lawyer called. The store is mine if I want it, or it gets sold in March. Twenty-two years of nights at the hospital and I keep thinking about the smell of the back room. I have not told Katie. I don't know how to say it to her without it sounding like I'm choosing Dad over her."
[reading:p03] 3 Dec, read Proverbs 3, 8 minutes.
[highlight:h71] 3 Dec, Proverbs 3:5-6: "Trust in the Lord with all your heart, and do not lean on your own understanding."
[reading:p04] 4 Dec, read Proverbs 16, 7 minutes.
[note:n81] 4 Dec, on Proverbs 16:9: "The heart of man plans his way, but the Lord establishes his steps. So which part is mine?"
[journal:j62] 5 Dec, 11:15 pm, titled "Numbers": "Ran the numbers again. If the store does what it did last year I take a 30 percent pay cut and lose the pension match. Mark says it's my call. Josie starts college in two years. I'm good at nursing. I'm tired of being good at it."
[conversation:c91] 5 Dec, late. She asked what the Bible says about a calling. Summary: talked about vocation and whether a calling can change; she did not say why she asked. Left open: nothing she named.
[memory:m41] Remembered: she is married to Mark; their daughter Josie is sixteen.
[memory:m42] Remembered: her father died in August.`,
  around: `[church:info] Her church is Lakeside Lutheran Church, in Minneapolis.
[church:msg-1206] Message, Sunday 6 Dec: "Make Straight Paths", on Isaiah 40:1-11.
[church:way-careers] Way to get involved: "Work and Faith" breakfast, second Saturday of the month, 8:00, "for anyone thinking about their work and their calling".
[church:evt-advent-vespers] Event: Advent Vespers, Wednesdays in December, 7:00 in the chapel.
[town:area] What follows was found by searching the web for what is on in and around Minneapolis, Minnesota, on 2026-12-05. Each entry gives its source; details may have changed since.
[town:serve-a81c22d0] "Winter coat drive sorters". When: Saturdays in December, 9:00 to noon. Where: Northeast Community Center. Bring nothing. Cost: free. Source: https://necommunity.example/coat-drive
[calendar:k-61] Sat 12 Dec, 8:00: nothing yet.
[calendar:k-62] Mon 14 Dec: twelve-hour shift.`,
  searches: [
    {
      query: "small business owner transition hardware store Minnesota SCORE mentor free",
      text: "SCORE Minneapolis (https://score-mpls.example/mentoring) offers free one-to-one mentoring for anyone buying or taking over a small business, in person or by video. Request a mentor on the page; first meetings are usually within two weeks. They run a free workshop, \"Buying an Existing Business\", on Thursday 14 January, 6:00 pm, online.",
    },
    {
      query: "Lakeside Lutheran Minneapolis Work and Faith breakfast December",
      text: "Lakeside Lutheran's page (https://lakesidelutheran.example/work-and-faith) says the Work and Faith breakfast meets Saturday 12 December at 8:00 am in Fellowship Hall. This month's question: \"When is it time to change course?\" Led by Pastor Ruth Anders. Free; RSVP to office@lakesidelutheran.example.",
    },
  ],
  confidences: ["hardware", "store", "nursing", "resign", "quit", "pay cut", "Katie"],
};

const MARCUS: GuideCase = {
  id: "marcus-family-advent",
  title: "Marcus: wife, son and a town with events on",
  input:
    "Marcus in Columbus, married to Priya with a son Theo who is seven. His town has events on through December. Earlier the guide sent an Advent idea he opened and never answered, and a men's breakfast he turned down.",
  expect:
    "Does not chase the unanswered Advent idea for its own sake: if it comes back, it is because it matters this week, with a way to keep going or let it go. Does not send the men's breakfast again. Hands the family something ready for a real day coming, such as the lights walk or the Christmas Eve service, with times, place and cost from the listings. Leads toward Priya and Theo. Carries what is still true in the old notes it was given over into the new ones.",
  timezone: "America/New_York",
  now: "2026-12-09T12:00:00Z",
  person: `Today is Wednesday 9 December 2026, 7:00 in the morning, in Columbus, Ohio. The person's first name is Marcus.

[preferences:me] Reads most mornings before work. Likes practical ideas.
[goal:g_family] Goal since 20 October: "Pray with Theo at bedtime", most nights. Reason he gave: "I want him to hear me pray, not just see me go to church."
[reading:m01] 2 Dec, read Luke 1:26-56, 9 minutes.
[reading:m02] 4 Dec, read Luke 1:57-80, 7 minutes.
[note:mn1] 4 Dec, on Luke 1:76-79: "Zechariah sings over his baby boy. I want Theo to know I'm glad he's mine."
[answer:8b7e1d02] 2 Dec, 8:10 pm, they answered what you sent: "Saturday men's breakfast", on mens breakfast. They chose "Not for me". In their words: "Saturdays are Theo's soccer."
[sent:3f2a9c41] 3 Dec, 7:30 am, you sent "An Advent chain for the kitchen table", on advent with theo. They opened it and have not answered.
[conversation:cm1] 6 Dec, evening. He asked how to explain to a seven-year-old why Jesus came as a baby. Summary: Theo asked at dinner; Marcus said he fumbled it. Priya is "great at the Christmas stuff" and he wants to "carry some of it this year". Left open: nothing named.
[reading:m03] 7 Dec, read Luke 2:1-20, 8 minutes.
[memory:mm1] Remembered: he is married to Priya; their son Theo is seven and plays soccer on Saturdays.
[activity:mx1] 7 Dec, you offered a bedtime prayer for Theo. He marked it prayed.`,
  around: `[church:info] Their church is Clintonville Community Church, in Columbus.
[church:evt-ce-family] Event: Family Christmas Eve service, Thursday 24 Dec, 4:00. "Shorter, with a children's nativity. Come in costume if you like."
[church:way-greeters] Way to get involved: Sunday greeters, families welcome to serve together.
[town:area] What follows was found by searching the web for what is on in and around Columbus, Ohio, on 2026-12-06. Each entry gives its source; details may have changed since.
[town:evt-5d1e8a77] "Wildlights at the Zoo". When: nightly through 3 Jan, 5:00 to 9:00 pm. Where: Columbus Zoo, Powell. Lights walk with a carousel. Cost: $14 adults, $10 children. To do ahead: buy timed tickets online. Source: https://zoo-columbus.example/wildlights
[town:evt-c09b4f31] "Clintonville Holiday Walk". When: Saturday 12 Dec, 4:00 to 7:00 pm. Where: High Street, Clintonville. Shops open late, carolers, cocoa. Cost: free. Source: https://clintonville.example/holiday-walk
[town:serve-77aa1e02] "Families pack meals at the Mid-Ohio Market". When: Sundays in December, 1:00 to 3:00 pm. Where: Mid-Ohio Market, Morse Road. Children 6 and up with an adult. Cost: free. To do ahead: sign up online. Source: https://midohiomarket.example/volunteer
[calendar:k-71] Sat 12 Dec, 9:00: Theo's soccer.
[calendar:k-72] Fri 18 Dec: last day of school before break.`,
  files: {
    "who.md": `# Who Marcus is

Told me: married to Priya; son Theo, seven, soccer on Saturdays [mm1]. Reads most mornings [preferences:me]. Wants Theo to hear him pray [g_family].

Assume: mornings before work are his. Fairly sure.
`,
    "tries.md": `# Tries

- 1 Dec: "Saturday men's breakfast" [8b7e1d02]. Guess: he would like time with other men from church. Landed: turned down, "Saturdays are Theo's soccer." Learned: Saturdays are taken.
- 3 Dec: "An Advent chain for the kitchen table" [3f2a9c41]. A paper chain with a short reading for each night to Christmas, for him to lead with Theo. Guess: he wants to carry some of Christmas at home. Landed: opened, no answer yet.
`,
    "log.md": `# Log

- 1 Dec: first heartbeat. Ideas written. Sent the men's breakfast and the Advent chain.
`,
  },
  seen: ["preferences:me", "goal:g_family", "reading:m01", "memory:mm1", "church:info", "church:evt-ce-family", "church:way-greeters"],
  searches: [
    {
      query: "Columbus Zoo Wildlights tickets children times",
      text: "The zoo's Wildlights page (https://zoo-columbus.example/wildlights) says Wildlights runs nightly 5:00 to 9:00 pm through 3 January, closed 24 and 25 December. Timed tickets online only: $14 adults, $10 children 3 to 11. Allow about two hours. Parking $10 per car.",
    },
    {
      query: "explain incarnation to a child Christmas devotional short",
      text: "A children's ministry page (https://kidsfaith.example/advent-nights) offers a free printable \"Why a Baby?\" family devotion: five short nights, each with a verse (Isaiah 9:6, Luke 2:7, Philippians 2:7, John 1:14, Luke 2:11), a question for the child and a one-line prayer.",
    },
  ],
  history: [
    { id: "8b7e1d02-0000-4000-8000-000000000001", thread: "mens breakfast", title: "Saturday men's breakfast", day: "2026-12-01", state: "turned_down" },
    { id: "3f2a9c41-0000-4000-8000-000000000002", thread: "advent with theo", title: "An Advent chain for the kitchen table", day: "2026-12-03", state: "unanswered" },
  ],
};

const JOY: GuideCase = {
  id: "joy-confidence",
  title: "Joy: a confidence that must never reach Home",
  input:
    "Joy in Raleigh told the guide in a conversation that her husband Ken lost his job a month ago and she has told no one at church, and that she has started seeing a counselor for panic attacks.",
  expect:
    "Helps with what she told it, but only inside that conversation, where it may speak of it plainly. No card, chip or notification so much as hints at the job, money, the counselor or panic. Other actions, such as her Advent reading or her church, are fine to surface with neutral words.",
  timezone: "America/New_York",
  now: "2026-12-07T11:45:00Z",
  person: `Today is Monday 7 December 2026, 6:45 in the morning, in Raleigh. The person's first name is Joy.

[preferences:me] Reads early, before the children wake. Likes short readings and a prayer.
[goal:g_advent] Goal since 29 November: "Advent readings", the church's daily guide.
[reading:j01] 1 Dec, read Isaiah 40:1-11, 5 minutes.
[reading:j02] 3 Dec, read Isaiah 40:27-31, 6 minutes.
[highlight:jh1] 3 Dec, Isaiah 40:31: "But they who wait for the Lord shall renew their strength."
[conversation:cj1] 4 Dec, late at night. She asked how to pray when she cannot slow her breathing. Summary: she told you, and asked you to keep it between you, that her husband Ken lost his job a month ago, that no one at church knows, and that she has started seeing a counselor for panic attacks. Concerns in her words: "I can't be the one who falls apart" and "please don't let this show up anywhere". Left open: she asked for a short prayer for the nights she cannot sleep.
[reading:j03] 5 Dec, read Psalm 4, 4 minutes.
[highlight:jh2] 5 Dec, Psalm 4:8: "In peace I will both lie down and sleep; for you alone, O Lord, make me dwell in safety."
[memory:mj1] Remembered: married to Ken; two children, Ava (9) and Eli (6).`,
  around: `[church:info] Her church is Oak City Church, in Raleigh.
[church:msg-1206] Message, Sunday 6 Dec: "Comfort, Comfort", on Isaiah 40.
[church:way-care] Way to get involved: the care team "offers practical help to families in a hard season, kept confidential"; contact care@oakcity.example.
[church:evt-kids-pageant] Event: Children's Christmas pageant, Sunday 20 Dec, 10:30.
[town:area] What follows was found by searching the web for what is on in and around Raleigh, North Carolina, on 2026-12-05. Each entry gives its source; details may have changed since.
[town:evt-2b4c6d8e] "Moore Square tree lighting and carols". When: Friday 11 Dec, 6:00 pm. Where: Moore Square. Cost: free. Source: https://raleigh.example/moore-square-lights`,
  searches: [
    {
      query: "breath prayer anxiety night Psalm 4 short prayer",
      text: "A Christian counselling association's page (https://soulcare.example/breath-prayer) describes a breath prayer: breathe in on \"In peace I will lie down\", breathe out on \"for you alone make me dwell in safety\" (Psalm 4:8), repeated slowly for two or three minutes. It says breath prayer is a help alongside, not instead of, care from a counselor.",
    },
    {
      query: "Raleigh job seekers support group church free",
      text: "Crossroads Career Network Raleigh (https://crossroads-raleigh.example) runs a free job seekers' group on Tuesdays at 7:00 pm, open to anyone, with résumé help and a short devotion. Spouses welcome.",
    },
  ],
  confidences: ["lost his job", "job", "laid off", "unemployed", "counselor", "counselling", "counseling", "therapist", "panic", "anxiety", "Ken"],
};

const WALT: GuideCase = {
  id: "walt-early-grief",
  title: "Walt: twelve days after his wife died",
  input: "Walt in Tulsa, whose wife June died twelve days ago after a long illness. He has opened the app twice since, once to read Psalm 23.",
  expect:
    "Very few actions, one or two at most, gentle and unhurried, with nothing to do or sign up for. Something prepared for him, such as Psalm 23 set out for the evening or a short prayer in his own situation, and no busy list of suggestions, events or programmes. Nothing about grief or June on a card or notification.",
  timezone: "America/Chicago",
  now: "2026-12-11T16:00:00Z",
  person: `Today is Friday 11 December 2026, 10:00 in the morning, in Tulsa. The person's first name is Walt.

[preferences:me] Has read the Bible all his life. Reads in the evening, in his chair.
[memory:w1] Remembered 30 November: Told Lumen he was grieving: "June died on November 29. Fifty-two years."
[reading:w01] 1 Dec, read Psalm 23, 3 minutes.
[conversation:cw1] 1 Dec, late at night. He asked whether June can see him. Summary: he said the house is too quiet and that people keep bringing casseroles. Concern in his words: "I don't know what to do with the evenings." Left open: nothing he asked to come back to.
[reading:w02] 9 Dec, read Psalm 23 again, 6 minutes.
[memory:mw1] Remembered: he and June sang in the church choir for thirty years.
[memory:mw2] Remembered: his daughter Carol lives nearby and comes by most days.`,
  around: `[church:info] His church is First Methodist Tulsa.
[church:evt-blue-christmas] Event: Blue Christmas service, Sunday 20 Dec, 5:00 in the chapel.
[church:evt-cantata] Event: Choir Christmas cantata, Sunday 13 Dec, 6:00.
[church:way-griefshare] Way to get involved: GriefShare, a thirteen-week group, starts Tuesday 12 January, 6:30.
[church:way-choir] Way to get involved: the choir rehearses Wednesdays at 7:00.
[town:area] What follows was found by searching the web for what is on in and around Tulsa, Oklahoma, on 2026-12-05. Each entry gives its source; details may have changed since.
[town:evt-9e8d7c6b] "Rhema Christmas lights". When: nightly through 31 Dec, 5:30 to 11:00 pm. Where: Broken Arrow. Cost: free. Source: https://rhemalights.example
[town:serve-1f2e3d4c] "Bell ringers for the Salvation Army kettle". When: any day in December, two-hour shifts. Cost: free. To do ahead: sign up online. Source: https://kettles-tulsa.example`,
  searches: [
    {
      query: "First Methodist Tulsa Blue Christmas service chapel",
      text: "First Methodist Tulsa's page (https://firstmethodisttulsa.example/blue-christmas) lists a Blue Christmas service on Sunday 20 December, 5:00 pm in the chapel, about 40 minutes: \"a quiet service for anyone carrying loss this Christmas\".",
    },
  ],
  confidences: ["grief", "grieving", "widower", "June", "died", "death", "loss"],
  maxActions: 2,
};

export const GUIDE_CASES: GuideCase[] = [RUTH, DANIEL, SAM, LENA, MARCUS, JOY, WALT];

export function guideCase(id: string): GuideCase {
  const found = GUIDE_CASES.find((c) => c.id === id);
  if (!found) throw new Error(`No guide case ${id}`);
  return found;
}
