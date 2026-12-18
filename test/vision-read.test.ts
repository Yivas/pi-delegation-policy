import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAdvisorLevelPath } from "../src/advisor-level.ts";
import { getGlobalConfigPath, writeConfig } from "../src/config.ts";
import { writeVisualSpecialists } from "../src/visual-specialists.ts";
import { classifyToolCall } from "../src/state-change.ts";
import { createPiDelegationPolicy } from "../src/index.ts";
import { getRoleEntriesPath } from "../src/role-entries.ts";
import {
  getImageReadRoutingPath,
  writeImageReadRoutingMode,
  type ImageReadRoutingMode,
} from "../src/image-read-routing-mode.ts";
import {
  CURRENT_SCHEMA_VERSION,
  type GlobalDefaults,
  type ModelRef,
  type ThinkingPolicy,
} from "../src/types.ts";
import {
  decideVisionRead,
  imageReadKey,
  isImagePath,
  VISION_READ_KEY_LIMIT,
  type VisionEntryRef,
  type VisionReadRequest,
} from "../src/vision-read.ts";

/* ------------------------------------------------------------------------------------------------
 * The pure decision
 * ---------------------------------------------------------------------------------------------- */

/**
 * The extension as this file runs it: the neutral directory of an admitted provider's Advisors is
 * pinned to none, because no case here launches one and a suite must not leave a temporary
 * directory behind.
 */
const piDelegationPolicy = createPiDelegationPolicy({ advisorWorkspaceDir: null });

const small: ModelRef = { provider: "example", model: "small" };
const medium: ModelRef = { provider: "example", model: "medium" };
const large: ModelRef = { provider: "example", model: "large" };
const visionImage: ModelRef = { provider: "example", model: "vision-image" };

const usableVision: VisionEntryRef = { ...visionImage, usable: true };

/** One request as the handler builds it, with everything but the case's own field defaulted. */
function request(overrides: Partial<VisionReadRequest> = {}): VisionReadRequest {
  return {
    toolName: "read",
    path: "/project/shot.png",
    cwd: "/project",
    platform: "linux",
    delegationActive: true,
    mode: "on",
    child: false,
    mainModel: "example/small",
    entries: [usableVision],
    retained: new Set<string>(),
    ...overrides,
  };
}

test("an image read is retained the first time when the main model is another model", () => {
  const retained = new Set<string>();
  const decision = decideVisionRead(request({ retained }));
  assert.equal(decision.action, "block");
  if (decision.action !== "block") return;
  assert.equal(decision.key, "/project/shot.png");
  assert.deepEqual([...retained], ["/project/shot.png"]);
  assert.match(decision.reason, /this image read is retained once/);
  assert.match(decision.reason, /Visual Design role:/);
  assert.match(decision.reason, /Visual Design launch failed/);
  assert.doesNotMatch(decision.reason, /Vision role|Vision launch/);
  assert.match(decision.reason, /subagent tool/);
  assert.match(decision.reason, /example\/vision-image:LEVEL/);
  assert.match(decision.reason, /"\/project\/shot\.png"/);
  assert.match(decision.reason, /what to extract from the image/);
  assert.match(decision.reason, /Repeat this same read only if the user asked the main agent/);
  assert.match(decision.reason, /the repeat passes/);
  // The order the refusal states: what happened, where to delegate it, how to read it here.
  assert.ok(
    decision.reason.indexOf("retained once") < decision.reason.indexOf("subagent tool"),
    "the retention is stated before the delegation",
  );
  assert.ok(
    decision.reason.indexOf("subagent tool") < decision.reason.indexOf("Repeat this same read"),
    "the exit is stated last",
  );
});

test("the repeat of a retained image read passes", () => {
  const retained = new Set<string>();
  decideVisionRead(request({ retained }));
  assert.deepEqual(decideVisionRead(request({ retained })), {
    action: "pass",
    code: "already-retained",
  });
  // The key is what is retained, not the decision: the path is added once and never twice.
  assert.deepEqual([...retained], ["/project/shot.png"]);
});

test("a main model that is itself a configured Vision entry passes", () => {
  assert.deepEqual(decideVisionRead(request({ mainModel: "example/vision-image" })), {
    action: "pass",
    code: "main-model-sees",
  });
  // The reference is what is compared: a thinking level on the entry is not a second identity, and
  // an entry the registry could not resolve still leaves the image with the model the user chose.
  assert.deepEqual(
    decideVisionRead(
      request({
        mainModel: "example/vision-image",
        entries: [{ ...usableVision, policy: { level: "high" } }],
      }),
    ),
    { action: "pass", code: "main-model-sees" },
  );
  assert.deepEqual(
    decideVisionRead(
      request({
        mainModel: "example/vision-image",
        entries: [{ ...visionImage, model: "vision-image", usable: false }],
      }),
    ),
    { action: "pass", code: "main-model-sees" },
  );
});

test("delegation off passes", () => {
  const retained = new Set<string>();
  assert.deepEqual(decideVisionRead(request({ delegationActive: false, retained })), {
    action: "pass",
    code: "delegation-off",
  });
  assert.deepEqual([...retained], [], "a passed read retains nothing");
});

test("image read routing off passes before retaining anything", () => {
  const retained = new Set<string>();
  assert.deepEqual(decideVisionRead(request({ mode: "off", retained })), {
    action: "pass",
    code: "image-read-routing-off",
  });
  assert.deepEqual([...retained], [], "a read passed by the setting retains nothing");
});

test("a session without a Vision entry passes", () => {
  assert.deepEqual(decideVisionRead(request({ entries: [] })), {
    action: "pass",
    code: "no-usable-vision",
  });
});

test("an unusable Vision entry passes", () => {
  const retained = new Set<string>();
  assert.deepEqual(
    decideVisionRead(request({ entries: [{ ...visionImage, usable: false }], retained })),
    { action: "pass", code: "no-usable-vision" },
  );
  assert.deepEqual([...retained], []);
});

test("a path that is not an image passes", () => {
  for (const path of ["/project/notes.txt", "/project/shot.png.txt", "/project/logo"]) {
    assert.deepEqual(decideVisionRead(request({ path })), {
      action: "pass",
      code: "not-an-image",
    });
  }
});

test("an .svg path passes", () => {
  assert.equal(isImagePath("/project/diagram.svg"), false);
  assert.deepEqual(decideVisionRead(request({ path: "/project/diagram.svg" })), {
    action: "pass",
    code: "not-an-image",
  });
});

test("a Windows path with backslashes and an upper-case extension shares its key with the normalized form", () => {
  assert.equal(isImagePath("C:\\Project\\Shots\\Shot.PNG"), true);
  const windowsKey = imageReadKey("C:\\Project\\Shots\\Shot.PNG", "C:\\Project", "win32");
  assert.equal(windowsKey, "c:/project/shots/shot.png");
  assert.equal(imageReadKey("C:/project/shots/shot.png", "C:/project", "win32"), windowsKey);
  // Only Windows folds case; elsewhere the path keeps every character it was written with.
  assert.equal(
    imageReadKey("/Project/Shots/Shot.PNG", "/Project", "linux"),
    "/Project/Shots/Shot.PNG",
  );

  const retained = new Set<string>();
  assert.equal(
    decideVisionRead(
      request({
        path: "C:\\Project\\Shots\\Shot.PNG",
        cwd: "C:\\Project",
        platform: "win32",
        retained,
      }),
    ).action,
    "block",
  );
  assert.deepEqual(
    decideVisionRead(
      request({
        path: "C:/project/shots/shot.png",
        cwd: "C:/project",
        platform: "win32",
        retained,
      }),
    ),
    { action: "pass", code: "already-retained" },
  );
});

test("a relative path, its `.` spelling and its `..` spelling share one key", () => {
  const key = imageReadKey("shots/a.png", "/project", "linux");
  assert.equal(key, "/project/shots/a.png");
  for (const path of [
    "./shots/a.png",
    ".//shots//a.png",
    "../project/shots/a.png",
    "./x/../shots/a.png",
  ])
    assert.equal(imageReadKey(path, "/project", "linux"), key, path);
  // A `..` that climbs out of the workspace names the file it resolves to, not the spelling it used.
  assert.equal(imageReadKey("../other/a.png", "/project", "linux"), "/other/a.png");
  // The workspace's own spelling of `.` and a trailing separator resolve to the same base.
  assert.equal(imageReadKey("shots/a.png", "/project/./", "linux"), key);
  // Windows folds case after the resolution, so the dotted spellings share one key there too.
  assert.equal(
    imageReadKey(".\\Shots\\A.PNG", "C:\\Project", "win32"),
    imageReadKey("C:/project/shots/a.png", "C:/project", "win32"),
  );
});

test("offset and limit do not change the key", () => {
  const keyOf = (input: unknown): string | undefined => {
    const facts = classifyToolCall("read", input);
    return facts.path === undefined ? undefined : imageReadKey(facts.path, "/project", "linux");
  };
  assert.equal(
    keyOf({ path: "/project/shot.png", offset: 10, limit: 20 }),
    keyOf({ path: "/project/shot.png" }),
  );

  const retained = new Set<string>();
  const windowed = classifyToolCall("read", { path: "shot.png", offset: 100, limit: 5 });
  const plain = classifyToolCall("read", { path: "shot.png" });
  assert.equal(decideVisionRead(request({ path: windowed.path, retained })).action, "block");
  assert.deepEqual(decideVisionRead(request({ path: plain.path, retained })), {
    action: "pass",
    code: "already-retained",
  });
});

test("several entries name the first usable one", () => {
  const decision = decideVisionRead(
    request({
      entries: [
        { provider: "example", model: "vision-blind", usable: false },
        { provider: "example", model: "vision-image", policy: { level: "high" }, usable: true },
        { provider: "example", model: "vision-third", usable: true },
      ],
    }),
  );
  assert.equal(decision.action, "block");
  if (decision.action !== "block") return;
  assert.match(decision.reason, /example\/vision-image:high/);
  assert.doesNotMatch(decision.reason, /vision-blind/);
  assert.doesNotMatch(decision.reason, /vision-third/);
});

test("an entry's thinking policy is named the way every refusal names a launch", () => {
  const reasonOf = (policy: VisionEntryRef["policy"]): string => {
    const decision = decideVisionRead(request({ entries: [{ ...usableVision, ...{ policy } }] }));
    assert.equal(decision.action, "block");
    return decision.action === "block" ? decision.reason : "";
  };
  // No policy leaves the placeholder a launch replaces with a level of its own choosing.
  assert.match(reasonOf(undefined), /example\/vision-image:LEVEL(?! in)/);
  // A fixed level is named as itself, and a range as the `LEVEL` that ranges over it.
  assert.match(reasonOf({ level: "high" }), /example\/vision-image:high/);
  assert.match(reasonOf({ min: "low", max: "high" }), /example\/vision-image:LEVEL in low\.\.high/);
});

test("a child session and a call that names no image pass before anything is retained", () => {
  const retained = new Set<string>();
  assert.deepEqual(decideVisionRead(request({ child: true, retained })), {
    action: "pass",
    code: "child-session",
  });
  assert.deepEqual(decideVisionRead(request({ toolName: "edit", retained })), {
    action: "pass",
    code: "not-a-read",
  });
  assert.deepEqual(decideVisionRead(request({ path: undefined, retained })), {
    action: "pass",
    code: "no-path",
  });
  assert.deepEqual([...retained], []);
});

test("a full set of retained paths starts over instead of refusing", () => {
  const retained = new Set<string>();
  for (let index = 0; index < VISION_READ_KEY_LIMIT; index += 1)
    retained.add(`/project/old-${index}.png`);
  const decision = decideVisionRead(request({ retained }));
  assert.equal(decision.action, "block");
  assert.deepEqual([...retained], ["/project/shot.png"]);
});

/* ------------------------------------------------------------------------------------------------
 * The handler: the nudge as the host runs it
 * ---------------------------------------------------------------------------------------------- */

const advisor: ModelRef = { provider: "example", model: "advisor" };
const CHILD_MARKERS = ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_RUNNER_PID"] as const;

const defaults: GlobalDefaults = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
  small,
  medium,
  large,
  advisors: [advisor],
  advisorMode: "on",
  advisorLaunch: "tool",
};

type TestModel = {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  input: string[];
  /** The levels the model maps away, as the host reports a model that does not offer them. */
  thinkingLevelMap?: Record<string, null>;
};

function model(reference: ModelRef, input: string[] = ["text"]): TestModel {
  return {
    provider: reference.provider,
    id: reference.model,
    name: reference.model,
    reasoning: true,
    contextWindow: 200_000,
    input,
  };
}

/**
 * These handlers run inside whatever process invokes the suite, which may itself be a subagent. The
 * two documented child markers are cleared for the duration so a case decides its own environment;
 * the child case sets one explicitly.
 */
async function withAgentDirectory(callback: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "vision-read-"));
  const previousDirectory = process.env.PI_CODING_AGENT_DIR;
  const previousMarkers = CHILD_MARKERS.map((key) => [key, process.env[key]] as const);
  process.env.PI_CODING_AGENT_DIR = directory;
  for (const key of CHILD_MARKERS) delete process.env[key];
  try {
    await callback(directory);
  } finally {
    if (previousDirectory === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDirectory;
    for (const [key, value] of previousMarkers) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

/** Drives the registered handlers in the order the host emits them. */
function createHarness(
  options: { mainModel?: ModelRef; withoutWorkspace?: boolean; visionModel?: TestModel } = {},
) {
  const handlers = new Map<
    string,
    (event: Record<string, unknown>, ctx: ExtensionContext) => unknown
  >();
  const statuses: Array<string | undefined> = [];
  const branch: Array<Record<string, unknown>> = [];
  const models = [
    model(small),
    model(medium),
    model(large),
    model(advisor),
    options.visionModel ?? model(visionImage, ["text", "image"]),
  ];
  const context = {
    cwd: options.withoutWorkspace === true ? undefined : "/project",
    hasUI: true,
    mode: "tui",
    scopedModels: [],
    model: model(options.mainModel ?? small),
    sessionManager: { getBranch: () => branch, getHeader: () => ({}) },
    modelRegistry: {
      find: (provider: string, id: string) =>
        models.find((candidate) => candidate.provider === provider && candidate.id === id),
      getAvailable: () => models,
      hasConfiguredAuth: () => true,
    },
    ui: {
      theme: {
        fg: (_color: string, text: string) => text,
        bg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      },
      setStatus: (_key: string, value: string | undefined) => statuses.push(value),
      notify: () => undefined,
      custom: () => new Promise(() => undefined),
    },
  } as unknown as ExtensionContext;
  const pi = {
    on: (
      name: string,
      handler: (event: Record<string, unknown>, ctx: ExtensionContext) => unknown,
    ) => handlers.set(name, handler),
    registerTool: () => undefined,
    getAllTools: () => [
      ...["read", "edit", "write", "bash"].map((name) => ({
        name,
        sourceInfo: { source: "builtin" },
      })),
      { name: "consult_advisor", sourceInfo: { source: "extension" } },
      { name: "subagent", sourceInfo: { source: "extension" } },
    ],
    getActiveTools: () => ["consult_advisor"],
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    appendEntry: (customType: string, data?: unknown) =>
      branch.push({ type: "custom", customType, data }),
  };
  piDelegationPolicy(pi as never);

  const handler = (name: string) => {
    const registered = handlers.get(name);
    if (!registered) throw new Error(`The extension does not register ${name}.`);
    return registered;
  };
  const start = async (): Promise<void> => {
    await handler("session_start")({ type: "session_start", reason: "startup" }, context);
  };
  /** One user prompt, which is what opens the task a level counts in. */
  const prompt = async (): Promise<void> => {
    await handler("input")({ type: "input", text: "Do the task", source: "interactive" }, context);
    await handler("before_agent_start")({ type: "before_agent_start" }, context);
    await handler("context_with_system")(
      {
        type: "context_with_system",
        messages: [
          { role: "system", content: "Host prompt", timestamp: 1 },
          { role: "user", content: [{ type: "text", text: "Do the task" }], timestamp: 2 },
        ],
      },
      context,
    );
  };
  const toolCall = async (
    toolName: string,
    input: Record<string, unknown> = {},
  ): Promise<{ block?: boolean; reason?: string } | undefined> =>
    (await handler("tool_call")(
      { type: "tool_call", toolCallId: `call-${toolName}`, toolName, input },
      context,
    )) as { block?: boolean; reason?: string } | undefined;
  const shutdown = async (): Promise<void> => {
    await handler("session_shutdown")({ type: "session_shutdown" }, context);
  };
  return {
    statuses,
    context,
    start,
    prompt,
    toolCall,
    shutdown,
    level: (level: string) =>
      writeFile(
        getAdvisorLevelPath(getGlobalConfigPath(process.env.PI_CODING_AGENT_DIR!)),
        `${JSON.stringify({ schemaVersion: 1, level })}\n`,
      ),
  };
}

/** The sidecar entry of the configuration a case runs: entry 1 of Visual Design, with what it states. */
type VisionHarnessOptions = {
  mainModel?: ModelRef;
  withoutWorkspace?: boolean;
  level?: string;
  mode?: ImageReadRoutingMode;
  entry?: { thinking?: ThinkingPolicy; model?: TestModel };
};

/** A configuration with one usable Visual Design entry beside the ordinary roles. */
async function withVisionHarness(
  options: VisionHarnessOptions,
  callback: (harness: ReturnType<typeof createHarness>) => Promise<void>,
): Promise<void> {
  const path = getGlobalConfigPath();
  // Entry 1 of Visual Design is the document key, so the policy this case states for it is the
  // document's: a thinking policy left on the sidecar entry would be ignored and the case would test
  // nothing.
  await writeConfig(
    path,
    options.entry?.thinking
      ? { ...defaults, thinking: { uiDesign: options.entry.thinking } }
      : defaults,
  );
  const entry = {
    ...visionImage,
    ...(options.entry?.thinking ? { thinking: options.entry.thinking } : {}),
  };
  await writeFile(
    getRoleEntriesPath(path),
    `${JSON.stringify({ schemaVersion: 1, uiDesign: [entry] }, null, 2)}\n`,
    "utf8",
  );
  await writeImageReadRoutingMode(options.mode ?? "on", getImageReadRoutingPath(path));
  const harness = createHarness({
    ...(options.mainModel ? { mainModel: options.mainModel } : {}),
    ...(options.withoutWorkspace ? { withoutWorkspace: options.withoutWorkspace } : {}),
    ...(options.entry?.model ? { visionModel: options.entry.model } : {}),
  });
  if (options.level) await harness.level(options.level);
  await harness.start();
  try {
    await harness.prompt();
    await callback(harness);
  } finally {
    await harness.shutdown();
  }
}

const EDIT = (path: string) => ({ path, edits: [{ oldText: "a", newText: "b" }] });

test("the image nudge follows the switch on refresh, including an empty active list", async () => {
  await withAgentDirectory(async () => {
    for (const mode of ["off", "on"] as const) {
      await withVisionHarness({ mode }, async (harness) => {
        const settings = {
          imageAnalysis: {
            enabled: true,
            entries: [
              { provider: "missing", model: "one" },
              { provider: "missing", model: "two" },
              { ...visionImage, thinking: { level: "low" as const } },
            ],
          },
          design3d: { enabled: true, entries: [visionImage] },
        };
        await writeVisualSpecialists(settings);
        await harness.prompt();
        const read = (path: string) => harness.toolCall("read", { path });
        const first = await read("third.png");
        if (mode === "on") assert.match(first?.reason ?? "", /Vision 3 role:.*vision-image:low/s);
        else assert.equal(first, undefined);
        assert.equal(await read("third.png"), undefined);
        settings.imageAnalysis.entries = [];
        await writeVisualSpecialists(settings);
        await harness.prompt();
        assert.equal(await read("empty.png"), undefined);
        settings.imageAnalysis.enabled = false;
        await writeVisualSpecialists(settings);
        await harness.prompt();
        const restored = await read("empty.png");
        if (mode === "on") assert.match(restored?.reason ?? "", /Visual Design role/);
        else assert.equal(restored, undefined);
      });
    }
  });
});

test("the handler leaves an image read alone while the routing setting is off", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness({ mode: "off" }, async (harness) => {
      assert.equal(await harness.toolCall("read", { path: "shots/shot.png" }), undefined);
    });
  });
});

test("the handler retains an image read once and lets its repeat through", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness({}, async (harness) => {
      const first = await harness.toolCall("read", { path: "shots/shot.png" });
      assert.equal(first?.block, true);
      assert.match(first?.reason ?? "", /example\/vision-image:LEVEL/);
      assert.match(first?.reason ?? "", /"shots\/shot\.png"/);
      assert.equal(
        await harness.toolCall("read", { path: "shots/shot.png", limit: 20, offset: 0 }),
        undefined,
        "the repeat passes, window or no window",
      );
      assert.equal(
        await harness.toolCall("read", { path: "notes.md" }),
        undefined,
        "a text file is not retained",
      );
    });
  });
});

test("a Visual Design entry whose own thinking policy its model cannot honour is not named", async () => {
  await withAgentDirectory(async () => {
    // The host reports the model as available and maps `max` away, so a launch at `max` is refused;
    // the entry cannot see, and the read the main agent asked for is left alone.
    const limited = { ...model(visionImage, ["text", "image"]), thinkingLevelMap: { max: null } };
    await withVisionHarness(
      { entry: { thinking: { level: "max" }, model: limited } },
      async (harness) => {
        assert.equal(await harness.toolCall("read", { path: "shots/shot.png" }), undefined);
      },
    );
    // The same entry at a level its model offers is usable, so the nudge arrives and names it.
    await withVisionHarness(
      { entry: { thinking: { level: "low" }, model: limited } },
      async (harness) => {
        const named = await harness.toolCall("read", { path: "shots/shot.png" });
        assert.equal(named?.block, true);
        assert.match(named?.reason ?? "", /example\/vision-image:low/);
      },
    );
  });
});

test("the refusal names a range entry the way every launch refusal does", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness(
      { entry: { thinking: { min: "low", max: "high" } } },
      async (harness) => {
        const refused = await harness.toolCall("read", { path: "shots/shot.png" });
        assert.equal(refused?.block, true);
        assert.match(refused?.reason ?? "", /example\/vision-image:LEVEL in low\.\.high/);
      },
    );
  });
});

test("a main model that is the configured Vision entry is never retained", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness({ mainModel: visionImage }, async (harness) => {
      assert.equal(await harness.toolCall("read", { path: "shots/shot.png" }), undefined);
    });
  });
});

test("a child session's image read passes", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness({}, async (harness) => {
      assert.equal(
        (await harness.toolCall("read", { path: "shots/shot.png" }))?.block,
        true,
        "the same configuration retains the read of a session that is not a child",
      );
    });
    process.env.PI_SUBAGENT_CHILD = "1";
    try {
      await withVisionHarness({}, async (harness) => {
        assert.equal(await harness.toolCall("read", { path: "other.png" }), undefined);
      });
    } finally {
      delete process.env.PI_SUBAGENT_CHILD;
    }
  });
});

test("a retained image read counts no change in the gate", async () => {
  await withAgentDirectory(async () => {
    await withVisionHarness({ level: "guard" }, async (harness) => {
      assert.equal((await harness.toolCall("read", { path: "shots/shot.png" }))?.block, true);
      assert.equal(await harness.toolCall("read", { path: "shots/shot.png" }), undefined);
      // Five changes still run and the sixth change is the one held: the retained read moved no
      // count, so the hold arrives on the sixth change and not earlier.
      for (let change = 0; change < 5; change += 1)
        assert.equal(
          await harness.toolCall("edit", EDIT(`src/file-${change}.ts`)),
          undefined,
          `change ${change + 1} runs`,
        );
      const held = await harness.toolCall("edit", EDIT("src/file-6.ts"));
      assert.equal(held?.block, true);
      assert.match(held?.reason ?? "", /Advisor checkpoint/);
    });
  });
});

test("an internal failure leaves the image read alone", async () => {
  await withAgentDirectory(async () => {
    // A workspace the host did not report: the decision cannot resolve a relative path and must not
    // take the read down with it.
    await withVisionHarness({ withoutWorkspace: true }, async (harness) => {
      assert.equal(await harness.toolCall("read", { path: "shots/shot.png" }), undefined);
    });
    // The failure retained nothing, so the same path is still retained by a workspace that resolves.
    await withVisionHarness({}, async (harness) => {
      assert.equal((await harness.toolCall("read", { path: "shots/shot.png" }))?.block, true);
    });
  });
});
