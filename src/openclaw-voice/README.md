# otacon-voice (OpenClaw plugin)

Phone calls through [otacon](../../README.md) phones and Twilio numbers,
carried out by a realtime voice model, with the OpenClaw agent behind it.
Each configured line (a phone or a number) takes incoming calls and can
place calls; the agent picks the line, or the default one is used.

- **Agent tool `otacon_call`**: place a call with a goal (`brief`); it runs in
  the background, and when it ends a report is delivered to the requesting
  session as a system message, for the agent to act on: a TL;DR (the voice
  model's summary from `end_call`), the goal, and the call log (both sides,
  timestamped, plus events such as keys pressed and lines joined). The report
  is kept under 3,000 characters, because OpenClaw shows other sessions a
  stored message cut at 4,000: a long call's log keeps its end. When the other
  side hangs up, the report waits up to 10 s for its last words.
- **Transcripts**: every finished call is also saved whole, as
  `<OpenClaw state dir>/otacon-voice/calls/<date>-<call id>.txt`
  (`~/.openclaw/otacon-voice/calls/` by default). The agent reads one with
  **`otacon_call_log`** (`callId`; without it, the latest call), and operators
  with the gateway method `otaconvoice.log`.
- `otacon_call` takes `holdLimitMinutes` to set how long that call waits on
  hold (default `holdCapSeconds`, 300 s; at most `maxCallSeconds`, 1800 s),
  and, with more than one line, `line` (default `defaultLine`). Each line
  has at most one call at a time; different lines can have calls at once.
- **On the call** the voice model can press keys (`send_dtmf`: over
  Bluetooth HFP as `AT+VTS` on a phone, a `<Play digits>` redirect on
  Twilio), consult the agent (`openclaw_agent_consult`), end the call with a TL;DR, and, when
  contacts are allowed, bring a person in on a second line and join the
  lines (`call_party`, `switch_line`, `connect_lines`, `drop_line`).
- **Hold**: asked to hold, the voice model says "Sure, I'll hold." Holds are
  handled on calls an agent places, while the phone-menu navigator listens
  (see Phone menus): it times the hold and hangs up past the limit, and
  after 10 s of hold music the voice model stops hearing the line until
  someone speaks (it would otherwise talk through the music). Holds after a
  person has answered, and on incoming calls, aren't handled: `maxCallSeconds`
  ends the call.
- **Inbound**: with `inboundPolicy: "allowlist"`, calls from `allowFrom` are
  answered; all others are left ringing (a Twilio line rejects them). The
  voice model speaks first, its
  first words including `inboundGreeting` (default "Hello! How can I help
  you today?", as voice-call; `""`: it waits for the caller).

A phone line talks to otacon's `ws/voice/control` socket for its phone (see
`docs/voice-ws.md`), which the plugin holds for as long as it runs. A Twilio
line is described under [Twilio lines](#twilio-lines).

## Config (`plugins.entries.otacon-voice.config`)

```json
{
  "lines": [
    { "id": "sim", "provider": "otacon", "url": "https://otacon-pi.<tailnet>.ts.net:8080", "phoneId": "phone-r5ct60sd", "number": "+15550003333" },
    {
      "id": "twilio", "provider": "twilio",
      "accountSid": "AC…",
      "authToken": { "source": "store", "provider": "default", "id": "TWILIO_AUTH_TOKEN" },
      "fromNumber": "+15550004444",
      "publicUrl": "https://<host>.<tailnet>.ts.net/otacon-voice/twilio/twilio"
    }
  ],
  "defaultLine": "sim",
  "ownerName": "Nick",
  "assistantName": "Nick's assistant",
  "inboundPolicy": "allowlist",
  "allowFrom": ["+15550001111"],
  "toolPolicy": "safe-read-only",
  "realtime": { "provider": "openai", "providers": { "openai": { "model": "gpt-realtime-2.1", "voice": "marin" } } },
  "contacts": { "nick": { "name": "Nick", "number": "+15550002222", "description": "the owner" } },
  "holdCapSeconds": 300
}
```

`id` is what the agent picks; the tool's description lists each line with
its `number` (a Twilio line's is `fromNumber`). `defaultLine` defaults to
the first line.

The realtime API key comes from `realtime.providers.openai.apiKey` (a
SecretRef), an OpenAI auth profile, or `OPENAI_API_KEY`. For Google, see
[Gemini Live](#gemini-live).

## GPT-Live models

`realtime.providers.openai.model: "gpt-live-1"` uses OpenAI's GPT-Live, which
listens while it talks and handles interruptions itself. GPT-Live can't call
tools; it hands requests to the OpenClaw agent in words. otacon-voice detects
this from the provider's capabilities and then:

- gives the voice model no tools, and tells it to ask the agent for actions;
- lets that consult act on the call with `otacon_line`: keypad keys, ending
  the call, calling a contact, and switching, joining or dropping lines.
  The tool works only on the call the consult belongs to;
- ends the call, or joins the lines, once the voice model has spoken the
  agent's reply (the goodbye, or the announcement);
- skips silence from the model while playback is behind, so a stall doesn't
  leave the rest of the call delayed.

Every action takes an agent turn, and the navigator's notes don't reach the
voice model, so realtime models such as `gpt-realtime-2.1` remain the better
fit for calls that press keys or hand off. `gpt-live-1-codex` (the ChatGPT
sign-in route) ignores the agent's persona.

## Gemini Live

`"realtime": { "provider": "google", "providers": { "google": { "model": "gemini-4-live" } } }`
uses Google's Gemini Live through OpenClaw's Google provider. Like
`gpt-realtime-2.1`, it takes turns and calls tools itself: the keypad, ending
the call, calling a contact, the line tools, and the consult tool for the
agent. Use OpenClaw 2026.12.4 or later for `gemini-4-live`; without a model,
the provider uses its default (`gemini-3.1-flash-live-preview`), which stops
talking while a tool runs. Setting `providers.google.thinkingLevel` (`low` or
above) makes every tool run in the background and moves the end of each reply
to when Gemini goes idle, which delays joining lines.

The key comes from `realtime.providers.google.apiKey` (a SecretRef),
`models.providers.google.apiKey`, or `GEMINI_API_KEY` / `GOOGLE_API_KEY`.

Three things differ from OpenAI's realtime models:

- Tool results can't be quiet: Gemini may say something after pressing keys,
  and may start to speak after `end_call`, which the hangup cuts off. OpenAI's
  models stay silent.
- The navigator's notes (what it pressed, and when a person takes over) don't
  reach the voice model: OpenClaw's Google bridge has no way to add them
  without making the model reply.
- The navigator's live transcript still uses OpenAI: it needs
  `menu.transcription.apiKey`, `realtime.providers.openai.apiKey` or
  `OPENAI_API_KEY`.

Each call runs in an OpenClaw session, where its consults happen, chosen as
the stock voice-call plugin chooses it. With `sessionScope: "per-phone"`
(the default), that's `agent:<agentId>:voice:<digits>`: every call with the
same number shares one session, so the agent remembers earlier calls (the
same keys as voice-call, so its sessions carry over). `"per-call"` gives
each call its own session and `"main"` uses the agent's main session.
`otacon_call` can name the session instead (`sessionKey`).

Incoming calls belong to `agent:<agentId>:main` unless `inboundSessionKey`
names another session: the report goes there, and consults during the call
see that conversation. With `session.dmScope` giving each chat its own
session, set it to the owner's chat (for example
`agent:main:whatsapp:direct:+15550002222`) so call reports reach them.

The report wakes the agent so it can tell the user how the call went, except
after the owner's own incoming call (their number is in
`commands.ownerAllowFrom`): they were on it, so the report waits as a note for
that chat's next turn. A wake-up runs its own turn, and with a CLI runtime such
as `claude-cli` a turn with different tools can replace the chat's CLI
conversation.

## Agent context

`realtime.agentContext: { enabled: true }` adds the agent's voice context to
the voice model's instructions, built exactly as the stock voice-call
plugin builds it:
- the agent's configured identity (name, emoji, vibe, theme, persona);
- the workspace files `SOUL.md`, `IDENTITY.md` and `USER.md` (`files`), up to
  `maxChars` (6000).

The voice model then knows who it is and who it works for. It's off unless
enabled.

## Recent context

`realtime.recentContext: { enabled: true }` starts each call with a short
recap in the voice model's instructions, so it knows what was said last time:
- the last three calls with the same number, newest first: the TL;DR when the
  assistant ended the call, otherwise the last few things said (read back
  from the saved transcripts);
- when the caller is the owner (their number is in `commands.ownerAllowFrom`,
  for example `whatsapp:+15550002222`), the latest `maxMessages` (8) messages
  of the session the call reports to (`inboundSessionKey`, or the session that
  placed the call). Other callers never get these.

The recap is cut to about 3,000 characters and goes to the realtime provider
with the rest of the instructions. A call waits at most 2 seconds for it.
It's off unless enabled.

Separately, when the caller is the owner, the call's first consult gets the
latest `consultRecentMessages` (8; 0 turns it off) messages of that same
session as context, so the agent answers knowing the recent chat.

## Phone menus

On calls an agent places, a phone-menu navigator listens alongside the voice
model. A live transcript of the line (OpenAI `gpt-live-transcribe`, which
keeps pace even with a menu that never pauses) goes, with the call's goal,
to a decision model on OpenRouter (Luna Decisions by default) every
`menu.checkEverySeconds` (3):

- **Press:** an offered menu option that fits the goal, the moment it's read.
  The voice model gets a silent note.
- **Hang up:** when no person is on the line and the goal is done or can't be
  reached (a loop, closed, not in service), or the call has been on hold
  longer than its hold limit.
- **Hand off:** the line waits for a spoken answer: someone asks how they can
  help, or just says hello. A greeting or welcome alone isn't one. The
  navigator stops for the rest of the call.

A local speech detector (Silero VAD, run with onnxruntime) tells the
navigator, second by second, whether the line plays speech, music or
silence, and how long the call has been on hold (since the line went to
music or silence after the last key press; recorded messages in between
count). While music or silence plays, the navigator looks when it begins and
every 15 s. Ten seconds without speech mutes the line to the voice model;
the first second of speech unmutes it, with the last 2 s replayed.

These are one decision. The chosen action needs probability
`menu.threshold` (0.6), and a press also needs the key's.

Both models keep the keypad. Information the menu wants typed in (a phone
number, a date of birth) is the voice model's; each sees the other's
presses. Incoming calls don't use the navigator.

The OpenRouter key is required. Store it in OpenClaw's secret store, then
refer to it from the config:

```sh
printf %s "$OPENROUTER_API_KEY" | openclaw secrets store set OTACON_VOICE_OPENROUTER_API_KEY --kind secret --value-file -
```

```json
"menu": { "decisions": { "apiKey": { "source": "store", "provider": "default", "id": "OTACON_VOICE_OPENROUTER_API_KEY" } } }
```

The transcript uses the realtime provider's OpenAI key unless
`menu.transcription.apiKey` names another. `menu.enabled: false` turns the
navigator off.

When the voice model consults the agent, the agent answers with
`responseModel` (default: the agent's model). `consultThinkingLevel` (for
example `"low"`) and `consultFastMode: true` keep those answers quick while
the other party waits. The voice model introduces the lookup in its own
words; while the agent works, its result for the consult says the answer
is coming, so if the other party talks meanwhile the model tells them it's
still checking.

## Twilio lines

A Twilio line places calls through Twilio's REST API and carries their audio
over bidirectional Media Streams (8 kHz µ-law, converted to the plugin's
16 kHz). The gateway serves its routes, under
`/otacon-voice/twilio/<line id>/`:

- `answer`: the number's voice URL (POST). Allowlisted callers get the
  stream; everyone else, or anyone while the line is busy, gets `<Reject/>`.
- `status`: call status callbacks (POST). Calls the line places set it
  themselves; set it on the number too, so incoming calls report their end.
- `stream`: the media stream (WebSocket).

Twilio has to reach them: expose the path publicly (for example
`tailscale funnel --bg --set-path /otacon-voice/twilio https+insecure://127.0.0.1:18789/otacon-voice/twilio`)
and set `publicUrl` to the public URL of the line's routes. Webhooks are
checked with `X-Twilio-Signature` against `publicUrl`, so it must be exactly
what Twilio calls; streams carry a token of their own. On the Twilio number,
set the voice URL to `<publicUrl>/answer` and the status callback to
`<publicUrl>/status`, both POST.

How a phone's features map onto Twilio:

- Key presses: Twilio can't send them over a media stream, so a press
  redirects the call to `<Play digits>` and then a new stream. The voice
  model's session carries on; the audio pauses briefly while the stream is replaced.
- Hold, swap, a second line: each call has its own stream, and the line
  routes the voice model to the active one. A held call hears silence.
- Joining two lines (`connect_lines`): both calls are redirected into a
  Twilio conference that ends when either leaves; the assistant drops off.

## Listen-in

With `listen: { "to": "+1…" }` the agent gets `otacon_listen`. `start`
calls that number (only that one) from a Twilio line and plays both sides of
a call in progress into it: the other party and the voice model, mixed at
the line's pace, with a short spoken intro. It's listen-only: what the
listener says is dropped, and the voice model and the navigator don't know
about it. `stop`, or the listener hanging up, ends only the listening call;
the call carries on, and listening can start again. When the call ends, the
listening call is hung up. Calls on any line can be listened to; the
listening call needs a line that can place an extra call (`listen.line`,
default the first Twilio line), so it's off without one.

## Upgrading from 2.x

3.0 replaces the `otacon` block with `lines`. OpenClaw checks the config
against both the installed and the new plugin's schema, so install over a
2.x plugin fails whichever shape the config has. With the gateway stopped:

1. `openclaw plugins uninstall otacon-voice --force` (its 2.x config is still valid);
2. `openclaw plugins install @otacon-fleet/openclaw-otacon-voice@3 --force --accept-capabilities`
   (it stays off until configured);
3. write the config with `lines` (the old `otacon` block becomes
   `{ "id": …, "provider": "otacon", "url": …, "phoneId": … }`), then
   `openclaw plugins enable otacon-voice`.

## Third-party

`assets/silero_vad.onnx` is [Silero VAD](https://github.com/snakers4/silero-vad)
v5.1.2, MIT licensed (`assets/silero_vad.LICENSE`).

## Install

```sh
openclaw plugins install @otacon-fleet/openclaw-otacon-voice --accept-capabilities
```

then add `otacon-voice` to `plugins.allow`, set its config, and restart the
gateway (secrets resolve at start).

## Build and release

```sh
pnpm install && pnpm --filter @otacon-fleet/openclaw-otacon-voice test && (cd src/openclaw-voice && npm pack)   # local tarball
```

Releases go to npm as `@otacon-fleet/openclaw-otacon-voice` through
changesets (`pnpm changeset`, then the Version Packages PR); see
`docs/releasing.md`. End-to-end tests:
`tests/voice/README.md`.
