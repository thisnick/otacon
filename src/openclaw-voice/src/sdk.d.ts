// Types for the parts of the OpenClaw plugin SDK this plugin uses, matching
// OpenClaw 2026.12.18. The package keeps `openclaw` as an optional peer
// dependency (not installed at build time), and several subpaths
// (`realtime-voice`, `realtime-voice-provider`, `file-access-runtime`) ship
// JavaScript without `.d.ts` files, so these declarations stay minimal and
// aligned with the official SDK exports.

declare module "openclaw/plugin-sdk/plugin-entry" {
  import type { AgentToolResult } from "openclaw/plugin-sdk/tool-results";

  export interface PluginLogger {
    debug?(msg: string): void;
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
  }
  export interface OpenClawPluginToolContext {
    sessionKey?: string;
    sessionId?: string;
    agentId?: string;
    senderIsOwner?: boolean;
    messageChannel?: string;
    groupChannel?: string;
    groupSpace?: string;
    /** Out-of-band plugin-owned bindings attached by the run initiator. */
    toolBindings?: Readonly<Record<string, unknown>>;
  }
  export interface AnyAgentTool {
    name: string;
    label?: string;
    description: string;
    parameters: Record<string, unknown>;
    execute(toolCallId: string, params: any): Promise<AgentToolResult>;
  }
  export interface GatewayMethodOptions {
    params: any;
    respond(ok: boolean, payload?: unknown, error?: unknown): void;
  }
  export interface OpenClawPluginServiceContext {
    config: unknown;
    workspaceDir?: string;
    stateDir: string;
    logger: PluginLogger;
    serviceHealth?: { reportFailure(err: unknown): void; clearFailure(): void };
  }
  export interface AgentRuntime {
    /** @deprecated Implicit model default; do not use as a fallback. */
    defaults?: { provider: string; model: string };
    resolveAgentDir?(cfg: unknown, agentId: string): string;
    resolveAgentWorkspaceDir(cfg: unknown, agentId: string): string;
    resolveAgentIdentity(cfg: unknown, agentId: string): unknown;
    resolveThinkingDefault?(p: { cfg: unknown; provider: string; model: string }): string | undefined;
    [key: string]: unknown;
  }
  /** Opaque destination handle returned by api.runtime.system.captureSessionEventTarget. */
  export type SessionEventTarget = Readonly<Record<string, never>>;
  export interface SessionEventReceipt {
    id: string;
    cancel(): boolean;
    accepted: Promise<{ ok: true } | { ok: false; error?: string; cause?: unknown }>;
    settled: Promise<{
      status: "completed" | "failed" | "cancelled";
      error?: string;
      deliveryError?: string;
      delivered?: boolean;
      executionStarted?: boolean;
      previouslyCommitted?: boolean;
    }>;
  }
  export interface PluginRuntime {
    agent: AgentRuntime;
    system: {
      enqueueSystemEvent(text: string, opts: { sessionKey: string; agentId?: string; contextKey?: string }): boolean;
      captureSessionEventTarget?(agentId: string, sessionKey: string): Promise<SessionEventTarget>;
      enqueueSessionEvent?(
        text: string,
        opts: {
          agentId: string;
          sessionKey: string;
          contextKey?: string;
          expectedTarget?: SessionEventTarget;
          createIfMissing?: boolean;
          groupSpace?: string;
          groupParentId?: string;
          groupChannel?: string;
          abortSignal?: AbortSignal;
        },
      ): SessionEventReceipt;
      /** Removed in OpenClaw 2026.12; kept optional for older hosts. */
      requestHeartbeatNow?(opts?: { sessionKey?: string; agentId?: string; reason?: string; source?: string }): void;
    };
    [key: string]: unknown;
  }
  export interface OpenClawPluginApi {
    id: string;
    rootDir?: string;
    registrationMode: string;
    config: any;
    pluginConfig?: Record<string, unknown>;
    runtime: PluginRuntime;
    logger: PluginLogger;
    /** The managed plugin instance's lifecycle; absent on hosts without one. */
    lifecycle?: { signal?: AbortSignal; runInBackgroundContext?<T>(run: () => T): T };
    registerTool(
      factory: AnyAgentTool | ((ctx: OpenClawPluginToolContext) => AnyAgentTool | AnyAgentTool[] | null | undefined),
      opts?: { name?: string; names?: string[]; optional?: boolean },
    ): void;
    registerGatewayMethod(
      method: string,
      handler: (opts: GatewayMethodOptions) => void | Promise<void>,
      opts?: { scope?: string },
    ): void;
    registerService(service: {
      id: string;
      start(ctx: OpenClawPluginServiceContext): void | Promise<void>;
      stop?(ctx: OpenClawPluginServiceContext): void | Promise<void>;
    }): void;
    /** HTTP routes on the gateway; auth "plugin": the plugin checks requests itself. */
    registerHttpRoute(params: {
      path: string;
      auth: "gateway" | "plugin";
      match?: "exact" | "prefix";
      handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<boolean | void> | boolean | void;
      handleUpgrade?: (
        req: import("node:http").IncomingMessage,
        socket: import("node:stream").Duplex,
        head: Buffer,
      ) => Promise<boolean | void> | boolean | void;
    }): void;
  }
  export function definePluginEntry(opts: {
    id: string;
    name: string;
    description: string;
    configSchema?: { parse(value: unknown): unknown };
    register(api: OpenClawPluginApi): void;
  }): unknown;
}

declare module "openclaw/plugin-sdk/routing" {
  export function normalizeAgentId(id: string): string;
  export function parseAgentSessionKey(key: string): { agentId: string; rest: string } | null;
}

declare module "openclaw/plugin-sdk/file-access-runtime" {
  /** Reads confined to rootDir */
  export function root(rootDir: string): Promise<{ readText(file: string): Promise<string> }>;
}

declare module "openclaw/plugin-sdk/secret-ref-runtime" {
  /** Values of SecretRefs ({ source, provider, id }), keyed by ref. */
  export function resolveSecretRefValues(refs: unknown[], options: { config: unknown; env?: NodeJS.ProcessEnv }): Promise<Map<string, unknown>>;
}

declare module "openclaw/plugin-sdk/session-store-runtime" {
  export function canonicalizeMainSessionAlias(p: { cfg: unknown; agentId: string; sessionKey: string }): string;
  export function readRecentUserAssistantTextForSession(p: {
    agentId: string;
    sessionKey: string;
    limit?: number;
    preferUpstreamUserText?: boolean;
  }): Promise<Array<{ role: "user" | "assistant"; text: string; timestamp?: number }>>;
}

declare module "openclaw/plugin-sdk/tool-results" {
  export interface AgentToolResult<T = unknown> {
    content: { type: "text"; text: string }[];
    details: T;
  }
  export function jsonResult(payload: unknown): AgentToolResult;
}

declare module "openclaw/plugin-sdk/realtime-voice" {
  export type RealtimeVoiceAudioFormat =
    | { encoding: "g711_ulaw"; sampleRateHz: 8000; channels: 1 }
    | { encoding: "pcm16"; sampleRateHz: 24000; channels: 1 };
  export const REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ: RealtimeVoiceAudioFormat;
  export const REALTIME_VOICE_AGENT_CONSULT_TOOL: RealtimeToolSpec;
  export const REALTIME_VOICE_AGENT_CONSULT_TOOL_NAME: string;

  export interface RealtimeToolSpec {
    type: "function";
    name: string;
    description: string;
    parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  }
  export interface ResolvedProvider {
    provider: { id: string; [key: string]: unknown };
    providerConfig: Record<string, unknown>;
    capabilities?: unknown;
  }
  export function resolveConfiguredRealtimeVoiceProviderAsync(p: {
    configuredProviderId?: string;
    providerConfigs?: Record<string, unknown>;
    cfg: unknown;
    agentId?: string;
    surface?: string;
    useProviderDefaultModel?: boolean;
  }): Promise<ResolvedProvider>;

  export interface ToolCallEvent {
    itemId?: string;
    callId?: string;
    name: string;
    args: any;
  }
  export interface BridgeSession {
    connect(): Promise<void>;
    sendAudio(audio: Buffer): void;
    sendUserMessage(text: string): void;
    submitToolResult(
      callId: string,
      result: unknown,
      options?: { willContinue?: boolean; suppressResponse?: boolean },
    ): void | Promise<void>;
    handleBargeIn(options?: { audioPlaybackActive?: boolean; force?: boolean }): void;
    acknowledgeMark(name?: string): void;
    close(options?: { disposition?: "detach" }): void | Promise<void>;
    /**
     * The provider's own bridge. Not part of the documented SDK: call.ts uses
     * it, guarded, for notes the model doesn't reply to (OpenAI's sendEvent),
     * for tool-result continuation, as the stock voice-call plugin does, and to
     * see whether quiet tool results are allowed (the session throws on
     * suppressResponse when supportsToolResultSuppression is false, as on
     * Google Live).
     */
    readonly bridge?: {
      sendEvent?(event: unknown): void;
      supportsToolResultContinuation?: boolean;
      supportsToolResultSuppression?: boolean;
    };
  }
  export function createRealtimeVoiceBridgeSession(p: {
    provider: ResolvedProvider["provider"];
    providerConfig: Record<string, unknown>;
    capabilities?: unknown;
    cfg?: unknown;
    agentId?: string;
    audioFormat?: RealtimeVoiceAudioFormat;
    instructions?: string;
    tools?: RealtimeToolSpec[];
    markStrategy?: "transport" | "ack-immediately" | "ignore";
    interruptResponseOnInputAudio?: boolean;
    audioSink: {
      isOpen?(): boolean;
      sendAudio(audio: Buffer, metadata?: { itemId?: string }): void;
      clearAudio?(reason?: string): void;
      sendMark?(name: string, ack?: () => void): void;
      getPlaybackState?(): { itemId: string; audioEndMs: number }[];
    };
    onTranscript?(role: "user" | "assistant", text: string, isFinal: boolean): void;
    onToolCall?(ev: ToolCallEvent, session: BridgeSession): void | Promise<void>;
    onResponseDone?(outcome: { status: string; responseId?: string; message?: string }): void;
    onReady?(session: BridgeSession): void;
    onError?(err: Error): void;
    onClose?(reason: string): void;
  }): BridgeSession;

  export function consultRealtimeVoiceAgent(p: Record<string, unknown>): Promise<{ text: string; yielded?: true }>;
  export function resolveRealtimeVoiceAgentConsultToolsAllow(policy: string): string[] | undefined;
  export function buildRealtimeVoiceAgentConsultWorkingResponse(audience: string): unknown;
}

declare module "openclaw/plugin-sdk/realtime-voice-provider" {
  export function createStreamingPcmResampler(
    inRate: number,
    outRate: number,
  ): { process(chunk: Buffer): Buffer; flush(): Buffer };
}
