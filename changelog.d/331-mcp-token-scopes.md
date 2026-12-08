---
section: Changed
---
An MCP connection now gets write permissions per domain instead of one
"Allow changes to saved data" switch: Programs, Gym equipment and Profile
(`programs:write`, `equipment:write`, `profile:write`), chosen in Settings
when the connection is created and listed on each connection. A write tool
called without its scope is refused with an error naming the scope, and
`get_mcp_capability_index` reports the scopes of the connection and the tools
each enables. Connections that could write before keep exactly the same tools;
read-only ones stay read-only. A fourth permission, Sessions
(`sessions:write`), is reserved for logging sessions and sets: no tool uses it
yet and no existing connection has it. `POST /api/mcp-tokens` takes `scopes`
and refuses the former `canWrite` flag. Part of the MCP plan proposed by
SHAREN (#331).
