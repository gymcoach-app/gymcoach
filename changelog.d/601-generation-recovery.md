---
section: Fixed
---
AI program generation no longer throws away a usable program for one
out-of-range value such as `restSec: 0` from a local model: rest, sets, reps,
RIR and the autoregulation coefficients are moved to the nearest allowed
value, never toward more load or volume, and the review screen lists every
adjusted value. A program that still fails validation answers with
`ai_invalid_program` and the field path and rule of each problem instead of a
bare 502. The program goal now accepts up to 5000 characters (#601).
