---
section: Added
---
An MCP client can read your workout history. `list_sessions` lists your
sessions newest first, one page at a time (up to 50, with an optional date
range): when each started and finished, how long it lasted, its workout,
program and gym, and how many exercises and sets you logged. `get_session`
returns one session with its exercises and sets: weight, reps, RIR, warm-up
and drop set flags, notes and, for cardio, duration, distance, speed, incline,
resistance level and heart rate (up to 300 sets, flagged when there are more).
Both work on a read-only connection, only ever return your own sessions, and
change nothing. First step of the external coach plan proposed by SHAREN
(#331).
