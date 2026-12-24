---
description: Check that the send stop is on and working. Sends nothing.
---

Run this and show the user the full output:

```
node "${CLAUDE_PLUGIN_ROOT}/lib/check.mjs"
```

If any line says FAIL, tell them in plain words that the send stop is not
protecting them, and to send nothing with Claude until it is fixed. Do not try
to fix it yourself.
