---
section: Fixed
---
Self-hosted models behind an OpenAI-compatible server work more reliably
(#601): the Responses API client (`codex-lb`) sends every history item with
`type: "message"`, which llama.cpp requires for the chat's earlier turns; the
wait for a non-streamed answer is configurable with `CODEX_LB_TIMEOUT_MS`
(default 2 minutes) and `OPENAI_COMPATIBLE_TIMEOUT_MS` (default 5 minutes, the
most Node's fetch allows), an invalid value keeping the default with one
warning; and a failed AI call now says which of these happened, in every
language: the provider rejected the request (with its HTTP status), did not
answer in time (naming the variable to raise), could not be reached, or
answered with something that failed validation (with the field and the rule,
for example `workouts.0.exercises.1.restSec` and `min:15`). The self-hosting
guide lists the reverse proxy timeouts a slow model also needs raised.
