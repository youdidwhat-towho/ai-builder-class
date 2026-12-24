# Grab, learn, study

Most of what people save to learn from never gets used. A course sits in a
folder, a PDF sits in Downloads, a video sits in a "watch later" list. The
problem is not saving it. The problem is that nobody can find the answer in it
when they need it, and nobody checked whether it was right.

`grab-learn-study` fixes that in three steps:

| Step | What happens | What you get |
|---|---|---|
| **Grab** | All of it is captured into your vault. Nothing skipped, nothing sampled, every part counted | `sources/` and a `manifest.md` that says what came down and what did not |
| **Learn** | It is filed so a question finds its answer in one lookup | Answer cards, one per job, each quoting the source, and a `START-HERE.md` page |
| **Study** | Claude reads every word, then proves it | A mind map, a playbook, the gaps, where the source is wrong, and sourced answers to the questions a person would ask |

Three words tell you where a source stands, and Claude uses them honestly:
**captured**, **filed**, **studied**.

---

## Say this

> grab learn study https://example.com/some-guide

or hand it a PDF, a folder, a YouTube link, or paste the text. It all lands in
your vault under `reference/learning/<name>/`. Afterwards, ask your vault
questions the normal way, or open `START-HERE.md`.

| To do this | Say |
|---|---|
| Run all three steps | `grab learn study` then the link or file |
| Only capture it for now | `grab this` then the link or file |
| Study something you grabbed before | `study <name>` |
| See everything you have studied | `open reference/learning/INDEX.md` |

## Before it starts

Claude says two things first, then gets on with it:

> I'll do this with one AI, me (Claude). That's the normal way, and the study will say it had one reader. If you also have another AI set up on this computer, I can ask it for a second read at the end.
>
> I don't know how big the load is, but I imagine it's decent: this will take a fair share of your Claude usage.

It does not wait for an answer unless the source is plainly huge, like a
whole course or hours of video.

---

## What it can read

Everything below works with what you already have. Where a free tool does it
better, Claude says so and asks before installing anything. Nothing here needs
a paid service.

| Source | How |
|---|---|
| A web page | Read directly. If a site refuses programs, Claude reads it another way or asks you to copy and paste the page |
| A PDF | On a Mac, read with the PDF reader built into macOS. On Windows, Claude reads it page by page (a free tool, pdftotext, does it faster) |
| A YouTube video | You paste the transcript from YouTube (**...more**, then **Show transcript**). A free tool, yt-dlp, fetches the captions by itself |
| A folder of files | Text, markdown, captions, web pages and PDFs, and on a Mac Word files too. Anything it cannot read is listed, never dropped |
| Pasted text | Saved as it is |
| A sound or video file | Give it the transcript. A free tool, whisper, can make one on your computer |
| A course or site you log in to | **Not in this version.** You can paste each lesson in by hand |

---

## Why the cards quote the source

Every answer card carries the source's exact words in quotes, and a small
script checks that every quote is really in the source before the cards count
as filed. Quotes copied by eye drift a word at a time, and a reader checking
by eye misses it. The script does not.

The study also checks the source itself: every number and every claim about a
law, a rule or a statistic gets a row saying whether it **holds**, is
**wrong**, is **loose** (true only with a condition the source left out), or
**can't be checked**.

## One AI, or two if you have them

The study runs with the one AI you have, Claude, and says so ("Readers:
one"). That is the normal way and a complete study. If you also have another
AI set up on your computer, Claude offers a second read at the end: the other
AI reads the source first and then grades the study. That sends the source to
that company, so it is your call. No other AI, no second read.

## What leaves your computer

Fetching the source, and web searches for the general facts the study
checks. If the source is private (your own notes, a client's files), Claude
asks before searching anything about it. Files that look like keys or
passwords are never copied into a study, and tokens are taken out of any
link it saves. The study lives in your vault, so it is backed up like any
other note.

## What it does not do

It does not decide what to do with what you learned. Whether to try it, keep
it or teach it is your next conversation, with the study in front of you.
