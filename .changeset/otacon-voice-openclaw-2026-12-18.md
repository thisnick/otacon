---
"@otacon-fleet/openclaw-otacon-voice": minor
---

otacon-voice: target the OpenClaw 2026.12.18 plugin SDK. Raises `peerDependencies.openclaw`, `openclaw.compat.pluginApi`, and `openclaw.build.openclawVersion` from `2026.10.3` to `2026.12.18`, migrates `resolveConfiguredRealtimeVoiceProvider` to `resolveConfiguredRealtimeVoiceProviderAsync` (before its post-2026-12-31 removal), replaces the deprecated broad-barrel imports `openclaw/plugin-sdk/agent-runtime` and `openclaw/plugin-sdk/security-runtime` with `api.runtime.agent` and `openclaw/plugin-sdk/file-access-runtime`, aligns `sdk.d.ts` with OpenClaw 2026.12.18's official type names, and updates the real-SDK regression tests and CI to run against `openclaw@2026.12.18`.
