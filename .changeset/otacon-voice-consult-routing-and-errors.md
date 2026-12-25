---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: route agent consults through OpenClaw's `agent-turn` runner without falling back to deprecated `agentRuntime.defaults`, and return a clean speakable failure payload when a consult errors. When `responseModel` is unset, consults now omit `provider`, `model`, and `thinkLevel` so OpenClaw uses the agent's configured model, harness (such as `claude-cli` with cold-transcript restoration), fallbacks, and thinking defaults instead of routing to `agentRuntime.defaults` on the embedded runner. When a consult fails, `onToolCall` now logs `the agent couldn't answer` in the call log and submits a speakable `{ status: "failed", error }` result instead of leaking raw exception strings to the realtime voice model.
