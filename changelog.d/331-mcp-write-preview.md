---
section: Added
---
MCP preview before writing: the program tools and the gym free-weight and
equipment tools accept `dryRun: true`, which runs the write in a transaction
that is always rolled back and returns the exact change (rows to create or
delete, before and after of every updated field) with a `previewToken`. A
dry run needs the scope of the write, has its own rate limit (120 per minute)
and is not audited, except when refused for a missing scope. Sending the
`previewToken` with `confirmed: true` makes the write refuse with a conflict,
saving nothing, if the data changed since the preview, including a change
committed while the write runs (#331).
