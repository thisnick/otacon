---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: raise default consult timeout, distinguish consult timeouts from general errors, and prevent dropped follow-up commitments at hang-up. Raises the default `responseTimeoutMs` from 60s to 180s (so multi-step browser/portal tasks aren't terminated mid-flight) and updates the consult prompt so agents know they can kick off background tasks or cron jobs for long or delayed work. On consult failure, `onToolCall` now distinguishes timeouts (`reason: "timeout"`, logged as `the agent timed out after Ns`) from general failures (`reason: "error"`), forbids inventing causes like connection errors, and instructs the voice model that `end_call` only logs a summary and never runs or schedules follow-up actions without `openclaw_agent_consult`.
