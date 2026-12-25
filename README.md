# AI Builder Class: starter kit

A working second brain for Claude, in one place: the vault, the skills that
drive it, the parts that run on their own, and the coaching system that
teaches you while you use it. It assumes no industry and no software.

Nothing here is a demo. It all runs.

---

## What's in the box

| Folder | What it is |
|---|---|
| `plugins/second-brain/` | The plugin: skills, the parts that run on their own, and the vault it creates for you. Route A below. |
| `vault-starter/` | The same vault, for the zip route. A working Obsidian vault, not an empty template. General on purpose: no industry, no vendors. |
| `claude-config/skills/` | The same skills as the plugin, for the zip route. Onboarding, capture, intake, checkpoint, tldr, end of day, maintain, week review, coaching, updates, grab-learn-study for turning a source into answer cards and a study, and for big decisions the Council and the Algorithm. |
| `claude-config/commands/` | Slash commands. Start with `/pickup`. |
| `claude-config/settings.example.json` | A working hook, with notes on what hooks are for. |
| `docs/` | Read `first-hour.md` first. `council-and-algorithm.md` covers the two decision skills. `grab-learn-study.md` covers turning a course, video, PDF or page into knowledge you can ask. |
| `client-addons/` | Not shipped. The pattern for building somebody's industry layer at install, plus one worked example. |
| `UPDATE.md` | How to get updates later. No GitHub account needed. |
| `scripts/` | `build-zip.sh` builds the zip route's files; `check-parity.sh` proves both routes ship the same kit. |

The plugin (Route A below) also installs the parts nobody should have to do by hand: a status bar
that says how full the session is and reminds you to checkpoint at 20% and
40%, the fullscreen layout, the three nightly jobs, the job that writes
your chats down every 15 minutes, a desktop icon, the
voice guard, and damage control: a guard that stops a recursive delete, a
force push, a read of a secrets file or a rewrite of your shell startup
files before it happens, and asks you first on the borderline ones. Your
own patterns go in `~/.claude/second-brain-guard.json`. `connect-backup` walks the online copy through in five minutes.

---

## Install it: two routes

| | Route A: the plugin ⭐ | Route B: the zip |
|---|---|---|
| Where it runs | Claude desktop app (Code tab) or Claude Code in a terminal | Anywhere skills run, including the desktop app's chat |
| What you get | Everything above: vault, skills, greeting, nightly jobs, backup, guard, status bar | The vault and the skills only. No greeting, no nightly jobs, no backup, no guard |
| Updates | One step, see below | Copy the skills again |

Take Route A unless you cannot run Claude Code at all.

### Route A: the plugin

You need a paid Claude plan, the Claude desktop app (or Claude Code), and
Node.js 18 or newer from nodejs.org (setup tells you if it is missing).

1. Open the Claude desktop app, go to the **Code** tab, and start a session in
   your home folder. (Claude Code in a terminal works the same.)
2. Type these into Claude, one at a time. They are Claude commands, typed into
   Claude's own prompt box, not into a terminal:
   ```
   /plugin marketplace add youdidwhat-towho/ai-builder-class
   /plugin install second-brain@ai-builder-class
   ```
   In the desktop app you can also click **+** next to the prompt box, then
   **Add plugins**, and pick `second-brain` once the marketplace is added.
3. Type `/reload-plugins` (or quit and reopen the app), then:
   ```
   /second-brain:setup
   ```
   It creates your vault at `~/second-brain`, schedules the three nightly
   jobs and the chat notes job, turns on the status bar, and installs search. Read what it prints.
   Any line marked FAIL or WARN says what to do.
4. Quit and reopen, then start a new Code tab session with your
   `second-brain` folder as the folder to work in (or double-click the
   **Second Brain** icon setup put on your desktop). It introduces itself and
   interviews you for about fifteen minutes. **Do this part for real.** It is
   the difference between a chatbot that sounds smart and a second brain that
   knows your work.
5. Type `/doctor`. Everything should say OK, apart from the nightly jobs,
   which say "has not run yet" on install day.
6. Say "connect my backup" to put the online copy in place (a free GitHub
   account, about five minutes).

### Route B: the zip

1. **Get the files.** On this page, click the green **Code** button, then
   **Download ZIP**. (If someone handed you `second-brain-starter.zip`, that
   is the same vault, built by `scripts/build-zip.sh`; use it and skip to
   step 2.)

   🚨 **Windows: right click the zip and choose Extract All.** Double clicking
   opens a preview window that looks like a folder but has not actually
   extracted anything, and files dragged out of a preview sometimes arrive
   empty.
2. **Put the vault where you will find it.** Copy the `vault-starter` folder
   into your home folder and rename it `second-brain`, lowercase with the
   hyphen. (`second-brain-starter.zip` already unzips to a folder with that
   name.) Open it in Obsidian with *Open folder as vault* if you use Obsidian.
3. **Install the skills.** The skills are the folders inside
   `claude-config/skills/`. Pick the one line that matches what you run:
   - **Claude desktop app, chat:** each skill is uploaded as its own zip. On a
     Mac, right click a skill folder and choose **Compress**; on Windows,
     right click, **Send to**, **Compressed (zipped) folder**. Then in Claude,
     open your skills list (**Customize**, **Skills**), click **+**, then
     **Upload a skill**, and pick the zip. One skill per zip.
   - **Claude Code, or the desktop app's Code tab:** copy every folder inside
     `claude-config/skills/` into your skills folder, `~/.claude/skills` on a
     Mac or `%USERPROFILE%\.claude\skills` on Windows. Ask Claude to do the
     copy for you if you would rather not.

   Restart the app. Ask Claude *"what skills do you have?"* and check they are
   listed.
4. **Give Claude the vault folder** and say:

   > let's set up my second brain

   It interviews you for about fifteen minutes and writes the answers into
   your vault. Then, at the start of every session, say *"read CLAUDE.md in my
   vault and follow it"*, since nothing loads it for you on this route.
5. **Then put one real thing in.** A call you had this week, a list you are
   sitting on, a project that is stuck. Messy is fine, messy is better. Then
   ask it what to do about it.

---

## The one habit

**Everything goes in `daily/` first.** Every note, every call recap, every stray
thought. Do not stop to decide where it belongs.

That decision is where capture dies. Filing happens later and Claude does it.

---

## The two that keep it true

Capture is what makes a second brain useful in week one. These are what keep
it useful in month six, when half of what it tells you stopped being true.

**Every couple of weeks, say `maintain`.** It shows you what has gone quiet
or finished, you say what moves to `archive/`. Archived is not deleted, it is
just out of the way of everyday questions.

**Once a week, say `week-review`.** It tells you what it thinks changed in
your business, specific enough to be wrong. You correct it, and it writes the
correction down on the spot. Then you rate the week, and a low score gets you
asked why instead of thanked.

Skipping these is how people end up with a vault full of March.

---

## The one that keeps it at all

**Every night at 10:20 the vault backs itself up.** Whatever changed that day
gets saved, and if an online copy is connected it gets pushed there. You do
nothing.

Three states, and the morning greeting always says which one you are in:

| It says | It means |
|---|---|
| online copy is current | your vault exists somewhere other than this laptop |
| saved on this machine only | history is kept, but a lost laptop is a lost vault. Ask to get the online copy connected. |
| FAILED last night | there is an online copy and last night did not reach it. `/doctor` says why. |

During the day every chat saves its own notes to that same history, right
after each turn, on your machine.

---

## You never have to save a chat

**Every chat is written down by itself.** When it closes, when it is cut off
or fills up, and also while its window is still open: a job looks every 15
minutes and writes down any chat that has been quiet for 20 minutes or has run
for 3 hours. You type nothing.

- **One place to look.** Each chat gets a short block in that day's daily
  note: what was decided, what was done, what is still open and whose move it
  is, with a link to the full record, which has who said what on every line.
- **The next chat knows.** When you open a chat, it is told where your last
  ones stopped.
- **Finished work says so.** Claude ends finished work with what was done,
  what is open, whose move it is, and that nothing is still running.
- **"Working on now" stays current.** Claude changes that list as work starts,
  finishes or gets stuck.

`tldr`, `wrap up` and `/pickup` still work when you want them. None of them is
needed.

**The short summary uses a small amount of your Claude plan.** Everything
else on this page is written from the chat's own record and uses none of it.
The summary is one small Claude call per note, with no tools, and it is never
given the words of a letter or a page somebody else wrote. It is not given a
message you send over several lines either, because the chat does not say
which part of it you typed and which you pasted. Measured on 12/24/2026 with Claude Code 2.1.358 and the Claude Haiku 5.5 model: two real notes took 1,556 and 1,485 tokens going in, and 166 and 1,330 coming out. A longer chat takes more, and the kit never sends more than about 18,000 characters of one chat.

To turn it off, say **turn off the short summary**. You keep every note, as
the plain record. To turn the whole thing off, say **turn off chat notes**:
a chat is then written down only when it closes, the way it was before.

The summary needs Claude's command line tool on your computer, signed in. If
you only use the desktop app, are not signed in there, or have no connection,
you get the plain record instead, the note says so, and `/doctor` says why.
Nothing else stops. All of this runs with the plugin, in chats you open in
your second brain folder. It writes only inside your own vault and sends
nothing anywhere.

Connecting the online copy needs a free GitHub account and about five
minutes, and it gets done at install. The repository is private. Nobody but
you can read it.

---

## What each skill does

| Skill | Say this |
|---|---|
| `second-brain-onboarding` | "let's set up my second brain" |
| `capture` | "capture this", or just start talking |
| `intake` | "intake this", or paste anything unstructured |
| `checkpoint` | "checkpoint", "save where we are", "I have to go" |
| `tldr` | "tldr", "save this session", "write this up". Optional: every chat is written down by itself. |
| `end-of-day` | "wrap up", "close out the day". Optional: it files the day and writes tomorrow's first move. |
| `maintain` | "maintain", "prune", "what's gone stale". Every couple of weeks. |
| `week-review` | "week review". Once a week. It tells you what it thinks it learned and you correct it. |
| `coaching-callouts` | Nothing. Always on. It teaches while you work. |
| `update-kit` | "update my class skills" |
| `connect-backup` | "connect my backup". Once, at install. Five minutes and a free GitHub account. |
| `council` | "council: should I ...". Several AI advisors argue a big decision from different sides. `--extended` for eight. |
| `the-algorithm` | "run the algorithm on this", "what can we cut". Cuts a plan down to what survives. |
| `grab-learn-study` | "grab learn study" with a link, a PDF, a video, a folder or a paste. Captures all of it into your vault, files it as answer cards with a start page, and studies it: mind map, playbook, gaps, where the source is wrong. See `docs/grab-learn-study.md`. |

Nothing in that list assumes an industry or a piece of software. Whatever you
actually do for a living gets added on top, at install, built around the tools
you already use. See `client-addons/`.

---

## Getting updates later

New skills get added and existing ones get fixed. Say this to Claude:

> **update my class skills**

It checks how you installed the kit and does the matching update. On the
plugin route that is Claude Code's own plugin update (the same as `/plugin`,
**Installed**, `second-brain`, **Update now**), which updates the skills and
everything that runs on its own together. On the zip route it copies the new
skills in. Your vault is never touched. Restart afterward.

`UPDATE.md` has the same thing step by step, including a click-only version
for the zip route.

🚨 **Nobody should ever paste a command they were handed in order to install or fix
Claude.** Fake "install Claude" ads and pages are common right now, and telling you
to paste a command is how most of them work. If a page or a message tells you to
paste something into PowerShell or Terminal, stop and ask whoever set this up
for you first. Real updates never need that.

---

## When something does not work

1. Did you restart after installing? Most of the time it is this.
2. On the plugin route, type `/doctor`. It checks every part and says what to
   do about anything that is not working.
3. Ask Claude: *"what skills do you have?"* If yours are not listed, they did not
   install. That is a different problem from a skill that is installed but not firing.
4. Still stuck, send the `/doctor` screen to whoever set this up for you.

---

## Keep it yours

This is a starting point, not a finished system. Everything here is a plain text
file you can open and edit. Change the wording, delete what you do not use, add
what you need.

The best version of this vault in six months will not look much like this one.
