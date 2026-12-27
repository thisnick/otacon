---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: prevent premature hang-ups after consults on inbound/Gemini Live calls and guard duplicate in-flight consults. Splits `end_call` instructions between inbound and outbound calls so incoming callers always hear the answer and stay connected until they say goodbye; refuses `end_call` (`status: "not_ending"`) while a consult is still running or before the model has spoken the consult result; waits for `onResponseDone` (bounded at 5s) before draining audio with `link.mark()` on bridges that cannot suppress tool-result replies (Google Live); and returns `{ status: "busy" }` when a duplicate `openclaw_agent_consult` arrives while one is already in flight.
