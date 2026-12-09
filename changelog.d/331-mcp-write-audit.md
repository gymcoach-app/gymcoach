---
section: Added
---
MCP write audit log: every call of an MCP write tool, refused and failed
calls included (repeated refusals throttled), leaves one record with the connection, tool, scope, outcome
and a hashed, size-capped digest of its arguments. A successful write and its
record commit together, so no change made through MCP goes unrecorded. Read
it with the new `list_mcp_audit` tool or under "Recent calls" of each
connection in Settings; the newest 5000 records per user are kept, none older
than 180 days (#331).
