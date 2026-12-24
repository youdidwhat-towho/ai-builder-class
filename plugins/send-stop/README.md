# Send stop

Nothing goes out to another person, gets posted, paid or deleted in an outside
service until you click. Reading, drafting and saving go straight through.

It is separate from the second brain on purpose. A second-brain update never
installs it. You choose it:

```
claude plugin install send-stop@ai-builder-class
```

Then quit and reopen Claude, and run `/send-stop-check`.
To take it out: `claude plugin uninstall send-stop@ai-builder-class`.

## What you will see

- **At your desk:** a card that says what is about to happen. "Always allow"
  does not skip it.
- **Where nobody can answer a card** (approvals off, Plan mode, a phone bot, a
  scheduled run): it is refused, and Claude is told to save a draft instead.
- **A batch script:** one card when it starts, with the list and its size. That
  one click lets the whole batch go.
- **If the stop itself breaks:** nothing goes out, and Claude has to say so.

It works the same in helpers and workers a chat starts.

## Your settings

`~/.claude/send-stop.json`, only if you need it:

```json
{
  "batches": "click",
  "batchScripts": ["~/tools/send_list.py"],
  "neverStop": ["mcp__Notes__my_pages"],
  "alwaysStop": ["mcp__Thing__go"]
}
```

- `"batches": "allow"` lets the scripts in `batchScripts` start with no click.
  Only those, and never from a phone bot.
- `neverStop` settles a tool that gets a card and shouldn't.
- Changing this file gets a card too.

`~/.claude/send-stop.log` keeps one line for each stop: when, and what kind.
Never who it was for or what it said.

## What it cannot stop

- **Claude clicking on a web page by position.** It sees "click at 400, 300",
  not "Send". It catches a click only when the tool names the button.
- **Pressing plain Enter in a web page.** Some sites send on Enter.
- **An Orca bot answering in a channel it is connected to.** That reply is the
  bot's normal way of talking, so it passes.
- **Things that don't go through Claude's tools:** jobs that already run on the
  computer, other AI programs, and what a website or phone system sends by
  itself.
- **A script that hides what it does:** a program that isn't readable text, or
  one that calls a service whose address says nothing about sending.
- **You, clicking Allow without reading.**
- **A chat with automatic checks turned off** ("disableAllHooks"), or a Claude
  started with its safety parts off. It stops Claude from doing that, not a
  person.
- **The zip install.** That route has no automatic checks at all.

It is a strong fence, not a safe. Keep "send" set to Blocked in your mail
connector as well, where you can.
