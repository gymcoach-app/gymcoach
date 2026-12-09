---
section: Fixed
---
A set sent again by the offline sync after a tab died mid-request is no longer
recorded twice: the sync sends each set with its local id as an idempotency
key, and the server answers a replay with the set it already holds (a set
edited since is applied to it), even when the workout was edited in between. "Keep" on the unsent-sets warning now quiets it
for a week, a set refused because another tab switched accounts mid-request no
longer counts against the account, and a released claim no longer leaves its
time behind (#496).
