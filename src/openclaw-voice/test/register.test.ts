import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { AnyAgentTool, OpenClawPluginApi, OpenClawPluginToolContext } from "openclaw/plugin-sdk/plugin-entry";
import { LINE_BINDING } from "../src/call.js";
import { registerOtaconVoice } from "../src/register.js";
import { OtaconVoiceRuntime } from "../src/runtime.js";
import { FakeLink, fakeApi, fakeSdk, logger, settle } from "./fakes.js";

type ToolRegistration = {
  factory: AnyAgentTool | ((ctx: OpenClawPluginToolContext) => AnyAgentTool | AnyAgentTool[] | null | undefined);
  opts?: { name?: string; names?: string[]; optional?: boolean };
};

type ServiceRegistration = {
  id: string;
  start(ctx: { config: unknown; stateDir: string; logger: typeof logger }): void | Promise<void>;
  stop?(): void | Promise<void>;
};

const jsonResult = (payload: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(payload) }], details: payload });

function makeHarness(pluginConfig: Record<string, unknown>, opts: { lifecycle?: OpenClawPluginApi["lifecycle"] } = {}) {
  const { api, events, passiveEvents, sessionEvents, capturedTargets, wakes } = fakeApi();
  api.pluginConfig = pluginConfig;
  if (opts.lifecycle) api.lifecycle = opts.lifecycle;
  const tools: ToolRegistration[] = [];
  const services: ServiceRegistration[] = [];
  api.registerTool = (factory: ToolRegistration["factory"], toolOpts?: ToolRegistration["opts"]) => {
    tools.push({ factory, opts: toolOpts });
  };
  api.registerService = (service: ServiceRegistration) => {
    services.push(service);
  };
  api.registerHttpRoute = () => {};

  const link = new FakeLink();
  link.handler = (type, f) => {
    if (type === "dial") {
      link.call("call.state", { id: "o1", number: f.to, state: "dialing" });
      return { call: link.calls.get("o1") };
    }
    if (type === "dtmf") return { digits: f.digits };
    return {};
  };
  const { sdk, sessions } = fakeSdk();

  registerOtaconVoice(api, {
    jsonResult,
    sdk,
    createRuntime: (pluginApi, cfg) =>
      new OtaconVoiceRuntime(pluginApi, cfg, sdk, {
        links: { sim: link },
        createDetector: async () => null,
      }),
  });

  const tool = (name: string, ctx: OpenClawPluginToolContext = {}) => {
    for (const reg of tools) {
      const built = typeof reg.factory === "function" ? reg.factory(ctx) : reg.factory;
      for (const item of Array.isArray(built) ? built : built ? [built] : []) {
        if (item.name === name) return item;
      }
    }
    throw new Error(`tool ${name} not registered`);
  };

  return { api, tools, services, link, sessions, events, passiveEvents, sessionEvents, capturedTargets, wakes, tool };
}

const fullConfig = {
  lines: [
    { id: "sim", provider: "otacon", url: "https://otacon.test:8080", phoneId: "phone-test" },
    {
      id: "tw",
      provider: "twilio",
      accountSid: "AC123",
      authToken: "secret",
      fromNumber: "+15550009999",
      publicUrl: "https://gw.example/otacon-voice/twilio/tw",
    },
  ],
  defaultLine: "sim",
  listen: { to: "+15550004444" },
};

const simOnlyConfig = {
  lines: [{ id: "sim", provider: "otacon", url: "https://otacon.test:8080", phoneId: "phone-test" }],
};

test("every tool factory declares its name in registerTool options (required for OpenClaw tool adoption)", () => {
  const h = makeHarness(fullConfig);
  const manifest = JSON.parse(readFileSync(new URL("../../openclaw.plugin.json", import.meta.url), "utf8"));
  const declared: string[] = [];
  for (const reg of h.tools) {
    assert.equal(typeof reg.factory, "function");
    const name = reg.opts?.name;
    assert.ok(name, "registerTool must pass { name } so OpenClaw can adopt live gateway tools into prepared registries");
    const built = (reg.factory as (ctx: OpenClawPluginToolContext) => AnyAgentTool)({});
    assert.equal(built.name, name);
    declared.push(name);
  }
  assert.deepEqual(declared.sort(), [...manifest.contracts.tools].sort());
});

test("tools on a duplicate registration (prepared registry without service.start) reach the live gateway service", async () => {
  const turnScope = new AsyncLocalStorage<{ foreign: boolean }>();
  const primary = makeHarness(simOnlyConfig, {
    lifecycle: {
      runInBackgroundContext: <T>(fn: () => T) => turnScope.exit(fn),
    },
  });
  const prepared = makeHarness(simOnlyConfig);

  await primary.services[0].start({ config: {}, stateDir: "/tmp/unused", logger });
  try {
    // Call placed through the duplicate registration starts on primary's live runtime
    // and captures the originating session target inside the initiating turnScope.
    let captureSawTurnScope = false;
    const origCapture = primary.api.runtime.system.captureSessionEventTarget!;
    primary.api.runtime.system.captureSessionEventTarget = async (agentId: string, sessionKey: string) => {
      if (turnScope.getStore()?.foreign) captureSawTurnScope = true;
      return origCapture(agentId, sessionKey);
    };
    const placed = await turnScope.run({ foreign: true }, () =>
      prepared
        .tool("otacon_call", {
          agentId: "main",
          sessionKey: "agent:main:chat-1",
          groupChannel: "#ops",
          groupSpace: "ws-1",
        })
        .execute("tc1", {
          action: "call",
          to: "+15555550100",
          name: "KSC Education",
          brief: "Ask when 2027 camp registration opens",
        }),
    );
    const placedDetails = placed.details as any;
    assert.equal(placedDetails.status, "calling");
    assert.match(placedDetails.callId, /^oc_/);
    assert.equal(captureSawTurnScope, true, "captureSessionEventTarget runs in the initiating turn's async scope");
    assert.equal(primary.capturedTargets.length, 1);
    assert.deepEqual(
      { agentId: primary.capturedTargets[0].agentId, sessionKey: primary.capturedTargets[0].sessionKey },
      { agentId: "main", sessionKey: "agent:main:chat-1" },
    );

    await settle();
    primary.link.call("call.state", { id: "o1", number: "+15555550100", state: "active" });
    await settle();

    // Status and otacon_line from the duplicate registration also reach the live call.
    const st = await prepared.tool("otacon_call").execute("tc2", { action: "status", callId: placedDetails.callId });
    assert.equal((st.details as any).missionId, placedDetails.callId);

    const dtmf = await prepared
      .tool("otacon_line", { toolBindings: { [LINE_BINDING]: { callId: placedDetails.callId } } })
      .execute("tc3", { action: "send_dtmf", digits: "2" });
    assert.equal((dtmf.details as any).pressed, "2");

    // Ending via the duplicate registration runs finish() and report delivery inside primary's background context (outside turnScope).
    let finishSawForeignScope = false;
    const origEnqueue = primary.api.runtime.system.enqueueSessionEvent!;
    primary.api.runtime.system.enqueueSessionEvent = (text: string, o: any) => {
      if (turnScope.getStore()?.foreign) finishSawForeignScope = true;
      return origEnqueue(text, o);
    };
    const ended = await turnScope.run({ foreign: true }, () =>
      prepared.tool("otacon_call").execute("tc4", { action: "end", callId: placedDetails.callId }),
    );
    assert.equal((ended.details as any).ended, true);
    await settle();
    primary.sessions[0].transcript("user", "Goodbye");
    await settle();
    assert.equal(finishSawForeignScope, false, "endCall runs finish() and report delivery in primary's background context");
    assert.equal(primary.sessionEvents.length, 1);
    assert.equal(primary.passiveEvents.length, 0, "waking reports use enqueueSessionEvent without duplicating enqueueSystemEvent");
    assert.equal(primary.sessionEvents[0].expectedTarget, primary.capturedTargets[0].target);
    assert.equal(primary.sessionEvents[0].groupChannel, "#ops");
    assert.equal(primary.sessionEvents[0].groupSpace, "ws-1");
    assert.equal(primary.sessionEvents[0].createIfMissing, undefined);

    // otacon_call_log on the duplicate registration reads the finished call from primary's runtime.
    const log = await prepared.tool("otacon_call_log").execute("tc5", { callId: placedDetails.callId });
    assert.equal((log.details as any).callId, placedDetails.callId);
    assert.match((log.details as any).transcript, /KSC Education/);
  } finally {
    await primary.services[0].stop?.();
  }

  // Once the service stops, duplicate registrations see it as stopped again.
  const afterStop = await prepared.tool("otacon_call_log").execute("tc6", {});
  assert.deepEqual(afterStop.details, { error: "otacon-voice is not running in this process" });
});

test("an aborted lifecycle signal invalidates the shared runtime even if stop() was skipped", async () => {
  const controller = new AbortController();
  const primary = makeHarness(simOnlyConfig, { lifecycle: { signal: controller.signal } });
  const prepared = makeHarness(simOnlyConfig);

  await primary.services[0].start({ config: {}, stateDir: "/tmp/unused", logger });
  try {
    const beforeAbort = await prepared.tool("otacon_call_log").execute("tc1", {});
    assert.deepEqual(beforeAbort.details, { error: "no finished call yet" });

    controller.abort(new Error("retiring"));
    const afterAbort = await prepared.tool("otacon_call_log").execute("tc2", {});
    assert.deepEqual(afterAbort.details, { error: "otacon-voice is not running in this process" });
  } finally {
    await primary.services[0].stop?.();
  }
});

test("overlapping reload: stopping an older service does not clear a newer service's shared runtime", async () => {
  const older = makeHarness(simOnlyConfig);
  const newer = makeHarness(simOnlyConfig);
  const prepared = makeHarness(simOnlyConfig);

  await older.services[0].start({ config: {}, stateDir: "/tmp/unused", logger });
  await newer.services[0].start({ config: {}, stateDir: "/tmp/unused", logger });
  try {
    await older.services[0].stop?.();
    const res = await prepared.tool("otacon_call_log").execute("tc1", {});
    assert.deepEqual(res.details, { error: "no finished call yet" });
  } finally {
    await newer.services[0].stop?.();
  }

  const afterAllStopped = await prepared.tool("otacon_call_log").execute("tc2", {});
  assert.deepEqual(afterAllStopped.details, { error: "otacon-voice is not running in this process" });
});
