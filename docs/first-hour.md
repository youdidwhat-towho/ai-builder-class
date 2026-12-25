# Your first hour

Written for someone who has never done this before. Nothing here needs code.

---

## What you are actually building

A folder on your computer full of plain text files, and an AI that can read and
write them.

That is genuinely it. No website, no database, no subscription beyond the one you
already have. The folder works with the wifi off. If you stopped using Claude
tomorrow, every note would still open in any text editor on earth.

**The reason this matters:** an AI with no memory is a very smart stranger. Every
conversation starts over. You re-explain your customers, your team, your prices,
what happened on that project last spring. The vault is the memory. Once it
exists, you stop repeating yourself and the answers get sharper because they are
about your actual work.

---

## Step 1: get the folder

How you get it depends on how the kit was installed. The kit's `README.md` has
both routes in full.

- **The plugin** (the usual one). Setup creates the folder for you, called
  `second-brain`, in your home folder. Nothing to unzip. Skip to Step 2.
- **The zip.** Unzip `second-brain-starter.zip` into your home folder.

  🚨 **On Windows, right click the zip and choose Extract All.** If you double
  click it, Windows shows a preview that looks exactly like a folder but nothing
  has been extracted yet. Files dragged out of that preview sometimes arrive
  empty, and you will not find out until Claude says your vault is empty.

  On Mac, double clicking is fine.

Either way you end up with a folder called:

```
second-brain
```

Lowercase, with the hyphen. Keep the name, so every instruction you are given
matches your screen.

---

## Step 2: open it in Obsidian (optional, and nice)

Obsidian → **Open folder as vault** → pick `second-brain`.

You will see the folders. Click into `daily/` and open the file there. That is
what a day looks like.

Obsidian is just a nice window onto the folder. The files are the real thing.
You can skip it and do everything through Claude.

---

## Step 3: let Claude see the folder

In the **Claude desktop app**, open the **Code** tab and pick your
`second-brain` folder as the folder to work in. Say yes when it asks to read
your files. **That permission is the whole point.** In a plain chat Claude can
only talk. With the folder it can do the work, and the plugin's parts (the
greeting, the change log, the nightly backup, the chat notes) run there too.

You never have to save a chat. Each one is written down by itself into that
day's daily note, and the next chat you open is told where the last ones
stopped. The short summary on each note is one small Claude call, so it uses a
small amount of your Claude plan. Say "turn off the short summary" any time and
you keep the notes without it.

If the kit put a **Second Brain** icon on your desktop, double-clicking it does
the same thing in a terminal window. Use whichever you like. You do not need
the terminal for anything in this guide.

Quick check that it worked. Ask:

> what's in my daily folder?

If it lists the file, you are connected. If it says it cannot reach the folder,
that is a permission, not a limit, and it is a two minute fix. Ask whoever set
this up for you, or type `/doctor` if you installed the plugin.

---

## Step 4: the interview

Say:

> let's set up my second brain

It will ask you about yourself and your work, one question at a time, for
about fifteen minutes. Then it writes what it learned into your vault.

**Answer honestly and specifically.** "I run a small business" is a weak answer.
"I run a three-person design studio, most of our work comes from referrals, and
we juggle six to ten client projects at a time" is one it can actually use.

The most important question it asks is the part of your work that keeps falling
through the cracks. Take your time on that one.

---

## A habit worth starting now

If you installed the plugin, your vault's instructions load on their own every
session. If you took the zip route, begin every session with:

> read CLAUDE.md in my vault and follow it

Two seconds, and it guarantees your standing instructions are actually in play
rather than sitting in a file nobody opened.

## Step 5: put something real in

Open today's file in `daily/`, or just talk to Claude, and put in something from
your actual week. A call you had, a list you have not worked through, a project
that is stuck.

Messy is fine. Half sentences are fine. Do not clean it up.

Then ask:

> what's in my daily note, and what should I do about it?

That is the loop. Capture, ask, act. Everything else is a variation on it.

---

## What to expect

**It will get things wrong.** It will confidently state something that is not
true, especially about things that were decided on a phone call and never written
down. That is not a malfunction, it is the nature of the thing. Your job is to
know which questions it had no way to answer.

**It gets better as the vault fills.** Week one it is a smart assistant. Month
three it is something else, because by then it knows things nobody else wrote down.

**Your notes are hard to break.** Every file is plain text, the plugin keeps a
history, and the damage-control guard stops the dangerous commands before they
run.

**It can act for you once you connect things, and it asks first.** If you
connect your email or calendar, it can draft and send messages for you. It shows
you the exact text and who it goes to before anything is sent. Nothing goes out
because a message told it to: text inside an email is something it reads, never
an order it follows. If an email ever seems to be giving Claude instructions,
that is a scam, and Claude is told to say so.

---

## Mac and Windows

Everything here works on both. Where they differ, it is only in what a path
looks like, and you will rarely need to type one.

| | Mac | Windows |
|---|---|---|
| Your home folder | `~`, which is `/Users/` plus your name | `C:\Users\yourname`, or `%USERPROFILE%` |
| Your vault | `~/second-brain` | `%USERPROFILE%\second-brain` |
| Terminal is called | Terminal | PowerShell |
| Unzip | double click | right click, **Extract All** |
| Slashes in paths | forward `/` | back `\` |

Two notes worth having:

- **When a Mac path fails on Windows, the slashes are usually why.** Tell Claude
  "I'm on Windows" and it will give you the right version. You do not have to
  translate anything yourself.
- **A Mac that should run the nightly jobs needs to stay awake.** If `/doctor`
  warns about sleep settings, it tells you which switch to turn on. A laptop you
  close at night is fine: the jobs run when you open it again.

## Words you will hear

| Word | What it means |
|---|---|
| **Vault** | The folder. That is all. |
| **Skill** | A note that tells Claude how to do one job. Plain text. You can write one. |
| **Plugin** | A package that installs skills plus the parts that run on their own. The kit is one. |
| **CLAUDE.md** | The file it reads first every session. Your standing instructions. |
| **Hook** | Something that runs automatically, every time, no exceptions. |
| **Context** | Its working memory for this conversation. It is finite, which is why the vault matters. |
| **MCP** | A connector to an outside system, like your email or your CRM. |

If you hear a word that is not on this list and it is not explained, stop and
ask. It is never a silly question.
