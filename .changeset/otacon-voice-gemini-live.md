---
"@otacon-fleet/openclaw-otacon-voice": patch
---

otacon-voice: calls work on Google's Gemini Live (`realtime.provider: "google"`, for example with `gemini-4-live`). Pressing keys and ending the call asked for quiet tool results, which OpenClaw refuses for Google's bridge: the press was reported to the model as failed, and `end_call` never hung up. Quiet results are now requested only where the bridge supports them. The README documents the Gemini Live setup.
