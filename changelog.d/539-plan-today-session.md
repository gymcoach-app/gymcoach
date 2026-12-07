---
section: Added
---
**Plan today for me.** The session start page can now build one session for
today: give the time you have and, if you like, a focus (full body, upper,
lower, push, pull), and the coach picks exercises from the muscles that are
recovered and from what the selected gym can offer, then starts it like any
workout. Recovery is a score from 0 to 100 per muscle group, computed from the
working sets of the last 72 hours. The session is saved in a "Generated
sessions" program. With a gym selected, an answer that names an exercise the
gym cannot offer is refused and nothing is saved. A value slightly out of
range is moved to the nearest accepted one, never toward more sets, more reps
or fewer reps in reserve. Limited to 10 generations a minute and 20 a day per
user. Works with `LLM_PROVIDER=demo` (#539).
