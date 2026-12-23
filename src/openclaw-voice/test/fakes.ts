import { AsyncResource } from "node:async_hooks";
// Test doubles: an otacon link without a socket, a realtime SDK whose
// sessions record what they're sent, and a speech detector with a dial.

import type { SessionEventReceipt, SessionEventTarget } from "openclaw/plugin-sdk/plugin-entry";
import type { BridgeSession } from "openclaw/plugin-sdk/realtime-voice";
import type { RealtimeSdk, SpeechDetectorLike } from "../src/call.js";
import type { SessionKeySdk } from "../src/session.js";
import { parseConfig, type OtaconVoiceConfig } from "../src/config.js";
import { OtaconLink, type OtaconCall } from "../src/otacon.js";

export const logs: string[] = [];
export const logger = {
  info: (m: string) => void logs.push(m),
  warn: (m: string) => void logs.push(m),
  error: (m: string) => void logs.push(m),
  debug() {},
};

export const tick = () => new Promise<void>((r) => setImmediate(r));

export async function settle(n = 5) {
  for (let i = 0; i < n; i++) await tick();
}

type Handler = (type: string, fields: Record<string, any>) => any;

/** OtaconLink with commands answered by `handler` and call events emitted by the test. */
export class FakeLink extends OtaconLink {
  cmds: { type: string; fields: Record<string, any> }[] = [];
  sent: Buffer[] = [];
  markCount = 0;
  clears = 0;
  handler: Handler = () => ({});

  constructor() {
    super({ url: "https://otacon.test:8080", phoneId: "phone-test", takeover: false, logger });
    this.open = true;
  }

  override start() {}
  override stop() {}

  override async cmd(type: string, fields: Record<string, any> = {}): Promise<any> {
    this.cmds.push({ type, fields });
    return this.handler(type, fields);
  }

  override sendAudio(pcm: Buffer) {
    this.sent.push(pcm);
  }

  override async mark(): Promise<boolean> {
    this.markCount++;
    return false;
  }

  override async clear(): Promise<number> {
    this.clears++;
    return 0;
  }

  types() {
    return this.cmds.map((c) => c.type);
  }

  /** Emit a call event, the way otacon's socket would. */
  call(type: "call.incoming" | "call.state" | "call.ended", call: Partial<OtaconCall> & { id: string }, reason?: string) {
    const full = {
      number: null,
      direction: "outgoing",
      state: "active",
      conference: false,
      startedAt: 0,
      ...this.calls.get(call.id),
      ...call,
    } as OtaconCall;
    if (type === "call.ended") this.calls.delete(call.id);
    else this.calls.set(call.id, full);
    this.emit("call", { type, call: full, reason });
  }
}

export class FakeSession implements BridgeSession {
  audioIn: Buffer[] = [];
  userMessages: string[] = [];
  toolResults: { callId: string; result: any; options?: { suppressResponse?: boolean; willContinue?: boolean } }[] = [];
  closed = false;
  /** Events sent through the provider bridge (call.ts's silent notes). */
  bridgeEvents: any[] = [];
  /** Whether the bridge takes interim ("working") tool results. */
  continuation = true;
  /** Whether the bridge exposes the provider's raw events (OpenAI does; Google Live doesn't). */
  rawEvents = true;
  /** Whether the bridge can suppress the reply to a tool result (Google Live's can't). */
  suppression = true;
  get bridge() {
    return {
      ...(this.rawEvents ? { sendEvent: (e: unknown) => void this.bridgeEvents.push(e) } : {}),
      supportsToolResultContinuation: this.continuation,
      supportsToolResultSuppression: this.suppression,
    };
  }
  /** Text of the silent notes the model got. */
  get notes(): string[] {
    return this.bridgeEvents.map((e) => e.item?.content?.[0]?.text ?? "");
  }

  /** Like a real session's socket: events arrive in the async context it was created in. */
  private ctx = new AsyncResource("fake-realtime-session");
  constructor(public params: any) {}

  async connect() {}
  sendAudio(b: Buffer) {
    this.audioIn.push(b);
  }
  sendUserMessage(t: string) {
    this.userMessages.push(t);
  }
  submitToolResult(callId: string, result: unknown, options?: { suppressResponse?: boolean; willContinue?: boolean }) {
    // As OpenClaw's session does for a bridge that can't suppress replies.
    if (options?.suppressResponse && !this.suppression) throw new Error("Realtime provider does not support suppressed tool results");
    this.toolResults.push({ callId, result, options });
  }
  handleBargeIn() {}
  acknowledgeMark() {}
  close() {
    this.closed = true;
  }

  /** The model calls a tool; resolves when the plugin has handled it. */
  async tool(name: string, args: Record<string, unknown> = {}) {
    await this.ctx.runInAsyncScope(() => this.params.onToolCall({ name, args, callId: `${name}-${this.toolResults.length}` }, this));
    return this.toolResults[this.toolResults.length - 1];
  }

  /** The model speaks. */
  speak(pcm: Buffer) {
    this.params.audioSink.sendAudio(pcm, { itemId: "item-1" });
  }

  transcript(role: "user" | "assistant", text: string) {
    this.params.onTranscript(role, text, true);
  }
}

export const fakeSecrets: Record<string, string> = {};

/** The agent's identity and workspace files for the agent-context tests. */
export const fakeWorkspace: { identity: Record<string, string>; files: Record<string, string> } = {
  identity: {},
  files: {},
};
export const fakeAgentContext = {
  resolveAgentIdentity: () => fakeWorkspace.identity,
  resolveAgentWorkspaceDir: () => "/workspace",
  workspaceRoot: async () => ({
    readText: async (f: string) => {
      if (!(f in fakeWorkspace.files)) throw new Error(`no ${f}`);
      return fakeWorkspace.files[f];
    },
  }),
};

/** The SDK's routing helpers, as they behave (checked against 2026.12.18). */
export const fakeSessionKeys: SessionKeySdk = {
  normalizeAgentId: (id) => id.trim().toLowerCase(),
  parseAgentSessionKey: (key) => {
    const m = /^agent:([^:]+):(.+)$/i.exec(key.trim());
    return m ? { agentId: m[1].toLowerCase(), rest: m[2] } : null;
  },
  canonicalizeMainSessionAlias: ({ cfg, sessionKey }) =>
    (cfg as any)?.session?.scope === "global" && /^agent:[^:]+:main$/.test(sessionKey) ? "global" : sessionKey,
};

export function fakeSdk() {
  const sessions: FakeSession[] = [];
  const consults: Record<string, any>[] = [];
  const sdk: RealtimeSdk = {
    consultTool: { type: "function", name: "openclaw_agent_consult", description: "", parameters: { type: "object", properties: {} } },
    consultToolName: "openclaw_agent_consult",
    audioFormat: { encoding: "pcm16", sampleRateHz: 24000, channels: 1 },
    resolveProvider: async () => ({ provider: { id: "fake" }, providerConfig: {} }),
    createSession: (params) => {
      const s = new FakeSession(params);
      sessions.push(s);
      return s;
    },
    consult: async (p) => {
      consults.push(p);
      return { text: "Nick prefers 7:30." };
    },
    consultToolsAllow: () => undefined,
    resampler: () => ({ process: (b: Buffer) => b }),
    sessionKeys: fakeSessionKeys,
    // SecretRefs { source: "store", id } resolve from fakeSecrets.
    resolveSecretRefs: async (refs: unknown[]) => new Map(refs.map((r: any, i) => [String(i), fakeSecrets[r?.id]])),
    workspaceRoot: fakeAgentContext.workspaceRoot,
  };
  return { sdk, sessions, consults };
}

/** A detector that reports `prob` and `rms` for every 32 ms window (1024 bytes) pushed. */
export class FakeDetector implements SpeechDetectorLike {
  prob = 0;
  /** Loudness: music-level by default */
  rms = 0.05;
  windows = 0;
  resets = 0;
  push(pcm: Buffer, onWindow: (p: number, rms: number) => void) {
    for (let i = 0; i + 1024 <= pcm.length; i += 1024) {
      this.windows++;
      onWindow(this.prob, this.rms);
    }
  }
  reset() {
    this.resets++;
  }
}

export function config(extra: Record<string, unknown> = {}): OtaconVoiceConfig {
  const { config } = parseConfig({ lines: [{ id: "sim", provider: "otacon", url: "https://otacon.test:8080", phoneId: "phone-test" }], ...extra });
  return config!;
}

export interface RecordedSessionEvent {
  text: string;
  agentId: string;
  sessionKey: string;
  contextKey?: string;
  expectedTarget?: SessionEventTarget;
  createIfMissing?: boolean;
  groupChannel?: string;
  groupSpace?: string;
}

export function fakeApi(opts: { mode?: "modern" | "legacy" } = {}) {
  const mode = opts.mode ?? "modern";
  /** All reported call texts (session events on modern hosts, system events on legacy/passive paths). */
  const events: { text: string; sessionKey: string; agentId?: string; contextKey?: string }[] = [];
  const passiveEvents: { text: string; sessionKey: string; agentId?: string; contextKey?: string }[] = [];
  const sessionEvents: RecordedSessionEvent[] = [];
  const capturedTargets: { agentId: string; sessionKey: string; target: SessionEventTarget }[] = [];
  const wakes: unknown[] = [];
  const knownTargets = new WeakSet<object>();

  const system: Record<string, unknown> = {
    enqueueSystemEvent: (text: string, o: { sessionKey: string; agentId?: string; contextKey?: string }) => {
      const rec = { text, sessionKey: o.sessionKey, agentId: o.agentId, contextKey: o.contextKey };
      passiveEvents.push(rec);
      events.push(rec);
      return true;
    },
  };
  if (mode === "modern") {
    system.captureSessionEventTarget = async (agentId: string, sessionKey: string): Promise<SessionEventTarget> => {
      const target = Object.freeze({});
      knownTargets.add(target);
      capturedTargets.push({ agentId, sessionKey, target });
      return target;
    };
    system.enqueueSessionEvent = (
      text: string,
      o: {
        agentId: string;
        sessionKey: string;
        contextKey?: string;
        expectedTarget?: SessionEventTarget;
        createIfMissing?: boolean;
        groupChannel?: string;
        groupSpace?: string;
      },
    ): SessionEventReceipt => {
      if (o.expectedTarget && !knownTargets.has(o.expectedTarget)) {
        throw new Error("Session event target was not captured by this runtime");
      }
      sessionEvents.push({ text, ...o });
      events.push({ text, sessionKey: o.sessionKey, agentId: o.agentId, contextKey: o.contextKey });
      wakes.push(o);
      return {
        id: `evt-${sessionEvents.length}`,
        cancel: () => false,
        accepted: Promise.resolve({ ok: true as const }),
        settled: Promise.resolve({ status: "completed" as const, delivered: true, executionStarted: true }),
      };
    };
  } else {
    system.requestHeartbeatNow = (o: unknown) => void wakes.push(o);
  }

  return {
    events,
    passiveEvents,
    sessionEvents,
    capturedTargets,
    wakes,
    api: {
      id: "otacon-voice",
      rootDir: "/",
      registrationMode: "full",
      config: {},
      pluginConfig: {},
      logger,
      runtime: {
        agent: {
          defaults: { provider: "openai", model: "test-model" },
          resolveAgentIdentity: fakeAgentContext.resolveAgentIdentity,
          resolveAgentWorkspaceDir: fakeAgentContext.resolveAgentWorkspaceDir,
        },
        system,
      },
      registerTool() {},
      registerGatewayMethod() {},
      registerService() {},
    } as any,
  };
}

/** 32 ms of 16 kHz audio */
export const frame = (v = 1000) => Buffer.alloc(1024, v & 0xff);

/** A decision model whose answers the test sets; records each request's state. */
export class FakeDecisions {
  states: any[] = [];
  answer: { action: string; p?: number; key?: string; reason?: string } = { action: "wait" };
  async decide(state: unknown) {
    this.states.push(state);
    const { action, p = 0.95, key, reason = "goal_done" } = this.answer;
    const probs = (choice: string, all: string[]) => Object.fromEntries(all.map((c) => [c, c === choice ? p : (1 - p) / (all.length - 1)]));
    return {
      action: { choice: action, probabilities: probs(action, ["wait", "press", "hand_off", "hang_up"]) },
      key: { choice: key ?? "none", probabilities: probs(key ?? "none", ["1", "2", "3", "none"]) },
      hang_up_reason: { choice: reason, probabilities: probs(reason, ["goal_done", "no_way", "hold_limit", "neither"]) },
    };
  }
}

/** A live transcriber the test drives. */
export class FakeTranscriber {
  audio: Buffer[] = [];
  closed = false;
  handlers?: { onText(delta: string): void; onError(err: Error): void };
  open = (h: { onText(delta: string): void; onError(err: Error): void }) => {
    this.handlers = h;
    return { send: (b: Buffer) => void this.audio.push(b), close: () => void (this.closed = true) };
  };
  say(text: string) {
    this.handlers?.onText(text);
  }
}
