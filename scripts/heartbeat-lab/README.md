# The heartbeat lab

A prototype of the rebuilt heartbeat, to judge what the guide makes of a person before any of the
real system is built. It is a page for this computer only and is not part of the app.

## What it prototypes

The guide is an agent with a working directory of its own for each person. Its files are its only
memory. The work has three parts:

1. **Gather.** Every source renders itself as dated lines of text, each with an id.
   - **Inputs A**, about the person: readings, conversations, notes, underlines, journal, goals,
     what Lumen remembers, and their answers to what was put in front of them.
   - **Inputs B**, around the person: their church and their community.
2. **Heartbeat.** The agent is given the time, the entries it has not seen, the ones it has, and its
   files as it left them. It thinks, searches the web, and keeps its files. The heart of them is
   `ideas.md`: twenty or more ways it could move this person closer to God, in every part of their
   life, not limited to what the app can do today.
3. **Actions.** A second step judges which ideas are worth sending and writes each as an action the
   app can carry out today. Most are a conversation the guide starts: a Home card, a notification,
   and an opening message that is planned and can be long, with headings, lists, a table or the
   app's cards. Ideas are not limited to what the app does; actions are.

The agent is told to lean in: to try something that may not land rather than stay silent, and to
learn from the answer.

## Run it

```
npx tsx --env-file=.env scripts/heartbeat-lab/web.ts
```

Then open http://127.0.0.1:4477. It needs `OPENAI_API_KEY`. `CHAT_MODEL` picks the model (the default
is the chat model) and `HEARTBEAT_LAB_EFFORT` the reasoning effort (default `medium`); both can be
changed on the page.

The page has four tabs, in the order the work goes:

- **1 · Inputs** is what the guide is given: Inputs A and Inputs B. **Edit** changes either as
  text. **Gather community**, on "Around them", searches the web for what is going on in the
  person's area over the next four weeks and writes the finds into Inputs B as `[community:…]`
  entries, each with its source page. It replaces the community entries already there. The area
  offered is the place in the first line of Inputs A, or failing that the person's church and its
  town. The search is sent the area and the sample's date and nothing about the person. The finds
  are leads from a search, not checked facts.
- **2 · Folder** is the guide's working directory for this person: `ideas.md`, `direction.md`
  (where the person is going with God and where the guide is leading them), `who.md`, `tries.md`,
  `around.md`, `log.md`, and whatever else the agent makes. Pick a file to read it. **Edit**
  changes it, and the agent takes the change as fact. **Start over** empties the folder.
- **3 · Outputs** lists what each heartbeat and each round of actions did, newest first. Actions
  are laid out by the day they reach the person, with how many land on each day. Each is drawn
  roughly as the person would see it: the notification, the Home card and the opening message,
  with the matter it belongs to, the idea it came from and why. A try and a follow-on are marked.
  Two actions about the same matter are not allowed on one day unless the second follows on from
  the first, and a day takes four notifications at most; an action refused for either reason is
  listed as held back.
- **Instructions** holds the instructions for each step, which can be edited, and the soul.

**Run heartbeat** runs one heartbeat and then shows `ideas.md`. The agent can write files in its
folder and search the web, three times at most. A search runs as a separate request that is sent
only the words of the query, and the instructions forbid putting the person's name or anything they
said into one. Each query is listed with the heartbeat under Outputs. **Generate actions** turns
ideas into actions and then shows them.

- **Give points.** Every idea in `ideas.md` and every action has five buttons, 1 for "not what I
  want" to 5 for "exactly it", and a line for why. Points are kept in `runs/<sample>/points.json`
  with what the idea or action said at the time. The actions step is given them, so that it judges
  as you would. The heartbeat that writes the ideas is not.
- **Comment on a file.** In the Folder, select any words in a file and press **Comment**, or use
  **Comment on the whole file**. Comments are listed beside the file and kept in
  `runs/<sample>/comments.json` with the words picked out and the paragraph they sat in. A comment
  whose words a later heartbeat rewrote says so. The actions step is given these too.
- **Answer as the person would.** Every choice on an action can be clicked. The answer, with any
  words you add, becomes an `[answer:…]` entry in Inputs A, which is new at the next heartbeat.
- Click an id in the agent's writing to go to its entry under Inputs.

The instructions are `heartbeat.md`, `actions.md` and `gather-community.md` in this folder. What
each run did is kept in `runs/<sample>/`, and a person's working directory in
`samples/<sample>/workspace/`. Git ignores both.

The lab's clock does not move: "now" is the first line of Inputs A. Import again, or edit that
line, to let time pass.

## The samples

| Sample | Who | What it tests |
| --- | --- | --- |
| `sam-new-job` | New job, no margin, reading John | Connections between A and B when there are many |
| `ruth-first-advent-alone` | Widowed in September, praying the Psalms | Gentleness, and what not to offer |
| `daniel-day-three` | Three days in, new to the Bible, no church | Restraint when little is known |

## Add your own

Make a folder in `samples` with two files, or use **New sample** on the page:

- `inputs-a.md`: start with a line saying what day and time it is, where, and the person's first
  name. Then one line per entry: an id in square brackets, the date, and what happened.
- `inputs-b.md`: the same, for what is around them. Leave the file out if there is nothing.

There is no format beyond that. The agent reads the files as they are, so write whatever a new kind
of source would say and see what it does with it.

**This repository is public.** A sample folder whose name starts with `my-` is ignored by git. Use
one for anything real.

## Import a real account

To try the lab on a real person, with their say-so:

```
npx tsx --env-file=.env scripts/heartbeat-lab/import.ts <email> [sample]
```

It reads the account's vault records from the database in `DATABASE_URL` (read only), asks for the
account's recovery key without showing it, decrypts the records on this computer, and writes them as
a sample: Inputs A from the vault, Inputs B from the person's church. The sample's name must start
with `my-` (the default is `my-` and the start of the email). Running it again replaces the sample's
inputs and keeps what the lab added: the community finds, the answers given on the page, and the
working directory.

What it takes and leaves:

- Dated entries go back 14 days. Preferences, goals, seasons and what Lumen remembers are always taken.
- Readings, notes, highlights, conversations and journal entries carry their time of day, because
  when someone reads and writes says a good deal about how their days run.
- Conversations come as their summaries, not their transcripts. Highlights come as references,
  without the verse text.
- A chapter open for under a minute in a day is not counted as read.
- Goals marked device-only are left out, with their threads and activities. A church the person
  asked to keep private is not named.
- The calendar has no source yet.

The sample is the person's private data, readable. Keep it on this computer, and remember that a
heartbeat sends it to the model.
