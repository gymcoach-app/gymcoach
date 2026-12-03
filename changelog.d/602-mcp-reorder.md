---
section: Added
---
MCP clients can reorder the exercises of a workout with the new
`reorder_workout_exercises` tool: it takes the workout's complete list of
program exercise IDs in the new order, saves it through the same checks as the
program editor (a missing, extra, repeated or foreign ID is refused and nothing
is saved), keeps targets, notes and supersets as they were, and returns the
new order with names and positions. An order that splits a superset is now
refused, by the tool and by the order endpoint the editor uses (the editor
always moves a superset as one block, so it is not affected). It needs a write-enabled token and the
trainee's confirmation, like the other program write tools (#602).
