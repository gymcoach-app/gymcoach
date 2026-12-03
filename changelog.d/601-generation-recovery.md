---
section: Fixed
---
AI program generation no longer throws away a usable program for one
out-of-range value such as `restSec: 0` from a local model: rest, sets, reps,
RIR and the autoregulation coefficients are moved to the nearest allowed
value, never toward more volume or intensity, and the review screen lists
every adjusted value. A program that still fails validation names the first
field and rule left after that repair. The program goal now accepts up to
5000 characters (#601).
