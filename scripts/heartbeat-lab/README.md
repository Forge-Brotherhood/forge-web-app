# The heartbeat lab

A prototype of the reflection step of the rebuilt heartbeat. It lets you see what the model is given
about a person, and read what it makes of it, before any of the real system is built.

## What it prototypes

The rebuilt heartbeat has three steps:

1. **Gather.** Every source renders itself as dated lines of text, each with an id.
   - **Inputs A**, about the person: readings, conversations, notes, underlines, journal, season,
     goals, what Lumen remembers. In the real system these are read from the vault.
   - **Inputs B**, around the person: their church, their community, their calendar.
2. **Reflect.** One model call that writes free prose: a reflection and a portrait. No schema.
3. **Direct.** Turns the reflection into things the app can show. Not designed yet.

The lab runs step 2 on samples that stand in for step 1. The samples are invented and already written
as the text step 1 would produce.

## Run it

```
npx tsx scripts/heartbeat-lab.ts sam-new-job --dry        # print what the model is sent; no call
npx tsx scripts/heartbeat-lab.ts sam-new-job              # reflect, and write a report
npx tsx scripts/heartbeat-lab.ts sam-new-job --remember   # also keep the portrait for the next run
```

It needs `OPENAI_API_KEY`. `CHAT_MODEL` picks the model (the default is the chat model) and
`HEARTBEAT_LAB_EFFORT` the reasoning effort (default `medium`).

Each run writes a report to `scripts/heartbeat-lab/runs/<sample>/`: the reflection, the portrait and
exactly what the model was sent. Run the same sample several times to see how far the output ranges.
Without `--remember` a run changes nothing, so every run starts from the same place. With it, the
portrait is saved as the sample's `portrait.md` and the next run reads it, which is how the real
system would come to know a person over time. Delete `portrait.md` to start over.

## The samples

| Sample | Who | What it tests |
| --- | --- | --- |
| `sam-new-job` | New job, no margin, reading John | Connections between A and B when there are many |
| `ruth-first-advent-alone` | Widowed in September, praying the Psalms | Gentleness, and what not to offer |
| `daniel-day-three` | Three days in, new to the Bible, no church | Restraint when little is known |

## Add your own

Make a folder in `samples` with two files:

- `inputs-a.md`: start with a line saying what day and time it is, where, and the person's first
  name. Then one line per entry: an id in square brackets, the date, and what happened.
- `inputs-b.md`: the same, for what is around them. Leave the file out if there is nothing.

There is no format beyond that. The model reads the files as they are, so write whatever a new kind
of source would say and see what the model does with it.

**This repository is public.** A sample folder whose name starts with `my-` is ignored by git. Use
one for anything real.
