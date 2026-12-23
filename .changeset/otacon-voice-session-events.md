---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: report finished calls with OpenClaw's `captureSessionEventTarget` and `enqueueSessionEvent` API instead of the removed `requestHeartbeatNow`. OpenClaw 2026.12 removed `api.runtime.system.requestHeartbeatNow`, causing every waking call-end report to throw `TypeError: this.api.runtime.system.requestHeartbeatNow is not a function` and leaving reports queued passively until the user messaged again. The plugin now captures the originating session target before starting async call work (preserving its generation, channel route, and group context) and submits an admitted session event when the call ends, keeping passive `enqueueSystemEvent` for the owner's own incoming calls and `requestHeartbeatNow` fallback for older hosts.
