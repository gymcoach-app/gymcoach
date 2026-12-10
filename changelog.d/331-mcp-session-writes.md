---
section: Added
---
MCP session logging: a connection with the new **Workout history** permission
(`sessions:write`) can save a past workout, for example one read from a photo
of a paper sheet, with its exercises and sets in one `log_session` call. It is
append-only (no MCP tool edits or deletes a saved session or set), idempotent
on an `importKey` chosen per workout so a retried import never duplicates,
checked by the same rules as logging a past workout in the app, limited to
one session of at most 150 sets per call, previewable with `dryRun: true` and
audited. Existing connections do not gain it (#331).
