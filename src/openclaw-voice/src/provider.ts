// The realtime-voice provider at its public boundary: createBridge and the
// request the SDK hands it.

import type { RealtimeVoiceAudioFormat, ResolvedProvider } from "openclaw/plugin-sdk/realtime-voice";

type Provider = ResolvedProvider["provider"];
type BridgeRequest = Record<string, unknown> & { audioFormat?: RealtimeVoiceAudioFormat };

/**
 * `provider`, with each createBridge request's audio format copied into a
 * plain object (encoding, sample rate, channels).
 *
 * OpenClaw 2026.11.1 wrapped the entire createBridge request (including
 * audioFormat) in a lifecycle-owned Proxy inside managed plugin instances,
 * which caused GPT-Live's media Worker (`workerData`) to fail with
 * DataCloneError. OpenClaw 2026.12 narrowed wrapping to the callbacks object,
 * and copying the three scalar fields here stays a cheap safeguard while
 * leaving config, callbacks, tools, and consult untouched for SDK ownership.
 */
export function withCloneableAudioFormat(provider: Provider): Provider {
  const createBridge = provider.createBridge;
  if (typeof createBridge !== "function") return provider;
  return {
    ...provider,
    createBridge(request: BridgeRequest) {
      const f = request.audioFormat;
      if (!f) return createBridge.call(provider, request);
      return createBridge.call(provider, { ...request, audioFormat: { encoding: f.encoding, sampleRateHz: f.sampleRateHz, channels: f.channels } });
    },
  };
}
