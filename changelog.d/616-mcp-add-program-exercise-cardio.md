---
section: Fixed
---
The MCP tool `add_program_exercise` no longer drops a cardio target while
reporting success. A duration, distance, RPE, heart rate range, speed, incline
or resistance level sent for an exercise that is cardio in your catalog is
saved, as `create_program` and `add_workout` already did; sent for a strength
exercise, the call is refused and nothing is saved. The tool also stores the
exercise category's default fatigue rate and load change when the call leaves
them out, as `create_program` and the REST route do, instead of leaving them
empty; the values the app uses are the same (#616).
