---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: declare each tool's name in `api.registerTool` (`{ name }`) so OpenClaw's prepared per-agent plugin registries adopt the gateway's live tool registrations, and share the active service runtime in-process as a fallback when a prepared registry is built outside the gateway scope (such as detached auth-profile refreshes). Also run `listen`, `lineAction`, and `endCall` inside the owning plugin instance's `lifecycle.runInBackgroundContext`.
