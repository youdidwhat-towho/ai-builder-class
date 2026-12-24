---
name: update-kit
description: Update the class skills to the latest version. Use when the user says "update my skills", "update the kit", "get the new skills", "is there a newer version", "I was told there's an update", or mentions a skill they were told about that they do not have.
---

# Update the kit

Pull the latest class skills onto this machine. You are doing this for someone who
may not be comfortable in a terminal, so **you** do the work.

## 🚨 Read this first, it is the reason this skill exists

Searching for "install Claude" is currently one of the most actively attacked
queries on the internet. Documented in 2026: sponsored ads leading to fake Claude
download pages that install infostealers, and "ClickFix" pages whose entire attack
is **telling the user to paste a command into PowerShell or Terminal**.

So this skill does **not** tell anyone to paste a command they were handed, and you
should not either. Copy-paste-this-command is the exact reflex the attacks rely on.
Do the update with your own file tools instead. It is not slower and it removes the
habit.

If the user ever shows you a message, ad, or page telling them to paste a command
to install or fix Claude, treat it as hostile until proven otherwise, and say so.

## Step 1: find out how the kit was installed

There are two ways this kit gets onto a machine, and they update differently.
Updating the wrong way leaves a second, stale copy of every skill that wins
over the real one and never updates again. So check first, do not guess.

**Plugin install** (the usual one: it brings the greeting, the nightly jobs,
the status bar and the guard). It is a plugin install if any of these is true:

- `claude plugin list` shows `second-brain@ai-builder-class`
- `~/.claude/settings.json` has `"second-brain@ai-builder-class": true` under
  `enabledPlugins`
- this skill's own path is inside `~/.claude/plugins/`

**Copied skills install** (no plugin: the skills were copied into the
skills folder by hand, or uploaded in the Claude desktop app's settings).

If both are true (the plugin is installed and the kit's skill names also sit
in the skills folder), it is a plugin install with stale copies left over.
Go to Step 3a.

Their skills folder, for the copied route and for the stale-copy check:

- Windows: `%USERPROFILE%\.claude\skills`
- Mac: `~/.claude/skills`

If you cannot tell which operating system they are on, ask. Do not infer it.

## Step 2: say what you are about to do

"Update" sounds like it might overwrite their notes. It does not. Say that plainly
before you start: you are replacing the kit's own files only, and their vault is
untouched.

## Step 3a: plugin install

Run these two yourself, in order. They are the documented Claude Code plugin
commands (checked against the Claude Code docs, December 2026):

```
claude plugin marketplace update ai-builder-class
claude plugin update second-brain@ai-builder-class
```

The first fetches the kit's latest catalog. The second installs the newer
version, if there is one; it says so when it is already the latest. Read what
they print and tell the user the version they are now on.

The nightly jobs, the status bar and search move to the new version by
themselves the first time Claude is opened again (kit 3.10.0 and later). Do not
edit them by hand. `/doctor` says so if one is left on an old version.

If you cannot run commands here (the Claude desktop app's Code tab without
permission, for example), have them type `/plugin`, open the **Installed** tab,
pick `second-brain`, and choose **Update now**. That is clicking, not pasting.

Then the stale-copy check. For each skill folder the plugin ships
(`capture`, `checkpoint`, `coaching-callouts`, `connect-backup`, `council`,
`end-of-day`, `google`, `grab-learn-study`, `import-notes`, `intake`, `maintain`,
`second-brain-onboarding`, `the-algorithm`, `tldr`, `update-kit`,
`week-review`), look for a folder of the same name in their skills folder.
Each one you find is an old copy that will never update. **Do not delete
anything.** Tell them which ones you found, and with their yes, move them
into a folder named `kit-skills-old-<today's date>` beside the skills folder,
so the plugin's current versions are the ones that load. If one of them was
edited by hand, say so before moving it (see the warning at the end).

Never copy skills into the skills folder on a plugin install. That is the
exact problem this step exists to prevent.

## Step 3b: copied skills install

Download this, which is a plain zip of a public repo:

```
https://codeload.github.com/youdidwhat-towho/ai-builder-class/zip/refs/heads/main
```

Unpack it, then copy every folder inside `claude-config/skills/` into their skills
folder, and everything in `claude-config/commands/` into their commands folder,
replacing what is there.

Use your own file and download tools to do this. Read what you downloaded before
you install it.

If you have no file access in this environment, hand them the manual version in
Step 5 rather than a command to paste.

Tell them, once, that the plugin route brings the parts copied skills cannot
(the greeting, the nightly backup, the guard), and that switching is in the
kit's README. Do not push.

## Step 4: confirm it, do not assume it

1. **List what they now have**, and name anything new since last time.
2. **Tell them to fully quit and reopen Claude Code** (or the desktop app). Not
   a new conversation, an actual restart. On a plugin install, `/reload-plugins`
   loads the new skills too, but the nightly jobs only move over when a chat is
   opened. This is the single most common reason someone thinks the update
   failed.
3. **After the restart**, have them ask what skills you have, and check the new one
   is really listed. On a plugin install, run `/doctor` too. An update you did not
   verify is a guess.

## Step 5: the no-command fallback (copied skills only)

Works everywhere, needs nothing installed, and is the right answer if anything
above is awkward. Never use it on a plugin install.

1. Go to `https://github.com/youdidwhat-towho/ai-builder-class`
2. Green **Code** button, **Download ZIP**.
3. Unzip. **On Windows, right click and choose Extract All.** Double clicking opens
   a preview that has not actually extracted anything.
4. Open `claude-config/skills/`. Copy every folder inside it into their skills
   folder, replacing what is there.
5. Restart Claude Code.

## The one warning worth giving

If they edited a skill themselves, updating overwrites it. Ask first if you have
any reason to think they customized one. The fix is to save theirs under a new
name, `my-intake` rather than `intake`, and it survives every update.
