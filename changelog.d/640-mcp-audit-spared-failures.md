---
section: Fixed
---
The MCP write audit prune spares the newest failure row only for the user's
own unrevoked tokens, at most 20 of them, and finds those rows with one
indexed lookup per live token instead of loading every failure row id, so
short-lived tokens can no longer grow the spared rows and push OK rows out
(#640).
