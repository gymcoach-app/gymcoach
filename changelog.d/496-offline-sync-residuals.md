---
section: Fixed
---
Offline sync: a set whose send was cut short (the tab was closed or the
browser killed mid-request) no longer stays "syncing" for ever; it is sent
again by the next sync once its claim is 15 minutes old. A set queued by an
older version that the server keeps refusing with 404 for the signed-in
account (its workout was deleted, or it belongs to another account of the
device) is no longer retried on every sync: after three refusals that account
stops sending it and a warning in the header offers to keep or discard it.
Nothing is deleted without that confirmation, and another account of the
device still sends the set when it signs in (#496).
