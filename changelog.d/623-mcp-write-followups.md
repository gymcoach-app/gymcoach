---
section: Security
---
MCP write side follow-ups: an equipment image upload and `log_session` now
get 10 s to obtain a database connection and 30 s to finish, so they no longer
fail under a busy pool; refused and failed calls keep at most 1,000 rows of
the audit log (plus the newest of each connection), so a flood of them can no
longer push a real change out of it, parallel refused calls leave one row per
throttle window, and a refusal whose row could not be written is recorded on
the next one; the Settings "Recent calls" list always shows its latest load.
`log_session` also has a day budget per account across all its connections
(60 sessions), new MCP connections are limited to 20 an hour, and its preview
ignores a weigh-in or an equipment link it does not read. Adding an exercise
to a workout, in the app or through MCP, now holds a lock on the workout, so
two concurrent adds of one exercise keep one row and a confirmed preview that
raced one ends in a conflict (#623, #629, #636).
