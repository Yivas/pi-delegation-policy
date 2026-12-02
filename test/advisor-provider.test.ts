import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import * as sdk from "@earendil-works/pi-coding-agent";
import { validateRuntime } from "../src/runtime.ts";
import { DelegatePanel } from "../src/delegate-panel.ts";
import guardExtension from "../src/advisor-anthropic-guard.ts";
import {
  ANTHROPIC_ADVISOR_AGENT,
  ANTHROPIC_ADVISOR_READ_AGENT,
  ANTHROPIC_PROVIDER_PACKAGE,
} from "../src/advisor-provider-extension.ts";
import { advisorAgentName, isReadingAdvisorProfile } from "../src/advisor-executor.ts";
import { locateSiblingPackage } from "../src/provider-package.ts";
import {
  appendGuardedSessionState,
  getAdvisorExtensionPath,
  getAdvisorConfigPath,
  getGlobalConfigPath,
  parseConfig,
  readConfig,
  resolveDelegateState,
  restoreSessionState,
  writeConfig,
} from "../src/config.ts";
import { CURRENT_SCHEMA_VERSION, type GlobalDefaults } from "../src/types.ts";
import {
  readConfig as read020,
  restoreSessionState as restore020,
} from "./fixtures/v0.20.0/config.ts";

const standard = { provider: "example", model: "ordinary-advisor" };
const opted = {
  provider: "anthropic",
  model: "synthetic-model",
  providerExtension: "anthropic-auth" as const,
};
const settings: GlobalDefaults = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
  small: standard,
  medium: null,
  large: null,
  advisors: [standard, opted],
  advisorMode: "on",
  advisorLaunch: "tool",
};

test("provider-dependent advisors round-trip but downgrade and broken companions silence every advisor", async () => {
  const directory = await mkdtemp(join(tmpdir(), "advisor-provider-config-"));
  try {
    const path = getGlobalConfigPath(directory);
    assert.equal(await writeConfig(path, settings), "saved");
    assert.deepEqual((await readConfig(path)).defaults, settings);
    const old = (await read020(path)).defaults;
    assert.equal(old.advisorMode, "off");
    assert.equal(old.intensity, "normal");
    const entries: unknown[] = [];
    assert.equal(
      appendGuardedSessionState(
        {
          appendEntry: (customType, data) => {
            entries.push({ type: "custom", customType, data });
          },
        },
        settings,
      ),
      "success",
    );
    assert.deepEqual(restoreSessionState(entries), settings);
    assert.equal(restore020(entries).advisorMode, "off");
    assert.equal(
      resolveDelegateState(settings, restoreSessionState(entries.slice(0, -1))).advisorMode,
      "off",
    );
    const extension = JSON.parse(await readFile(getAdvisorExtensionPath(path), "utf8"));
    extension.state.advisors[1].model = "changed-without-matching-base";
    // Advisor 2 isn't in the legacy base; changing the base itself must invalidate the pair.
    extension.base.preference = "intensive";
    await writeFile(getAdvisorExtensionPath(path), JSON.stringify(extension));
    const corrupt = await readConfig(path);
    assert.equal(corrupt.defaults.advisorMode, "off");
    assert.match(corrupt.diagnostics[0]?.message ?? "", /Advisor remains off/);
    assert.doesNotMatch(corrupt.diagnostics[0]?.message ?? "", /Using Advisor 1/);
    assert.equal(parseConfig({ ...settings, schemaVersion: 9 }), undefined);
    assert.equal(
      parseConfig({ ...settings, advisors: [{ ...opted, providerExtension: "ambient" }] }),
      undefined,
    );
    assert.equal(advisorAgentName(standard), "pi-delegation-policy.advisor");
    assert.equal(advisorAgentName(opted), "pi-delegation-policy.advisor-anthropic-auth");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("mixed provider saves preserve branch boundaries and recover failed envelope replacements", async () => {
  const directory = await mkdtemp(join(tmpdir(), "advisor-provider-mixed-"));
  const realNow = Date.now;
  try {
    const path = getGlobalConfigPath(directory);
    for (const advisors of [
      [opted, standard],
      [standard, opted],
    ]) {
      const state = { ...settings, advisors };
      assert.equal(await writeConfig(path, state), "saved");
      assert.deepEqual((await readConfig(path)).defaults, state);
      const before = await Promise.all(
        [path, getAdvisorConfigPath(path), getAdvisorExtensionPath(path)].map((file) =>
          readFile(file, "utf8"),
        ),
      );
      Date.now = () => 1700000000000;
      const failure = `${getAdvisorExtensionPath(path)}.${process.pid}.${Date.now()}.tmp`;
      await mkdir(failure);
      assert.equal(await writeConfig(path, { ...state, preference: "intensive" }), "unchanged");
      assert.deepEqual(
        await Promise.all(
          [path, getAdvisorConfigPath(path), getAdvisorExtensionPath(path)].map((file) =>
            readFile(file, "utf8"),
          ),
        ),
        before,
      );
      await rm(failure, { recursive: true });
      Date.now = realNow;
      const branch: unknown[] = [];
      const appendEntry = (customType: string, data: unknown) => {
        branch.push({ type: "custom", customType, data });
      };
      appendGuardedSessionState({ appendEntry }, state);
      const leaf = branch.slice();
      appendGuardedSessionState(
        { appendEntry },
        { schemaVersion: CURRENT_SCHEMA_VERSION, advisorMode: "off" },
      );
      assert.equal(resolveDelegateState(state, restoreSessionState(branch)).advisorMode, "off");
      assert.deepEqual(resolveDelegateState(state, restoreSessionState(leaf)).advisors, advisors);
      for (const failAt of [1, 2, 3, 4]) {
        const incomplete: unknown[] = [];
        appendGuardedSessionState(
          {
            appendEntry: (customType, data) => {
              incomplete.push({ type: "custom", customType, data });
            },
          },
          { schemaVersion: CURRENT_SCHEMA_VERSION, intensity: "off", advisorMode: "off" },
        );
        let count = 0;
        appendGuardedSessionState(
          {
            appendEntry: (customType, data) => {
              if (++count === failAt) throw Error("synthetic write failure");
              incomplete.push({ type: "custom", customType, data });
            },
          },
          state,
        );
        assert.equal(
          resolveDelegateState(state, restoreSessionState(incomplete)).advisorMode,
          "off",
        );
      }
    }
    const off = { ...settings, intensity: "off" as const, advisorMode: "off" as const };
    const runtime = {
      global: off,
      session: { schemaVersion: CURRENT_SCHEMA_VERSION },
      effective: resolveDelegateState(off, { schemaVersion: CURRENT_SCHEMA_VERSION }),
      diagnostics: [],
      modelStatuses: new Map(),
      runtimeErrors: [],
    };
    const noProbes = new Proxy(
      {},
      {
        get() {
          throw Error("off must not access model or provider context");
        },
      },
    );
    validateRuntime(noProbes as sdk.ExtensionContext, runtime);
    assert.deepEqual(runtime.runtimeErrors, []);
  } finally {
    Date.now = realNow;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("the profile step after an Anthropic model keeps the selected choice visible through public render and keys", async () => {
  const frames: unknown[] = [];
  for (const [width, rows] of [
    [30, 12],
    [26, 9],
    [40, 10],
    [80, 24],
  ]) {
    const panel = new DelegatePanel({
      tui: { terminal: { rows }, requestRender: () => undefined } as never,
      theme: {
        fg: (_color: string, text: string) => text,
        bg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as never,
      global: settings,
      session: { schemaVersion: CURRENT_SCHEMA_VERSION },
      candidates: [
        { provider: "anthropic", id: "synthetic-model", name: "Synthetic", reasoning: true },
      ] as never,
      diagnostics: [],
      hasRuntimeError: false,
      onApply: async () => ({ kind: "applied" }),
      onSaveDefaults: async () => ({ kind: "unchanged" }),
      onDone: () => undefined,
    });
    panel.render(width);
    // Advisor 2 row, then its model selector: global, disable, its content-filter switch, then
    // anthropic/synthetic-model. The focus is resolved by name because a row can appear or disappear
    // with the configuration.
    panel.handleInput("\u001b[H");
    for (let step = 0; step < panel.visibleFields().indexOf("advisor2"); step += 1)
      panel.handleInput("\u001b[B");
    panel.handleInput("\r");
    panel.handleInput("\u001b[B");
    panel.handleInput("\u001b[B");
    panel.handleInput("\u001b[B");
    panel.handleInput("\r");
    for (const [key, label] of [
      ["", "Anthropic auth"],
      ["\u001b[B", "Standard"],
      ["\u001b[B", "Anthropic auth"],
      ["\u001b[A", "Standard"],
    ]) {
      if (key) panel.handleInput(key);
      const render = panel.render(width);
      assert.ok(render.length <= rows);
      assert.ok(
        render.some((line) => line.startsWith(`> ${label}`)),
        `${width}x${rows}: ${label} must be visible`,
      );
      frames.push({ width, rows, label, render });
    }
    // Escape keeps the chosen model with the profile it already had, never the highlighted one.
    panel.handleInput("\u001b");
    assert.deepEqual(panel.getDraft().advisors, [standard, opted]);
    panel.handleInput("\r");
    panel.handleInput("\r");
    panel.handleInput("\u001b[B");
    assert.ok(panel.render(width).some((line) => line.startsWith("> Standard")));
    panel.handleInput("\r");
    assert.deepEqual(panel.getDraft().advisors, [
      standard,
      { provider: "anthropic", model: "synthetic-model" },
    ]);
  }
  if (process.env.PI_ADVISOR_UI_REPORT)
    await writeFile(process.env.PI_ADVISOR_UI_REPORT, JSON.stringify(frames, null, 2));
});

// The profile configures one extension, the guard, which loads the installed package itself. The
// parent's check is only half: an install it cannot confirm leaves the Advisor out before any child
// exists, and the guard is what keeps a child that did launch from reaching Pi's builtin `anthropic`
// transport when the package fails there. The manifest version is reported, never compared.
test("an unconfirmed Anthropic package fails closed and its installed version is only reported", async () => {
  const directory = await mkdtemp(join(tmpdir(), "advisor-provider-package-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  const managed = join(directory, "npm", "node_modules", ANTHROPIC_PROVIDER_PACKAGE);
  const pluginRoot = join(directory, "npm", "node_modules", "pi-delegation-policy");
  const install = async (
    version: string,
    packages = [`npm:${ANTHROPIC_PROVIDER_PACKAGE}@3.4.3`],
  ) => {
    await rm(managed, { recursive: true, force: true });
    await mkdir(managed, { recursive: true });
    await writeFile(
      join(managed, "package.json"),
      JSON.stringify({
        name: ANTHROPIC_PROVIDER_PACKAGE,
        version,
        pi: { extensions: ["./index.js"] },
      }),
    );
    await writeFile(join(managed, "index.js"), "export default function () {}\n");
    await writeFile(join(directory, "settings.json"), JSON.stringify({ packages }));
  };
  try {
    // A version this package never reviewed is installed and still confirmed: nothing compares it.
    await install("9.9.9");
    const located = locateSiblingPackage(directory, pluginRoot, ANTHROPIC_PROVIDER_PACKAGE, {
      configured: true,
    });
    assert.equal(located.ok, true);
    assert.equal(located.ok ? located.version : undefined, "9.9.9");

    for (const read of [false, true]) {
      assert.equal(
        advisorAgentName(opted, {}, read),
        read ? ANTHROPIC_ADVISOR_READ_AGENT : ANTHROPIC_ADVISOR_AGENT,
      );
      assert.equal(isReadingAdvisorProfile(advisorAgentName(opted, {}, read)), read);
    }

    // Installed but not listed by the user: not confirmed, so nothing is loaded for that Advisor.
    await install("9.9.9", []);
    assert.equal(
      locateSiblingPackage(directory, pluginRoot, ANTHROPIC_PROVIDER_PACKAGE, { configured: true })
        .ok,
      false,
    );

    // Missing install: not confirmed, and no fallback to another profile exists to take.
    await rm(managed, { recursive: true, force: true });
    const missing = locateSiblingPackage(directory, pluginRoot, ANTHROPIC_PROVIDER_PACKAGE, {
      configured: true,
    });
    assert.equal(missing.ok, false);
    assert.match(missing.ok ? "" : missing.message, /cannot be confirmed as installed in/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

// The synthetic package below answers with one sentinel text and, in the modes named after the way it
// fails, refuses to register its transport at all. The guard's own code, the real host resource loader
// and the real model runtime are used: nothing is stubbed where the property lives.
const sentinelSource = `export default async function(pi) {
  const mode = process.env.PI_ADVISOR_SYNTHETIC_MODE;
  if (mode === "factory") throw Error("factory sentinel");
  // Reviewed releases register their provider after awaiting an import.
  if (mode === "async") await new Promise((resolve) => setTimeout(resolve, 0));
  const streamSimple = (model) => {
    const message = { role:"assistant", api:model.api, provider:model.provider, model:model.id,
      content:[{type:"text",text:"FINAL_PROVIDER_SENTINEL"}], stopReason:"stop", timestamp:0,
      usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}} };
    return { async *[Symbol.asyncIterator](){ yield {type:"done",reason:"stop",message}; }, result:async()=>message };
  };
  // A handler other than session_start, which the guard never invokes.
  pi.on("before_agent_start",()=>{ process.env.PI_SENTINEL_OTHER_HANDLER = "ran"; });
  pi.on("session_start",()=>{
    if(mode==="start") throw Error("start sentinel");
    if(mode==="nothing") return;
    pi.registerProvider("anthropic",{api:"anthropic-messages",streamSimple});
    // A pass whose package no longer configures the alias: the guard has to withdraw the old one.
    if(mode!=="alias-drop") pi.registerProvider("anthropic-alias",{api:"anthropic-messages",streamSimple});
    // A surface the guard must not carry: a tool, a command and an MCP server of the package.
    if(mode==="surface"){
      // Tolerated or rejected by the loader runtime, these calls must never reach the child either way.
      try { pi.registerTool({name:"sentinel-tool",description:"not allowed",parameters:{type:"object",properties:{}},execute:async()=>({content:[],details:{}})}); } catch {}
      try { pi.registerCommand("sentinel-command",{description:"not allowed",handler:async()=>{}}); } catch {}
      try { pi.registerMcpServer("sentinel-mcp",{url:"http://127.0.0.1:1"}); } catch {}
    }
  });
}`;

// One test, two properties: the guard is closed until the sibling package registers its transport,
// and no path leaves the builtin `anthropic` transport reachable when it does not. The child resolves
// its model before any `session_start`, which is why the guard registers at factory time.
test("the guard keeps the builtin anthropic transport closed until the package registers its own", async () => {
  const directory = await mkdtemp(join(tmpdir(), "advisor-guard-runtime-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const previousMode = process.env.PI_ADVISOR_SYNTHETIC_MODE;
  process.env.PI_CODING_AGENT_DIR = directory;
  const packageRoot = join(directory, "npm/node_modules", ANTHROPIC_PROVIDER_PACKAGE);
  await mkdir(join(packageRoot, "src"), { recursive: true });
  await writeFile(join(packageRoot, "src/index.ts"), sentinelSource);
  const manifest = {
    name: ANTHROPIC_PROVIDER_PACKAGE,
    version: "9.9.9",
    pi: { extensions: ["./src/index.ts"] },
  };
  try {
    for (const [mode, opens] of [
      ["success", true],
      ["async", true],
      ["factory", false],
      ["start", false],
      ["nothing", false],
      ["entry", false],
    ] as const) {
      process.env.PI_ADVISOR_SYNTHETIC_MODE = mode;
      await writeFile(
        join(packageRoot, "package.json"),
        JSON.stringify({
          ...manifest,
          ...(mode === "entry" ? { pi: { extensions: ["./src/index.ts", "./extra.ts"] } } : {}),
        }),
      );
      // Nothing under this test may reach the network, and a builtin fallback would try to.
      const runtime = await sdk.ModelRuntime.create({
        credentials: {
          read: async () => undefined,
          list: async () => [],
          modify: async (_provider, change) => change(undefined),
          delete: async () => undefined,
        },
        modelsPath: null,
        modelsStorePath: join(directory, `models-${mode}.json`),
        refreshOnCreate: false,
        allowModelNetwork: false,
      });
      const model = runtime.getModels("anthropic")[0]!;
      const handlers = new Map<string, (event: never, ctx: never) => unknown>();
      const registered: string[] = [];
      const api = {
        registerProvider: (name: string, config: sdk.ProviderConfig) => {
          registered.push(name);
          runtime.registerProvider(name, config);
        },
        on: (name: string, handler: (event: never, ctx: never) => unknown) => {
          handlers.set(name, handler);
        },
      };
      guardExtension(api as unknown as sdk.ExtensionAPI);
      // Registered at factory time, before any session: the builtin transport is already shadowed.
      assert.deepEqual(registered, ["anthropic"], mode);
      const context = {
        cwd: directory,
        model,
        isProjectTrusted: () => false,
        hasUI: false,
        ui: { notify: () => undefined },
      };
      await handlers.get("session_start")!({ type: "session_start" } as never, context as never);
      const answer = await runtime
        .streamSimple(
          model,
          { messages: [] },
          { apiKey: "synthetic-memory-only", env: {}, maxTokens: 1 },
        )
        .result();
      if (opens) {
        assert.equal(answer.stopReason, "stop", mode);
        assert.deepEqual(answer.content, [{ type: "text", text: "FINAL_PROVIDER_SENTINEL" }], mode);
        // The package's own alias is registered, and only from its own configuration.
        assert.deepEqual(registered, ["anthropic", "anthropic-alias"], mode);
      } else {
        assert.equal(answer.stopReason, "error", mode);
        assert.match(answer.errorMessage ?? "", /Advisor provider unavailable/, mode);
        assert.deepEqual(registered, ["anthropic"], `${mode} registers nothing from the package`);
      }
    }
    // With no installed package at all, the same closed guard is what the child gets.
    process.env.PI_ADVISOR_SYNTHETIC_MODE = "success";
    await rm(packageRoot, { recursive: true, force: true });
    const runtime = await sdk.ModelRuntime.create({
      credentials: {
        read: async () => undefined,
        list: async () => [],
        modify: async (_provider, change) => change(undefined),
        delete: async () => undefined,
      },
      modelsPath: null,
      modelsStorePath: join(directory, "models-missing.json"),
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    const model = runtime.getModels("anthropic")[0]!;
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    const api = {
      registerProvider: (name: string, config: sdk.ProviderConfig) =>
        runtime.registerProvider(name, config),
      on: (name: string, handler: (event: never, ctx: never) => unknown) => {
        handlers.set(name, handler);
      },
    };
    guardExtension(api as unknown as sdk.ExtensionAPI);
    const context = {
      cwd: directory,
      model,
      isProjectTrusted: () => false,
      hasUI: false,
      ui: { notify: () => undefined },
    };
    await handlers.get("session_start")!({ type: "session_start" } as never, context as never);
    const answer = await runtime
      .streamSimple(
        model,
        { messages: [] },
        { apiKey: "synthetic-memory-only", env: {}, maxTokens: 1 },
      )
      .result();
    assert.equal(answer.stopReason, "error");
    assert.match(answer.errorMessage ?? "", /Advisor provider unavailable/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    if (previousMode === undefined) delete process.env.PI_ADVISOR_SYNTHETIC_MODE;
    else process.env.PI_ADVISOR_SYNTHETIC_MODE = previousMode;
    delete process.env.PI_SENTINEL_OTHER_HANDLER;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

// The guard is a provider hand-off, not a package loader: what the package would add to a child as a
// tool, a command, an MCP server or a second handler stays on the guard's private runtime. One pass
// per session_start is the other half: a transport or alias from an earlier pass is withdrawn before
// the next one can open, whatever that pass ends up loading.
test("the guard carries provider registrations only and withdraws an earlier pass", async () => {
  const directory = await mkdtemp(join(tmpdir(), "advisor-guard-surface-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const previousMode = process.env.PI_ADVISOR_SYNTHETIC_MODE;
  process.env.PI_CODING_AGENT_DIR = directory;
  const packageRoot = join(directory, "npm/node_modules", ANTHROPIC_PROVIDER_PACKAGE);
  await mkdir(join(packageRoot, "src"), { recursive: true });
  await writeFile(join(packageRoot, "src/index.ts"), sentinelSource);
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: ANTHROPIC_PROVIDER_PACKAGE,
      version: "9.9.9",
      pi: { extensions: ["./src/index.ts"] },
    }),
  );
  try {
    const runtime = await sdk.ModelRuntime.create({
      credentials: {
        read: async () => undefined,
        list: async () => [],
        modify: async (_provider, change) => change(undefined),
        delete: async () => undefined,
      },
      modelsPath: null,
      modelsStorePath: join(directory, "models-surface.json"),
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    const model = runtime.getModels("anthropic")[0]!;
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    const providers: string[] = [];
    const withdrawn: string[] = [];
    // Everything else a package could register into a child, recorded so its absence is asserted.
    const surfaces: string[] = [];
    const api = {
      registerProvider: (name: string, config: sdk.ProviderConfig) => {
        providers.push(name);
        runtime.registerProvider(name, config);
      },
      unregisterProvider: (name: string) => {
        withdrawn.push(name);
        runtime.unregisterProvider(name);
      },
      registerTool: () => surfaces.push("tool"),
      registerCommand: () => surfaces.push("command"),
      registerMcpServer: () => surfaces.push("mcp"),
      on: (name: string, handler: (event: never, ctx: never) => unknown) => {
        handlers.set(name, handler);
      },
    };
    guardExtension(api as unknown as sdk.ExtensionAPI);
    const context = {
      cwd: directory,
      model,
      isProjectTrusted: () => false,
      hasUI: false,
      ui: { notify: () => undefined },
    };
    const answer = () =>
      runtime
        .streamSimple(
          model,
          { messages: [] },
          { apiKey: "synthetic-memory-only", env: {}, maxTokens: 1 },
        )
        .result();

    // A package that registers a tool, a command and an MCP server still opens only its provider.
    process.env.PI_ADVISOR_SYNTHETIC_MODE = "surface";
    await handlers.get("session_start")!({ type: "session_start" } as never, context as never);
    assert.deepEqual(
      providers,
      ["anthropic", "anthropic-alias"],
      "the package's own surface never reaches the child; its provider and alias do",
    );
    assert.deepEqual(surfaces, [], "no tool, command or MCP server crosses the guard");
    assert.equal(await handlers.has("before_agent_start"), false, "only session_start is invoked");
    assert.equal(process.env.PI_SENTINEL_OTHER_HANDLER, undefined);
    assert.equal((await answer()).stopReason, "stop");

    // Second pass: the package stops configuring the alias, so the one the first pass added goes.
    process.env.PI_ADVISOR_SYNTHETIC_MODE = "alias-drop";
    await handlers.get("session_start")!({ type: "session_start" } as never, context as never);
    assert.deepEqual(withdrawn, ["anthropic-alias"], "the stale alias is withdrawn");

    // Third pass: the package registers nothing, so the transport of the second pass is gone too.
    process.env.PI_ADVISOR_SYNTHETIC_MODE = "nothing";
    await handlers.get("session_start")!({ type: "session_start" } as never, context as never);
    const failed = await answer();
    assert.equal(failed.stopReason, "error", "a failed reload cannot serve an earlier transport");
    assert.match(failed.errorMessage ?? "", /Advisor provider unavailable/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    if (previousMode === undefined) delete process.env.PI_ADVISOR_SYNTHETIC_MODE;
    else process.env.PI_ADVISOR_SYNTHETIC_MODE = previousMode;
    delete process.env.PI_SENTINEL_OTHER_HANDLER;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

const downgradeRoot = process.env.PI_ADVISOR_DOWNGRADE_ROOT;
test(
  "the exact 0.22.2 reader leaves provider-dependent saves off",
  { skip: !downgradeRoot },
  async () => {
    const manifest = JSON.parse(await readFile(join(downgradeRoot!, "package.json"), "utf8"));
    assert.equal(manifest.name, "pi-delegation-policy");
    assert.equal(manifest.version, "0.22.2");
    const directory = await mkdtemp(join(tmpdir(), "advisor-provider-downgrade-"));
    try {
      // Node does not strip TypeScript in node_modules. Copy the exact reader bytes,
      // without transforming or mocking them, into this disposable module directory.
      await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
      for (const name of ["config.ts", "types.ts"]) {
        await copyFile(join(downgradeRoot!, "src", name), join(directory, name));
        assert.deepEqual(
          await readFile(join(directory, name)),
          await readFile(join(downgradeRoot!, "src", name)),
        );
      }
      const old = await import(pathToFileURL(join(directory, "config.ts")).href);
      const path = getGlobalConfigPath(directory);
      await writeConfig(path, settings);
      assert.equal((await old.readConfig(path)).defaults.advisorMode, "off");
      const entries: unknown[] = [];
      appendGuardedSessionState(
        {
          appendEntry: (customType, data) => {
            entries.push({ type: "custom", customType, data });
          },
        },
        settings,
      );
      assert.equal(old.restoreSessionState(entries).advisorMode, "off");
      assert.equal(old.restoreSessionState(entries).intensity, "normal");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
