# Heartbeat lab: handoff

Written by the session that built the lab (commit ebb8846), for whoever carries it on. This is the
short, public copy. A fuller note was sent to the next session directly; it covers how Inputs A
will be read on the server and a few product points left out here.

## The goal

Rebuild the heartbeat so it takes in what is known of a person (Inputs A) and connects it to things
around them that could help (Inputs B), in a way that lets the model surface unexpected, useful
connections. The model's output is free text, not a schema. Turning that text into things the app
can show is the last step, and is deliberately not designed yet.

## Decisions so far

- **Rebuild, not evolve.** Today's heartbeat is the opposite shape: a schedule decides whether the
  model runs, the model fills typed slots, and code drops what does not fit.
- **Three steps: Gather, Reflect, Direct.** See the README.
- **One unit, the entry.** Every source renders itself as dated text with a source label and an id.
  A new source is a new provider, with no schema change. Calendar and community are just providers.
- **Two provider verbs.** `recent(since)` for what is new, and `search(query)` for sources too large
  to hand over whole, exposed to the model as tools.
- **Ids are cited in the prose.** This is the one thing built in now for the Direct step: it lets a
  later step tie "the men's breakfast" back to the real event without guessing from wording.
- **Memory is prose.** Each run reads a portrait of the person and rewrites it, so cost stays flat
  as history grows.
- **Silence is a normal outcome.** The reflection may offer nothing.
- **Inputs A are read on the server, from the vault, over about the last 14 days.** Gathering on the
  phone was rejected because a phone's snapshot lags the vault.
- **The lab uses invented samples**, with the ability to add your own (`my-*` folders are ignored by
  git). It uses the existing OpenAI setup and the chat model.

## What the lab does not do yet

- No real model run had been made when this was written. It was tested end to end with a stand-in
  model only. The first real outputs are still to be read.
- No search tool. The samples are small, so the model is handed all of Inputs B.
- Nothing is read from the vault or the database.

## Next steps, in order

1. Run each sample several times against the real model and read the range of outputs.
2. Tune the task prompt in `scripts/heartbeat-lab.ts` from what those outputs show. The soul prompt
   is shared with chat and should be left alone.
3. Run a sample with `--remember` a few times, changing the inputs between runs, to see whether the
   portrait builds a useful memory.
4. Add samples of the user's own.
5. Then design the real system: what triggers a run, the providers for each vault collection, the
   search tools over Inputs B, and last the Direct step.

## Open questions

- What triggers a run. The intent is new signal on either side, debounced, through a queue; today's
  cron runs users inline and a longer reflection will not fit in it.
- Whether the person ever reads the reflection itself, or only what Direct makes of it. The lab's
  prompt currently tells the model its words are private thinking.
- How far back the model's history search may reach beyond the 14 days.
- Where the typed line sits in Direct: the existing cards, or free text plus references.
