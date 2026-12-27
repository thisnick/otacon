# @otacon-fleet/openclaw-otacon-voice

## 3.5.3

### Patch Changes

- f2794b4: otacon-voice: prevent premature hang-ups after consults on inbound/Gemini Live calls and guard duplicate in-flight consults. Splits `end_call` instructions between inbound and outbound calls so incoming callers always hear the answer and stay connected until they say goodbye; refuses `end_call` (`status: "not_ending"`) while a consult is still running or before the model has spoken the consult result; waits for `onResponseDone` (bounded at 5s) before draining audio with `link.mark()` on bridges that cannot suppress tool-result replies (Google Live); and returns `{ status: "busy" }` when a duplicate `openclaw_agent_consult` arrives while one is already in flight.

## 3.5.2

### Patch Changes

- 0178201: otacon-voice: raise default consult timeout, distinguish consult timeouts from general errors, and prevent dropped follow-up commitments at hang-up. Raises the default `responseTimeoutMs` from 60s to 180s (so multi-step browser/portal tasks aren't terminated mid-flight) and updates the consult prompt so agents know they can kick off background tasks or cron jobs for long or delayed work. On consult failure, `onToolCall` now distinguishes timeouts (`reason: "timeout"`, logged as `the agent timed out after Ns`) from general failures (`reason: "error"`), forbids inventing causes like connection errors, and instructs the voice model that `end_call` only logs a summary and never runs or schedules follow-up actions without `openclaw_agent_consult`.

## 3.5.1

### Patch Changes

- d6f047a: otacon-voice: route agent consults through OpenClaw's `agent-turn` runner without falling back to deprecated `agentRuntime.defaults`, and return a clean speakable failure payload when a consult errors. When `responseModel` is unset, consults now omit `provider`, `model`, and `thinkLevel` so OpenClaw uses the agent's configured model, harness (such as `claude-cli` with cold-transcript restoration), fallbacks, and thinking defaults instead of routing to `agentRuntime.defaults` on the embedded runner. When a consult fails, `onToolCall` now logs `the agent couldn't answer` in the call log and submits a speakable `{ status: "failed", error }` result instead of leaking raw exception strings to the realtime voice model.

## 3.5.0

### Minor Changes

- 4dbff9d: otacon-voice: target the OpenClaw 2026.12.18 plugin SDK. Raises `peerDependencies.openclaw`, `openclaw.compat.pluginApi`, and `openclaw.build.openclawVersion` from `2026.10.3` to `2026.12.18`, migrates `resolveConfiguredRealtimeVoiceProvider` to `resolveConfiguredRealtimeVoiceProviderAsync` (before its post-2026-12-31 removal), replaces the deprecated broad-barrel imports `openclaw/plugin-sdk/agent-runtime` and `openclaw/plugin-sdk/security-runtime` with `api.runtime.agent` and `openclaw/plugin-sdk/file-access-runtime`, aligns `sdk.d.ts` with OpenClaw 2026.12.18's official type names, and updates the real-SDK regression tests and CI to run against `openclaw@2026.12.18`.

### Patch Changes

- e222d5c: otacon-voice: report finished calls with OpenClaw's `captureSessionEventTarget` and `enqueueSessionEvent` API instead of the removed `requestHeartbeatNow`. OpenClaw 2026.12 removed `api.runtime.system.requestHeartbeatNow`, causing every waking call-end report to throw `TypeError: this.api.runtime.system.requestHeartbeatNow is not a function` and leaving reports queued passively until the user messaged again. The plugin now captures the originating session target before starting async call work (preserving its generation, channel route, and group context) and submits an admitted session event when the call ends, keeping passive `enqueueSystemEvent` for the owner's own incoming calls and `requestHeartbeatNow` fallback for older hosts.

## 3.4.5

### Patch Changes

- e96e3de: otacon-voice: declare each tool's name in `api.registerTool` (`{ name }`) so OpenClaw's prepared per-agent plugin registries adopt the gateway's live tool registrations, and share the active service runtime in-process as a fallback when a prepared registry is built outside the gateway scope (such as detached auth-profile refreshes). Also run `listen`, `lineAction`, and `endCall` inside the owning plugin instance's `lifecycle.runInBackgroundContext`.

## 3.4.4

### Patch Changes

- e7c8a7b: otacon-voice: calls work on Google's Gemini Live (`realtime.provider: "google"`, for example with `gemini-4-live`). Pressing keys and ending the call asked for quiet tool results, which OpenClaw refuses for Google's bridge: the press was reported to the model as failed, and `end_call` never hung up. Quiet results are now requested only where the bridge supports them. The README documents the Gemini Live setup.

## 3.4.1

### Patch Changes

- 6c5d495: otacon-voice: GPT-Live calls connect again on OpenClaw 2026.11.1. The SDK now hands the voice provider a lifecycle-owned view of the session request, and GPT-Live's gateway-relay transport sends the request's audio format to a media Worker, which can't clone the view (`DataCloneError: #<Object> could not be cloned`), so the call failed before the model connected. The provider now gets the audio format as a plain object (encoding, sample rate, channels); the rest of the request (config, callbacks, tools, consult) stays as the SDK made it. Realtime models were not affected.

## 3.4.0

### Minor Changes

- 755ad85: otacon-voice: when the owner calls, the call's first consult gets their latest messages from the session the call reports to (`consultRecentMessages`, 8 by default). The owner's own incoming calls are now reported as a note without waking the agent, so a wake-up turn no longer replaces the chat's CLI conversation.
- 6dc38fb: otacon-voice: support GPT-Live voice models. GPT-Live can't call tools, so with `realtime.providers.openai.model: "gpt-live-1"` the voice model asks the agent for actions, and the agent acts on that call with the new `otacon_line` tool (keypad, end call, contacts, switching, joining and dropping lines). Ending and joining wait until the voice model has spoken the agent's reply, and silence is skipped while playback is behind. Realtime models behave as before.
- dbb2419: otacon-voice: `realtime.recentContext: { enabled: true }` starts each call with a recap of the last three calls with the same number (their TL;DR, or how they ended) and, when the caller is the owner, the latest messages of the session the call reports to.

### Patch Changes

- 35cef50: otacon-voice: keep consults working after a config reload. Calls ran in an async context captured when the plugin started; after a hot config reload that context belonged to the reload, which OpenClaw releases when it finishes, so every consult failed with "GatewayDrainingError: Gateway is temporarily unavailable" until the gateway restarted. Calls, listen-in and each consult now run in OpenClaw's background context for the plugin instance.

## 3.3.0

### Minor Changes

- cf7d929: Save every finished call's whole report under `~/.openclaw/otacon-voice/calls/` and add the `otacon_call_log` tool (and `otaconvoice.log` gateway method) to read it. The report delivered to the session now opens with a TL;DR (the voice model's end-of-call summary, now asked for as a TL;DR of any call) and a pointer to the full transcript, and stays under 3,000 characters by keeping the end of a long call's log, so OpenClaw's 4,000-character cut on stored messages no longer drops how a call ended.

## 3.2.3

### Patch Changes

- 5a3a8c6: Load on OpenClaw 2026.10.6: import the streaming PCM resampler from `openclaw/plugin-sdk/realtime-voice-provider`, since `realtime-voice` no longer re-exports it.

## 3.2.1

### Patch Changes

- 288ed6e: Declare `otacon_listen` in the manifest's `contracts.tools`. OpenClaw drops tools a plugin doesn't declare, so the agent never saw it.

## 3.2.0

### Minor Changes

- 502c431: Listen-in. With `listen.to` configured, the agent gets `otacon_listen`: it calls that number from a Twilio line and plays both sides of a call in progress into it, listen-only. Hanging up the listening call, or `stop`, leaves the call itself running, and listening can start again. Calls on any line can be listened to. Lines that can place an extra call offer `listen()`; today that's Twilio.

## 3.1.0

### Minor Changes

- 7b0d1cb: The phone-menu navigator sees key presses in its transcript, where they happened, instead of in a separate list. "Wait" now depends on what the line is doing (still talking, nothing fitting offered yet), not on what was pressed before. Pressing is right when a fitting option was offered and no key has been pressed since. A menu that comes after a key press is answered even when its option uses the same key, which the Met's two "press 1" menus got stuck on. On every hang-up, ours or theirs, the voice model is told the call has ended and gets a second of silence. The report waits up to 10 s for its last transcript, so a recording the navigator hung up on still reaches the log.

## 3.0.0

### Major Changes

- 0294ffc: Twilio numbers as phone lines, beside otacon phones. The config now lists `lines` (`provider: "otacon"` or `"twilio"`) and a `defaultLine`; the `otacon` block is gone. This is breaking: see "Upgrading from 2.x" in the README. Every line takes incoming calls, and `otacon_call` gets a `line` choice when there is more than one. Each line has one call at a time; different lines can run calls at once. A Twilio line places calls through the REST API and carries audio over Media Streams, with routes on the gateway under `/otacon-voice/twilio/<line>/` checked with Twilio's signature. Key presses redirect the call, holds route the voice model to the active call, and joining two lines uses a Twilio conference. Callers not on the allowlist are rejected. Reports name the line a call was on.

## 2.6.0

### Minor Changes

- a8165a6: New `inboundGreeting` setting, as in voice-call: the voice model's first words on an incoming call include it (default "Hello! How can I help you today?"; empty: it waits for the caller). The built-in greeting that named the assistant and the owner ("…answering Nick's phone") is gone.

## 2.5.1

### Patch Changes

- b4f379e: Drop `consultFiller`. OpenClaw's voice bridge holds the voice model's reply until a consult answers, so the voice model read "say Checking." only then and said it right before the answer. The voice model now introduces a lookup in its own words. The interim result only says the answer is coming, and tells it to say it's still checking if the other party talks meanwhile.

## 2.5.0

### Minor Changes

- 0308a7b: Holds belong to the phone-menu navigator now. It times them with the local speech/music detector, which runs alongside the transcriber, and hangs up past the hold limit: `holdCapSeconds`, or the new `holdLimitMinutes` on `otacon_call`. After 10 s of hold music it stops the line reaching the voice model until someone speaks. The voice model's `wait_on_hold` tool is gone; asked to hold, it says "Sure, I'll hold." The navigator hands off only when the line waits for a spoken answer, not on a greeting, and retries a key press that failed. When the other side hangs up right after speaking, the report keeps its last words.

## 2.4.0

### Minor Changes

- 6d43b97: `realtime.agentContext`, as in the stock voice-call plugin: with `enabled: true`, the voice model's instructions get the agent's configured identity and the workspace files SOUL.md, IDENTITY.md and USER.md (up to 6000 characters), so it knows who it is and who it works for. Built the same way as voice-call's; checked identical on a real workspace.

## 2.3.0

### Minor Changes

- e9dee2e: The navigator's press, hand-off and hang-up are one decision, so they now use one threshold, `menu.threshold` (0.6), in place of `menu.pressThreshold`, `handOffThreshold` and `hangUpThreshold`. On the MoMA visitor line the navigator wavered under the old 0.8 bar and never pressed. Its log line now names the key it would press.

## 2.2.0

### Minor Changes

- c7ef1d0: A phone-menu navigator for calls an agent places. A live transcript of the line (`gpt-live-transcribe`) goes to a decision model on OpenRouter (Luna Decisions) every 3 s. The navigator presses menu options the moment they're read, hangs up above 0.9 when the goal is done or can't be reached, and hands the call to the voice model once a person speaks. It stays silent and leaves information entry to the voice model. Each model sees the other's key presses: the voice model through silent notes. The OpenRouter key is a SecretRef (`menu.decisions.apiKey`).

  Also: while a consult runs, the voice model says `consultFiller` ("Checking." by default), using the SDK's interim tool result. Key presses are silent, made the moment an option is heard.

## 2.1.1

### Patch Changes

- 994f9e2: Fix: consults failed on calls an agent placed ("Async work scope is closed", or GatewayDrainingError). The call ran in the async context of the agent turn that called `otacon_call`, which OpenClaw closes when the turn ends; calls now run in the plugin service's own context, like incoming calls.

## 2.1.0

### Minor Changes

- 661fe58: `inboundSessionKey`: the session incoming calls belong to (their report and consults). Without it, reports went to `agent:<agentId>:main`, which the owner never sees when each chat has its own session (`session.dmScope`).
- dcee7dd: Calls run in a session chosen like the stock voice-call plugin's: `sessionScope` `per-phone` (the default: one session per phone number, `agent:<agentId>:voice:<digits>`, so the agent remembers earlier calls with that number, including ones made with voice-call), `per-call` or `main`, and `otacon_call` takes a `sessionKey` to name the session itself. Each call used to get a new session. The report names the call's session.

## 2.0.0

### Major Changes

- Everything in the repo now shares one version and is released together: the npm packages, the host server, the registry and the orchestrator (docs/releasing.md).
- No plugin changes since 0.2.0.

## 0.2.0

### Minor Changes

- fff1490: Add `consultThinkingLevel` and `consultFastMode`, so consults during a call can answer quickly (same options as the stock voice-call plugin).

## 0.1.0

First release: phone calls through an otacon phone, run by a realtime voice
model, for OpenClaw agents (`otacon_call`): phone menus with DTMF, hold mode
with a local speech detector and a hold cap, agent consults, warm hand-off over
a second line, allowlisted inbound calls, and the whole call log reported back
to the agent.
