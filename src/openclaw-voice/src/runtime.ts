// The plugin's long-lived side: the configured phone lines (otacon phones,
// Twilio numbers), each with at most one call mission at a time, inbound
// call screening, and reporting call outcomes back to the agent session
// that asked for the call.

import { AsyncResource } from "node:async_hooks";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { CallMission, type CallContext, type MenuDeps, type MissionReport, type Party, type RealtimeSdk, type SpeechDetectorLike } from "./call.js";
import { isE164, type Contact, type LineConfig, type OtaconVoiceConfig } from "./config.js";
import type { LineLink } from "./line.js";
import { OtaconLink } from "./otacon.js";
import { TwilioLine } from "./twilio.js";
import { openRouterDecisions } from "./navigator.js";
import { formatReport, formatSavedReport } from "./report.js";
import { earlierCallFromReport, earlierCallFromSaved, formatConsultContext, formatRecentContext, isOwnerNumber, type EarlierCall, type SessionText } from "./recent.js";
import { openAiLiveTranscriber } from "./transcriber.js";
import { SpeechDetector } from "./vad.js";

export interface StartCall {
  to: string;
  name?: string;
  brief: string;
  /** People the assistant may bring in, beyond the configured contacts */
  contacts?: Contact[];
  agentId: string;
  requesterSessionKey?: string;
  /** The session to run the call in (default: config.sessionScope) */
  sessionKey?: string;
  /** Longest hold before the navigator hangs up (default: config.holdCapSeconds; at most maxCallSeconds) */
  holdLimitSeconds?: number;
  /** The line to call from (default: config.defaultLine) */
  line?: string;
  /** Group conversation facts from the initiating tool turn, forwarded on wake */
  groupChannel?: string;
  groupSpace?: string;
}

type SessionEventTarget = Awaited<
  ReturnType<NonNullable<OpenClawPluginApi["runtime"]["system"]["captureSessionEventTarget"]>>
>;

/** Captured routing state for delivering a call's final report back to its session. */
interface ReportDelivery {
  target?: Promise<SessionEventTarget | undefined>;
  createIfMissing?: boolean;
  groupChannel?: string;
  groupSpace?: string;
}

/** One configured line: its link, its speech detector, its call. */
interface Slot {
  config: LineConfig;
  link?: LineLink;
  detector: SpeechDetectorLike | null;
  mission?: CallMission;
}

export class OtaconVoiceRuntime {
  private slots = new Map<string, Slot>();
  /**
   * The plugin service's async context, from start(). A call an agent places
   * runs in it, not in the agent turn that called the tool: OpenClaw closes
   * a turn's async work scope when the turn ends, and the call's consults
   * would then fail ("Async work scope is closed").
   */
  private home?: AsyncResource;
  private recent: MissionReport[] = [];
  private reportDeliveries = new Map<string, ReportDelivery>();

  constructor(
    private api: OpenClawPluginApi,
    private config: OtaconVoiceConfig,
    private sdk: RealtimeSdk,
    /** Tests pass links by line id; transcriptsDir is where finished calls are saved */
    private deps: {
      links?: Record<string, LineLink>;
      createDetector?: () => Promise<SpeechDetectorLike | null>;
      menu?: MenuDeps;
      transcriptsDir?: string;
    } = {},
  ) {
    for (const line of config.lines) this.slots.set(line.id, { config: line, detector: null });
    this.createDetector = deps.createDetector ?? (() => SpeechDetector.create());
    this.menu = deps.menu;
  }

  /** A line's link (tests, the Twilio routes). */
  link(id = this.config.defaultLine): LineLink | undefined {
    return this.slots.get(id)?.link;
  }

  /** The Twilio line with this id, for its routes. */
  twilio(id: string): TwilioLine | undefined {
    const link = this.slots.get(id)?.link;
    return link instanceof TwilioLine ? link : undefined;
  }

  private async createLink(line: LineConfig): Promise<LineLink | undefined> {
    const given = this.deps.links?.[line.id];
    if (given) return given;
    if (line.provider === "otacon") return new OtaconLink({ url: line.url, phoneId: line.phoneId, takeover: line.takeover, logger: this.api.logger });
    const authToken = await this.secret(line.authToken);
    if (!authToken) {
      this.api.logger.warn(`[otacon-voice] line ${line.id}: no Twilio auth token (authToken); the line is off`);
      return undefined;
    }
    return new TwilioLine({
      id: line.id,
      accountSid: line.accountSid,
      authToken,
      fromNumber: line.fromNumber,
      publicUrl: line.publicUrl,
      ringTimeoutSeconds: this.config.ringTimeoutSeconds,
      logger: this.api.logger,
    });
  }

  private createDetector: () => Promise<SpeechDetectorLike | null>;
  /** The phone-menu navigator for agent-placed calls; absent when it's off. */
  private menu?: MenuDeps;

  async start() {
    this.home = new AsyncResource("otacon-voice.call");
    this.menu ??= await this.buildMenu();
    for (const slot of this.slots.values()) {
      // One detector per line: it keeps state, and lines can have calls at once.
      slot.detector = await this.createDetector().catch(() => null);
      slot.link = await this.createLink(slot.config);
      if (!slot.link) continue;
      slot.link.screen = (number) => this.takes(slot, number);
      if (slot.link.runIn) slot.link.runIn = (fn) => this.run(fn);
      slot.link.on("call", (msg) => this.onCall(slot, msg));
      slot.link.start();
    }
    if ([...this.slots.values()].some((s) => !s.detector))
      this.api.logger.warn("[otacon-voice] speech detector unavailable (onnxruntime-node); the phone-menu navigator won't time holds");
  }

  /**
   * Run detached work for this plugin instance in OpenClaw's background
   * context when the host has one. A context captured in start() can belong
   * to a config reload whose work OpenClaw has since released; agent runs
   * started from it are refused with GatewayDrainingError.
   */
  private run<T>(fn: () => T): T {
    const lifecycle = this.api.lifecycle;
    if (lifecycle?.runInBackgroundContext) return lifecycle.runInBackgroundContext(fn);
    return this.home ? this.home.runInAsyncScope(fn) : fn();
  }

  /** The lines, for logs and the tool description. */
  get lines(): { id: string; provider: string; number?: string; label: string }[] {
    return [...this.slots.values()].map((s) => ({
      id: s.config.id,
      provider: s.config.provider,
      number: s.config.number,
      label: s.link?.label ?? s.config.id,
    }));
  }

  /**
   * The navigator's decision model and live transcriber, from the keys in
   * the plugin config (strings or SecretRefs). Resolved once at start; off
   * without them.
   */
  private async buildMenu(): Promise<MenuDeps | undefined> {
    const m = this.config.menu;
    if (!m.enabled) return undefined;
    const log = this.api.logger;
    const decisionsKey = await this.secret(m.decisions.apiKey);
    if (!decisionsKey) {
      log.info("[otacon-voice] phone-menu navigator off: no OpenRouter key (menu.decisions.apiKey)");
      return undefined;
    }
    // The live transcript uses the realtime voice model's OpenAI key unless it has its own.
    const sttKey =
      (await this.secret(m.transcription.apiKey)) ??
      (await this.secret(this.config.realtime.providers.openai?.apiKey)) ??
      (process.env.OPENAI_API_KEY?.trim() || undefined);
    if (!sttKey) {
      log.info("[otacon-voice] phone-menu navigator off: no OpenAI key for the live transcript");
      return undefined;
    }
    log.info(`[otacon-voice] phone-menu navigator on (${m.decisions.model}; ${m.transcription.model}, delay ${m.transcription.delay})`);
    const decisions = openRouterDecisions({ apiKey: decisionsKey, model: m.decisions.model });
    return {
      decisions,
      openTranscriber: (handlers) =>
        openAiLiveTranscriber({
          apiKey: sttKey,
          model: m.transcription.model,
          delay: m.transcription.delay,
          prompt: "A phone call: an automated phone menu, hold messages, or a person.",
          ...handlers,
        }),
    };
  }

  /** A config secret: a plain string, or a SecretRef resolved by OpenClaw. */
  private async secret(value: unknown): Promise<string | undefined> {
    if (typeof value === "string") return value.trim() || undefined;
    if (!value || typeof value !== "object") return undefined;
    try {
      const values = await this.sdk.resolveSecretRefs([value], { config: this.api.config });
      const v = [...values.values()][0];
      return typeof v === "string" && v.trim() ? v.trim() : undefined;
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] couldn't resolve a secret: ${String(err).slice(0, 160)}`);
      return undefined;
    }
  }

  stop() {
    for (const slot of this.slots.values()) {
      slot.mission?.finish("ended_by_agent", "The gateway stopped.");
      slot.link?.stop();
    }
  }

  private busy(slot: Slot) {
    return Boolean(slot.mission && !slot.mission.status.ended);
  }

  /** Missions under way, newest first. */
  private live(): CallMission[] {
    return [...this.slots.values()].flatMap((s) => (s.mission && this.busy(s) ? [s.mission] : [])).reverse();
  }

  status(missionId?: string) {
    const all = [...this.slots.values()].flatMap((s) => (s.mission ? [s.mission] : []));
    const m = missionId ? all.find((x) => x.id === missionId) : (this.live()[0] ?? all.at(-1));
    if (m) return m.status;
    const r = this.recent.find((r) => r.missionId === missionId);
    return r ? { missionId: r.missionId, ended: true, outcome: r.outcome, summary: r.summary } : null;
  }

  async startCall(req: StartCall): Promise<{ missionId: string }> {
    const id = req.line ?? this.config.defaultLine;
    const slot = this.slots.get(id);
    if (!slot) throw new Error(`no line ${id}; lines: ${[...this.slots.keys()].join(", ")}`);
    if (!slot.link?.open) throw new Error(`line ${id} isn't connected`);
    if (this.busy(slot)) throw new Error(`a call is already in progress on line ${id}`);
    if (!isE164(req.to)) throw new Error("`to` must be an E.164 number like +15551234567");
    const reportTarget = this.reportTargetKey(req.agentId, req.requesterSessionKey);
    // Capture the originating session target before detaching into the call's
    // background context, so OpenClaw keeps its generation, delivery route, and
    // caller authority when the call ends minutes later.
    const capturedTarget = await this.captureReportTarget(reportTarget.agentId, reportTarget.sessionKey);
    if (!slot.link?.open) throw new Error(`line ${id} isn't connected`);
    if (this.busy(slot)) throw new Error(`a call is already in progress on line ${id}`);
    const contacts = [...this.config.contacts, ...(req.contacts ?? [])];
    const known = contacts.find((c) => c.number === req.to);
    const party: Party = { name: req.name?.trim() || known?.name || req.to, number: req.to, role: "primary" };
    const mission = this.newMission(slot, {
      direction: "outbound",
      party,
      brief: req.brief,
      contacts,
      agentId: req.agentId,
      requesterSessionKey: req.requesterSessionKey,
      sessionKey: req.sessionKey,
      holdLimitSeconds:
        req.holdLimitSeconds === undefined ? undefined : Math.min(Math.max(10, Math.round(req.holdLimitSeconds)), this.config.maxCallSeconds),
      menu: this.menu,
    });
    this.reportDeliveries.set(mission.id, {
      target: capturedTarget ? Promise.resolve(capturedTarget) : undefined,
      createIfMissing: !req.requesterSessionKey,
      groupChannel: req.groupChannel,
      groupSpace: req.groupSpace,
    });
    this.run(() => mission.start());
    return { missionId: mission.id };
  }

  /**
   * Listen-in: call config.listen.to from a line that can (Twilio) and play
   * the call into it; "stop" hangs that up. The call itself carries on.
   */
  async listen(action: "start" | "stop", missionId?: string): Promise<{ listening: boolean; note: string }> {
    const live = this.live();
    const m = missionId ? live.find((x) => x.id === missionId) : live[0];
    if (!m) throw new Error(missionId ? `no call ${missionId} in progress` : "no call in progress");
    if (action === "stop") {
      this.run(() => m.stopListeners());
      return { listening: false, note: "Hung up the listening call; the call carries on." };
    }
    const cfg = this.config.listen;
    if (!cfg) throw new Error("listen-in isn't configured (listen.to)");
    const slot = [...this.slots.values()].find((s) => (cfg.line ? s.config.id === cfg.line : true) && s.link?.listen && s.link.open);
    if (!slot?.link?.listen) throw new Error("no line can place the listening call right now");
    const status = m.status;
    const intro = `Listening to the call with ${status.party.name}.`;
    const listener = await this.run(() => slot.link!.listen!(cfg.to, intro));
    this.run(() => m.addListener(this.config.ownerName, listener));
    return { listening: true, note: `Calling ${this.config.ownerName} to listen in. Hanging up ends only the listening call.` };
  }

  /** For otacon_line: an action on the call a live consult is bound to. */
  async lineAction(missionId: string, action: string, args: Record<string, unknown>): Promise<unknown> {
    const m = this.live().find((x) => x.id === missionId);
    if (!m) return { error: `call ${missionId} isn't in progress` };
    return this.run(() => m.lineAction(action, args));
  }

  endCall(missionId?: string) {
    const live = this.live();
    const m = missionId ? live.find((x) => x.id === missionId) : live.length === 1 ? live[0] : undefined;
    if (!m) return false;
    void this.run(() => m.finish("ended_by_agent", "Ended at the agent's request.", { lastWords: true }));
    return true;
  }

  private newMission(slot: Slot, o: {
    direction: "outbound" | "inbound";
    party: Party;
    brief?: string;
    contacts: Contact[];
    agentId: string;
    requesterSessionKey?: string;
    sessionKey?: string;
    holdLimitSeconds?: number;
    menu?: MenuDeps;
    inboundCallId?: string;
  }) {
    const mission = new CallMission({
      api: this.api,
      config: this.config,
      link: slot.link!,
      line: { id: slot.config.id, number: slot.config.number },
      sdk: this.sdk,
      detector: slot.detector,
      ...o,
      onEnd: (report) => this.onMissionEnd(report),
      runInBackground: (fn) => this.run(fn),
      callContext: () => this.callContext(o.party, o.agentId, o.requesterSessionKey),
    });
    slot.mission = mission;
    return mission;
  }

  /**
   * What a call starts with (recent.ts). The voice recap: earlier calls with
   * the number and, when the caller is the owner, the latest messages of the
   * session the call reports to. The first consult gets those messages too.
   * Other callers never see the owner's messages. One read serves both.
   */
  private async callContext(party: Party, agentId: string, requesterSessionKey?: string): Promise<CallContext> {
    const voice = this.config.realtime.recentContext;
    const consulting = this.config.toolPolicy !== "none" ? this.config.consultRecentMessages : 0;
    if (!party.number || (!voice.enabled && !consulting)) return {};
    const owner = isOwnerNumber(this.api.config, party.number);
    const limit = Math.max(voice.enabled ? voice.maxMessages : 0, consulting);
    const [calls, messages] = await Promise.all([
      voice.enabled ? this.earlierCalls(party.number) : Promise.resolve([] as EarlierCall[]),
      owner && requesterSessionKey && limit && this.sdk.recentSessionText
        ? this.sdk.recentSessionText({ agentId, sessionKey: requesterSessionKey, limit }).catch((): SessionText[] => [])
        : Promise.resolve([] as SessionText[]),
    ]);
    const now = Date.now();
    const { ownerName } = this.config;
    return {
      voice: voice.enabled ? formatRecentContext({ calls, messages: messages.slice(-voice.maxMessages), ownerName, now }) : undefined,
      consult: consulting ? formatConsultContext({ messages: messages.slice(-consulting), ownerName, now }) : undefined,
    };
  }

  /** The last three calls with a number, newest first: from the saved reports, else from memory. */
  private async earlierCalls(number: string): Promise<EarlierCall[]> {
    const dir = this.deps.transcriptsDir;
    if (!dir) return this.recent.filter((r) => r.party.number === number).slice(0, 3).map(earlierCallFromReport);
    const names = (await readdir(dir).catch(() => [] as string[])).filter((f) => /^\d{4}-\d{2}-\d{2}-oc_[0-9a-f]+\.txt$/.test(f));
    const files = await Promise.all(
      names.map(async (f) => ({ f, t: await stat(join(dir, f)).then((s) => s.mtimeMs, () => 0) })),
    );
    const calls: EarlierCall[] = [];
    // The newest reports only: a recap is about the last few calls.
    for (const { f, t } of files.sort((a, b) => b.t - a.t).slice(0, 40)) {
      const call = earlierCallFromSaved(await readFile(join(dir, f), "utf8").catch(() => ""), t, number);
      if (call) calls.push(call);
      if (calls.length === 3) break;
    }
    return calls;
  }

  /** Whether a line takes an incoming call now. */
  private takes(slot: Slot, number: string | null) {
    return this.config.inboundPolicy === "allowlist" && Boolean(number) && this.config.allowFrom.includes(number!) && !this.busy(slot);
  }

  /** Inbound: answer allowlisted callers; leave everyone else ringing (a Twilio line rejects them). */
  private onCall(slot: Slot, msg: any) {
    if (msg.type !== "call.incoming" || this.config.inboundPolicy !== "allowlist") return;
    const number: string | null = msg.call?.number ?? null;
    if (!number || !this.config.allowFrom.includes(number)) {
      this.api.logger.info(`[otacon-voice] line ${slot.config.id}: ignoring incoming call from ${number ?? "an unknown number"} (not allowlisted)`);
      return;
    }
    if (this.busy(slot)) {
      this.api.logger.info(`[otacon-voice] line ${slot.config.id}: ignoring incoming call from ${number}: already on a call`);
      return;
    }
    const known = this.config.contacts.find((c) => c.number === number);
    this.api.logger.info(`[otacon-voice] line ${slot.config.id}: answering ${known?.name ?? number}`);
    const agentId = this.config.agentId ?? "main";
    const mission = this.newMission(slot, {
      direction: "inbound",
      party: { name: known?.name ?? number, number, role: "primary" },
      contacts: this.config.contacts,
      agentId,
      requesterSessionKey: this.config.inboundSessionKey,
      inboundCallId: msg.call.id,
    });
    if (!isOwnerNumber(this.api.config, number) && typeof this.api.runtime.system.enqueueSessionEvent === "function") {
      const target = this.reportTargetKey(agentId, this.config.inboundSessionKey);
      this.reportDeliveries.set(mission.id, {
        target: this.run(() => this.captureReportTarget(target.agentId, target.sessionKey)),
        createIfMissing: true,
      });
    }
    this.run(() => mission.start());
  }

  /**
   * Save the whole report, so the agent can read all of it (otacon_call_log)
   * whatever happens to the report in its session. Returns the file, or
   * undefined when there's no directory or the write fails.
   */
  private save(report: MissionReport): string | undefined {
    const dir = this.deps.transcriptsDir;
    if (!dir) return undefined;
    const day = new Date(report.startedAt).toISOString().slice(0, 10);
    const file = join(dir, `${day}-${report.missionId}.txt`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${formatSavedReport(report)}\n`, { mode: 0o600 });
      return file;
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] couldn't save the transcript of ${report.missionId}: ${String(err)}`);
      return undefined;
    }
  }

  /**
   * A finished call's whole report: TL;DR, goal and the full log. Without a
   * call id, the most recent call.
   */
  callLog(missionId?: string): { callId: string; transcript: string; savedAt?: string } | null {
    const dir = this.deps.transcriptsDir;
    let files: string[] = [];
    try {
      files = dir ? readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}-oc_[0-9a-f]+\.txt$/.test(f)) : [];
    } catch {
      files = [];
    }
    const newest = () => {
      const byTime = files.map((f) => ({ f, t: statSync(join(dir!, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      return byTime[0]?.f.slice(11, -4); // "2026-10-30-oc_1234abcd.txt" -> "oc_1234abcd"
    };
    const id = missionId ?? this.recent[0]?.missionId ?? newest();
    if (!id) return null;
    const name = files.find((f) => f.endsWith(`-${id}.txt`));
    if (name) {
      const savedAt = join(dir!, name);
      try {
        return { callId: id, transcript: readFileSync(savedAt, "utf8").trimEnd(), savedAt };
      } catch {
        // fall back to memory
      }
    }
    const r = this.recent.find((x) => x.missionId === id);
    return r ? { callId: id, transcript: formatSavedReport(r) } : null;
  }

  private reportTargetKey(agentId: string, requesterSessionKey?: string): { agentId: string; sessionKey: string } {
    const sessionKey = requesterSessionKey ?? `agent:${agentId}:main`;
    const owner = this.sdk.sessionKeys.parseAgentSessionKey(sessionKey)?.agentId;
    return { agentId: owner ?? agentId, sessionKey };
  }

  private async captureReportTarget(agentId: string, sessionKey: string): Promise<SessionEventTarget | undefined> {
    const system = this.api.runtime.system;
    if (typeof system.enqueueSessionEvent !== "function" || typeof system.captureSessionEventTarget !== "function") {
      return undefined;
    }
    try {
      return await system.captureSessionEventTarget(agentId, sessionKey);
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] could not capture session target for ${sessionKey}: ${String(err)}`);
      return undefined;
    }
  }

  private enqueuePassiveReport(missionId: string, text: string, target: { sessionKey: string; agentId: string }) {
    try {
      this.api.runtime.system.enqueueSystemEvent(text, {
        sessionKey: target.sessionKey,
        agentId: target.agentId,
        contextKey: `otacon-voice:${missionId}`,
      });
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] could not report call ${missionId}: ${String(err)}`);
    }
  }

  private async deliverSessionEvent(
    report: MissionReport,
    p: { agentId: string; sessionKey: string; text: string; delivery?: ReportDelivery },
  ) {
    const system = this.api.runtime.system;
    if (typeof system.enqueueSessionEvent !== "function") return;
    try {
      let expectedTarget = p.delivery?.target ? await p.delivery.target : undefined;
      if (!expectedTarget && typeof system.captureSessionEventTarget === "function") {
        expectedTarget = await this.captureReportTarget(p.agentId, p.sessionKey);
      }
      const createIfMissing = p.delivery?.createIfMissing ?? (report.direction === "inbound" || !report.requesterSessionKey);
      const receipt = system.enqueueSessionEvent(p.text, {
        agentId: p.agentId,
        sessionKey: p.sessionKey,
        contextKey: `otacon-voice:${report.missionId}`,
        ...(expectedTarget ? { expectedTarget } : {}),
        ...(createIfMissing ? { createIfMissing: true } : {}),
        ...(p.delivery?.groupChannel ? { groupChannel: p.delivery.groupChannel } : {}),
        ...(p.delivery?.groupSpace ? { groupSpace: p.delivery.groupSpace } : {}),
      });
      const accepted = await receipt.accepted;
      if (!accepted.ok) {
        this.api.logger.warn(
          `[otacon-voice] could not report call ${report.missionId}: ${accepted.error ?? "session event rejected"}`,
        );
        return;
      }
      const outcome = await receipt.settled;
      if (outcome.status !== "completed") {
        this.api.logger.warn(
          `[otacon-voice] call report turn for ${report.missionId} ${outcome.status}${outcome.error ? `: ${outcome.error}` : ""}`,
        );
      } else if (outcome.deliveryError) {
        this.api.logger.warn(`[otacon-voice] call report delivery for ${report.missionId} failed: ${outcome.deliveryError}`);
      }
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] could not report call ${report.missionId}: ${String(err)}`);
    }
  }

  private onMissionEnd(report: MissionReport) {
    this.recent.unshift(report);
    this.recent.length = Math.min(this.recent.length, 20);
    const delivery = this.reportDeliveries.get(report.missionId);
    this.reportDeliveries.delete(report.missionId);
    const { agentId, sessionKey } = this.reportTargetKey(report.agentId, report.requesterSessionKey);
    const savedAt = this.save(report);
    const text = formatReport(report, { savedAt });
    this.api.logger.info(
      `[otacon-voice] ${report.missionId} reported to ${sessionKey}: ${report.outcome}; ${report.log.length} log entries; ${text.length} chars${savedAt ? `; saved at ${savedAt}` : ""}`,
    );
    // The owner's own incoming call is only noted: they were on it. A wake-up
    // runs a turn with its own tools, which can replace a CLI runtime's
    // conversation for the chat; the note waits for the chat's next turn.
    const wake = !(report.direction === "inbound" && report.party.number && isOwnerNumber(this.api.config, report.party.number));
    if (!wake) {
      this.enqueuePassiveReport(report.missionId, text, { sessionKey, agentId });
      return;
    }
    const system = this.api.runtime.system;
    if (typeof system.enqueueSessionEvent === "function") {
      void this.run(() => this.deliverSessionEvent(report, { agentId, sessionKey, text, delivery }));
      return;
    }
    try {
      system.enqueueSystemEvent(text, { sessionKey, agentId, contextKey: `otacon-voice:${report.missionId}` });
      if (typeof system.requestHeartbeatNow === "function") {
        system.requestHeartbeatNow({ sessionKey, agentId, reason: "otacon-voice call ended", source: "other" });
      } else {
        this.api.logger.warn(
          `[otacon-voice] reported call ${report.missionId} passively: host has neither enqueueSessionEvent nor requestHeartbeatNow`,
        );
      }
    } catch (err) {
      this.api.logger.warn(`[otacon-voice] could not report call ${report.missionId}: ${String(err)}`);
    }
  }
}
