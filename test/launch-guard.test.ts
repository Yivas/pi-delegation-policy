import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import {
  checkSubagentLaunch,
  executionModelForm,
  inspectSubagentLaunch,
} from "../src/launch-guard.ts";
import { ADVISOR_AGENT_NAME, ADVISOR_READ_AGENT_NAME } from "../src/advisor-executor.ts";
import {
  ANTHROPIC_ADVISOR_AGENT,
  ANTHROPIC_ADVISOR_READ_AGENT,
  ANTHROPIC_PROVIDER_PACKAGE,
  KNOWN_TOOL_SURFACE,
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
} from "../src/advisor-provider-extension.ts";
import { resolveDelegateState } from "../src/config.ts";
import type { RuntimeState } from "../src/runtime.ts";
import {
  CURRENT_SCHEMA_VERSION,
  emptyRoleEntries,
  type GlobalDefaults,
  type RoleEntries,
} from "../src/types.ts";

const small = { provider: "example", model: "small-model" };
const large = { provider: "other", model: "large-model" };
const advisor = { provider: "advice", model: "advisor-model" };
const thinking = ["off", "minimal", "low", "medium", "high"];
const model = (ref: { provider: string; model: string }) => ({
  provider: ref.provider,
  id: ref.model,
  api: "openai-completions",
  reasoning: true,
  thinkingLevels: thinking,
});

function state(
  overrides: Partial<GlobalDefaults> = {},
  roleEntries: RoleEntries = emptyRoleEntries(),
): RuntimeState {
  const global: GlobalDefaults = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    intensity: "aggressive",
    small,
    medium: null,
    large,
    advisors: [advisor],
    advisorMode: "on",
    advisorLaunch: "role",
    thinking: { large: { level: "high" } },
    ...overrides,
  };
  const session = { schemaVersion: CURRENT_SCHEMA_VERSION };
  const available = (ref: typeof small) => ({
    kind: "available" as const,
    model: model(ref) as never,
  });
  return {
    global,
    session,
    effective: resolveDelegateState(global, session, roleEntries),
    diagnostics: [],
    modelStatuses: new Map([
      ["small", available(small)],
      ["large", available(large)],
    ]),
    runtimeErrors: [],
    advisorErrors: [],
    advisorEntries: [{ index: 0, setting: advisor, status: available(advisor), errors: [] }],
  };
}

test("visual aliases bind a particular slot even when all families share a model", () => {
  const runtime = state();
  const slots = [
    "imageAnalysis",
    "imageAnalysis2",
    "imageAnalysis3",
    "uiDesign",
    "uiDesign2",
    "uiDesign3",
    "design3d",
    "design3d2",
    "design3d3",
  ] as const;
  const tasks = ["vision", "visual-design", "3d-design"].flatMap((name) =>
    ["", "-2", "-3"].map((suffix) => ({ agent: "worker", model: name + suffix })),
  );
  assert.equal(inspectSubagentLaunch({ model: "vision" }, runtime).refusal?.code, "wrong-model");
  for (const [i, key] of slots.entries()) {
    const ref = { provider: "example", model: `shared-${i % 3}` };
    runtime.effective[key] = ref;
    runtime.effective.thinking[key] = { level: i < 3 ? "low" : "high" };
    runtime.modelStatuses.set(key, {
      kind: "available",
      model: { ...model(ref), input: ["text", "image"] } as never,
    });
  }
  const result = inspectSubagentLaunch({ workflow: "parallel", args: { tasks } }, runtime);
  assert.equal(result.refusal, undefined);
  assert.deepEqual(result.children, slots);
  assert.equal(tasks[2]?.model, "example/shared-2:low");
  assert.equal(tasks[8]?.model, "example/shared-2:high");
  assert.deepEqual(inspectSubagentLaunch({ model: "ui-design-3:high" }, runtime).children, [
    "uiDesign3",
  ]);
  assert.deepEqual(inspectSubagentLaunch({ model: "example/shared-2:low" }, runtime).children, [
    "imageAnalysis3",
  ]);
  assert.equal(
    inspectSubagentLaunch({ model: "example/shared-2:high" }, runtime).refusal?.code,
    "shared-model-conflict",
  );
  assert.equal(
    inspectSubagentLaunch({ model: "vision-3:high" }, runtime).refusal?.code,
    "thinking-outside-policy",
  );
  runtime.modelStatuses.set("imageAnalysis3", {
    kind: "available",
    model: { ...model(small), input: ["text"] } as never,
  });
  assert.equal(inspectSubagentLaunch({ model: "vision-3" }, runtime).refusal?.code, "wrong-model");
});

test("a vision or 3D Design alias tells a missing slot from a disabled family", () => {
  const on = state();
  on.visualSpecialists = {
    imageAnalysis: { enabled: true, entries: [] },
    design3d: { enabled: true, entries: [] },
  };
  for (const alias of ["vision", "3d-design"] as const) {
    const refused = inspectSubagentLaunch({ model: alias }, on);
    assert.equal(refused.refusal?.code, "wrong-model", alias);
    assert.match(refused.refusal?.message ?? "", /has no configured model/, alias);
  }

  const secondMissing = state();
  secondMissing.visualSpecialists = {
    imageAnalysis: { enabled: true, entries: [small] },
    design3d: { enabled: true, entries: [large] },
  };
  secondMissing.effective.imageAnalysis = small;
  secondMissing.effective.design3d = large;
  secondMissing.modelStatuses.set("imageAnalysis", {
    kind: "available",
    model: { ...model(small), input: ["text", "image"] } as never,
  });
  secondMissing.modelStatuses.set("design3d", {
    kind: "available",
    model: model(large) as never,
  });
  for (const alias of ["vision-2", "3d-design-2"] as const) {
    const refused = inspectSubagentLaunch({ model: alias }, secondMissing);
    assert.equal(refused.refusal?.code, "wrong-model", alias);
    assert.match(refused.refusal?.message ?? "", /has no configured model/, alias);
  }

  const off = state();
  off.visualSpecialists = {
    imageAnalysis: { enabled: false, entries: [] },
    design3d: { enabled: false, entries: [] },
  };
  for (const alias of ["vision", "vision-2", "3d-design", "3d-design-2"] as const) {
    const refused = inspectSubagentLaunch({ model: alias }, off);
    assert.equal(refused.refusal?.code, "wrong-model", alias);
    assert.match(refused.refusal?.message ?? "", /is disabled/, alias);
  }
});

test("video aliases bind a particular slot and never resolve to vision", () => {
  const disabled = state();
  const offVideo = inspectSubagentLaunch({ model: "video" }, disabled);
  assert.equal(offVideo.refusal?.code, "wrong-model");
  assert.match(offVideo.refusal?.message ?? "", /role "video" is disabled/);

  const empty = state();
  empty.videoRole = { enabled: true, entries: [] };
  const noModel = inspectSubagentLaunch({ model: "video" }, empty);
  assert.equal(noModel.refusal?.code, "wrong-model");
  assert.match(noModel.refusal?.message ?? "", /role "video" has no configured model/);
  const missingSlot = inspectSubagentLaunch({ model: "video-2" }, empty);
  assert.equal(missingSlot.refusal?.code, "wrong-model");
  assert.match(missingSlot.refusal?.message ?? "", /role "video-2" has no configured model/);

  const runtime = state();
  const refs = [
    { provider: "video", model: "one" },
    { provider: "video", model: "two" },
    { provider: "video", model: "three" },
  ] as const;
  const keys = ["video", "video2", "video3"] as const;
  const levels = ["low", "high", "low"] as const;
  runtime.videoRole = { enabled: true, entries: [...refs] };
  for (const [index, key] of keys.entries()) {
    runtime.effective[key] = refs[index]!;
    runtime.effective.thinking[key] = { level: levels[index]! };
    runtime.modelStatuses.set(key, {
      kind: "available",
      model: { ...model(refs[index]!), input: ["text", "image"] } as never,
    });
  }
  const tasks = [
    { agent: "worker", model: "video" },
    { agent: "worker", model: "video-2" },
    { agent: "worker", model: "video-3" },
  ];
  const result = inspectSubagentLaunch({ workflow: "parallel", args: { tasks } }, runtime);
  assert.equal(result.refusal, undefined);
  assert.deepEqual(result.children, ["video", "video2", "video3"]);
  assert.equal(tasks[0]?.model, "video/one:low");
  assert.equal(tasks[1]?.model, "video/two:high");
  assert.equal(tasks[2]?.model, "video/three:low");
  assert.deepEqual(inspectSubagentLaunch({ model: "Video 2:high" }, runtime).children, ["video2"]);
});

test("a Video entry sharing a model follows the specialist conflict rule", () => {
  const runtime = state();
  runtime.videoRole = { enabled: true, entries: [large] };
  runtime.effective.video = large;
  runtime.effective.thinking.video = { level: "high" };
  runtime.modelStatuses.set("video", { kind: "available", model: model(large) as never });

  const aliasCall = { agent: "worker", model: "video:high" };
  const alias = inspectSubagentLaunch(aliasCall, runtime);
  assert.equal(alias.refusal, undefined);
  assert.deepEqual(alias.children, ["video"]);
  assert.equal(aliasCall.model, "other/large-model:high");

  const refused = inspectSubagentLaunch(
    { agent: "worker", model: "other/large-model:high" },
    runtime,
  );
  assert.equal(refused.refusal?.code, "shared-model-conflict");
  assert.match(
    refused.refusal?.message ?? "",
    /Choose the model field for the intended role: model: "Large:high" or model: "Video:high"/,
  );

  runtime.launchCorrection = "block";
  const blocked = inspectSubagentLaunch(
    { agent: "worker", model: "other/large-model:high" },
    runtime,
  );
  assert.equal(blocked.refusal?.code, "shared-model-conflict");
  assert.match(blocked.refusal?.message ?? "", /Launch correction is set to block/);
  const conflict = executionModelForm(runtime, "large", "high");
  assert.equal(conflict.kind, "conflict");
  assert.match(
    conflict.kind === "conflict" ? conflict.message : "",
    /shared with a Video entry\. Role aliases require correct mode/,
  );

  const vision = state();
  vision.videoRole = { enabled: true, entries: [large] };
  vision.effective.video = large;
  vision.effective.thinking.video = { level: "high" };
  vision.modelStatuses.set("video", { kind: "available", model: model(large) as never });
  vision.visualSpecialists = {
    imageAnalysis: { enabled: true, entries: [large] },
    design3d: { enabled: false, entries: [] },
  };
  vision.effective.imageAnalysis = large;
  vision.effective.thinking.imageAnalysis = { level: "high" };
  vision.modelStatuses.set("imageAnalysis", {
    kind: "available",
    model: { ...model(large), input: ["text", "image"] } as never,
  });
  const all = inspectSubagentLaunch({ agent: "worker", model: "other/large-model:high" }, vision);
  assert.equal(all.refusal?.code, "shared-model-conflict");
  vision.launchCorrection = "block";
  const combined = executionModelForm(vision, "large", "high");
  assert.equal(combined.kind, "conflict");
  assert.match(
    combined.kind === "conflict" ? combined.message : "",
    /shared with a Vision, 3D Design or Video entry/,
  );
});

test("an Advisor child is refused when the call asks the host to branch the session", () => {
  // The Advisor answers from the brief the extension writes; a forked child would send the whole
  // conversation to its provider, so the promise that this never happens is enforced here.
  for (const agent of [
    ADVISOR_AGENT_NAME,
    ANTHROPIC_ADVISOR_AGENT,
    PROVIDER_EXTENSION_ADVISOR_AGENT,
  ]) {
    const input = { agent, task: "q", model: `advice/advisor-model:medium`, context: "fork" };
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, state());
    assert.equal(refused.refusal?.code, "advisor-fork-context", agent);
    assert.match(refused.refusal?.message ?? "", /fresh context with its brief/, agent);
    assert.deepEqual(input, before, agent);
    assert.deepEqual(refused.corrections, [], agent);
  }
  // A stated ordinary profile, or none at all, still becomes an Advisor through the model: the check
  // reads the resolved profile, not the one the call wrote.
  for (const input of [
    { agent: "worker", task: "t", model: "advisor", context: "fork" },
    { agent: "worker", task: "t", model: "advice/advisor-model:medium", context: "fork" },
    { task: "t", model: "advice/advisor-model:medium", context: "fork" },
  ]) {
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, state());
    assert.equal(refused.refusal?.code, "advisor-fork-context", JSON.stringify(input));
    assert.deepEqual(input, before, "the call is inspected, never rewritten");
  }
  // The host also reads `context` on the call's options for every workflow child, so that form is
  // refused as well; otherwise the documented parameter would bypass the check in one line of code.
  for (const input of [
    {
      agent: ADVISOR_AGENT_NAME,
      task: "q",
      model: "advice/advisor-model:medium",
      options: { context: "fork" },
    },
    {
      agent: "worker",
      task: "q",
      model: "advice/advisor-model:medium",
      options: { context: "fork" },
    },
    {
      workflow: "parallel",
      options: { context: "fork" },
      args: {
        tasks: [{ agent: ADVISOR_AGENT_NAME, task: "q", model: "advice/advisor-model:medium" }],
      },
    },
  ]) {
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, state());
    assert.equal(refused.refusal?.code, "advisor-fork-context", JSON.stringify(input));
    assert.deepEqual(input, before, "the call is inspected, never rewritten");
  }
  // A top-level `context` governs every child of a multi-child call, so the same value one level up
  // must be refused too: tasks, chain and a parallel workflow are the three shapes a call can take.
  for (const input of [
    {
      context: "fork",
      tasks: [{ agent: ADVISOR_AGENT_NAME, task: "q", model: "advice/advisor-model:medium" }],
    },
    {
      context: "fork",
      chain: [{ agent: ADVISOR_AGENT_NAME, task: "q", model: "advice/advisor-model:medium" }],
    },
    {
      context: "fork",
      workflow: "parallel",
      args: {
        tasks: [{ agent: ADVISOR_AGENT_NAME, task: "q", model: "advice/advisor-model:medium" }],
      },
    },
  ]) {
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, state());
    assert.equal(refused.refusal?.code, "advisor-fork-context", JSON.stringify(input));
    assert.deepEqual(input, before, "the call is inspected, never rewritten");
  }
  // An ordinary child keeps its own freedom: the refusal is specific to the Advisor.
  const ordinary = {
    agent: "worker",
    task: "t",
    model: "example/small-model:low",
    context: "fork",
  };
  assert.equal(inspectSubagentLaunch(ordinary, state()).refusal, undefined);
  // An Advisor that cannot run at all still reports its own cause instead of the context one.
  const off = state();
  off.effective.advisorMode = "off";
  const unavailable = {
    agent: ADVISOR_AGENT_NAME,
    task: "q",
    model: "advice/advisor-model:medium",
    context: "fork",
  };
  assert.equal(inspectSubagentLaunch(unavailable, off).refusal?.code, "advisor-off");
});

test("valid launches pass and every policy violation is refused before launching", () => {
  const active = state();
  for (const allowed of [
    { agent: "worker", task: "t", model: "example/small-model:low" },
    { agent: "worker", task: "t", model: "other/large-model:high" },
    { agent: "pi-delegation-policy.advisor", task: "q", model: "advice/advisor-model:medium" },
    {
      workflow: "parallel",
      args: { tasks: [{ agent: "a", task: "t", model: "example/small-model:high" }] },
    },
    { action: "status", id: "run" },
    { action: "resume", id: "run", message: "go on" },
    // Management targets and static checks are not launches.
    { action: "get", agent: "scout" },
    { action: "children.list", id: "run" },
    { action: "validate", workflow: true },
    // A top-level model applies to every child that states none.
    {
      workflow: "parallel",
      model: "example/small-model:low",
      args: { tasks: [{ agent: "a", task: "t" }] },
    },
    {
      chain: [
        { agent: "a", task: "t", model: "example/small-model:low" },
        { parallel: [{ agent: "b", task: "t", model: "other/large-model:high" }] },
      ],
    },
    // Unambiguous cases are corrected instead of refused, so they launch.
    { agent: "worker", task: "t", model: "example/small-model" },
    { agent: "reviewer", task: "t", model: "advice/advisor-model:low" },
    { agent: "worker", task: "t", model: "small" },
  ])
    assert.equal(checkSubagentLaunch(allowed, active), undefined, JSON.stringify(allowed));

  for (const [refused, why] of [
    [{ agent: "worker", task: "t" }, /no model was given/],
    [
      { agent: "worker", task: "t", model: "wrong/small-model:low" },
      /not the model of any enabled role/,
    ],
    [{ agent: "worker", task: "t", model: "other/large-model:low" }, /outside the role policy/],
    [
      { agent: "pi-delegation-policy.advisor", task: "q", model: "example/small-model:low" },
      /not a configured Advisor/,
    ],
    [{ workflow: true }, /workflow scripts hide/],
    [{ workflow: "./lane.js" }, /workflow scripts hide/],
    [
      {
        workflow: "parallel",
        args: {
          tasks: [
            { agent: "a", task: "t", model: "example/small-model:low" },
            { agent: "b", task: "t" },
          ],
        },
      },
      /child 2: no model/,
    ],
    [{ action: "status", tasks: [{ agent: "a", task: "t" }] }, /control action cannot also carry/],
    [
      { agent: "a", task: "t", model: "example/small-model:low", options: { script: "return 1;" } },
      /workflow scripts hide/,
    ],
    [
      {
        chain: [
          { agent: "a", task: "t", model: "example/small-model:low" },
          { parallel: [{ agent: "b", task: "t" }] },
        ],
      },
      /child 2: no model/,
    ],
  ] as const) {
    const reason = checkSubagentLaunch(refused, active) ?? "";
    assert.match(reason, why, JSON.stringify(refused));
    // The refusal names the exact launches that would be accepted.
    assert.match(reason, /"example\/small-model:LEVEL"/);
    assert.match(reason, /"other\/large-model:high"/);
  }
});

test("a configured Advisor that failed validation is named with its reason, not left as unconfigured", () => {
  const second = { provider: "advice", model: "second-advisor" };
  const third = { provider: "other-advice", model: "third-advisor" };
  const available = (ref: typeof small) => ({
    kind: "available" as const,
    model: model(ref) as never,
  });
  const three = state({ advisors: [advisor, second, third] });
  three.advisorEntries = [
    { index: 0, setting: advisor, status: available(advisor), errors: [] },
    {
      index: 1,
      setting: second,
      status: available(second),
      errors: ["Advisor provider unavailable: requires the exact managed-user install."],
    },
    { index: 2, setting: third, status: available(third), errors: [] },
  ];
  const reason =
    checkSubagentLaunch(
      { agent: "pi-delegation-policy.advisor", task: "q", model: "advice/second-advisor:low" },
      three,
    ) ?? "";
  // The slot stays refused, and the refusal names it with the cause the runtime already recorded.
  assert.match(reason, /not a configured Advisor/);
  assert.match(reason, /Configured but unavailable:\n- Advisor 2: Advisor provider unavailable/);
  assert.match(reason, /- Advisor 1: agent/);
  assert.match(reason, /- Advisor 3: agent/);
  assert.doesNotMatch(reason, /No launch is allowed right now/);
  // Another Advisor's profile with this slot's model is corrected to the slot that owns the model.
  const corrected = {
    agent: "pi-delegation-policy.advisor-anthropic-auth",
    task: "q",
    model: "advice/advisor-model:low",
  };
  assert.equal(checkSubagentLaunch(corrected, three), undefined);
  assert.equal(corrected.agent, "pi-delegation-policy.advisor");

  // With no valid Advisor and delegation off, the refusal still reports the configured slot.
  const alone = state({ advisors: [second], intensity: "off" });
  alone.advisorEntries = [
    {
      index: 0,
      setting: second,
      status: available(second),
      errors: ["Advisor model is not registered in Pi."],
    },
  ];
  assert.match(
    checkSubagentLaunch(
      { agent: "pi-delegation-policy.advisor", task: "q", model: "advice/second-advisor:low" },
      alone,
    ) ?? "",
    /No launch is allowed right now\.\nConfigured but unavailable:\n- Advisor 1: Advisor model is not registered in Pi\./,
  );
});

test("a thinking level passes while any role sharing the model accepts it", () => {
  const shared = state({
    large: small,
    thinking: { small: { level: "high" }, large: { level: "low" } },
  });
  const smallStatus = shared.modelStatuses.get("small");
  assert.ok(smallStatus);
  shared.modelStatuses.set("large", smallStatus);
  // Small allows only `high` and Large only `low`, so each level passes through one of them.
  for (const level of ["high", "low"])
    assert.equal(
      checkSubagentLaunch(
        { agent: "worker", task: "t", model: `example/small-model:${level}` },
        shared,
      ),
      undefined,
      level,
    );
  // A level both roles reject is refused, and the message names every failing role.
  const refused =
    checkSubagentLaunch(
      { agent: "worker", task: "t", model: "example/small-model:medium" },
      shared,
    ) ?? "";
  assert.match(refused, /Small: thinking "medium" is outside the role policy/);
  assert.match(refused, /Large: thinking "medium" is outside the role policy/);
});

test("a spaced role label the block prints launches as the entry it names", () => {
  const first = { provider: "eyes", model: "ui-design-one" };
  const second = { provider: "eyes", model: "ui-design-two" };
  const current = state({}, { ...emptyRoleEntries(), uiDesign: [first, second] });
  current.modelStatuses.set("uiDesign2", { kind: "available", model: model(second) as never });

  // The block prints `Visual Design 2`, and the alias set is spelled in dashes: the label must still
  // name the entry instead of being refused as an unknown model.
  const call = { agent: "worker", task: "t", model: "Visual Design 2" };
  assert.equal(inspectSubagentLaunch(call, current).refusal, undefined);
  assert.match(call.model, /^eyes\/ui-design-two:(minimal|low|medium|high|off)$/);
});

test("delegation off checks only Advisor launches, and both axes off check nothing", () => {
  const advisorOnly = state({ intensity: "off" });
  assert.equal(checkSubagentLaunch({ agent: "worker", task: "t" }, advisorOnly), undefined);
  assert.equal(checkSubagentLaunch({ workflow: true }, advisorOnly), undefined);
  assert.match(
    checkSubagentLaunch({ agent: "pi-delegation-policy.advisor", task: "q" }, advisorOnly) ?? "",
    /no model was given/,
  );
  assert.equal(checkSubagentLaunch({ action: "get", agent: "scout" }, advisorOnly), undefined);
  // With delegation on and the Advisor role off, an Advisor profile names the real cause.
  assert.match(
    checkSubagentLaunch(
      { agent: "pi-delegation-policy.advisor", task: "q", model: "advice/advisor-model:low" },
      state({ advisorMode: "off" }),
    ) ?? "",
    /Advisor role is off/,
  );
  const off = state({ intensity: "off", advisorMode: "off" });
  assert.equal(
    checkSubagentLaunch({ agent: "pi-delegation-policy.advisor", task: "q" }, off),
    undefined,
  );

  const broken = state();
  broken.runtimeErrors.push("Small model is unavailable.");
  assert.match(
    checkSubagentLaunch({ agent: "worker", task: "t", model: "example/small-model:low" }, broken) ??
      "",
    /configuration is invalid/,
  );
  // A valid Advisor is still consulted while delegation is broken.
  assert.equal(
    checkSubagentLaunch(
      { agent: "pi-delegation-policy.advisor", task: "q", model: "advice/advisor-model:low" },
      broken,
    ),
    undefined,
  );
});

test("an unambiguous launch is corrected in place and the note names what was applied", () => {
  const active = state({
    thinking: { small: { min: "low", max: "high" }, large: { level: "high" } },
  });
  const single = { agent: "worker", task: "t", model: "small" };
  const check = inspectSubagentLaunch(single, active);
  assert.equal(check.refusal, undefined);
  // A role name becomes that role's exact model, with the lowest level inside its range policy.
  assert.equal(single.model, "example/small-model:low");
  assert.deepEqual(check.corrections, [
    { code: "role-alias", roleName: "small", applied: "example/small-model:low" },
  ]);
  assert.match(check.note ?? "", /corrected this subagent call before it ran/);
  assert.match(check.note ?? "", /model "small" → "example\/small-model:low"/);

  // A missing level takes the fixed policy, the range floor, or the model's clamped default.
  const fixed = { agent: "worker", task: "t", model: "other/large-model" };
  assert.equal(inspectSubagentLaunch(fixed, active).refusal, undefined);
  assert.equal(fixed.model, "other/large-model:high");
  const noPolicy = { agent: "worker", task: "t", model: "other/large-model" };
  assert.equal(inspectSubagentLaunch(noPolicy, state({ thinking: {} })).refusal, undefined);
  assert.equal(noPolicy.model, "other/large-model:medium");

  // An Advisor model gives the child that Advisor's profile, whatever profile it named.
  const profile = { agent: "reviewer", task: "t", model: "advice/advisor-model:low" };
  const profileCheck = inspectSubagentLaunch(profile, active);
  assert.equal(profileCheck.refusal, undefined);
  assert.equal(profile.agent, "pi-delegation-policy.advisor");
  assert.deepEqual(profileCheck.corrections, [
    { code: "advisor-profile", applied: "pi-delegation-policy.advisor" },
  ]);

  // The advisor role name sets both the exact model and its profile, and matching is case-insensitive.
  const advisorAlias = { agent: "worker", task: "t", model: "ADVISOR" };
  assert.equal(inspectSubagentLaunch(advisorAlias, active).refusal, undefined);
  assert.equal(advisorAlias.model, "advice/advisor-model:medium");
  assert.equal(advisorAlias.agent, "pi-delegation-policy.advisor");

  // A shared top-level model is corrected once for every child that inherits it.
  const parallel = {
    workflow: "parallel",
    model: "small",
    args: {
      tasks: [
        { agent: "a", task: "t" },
        { agent: "b", task: "t" },
      ],
    },
  };
  assert.equal(inspectSubagentLaunch(parallel, active).refusal, undefined);
  assert.equal(parallel.model, "example/small-model:low");
  // The children inherit the corrected shared model and are not rewritten themselves.
  assert.deepEqual(parallel.args.tasks, [
    { agent: "a", task: "t" },
    { agent: "b", task: "t" },
  ]);

  // Chain steps and parallel groups inside a chain are corrected where they are stated.
  const chain = {
    chain: [
      { agent: "a", task: "t", model: "small" },
      { parallel: [{ agent: "b", task: "t", model: "other/large-model" }] },
    ],
  };
  assert.equal(inspectSubagentLaunch(chain, active).refusal, undefined);
  assert.deepEqual(chain.chain, [
    { agent: "a", task: "t", model: "example/small-model:low" },
    { parallel: [{ agent: "b", task: "t", model: "other/large-model:high" }] },
  ]);
});

test("an ambiguous launch stays refused, and block mode refuses every corrected case unchanged", () => {
  const second = { provider: "advice", model: "advisor-model" };
  const shared = state({ advisors: [advisor, second] });
  const available = (ref: typeof small) => ({
    kind: "available" as const,
    model: model(ref) as never,
  });
  shared.advisorEntries = [
    { index: 0, setting: advisor, status: available(advisor), errors: [] },
    { index: 1, setting: second, status: available(second), errors: [] },
  ];
  // Two Advisors share the model, so the profile cannot be chosen: the call is refused, not guessed.
  assert.match(
    checkSubagentLaunch(
      { agent: "worker", task: "t", model: "advice/advisor-model:low" },
      shared,
    ) ?? "",
    /belongs to more than one configured Advisor/,
  );

  // Two roles share the model with different policies, so no level follows from the model alone.
  const roles = state({
    large: small,
    thinking: { small: { level: "high" }, large: { level: "low" } },
  });
  roles.modelStatuses.set("large", roles.modelStatuses.get("small")!);
  assert.match(
    checkSubagentLaunch({ agent: "worker", task: "t", model: "example/small-model" }, roles) ?? "",
    /the roles sharing this model choose different ones/,
  );

  // Block mode keeps the previous behaviour: the same cases are refused and nothing is written.
  const blocking = state();
  blocking.launchCorrection = "block";
  for (const [input, why] of [
    [{ agent: "worker", task: "t", model: "example/small-model" }, /no thinking level/],
    [{ agent: "worker", task: "t", model: "small" }, /not the model of any enabled role/],
    [
      { agent: "reviewer", task: "t", model: "advice/advisor-model:low" },
      /belongs only to an Advisor/,
    ],
  ] as const) {
    const before = structuredClone(input);
    const result = inspectSubagentLaunch(input, blocking);
    assert.match(result.refusal?.message ?? "", why, JSON.stringify(input));
    assert.deepEqual(input, before, JSON.stringify(input));
    assert.deepEqual(result.corrections, []);
    assert.equal(result.note, undefined);
  }
});

test("an Advisor role name selects the slot it names, never the next valid one", () => {
  const second = { provider: "advice", model: "second-advisor" };
  const third = { provider: "other-advice", model: "third-advisor" };
  const available = (ref: typeof small) => ({
    kind: "available" as const,
    model: model(ref) as never,
  });
  const slots = (valid: readonly boolean[]) => {
    const three = state({ advisors: [advisor, second, third] });
    const settings = [advisor, second, third];
    three.advisorEntries = settings.map((setting, index) => ({
      index,
      setting,
      status: available(setting),
      errors: valid[index] ? [] : ["Advisor provider unavailable."],
    }));
    return three;
  };

  // A gap in the middle must not shift the slot: advisor-2 is invalid and advisor-3 keeps its model.
  const middleGap = slots([true, false, true]);
  const requested = { agent: "worker", task: "q", model: "advisor-2" };
  const before = structuredClone(requested);
  const refused = inspectSubagentLaunch(requested, middleGap);
  assert.equal(refused.refusal?.code, "advisor-mismatch");
  assert.match(refused.refusal?.message ?? "", /"advisor-2" is not a configured Advisor/);
  assert.deepEqual(requested, before);
  assert.deepEqual(refused.corrections, []);
  const thirdSlot = { agent: "worker", task: "q", model: "advisor-3" };
  assert.equal(inspectSubagentLaunch(thirdSlot, middleGap).refusal, undefined);
  assert.equal(thirdSlot.model, "other-advice/third-advisor:medium");

  // A gap in the first slot must not let the bare name pick Advisor 2.
  const firstGap = slots([false, true, true]);
  const bare = { agent: "worker", task: "q", model: "advisor" };
  assert.match(
    inspectSubagentLaunch(bare, firstGap).refusal?.message ?? "",
    /"advisor" is not a configured Advisor/,
  );
  assert.equal(bare.model, "advisor");

  // A gap in the last slot refuses that name and leaves the input alone.
  const lastGap = slots([true, true, false]);
  const last = { agent: "worker", task: "q", model: "advisor-3" };
  assert.match(
    inspectSubagentLaunch(last, lastGap).refusal?.message ?? "",
    /"advisor-3" is not a configured Advisor/,
  );
  assert.equal(last.model, "advisor-3");
});

test("a role name binds its own thinking policy even when another role shares the model", () => {
  const shared = state({
    large: small,
    thinking: { small: { level: "high" }, large: { level: "low" } },
  });
  shared.modelStatuses.set("large", shared.modelStatuses.get("small")!);

  // The named role's policy is binding, so another role accepting the level cannot admit it.
  const named = { agent: "worker", task: "t", model: "small:low" };
  const before = structuredClone(named);
  const refused = inspectSubagentLaunch(named, shared);
  assert.equal(refused.refusal?.code, "thinking-outside-policy");
  assert.match(refused.refusal?.message ?? "", /Small: thinking "low" is outside the role policy/);
  assert.deepEqual(named, before);
  assert.deepEqual(refused.corrections, []);
  assert.equal(
    inspectSubagentLaunch({ agent: "worker", task: "t", model: "small:high" }, shared).refusal,
    undefined,
  );

  // An exact reference names no role, so any role sharing the model still accepts the level.
  assert.equal(
    checkSubagentLaunch({ agent: "worker", task: "t", model: "example/small-model:low" }, shared),
    undefined,
  );
});

test("an ordinary role name never runs as an Advisor consultation", () => {
  const visual = { provider: "visual", model: "visual-model" };
  const anthropicAdvisor = {
    provider: "anthropic",
    model: "visual-model",
    providerExtension: "anthropic-auth" as const,
  };
  const admittedAdvisor = { provider: "admitted", model: "visual-model" };
  const available = (ref: { provider: string; model: string }) => ({
    kind: "available" as const,
    model: model(ref) as never,
  });
  const collision = (setting: typeof anthropicAdvisor | typeof admittedAdvisor) => {
    const shared = state({ uiDesign: visual, advisors: [setting] });
    shared.admissions = { admitted: { package: "admitted-extension", version: "1.0.0" } };
    shared.modelStatuses.set("uiDesign", available(visual));
    shared.advisorEntries = [{ index: 0, setting, status: available(setting), errors: [] }];
    return shared;
  };

  // Visual Design and an Advisor share the model: the named role still runs ordinary work.
  for (const [setting, profile] of [
    [anthropicAdvisor, ANTHROPIC_ADVISOR_AGENT],
    [admittedAdvisor, PROVIDER_EXTENSION_ADVISOR_AGENT],
    [anthropicAdvisor, ADVISOR_AGENT_NAME],
  ] as const) {
    const input = { agent: profile, task: "t", model: "visual-design:low" };
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, collision(setting));
    assert.equal(refused.refusal?.code, "advisor-mismatch", profile);
    assert.match(
      refused.refusal?.message ?? "",
      /Visual Design runs with an ordinary agent profile/,
    );
    assert.deepEqual(input, before, profile);
    assert.deepEqual(refused.corrections, [], profile);
  }

  // The same role name with an ordinary profile is corrected and allowed.
  const ordinary = { agent: "worker", task: "t", model: "visual-design:low" };
  assert.equal(inspectSubagentLaunch(ordinary, collision(anthropicAdvisor)).refusal, undefined);
  assert.equal(ordinary.model, "visual/visual-model:low");
});

test("a reading Advisor launches under its own profile and is refused with another model", () => {
  const reading = (overrides: Partial<RuntimeState> = {}): RuntimeState => {
    const current = state();
    current.advisorRead = [true];
    return { ...current, ...overrides };
  };
  // Both correction modes accept the exact profile with its exact model, and leave the call alone.
  for (const launchCorrection of ["correct", "block"] as const) {
    const active = reading({ launchCorrection });
    const accepted = {
      agent: ADVISOR_READ_AGENT_NAME,
      task: "q",
      model: "advice/advisor-model:medium",
    };
    const before = structuredClone(accepted);
    const check = inspectSubagentLaunch(accepted, active);
    assert.equal(check.refusal, undefined, launchCorrection);
    assert.deepEqual(
      accepted,
      before,
      `a conformant reading launch stays as sent in ${launchCorrection}`,
    );
    assert.deepEqual(check.children, ["advisor"], launchCorrection);

    // The reading profile is an Advisor profile, so it never executes work as an ordinary model.
    const wrongModel = {
      agent: ADVISOR_READ_AGENT_NAME,
      task: "q",
      model: "example/small-model:low",
    };
    const refused = inspectSubagentLaunch(wrongModel, active);
    assert.equal(refused.refusal?.code, "advisor-mismatch", launchCorrection);
    assert.match(refused.refusal?.message ?? "", /is not a configured Advisor/, launchCorrection);
  }
  // Advisor-only mode checks an Advisor child too: a reading launch with no model is refused
  // instead of passing as an unknown child that names no ordinary role.
  const advisorOnly = reading();
  advisorOnly.effective.intensity = "off";
  assert.equal(
    inspectSubagentLaunch({ agent: ADVISOR_READ_AGENT_NAME, task: "q" }, advisorOnly).refusal?.code,
    "missing-model",
  );
});

// The reviewed provider, its two packaged profiles and a user agent of the operator's, which this
// policy must never replace or refuse. The launch check reads the installed package itself, so the
// fixture is a real managed install in a temp agent directory, never a stub.
const REVIEWED_PROVIDER = KNOWN_TOOL_SURFACE[0].provider;
const EXECUTION_AGENT = KNOWN_TOOL_SURFACE[0].executionAgent;
const READER_AGENT = KNOWN_TOOL_SURFACE[0].readerAgent;
const REVIEWED_PACKAGE_NAME = KNOWN_TOOL_SURFACE[0].package;
const USER_AGENT = "writer";
const extensionModel = { provider: REVIEWED_PROVIDER, model: "reviewed-model" };

async function writeSiblingPackage(directory: string): Promise<string> {
  const managed = join(directory, "npm", "node_modules", REVIEWED_PACKAGE_NAME);
  await mkdir(managed, { recursive: true });
  await writeFile(
    join(managed, "package.json"),
    JSON.stringify({
      name: REVIEWED_PACKAGE_NAME,
      version: "9.9.9",
      pi: { extensions: ["./index.js"] },
    }),
  );
  await writeFile(join(managed, "index.js"), "export default function () {}\n");
  await writeFile(
    join(directory, "settings.json"),
    JSON.stringify({ packages: [`npm:${REVIEWED_PACKAGE_NAME}@1.0.0`] }),
  );
  return managed;
}

const AGENT_DIR_BEFORE = process.env.PI_CODING_AGENT_DIR;
const PROVIDER_AGENT_DIR = await mkdtemp(join(tmpdir(), "launch-guard-provider-"));
process.env.PI_CODING_AGENT_DIR = PROVIDER_AGENT_DIR;
const PROVIDER_MANAGED = await writeSiblingPackage(PROVIDER_AGENT_DIR);
// The neutral directory the Advisors of an admitted provider run in: a value the guard only compares,
// never a directory this file creates.
const ADVISOR_NEUTRAL_DIR = join(PROVIDER_AGENT_DIR, "advisor-neutral");
const PROVIDER_PLUGIN_ROOT = join(
  PROVIDER_AGENT_DIR,
  "npm",
  "node_modules",
  "pi-delegation-policy",
);
after(async () => {
  if (AGENT_DIR_BEFORE === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = AGENT_DIR_BEFORE;
  await rm(PROVIDER_AGENT_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

function providerState(overrides: Partial<RuntimeState> = {}): RuntimeState {
  const current = state({ small: extensionModel });
  current.modelStatuses.set("small", { kind: "available", model: model(extensionModel) as never });
  current.extensionProviders = [REVIEWED_PROVIDER];
  current.cwd = process.cwd();
  current.packageRoot = PROVIDER_PLUGIN_ROOT;
  current.advisorCwd = ADVISOR_NEUTRAL_DIR;
  return { ...current, ...overrides };
}

function cliProviderState(): RuntimeState {
  const cliModel = { provider: "antigravity-acp-cli", model: "reviewed-model" };
  const current = state({ small: cliModel });
  current.modelStatuses.set("small", { kind: "available", model: model(cliModel) as never });
  current.extensionProviders = [cliModel.provider];
  current.cwd = process.cwd();
  current.packageRoot = PROVIDER_PLUGIN_ROOT;
  current.advisorCwd = ADVISOR_NEUTRAL_DIR;
  return current;
}

const extensionCall = () => ({
  agent: "worker",
  task: "t",
  model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
});
/** The same model through the packaged profile that loads its package: the case still checked. */
const profileCall = () => ({
  agent: EXECUTION_AGENT,
  task: "t",
  model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
});

test("a model a provider extension serves launches as stated, on the extensions the child inherits", () => {
  const active = providerState();
  // The child inherits the operator's extensions, so the guard neither rewrites nor refuses it.
  const worker = extensionCall();
  const check = inspectSubagentLaunch(worker, active);
  assert.equal(check.refusal, undefined);
  assert.equal(worker.agent, "worker");
  assert.deepEqual(check.corrections, []);

  // A call that names no agent keeps naming none.
  const absent = { task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` };
  assert.equal(inspectSubagentLaunch(absent, providerState()).refusal, undefined);
  assert.equal((absent as { agent?: string }).agent, undefined);

  // Naming the profile already is the idempotent case: nothing is written and nothing is noted.
  const correct = {
    agent: EXECUTION_AGENT,
    task: "t",
    model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
  };
  const before = structuredClone(correct);
  const idempotent = inspectSubagentLaunch(correct, active);
  assert.equal(idempotent.refusal, undefined);
  assert.deepEqual(idempotent.corrections, []);
  assert.equal(idempotent.note, undefined);
  assert.deepEqual(correct, before);

  // Every launch shape keeps the agent it stated: tasks, a chain step, a group inside a chain, and a
  // parallel workflow whose model is the call's own.
  for (const [call, agents] of [
    [
      {
        tasks: [{ agent: "worker", task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` }],
      },
      (input: Record<string, unknown>) => (input.tasks as Array<{ agent: string }>)[0]!.agent,
    ],
    [
      {
        chain: [{ agent: "worker", task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` }],
      },
      (input: Record<string, unknown>) => (input.chain as Array<{ agent: string }>)[0]!.agent,
    ],
    [
      {
        chain: [
          {
            parallel: [
              { agent: "worker", task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` },
            ],
          },
        ],
      },
      (input: Record<string, unknown>) =>
        (input.chain as Array<{ parallel: Array<{ agent: string }> }>)[0]!.parallel[0]!.agent,
    ],
    [
      {
        workflow: "parallel",
        model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
        args: { tasks: [{ agent: "worker", task: "t" }] },
      },
      (input: Record<string, unknown>) =>
        (input.args as { tasks: Array<{ agent: string }> }).tasks[0]!.agent,
    ],
  ] as const) {
    const input = structuredClone(call) as Record<string, unknown>;
    const shapeCheck = inspectSubagentLaunch(input, providerState());
    assert.equal(shapeCheck.refusal, undefined, JSON.stringify(call));
    assert.equal(agents(input), "worker", JSON.stringify(call));
    assert.deepEqual(shapeCheck.corrections, [], JSON.stringify(call));
  }
});

// Every builtin, alias and agent of the operator's runs as stated with any provider: what a child
// loads is the host's business, and the extensions it inherits are the ones the parent has.
test("no builtin, alias or own agent is rewritten or refused for its provider", () => {
  for (const agent of [
    "worker",
    "delegate",
    "reviewer",
    "scout",
    "oracle",
    "evidence-auditor",
    "researcher",
    "claude-code",
    "developer",
    "coder",
    USER_AGENT,
  ]) {
    const input = { agent, task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` };
    const before = structuredClone(input);
    const check = inspectSubagentLaunch(input, providerState());
    assert.equal(check.refusal, undefined, agent);
    assert.deepEqual(check.corrections, [], agent);
    assert.deepEqual(input, before, agent);
  }
  // A provider this package has no profile for at all is treated the same way.
  const unlisted = { provider: "unlisted-provider", model: "own-model" };
  const active = state({ small: unlisted });
  active.modelStatuses.set("small", { kind: "available", model: model(unlisted) as never });
  active.extensionProviders = ["unlisted-provider"];
  const own = { agent: "worker", task: "t", model: "unlisted-provider/own-model:high" };
  assert.equal(inspectSubagentLaunch(own, active).refusal, undefined);
  assert.equal(own.agent, "worker");
  // Naming a packaged profile is the one case still checked, and the right one passes as it is.
  const conformant = {
    agent: READER_AGENT,
    task: "t",
    model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
  };
  const conformantCheck = inspectSubagentLaunch(conformant, providerState());
  assert.equal(conformantCheck.refusal, undefined);
  assert.deepEqual(conformantCheck.corrections, []);
});

// `subagentOnlyExtensions` is static frontmatter, so a packaged profile loads its package whatever
// the model is. Naming one with another provider would load it unchecked and for nothing.
test("a packaged profile named with another provider is refused, and its own provider is checked", () => {
  for (const agent of [EXECUTION_AGENT, READER_AGENT]) {
    const input = { agent, task: "t", model: "other/large-model:high" };
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, providerState());
    assert.equal(refused.refusal?.code, "provider-profile", agent);
    assert.match(
      refused.refusal?.message ?? "",
      new RegExp(`loads ${REVIEWED_PACKAGE_NAME}`),
      agent,
    );
    assert.match(refused.refusal?.message ?? "", /is not from that provider/, agent);
    assert.deepEqual(input, before, agent);

    const accepted = { agent, task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` };
    const check = inspectSubagentLaunch(accepted, providerState());
    assert.equal(check.refusal, undefined, agent);
    assert.deepEqual(check.corrections, [], agent);
    assert.equal(accepted.agent, agent, agent);
  }
  // The same reviewed package registers the native CLI provider id in 0.1.27; its packaged profiles
  // load the same sibling and accept that id without rewriting anything.
  for (const agent of [EXECUTION_AGENT, READER_AGENT]) {
    const accepted = { agent, task: "t", model: "antigravity-acp-cli/reviewed-model:high" };
    const check = inspectSubagentLaunch(accepted, cliProviderState());
    assert.equal(check.refusal, undefined, agent);
    assert.deepEqual(check.corrections, [], agent);
  }
});

// The two Advisor profiles that serve an admitted provider load the same sibling, so their install is
// checked at launch too: a consultation that cannot be served is refused as an Advisor error here
// instead of failing inside the child after the brief has already been sent.
test("the Advisor profiles that load the sibling are checked at launch like any other", async () => {
  const adviceModel = { provider: REVIEWED_PROVIDER, model: "advice-from-extension" };
  const adviceState = (intensity: "aggressive" | "off", read: boolean) => {
    const current = providerState();
    current.effective.intensity = intensity;
    current.admissions = {
      [REVIEWED_PROVIDER]: { package: REVIEWED_PACKAGE_NAME, version: "1.0.0" },
    };
    // The slot's flag is what resolves the reading profile, and the check runs on the profile the
    // child will actually run: one admission, two profiles worth checking.
    current.advisorRead = read ? [true] : [];
    current.advisorCwd = ADVISOR_NEUTRAL_DIR;
    current.advisorEntries = [
      {
        index: 0,
        setting: adviceModel,
        status: { kind: "available", model: model(adviceModel) as never },
        errors: [],
      },
    ];
    return current;
  };
  const calls = [
    { agent: PROVIDER_EXTENSION_ADVISOR_AGENT, read: false },
    { agent: PROVIDER_EXTENSION_ADVISOR_READ_AGENT, read: true },
  ].map(({ agent, read }) => ({
    agent,
    read,
    call: { agent, task: "q", model: `${REVIEWED_PROVIDER}/advice-from-extension:high` },
  }));
  // Both axes are exercised: with delegation off the Advisor is the only launch left, and it is the
  // case where refusing for an uncomputed pair made a healthy consultation impossible.
  for (const { agent, read, call } of calls) {
    for (const intensity of ["aggressive", "off"] as const) {
      assert.equal(
        inspectSubagentLaunch(structuredClone(call), adviceState(intensity, read)).refusal,
        undefined,
        `healthy ${agent} with delegation ${intensity}`,
      );
    }
  }

  await rm(PROVIDER_MANAGED, { recursive: true, force: true });
  try {
    for (const { agent, read, call } of calls) {
      for (const intensity of ["aggressive", "off"] as const) {
        const input = structuredClone(call);
        const refused = inspectSubagentLaunch(input, adviceState(intensity, read));
        const where = `${agent} with delegation ${intensity}`;
        assert.equal(refused.refusal?.code, "provider-profile", where);
        assert.match(
          refused.refusal?.message ?? "",
          new RegExp(`the Advisor profile "${agent}"`),
          where,
        );
        assert.match(refused.refusal?.message ?? "", /cannot be confirmed/, where);
        assert.doesNotMatch(
          refused.refusal?.message ?? "",
          /was not resolved in this session/,
          `a refused Advisor names the package cause, not a missing check (${where})`,
        );
        assert.deepEqual(input, call, `${agent} is never rewritten`);
        assert.deepEqual(refused.corrections, [], where);
      }
    }
  } finally {
    await writeSiblingPackage(PROVIDER_AGENT_DIR);
  }
});

// Anthropic's opt-in now names the installed package in static frontmatter, exactly like the admitted
// provider, so both of its profiles are checked against that install at launch. The manifest version
// is reported to the status line and never compared: no version admits or refuses anything here.
test("the Anthropic Advisor profiles are checked against the installed package at launch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "launch-guard-anthropic-"));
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
  const anthropicAdvisor = {
    provider: "anthropic",
    model: "claude",
    providerExtension: "anthropic-auth" as const,
  };
  // One opt-in, two profiles worth checking: the flag decides which one the call names.
  const anthropicState = (read: boolean): RuntimeState => {
    const current = state({ advisors: [anthropicAdvisor] });
    current.cwd = process.cwd();
    current.packageRoot = pluginRoot;
    current.advisorRead = read ? [true] : [];
    current.advisorEntries = [
      {
        index: 0,
        setting: anthropicAdvisor,
        status: { kind: "available", model: model(anthropicAdvisor) as never },
        errors: [],
      },
    ];
    return current;
  };
  const calls = [
    { agent: ANTHROPIC_ADVISOR_AGENT, read: false },
    { agent: ANTHROPIC_ADVISOR_READ_AGENT, read: true },
  ].map(({ agent, read }) => ({
    agent,
    read,
    call: { agent, task: "q", model: "anthropic/claude:high" },
  }));
  try {
    // A version no release of this package ever reviewed is installed and still passes.
    await install("9.9.9");
    for (const { agent, read, call } of calls) {
      for (const intensity of ["aggressive", "off"] as const) {
        const active = anthropicState(read);
        active.effective.intensity = intensity;
        assert.equal(
          inspectSubagentLaunch(structuredClone(call), active).refusal,
          undefined,
          `healthy ${agent} with delegation ${intensity}`,
        );
      }
    }

    // The guard's one package serves provider "anthropic", so a model of another provider that
    // somehow resolves to either half of the pair is refused instead of loading that package for it.
    // Runtime validation already reports such a slot, which is why this shape has to be built by hand:
    // the refusal is the defense in depth, not the only check.
    const foreign = {
      provider: "foreign",
      model: "foreign-model",
      providerExtension: "anthropic-auth" as const,
    };
    for (const agent of [ANTHROPIC_ADVISOR_AGENT, ANTHROPIC_ADVISOR_READ_AGENT]) {
      const current = state({ advisors: [foreign] });
      current.cwd = process.cwd();
      current.packageRoot = pluginRoot;
      current.advisorEntries = [
        {
          index: 0,
          setting: foreign,
          status: { kind: "available", model: model(foreign) as never },
          errors: [],
        },
      ];
      const input = { agent, task: "q", model: "foreign/foreign-model:high" };
      const refused = inspectSubagentLaunch(input, current);
      assert.equal(refused.refusal?.code, "provider-profile", agent);
      assert.match(
        refused.refusal?.message ?? "",
        /is the profile that serves provider "anthropic"/,
        agent,
      );
      assert.deepEqual(input, { agent, task: "q", model: "foreign/foreign-model:high" });
    }

    // Installed but not listed by the user in settings: the child would load code you never chose.
    await install("9.9.9", []);
    for (const { agent, read, call } of calls) {
      const refused = inspectSubagentLaunch(structuredClone(call), anthropicState(read));
      assert.equal(refused.refusal?.code, "provider-profile", agent);
      assert.match(refused.refusal?.message ?? "", /do not list it/, agent);
    }

    // Missing install: refused with the cause, and the call is never rewritten into another profile.
    await rm(managed, { recursive: true, force: true });
    for (const { agent, read, call } of calls) {
      const input = structuredClone(call);
      const refused = inspectSubagentLaunch(input, anthropicState(read));
      const where = `${agent}`;
      assert.equal(refused.refusal?.code, "provider-profile", where);
      assert.match(
        refused.refusal?.message ?? "",
        new RegExp(`the Advisor profile "${agent}" loads ${ANTHROPIC_PROVIDER_PACKAGE}`),
        where,
      );
      assert.match(refused.refusal?.message ?? "", /cannot be confirmed/, where);
      assert.doesNotMatch(
        refused.refusal?.message ?? "",
        /was not resolved in this session/,
        `a refused Advisor names the package cause (${where})`,
      );
      assert.deepEqual(input, call, `${agent} is never rewritten`);
      assert.deepEqual(refused.corrections, [], where);
    }
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

// An extension may register a provider the host already serves with its own catalog. The child then
// resolves `provider/model` without any packaged profile, so nothing is missing and nothing is
// refused: the extension only shapes the request, which is the child's business, not this policy's.
const SERVED_PROVIDER = "anthropic";
const SERVED_MODEL = getBuiltinModels(SERVED_PROVIDER)[0]!.id;
const servedReference = `${SERVED_PROVIDER}/${SERVED_MODEL}`;

function servedProviderState(overrides: Partial<GlobalDefaults> = {}): RuntimeState {
  const served = { provider: SERVED_PROVIDER, model: SERVED_MODEL };
  const current = state({ small: served, ...overrides });
  current.modelStatuses.set("small", { kind: "available", model: model(served) as never });
  current.extensionProviders = [SERVED_PROVIDER];
  return current;
}

test("a provider an extension registers and the host also serves needs no packaged profile", () => {
  for (const agent of ["worker", "delegate", "reviewer", ""]) {
    const input: Record<string, unknown> = { task: "t", model: `${servedReference}:high` };
    if (agent) input.agent = agent;
    const before = structuredClone(input);
    const check = inspectSubagentLaunch(input, servedProviderState());
    assert.equal(check.refusal, undefined, agent || "no agent");
    assert.deepEqual(check.corrections, [], agent || "no agent");
    assert.deepEqual(input, before, `${agent || "no agent"} keeps the profile it stated`);
  }
  // A role name reaching the same model is corrected as any role name is, and needs no profile.
  const named = { agent: "worker", task: "t", model: "small" };
  const namedCheck = inspectSubagentLaunch(named, servedProviderState());
  assert.equal(namedCheck.refusal, undefined);
  // No level was stated, so the guard adds the one a policy-less role gets: `medium`.
  assert.equal(named.model, `${servedReference}:medium`);
  assert.deepEqual(
    namedCheck.corrections.map((correction) => correction.code),
    ["role-alias"],
    "a served builtin provider is resolved, never rewritten into a packaged profile",
  );

  // A model the catalog does not list, such as one from the operator's own models file, launches as
  // stated too: the child reads the same files and inherits the same extensions.
  const uncatalogued = { provider: SERVED_PROVIDER, model: "not-in-the-catalog" };
  const gap = servedProviderState({ uiDesign: uncatalogued });
  gap.modelStatuses.set("uiDesign", { kind: "available", model: model(uncatalogued) as never });
  const custom = {
    agent: "worker",
    task: "t",
    model: `${SERVED_PROVIDER}/not-in-the-catalog:high`,
  };
  const gapCheck = inspectSubagentLaunch(custom, gap);
  assert.equal(gapCheck.refusal, undefined);
  assert.deepEqual(custom, {
    agent: "worker",
    task: "t",
    model: `${SERVED_PROVIDER}/not-in-the-catalog:high`,
  });
});

// A refusal tells the model how to retry, so it must never advertise the launch it just refused.
test("a refusal never lists a role launch the same guard refuses", () => {
  const unhonoured = state({ thinking: { large: { level: "xhigh" } } });

  for (const [active, roleLine, modelText, label] of [
    [unhonoured, /Large: model/, /xhigh/, "thinking policy"],
  ] as const) {
    const refusal = inspectSubagentLaunch(
      { agent: "worker", task: "t", model: "example/not-a-role:high" },
      active,
    ).refusal;
    const message = refusal?.message ?? "";
    assert.match(message, /Allowed launches:/, label);
    assert.doesNotMatch(message, roleLine, `${label}: the refused role is not advertised`);
    assert.doesNotMatch(message, modelText, `${label}: nor is its model`);
    // The roles that can launch keep their line, so the list stays useful instead of empty.
    assert.match(message, /- Small: model "example\/small-model:LEVEL"/, label);
  }

  // The level refusal names what the resolved model accepts, so the agent can pick one.
  const stated = inspectSubagentLaunch(
    { agent: "worker", task: "t", model: "other/large-model:xhigh" },
    unhonoured,
  ).refusal;
  assert.equal(stated?.code, "thinking-unsupported");
  assert.match(stated?.message ?? "", /supported levels: off, minimal, low, medium, high/);
  const byName = inspectSubagentLaunch(
    { agent: "worker", task: "t", model: "large" },
    unhonoured,
  ).refusal;
  assert.equal(byName?.code, "thinking-unsupported");
  assert.match(byName?.message ?? "", /\(supported levels: off, minimal, low, medium, high\)/);
  // A model that accepts no level at all says so instead of printing an empty list.
  const hostile = state({ thinking: { large: { level: "medium" } } });
  hostile.modelStatuses.set("large", {
    kind: "available",
    model: {
      ...model(large),
      thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null },
    } as never,
  });
  const none = inspectSubagentLaunch(
    { agent: "worker", task: "t", model: "other/large-model:medium" },
    hostile,
  ).refusal;
  assert.equal(none?.code, "thinking-unsupported");
  assert.match(none?.message ?? "", /\(no level is supported\)/);
});

test("the sibling check runs at launch, so a package gone after validation is refused", async () => {
  // Validation resolved this package once. Removing it afterwards is exactly the window between
  // that answer and the child's own load, and the launch check has to close it.
  assert.equal(inspectSubagentLaunch(profileCall(), providerState()).refusal, undefined);
  await rm(PROVIDER_MANAGED, { recursive: true, force: true });
  try {
    // A builtin agent names no package, so the same removal does not refuse it.
    assert.equal(inspectSubagentLaunch(extensionCall(), providerState()).refusal, undefined);
    const input = profileCall();
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, providerState());
    assert.equal(refused.refusal?.code, "provider-profile");
    assert.match(refused.refusal?.message ?? "", /cannot be confirmed as installed in/);
    assert.match(refused.refusal?.message ?? "", /install it as a user package/);
    assert.deepEqual(input, before, "a refused call is never rewritten");
    assert.deepEqual(refused.corrections, []);
  } finally {
    await writeSiblingPackage(PROVIDER_AGENT_DIR);
  }

  // A profile whose sibling cannot be located at all, because the parent never recorded the pair,
  // fails closed instead of passing.
  const unresolved = inspectSubagentLaunch(
    profileCall(),
    providerState({ cwd: undefined, packageRoot: undefined }),
  );
  assert.equal(unresolved.refusal?.code, "provider-profile");
  assert.match(unresolved.refusal?.message ?? "", /was not resolved in this session/);
  assert.match(unresolved.refusal?.message ?? "", /reload the session/);
});

test("block mode has no provider profile to refuse, and an Advisor keeps its own", () => {
  const blocking = providerState();
  blocking.launchCorrection = "block";
  const input = extensionCall();
  const before = structuredClone(input);
  const passed = inspectSubagentLaunch(input, blocking);
  assert.equal(passed.refusal, undefined);
  assert.deepEqual(input, before);
  assert.deepEqual(passed.corrections, []);
  // Naming the packaged profile is not a correction in block mode either.
  const conformant = inspectionOfBlockingProfile(blocking);
  assert.equal(conformant.refusal, undefined);

  // An Advisor child never becomes an execution child, whatever its provider.
  const advisorModel = { provider: REVIEWED_PROVIDER, model: "advice-from-extension" };
  const active = providerState();
  active.advisorEntries = [
    {
      index: 0,
      setting: advisorModel,
      status: { kind: "available", model: model(advisorModel) as never },
      errors: [],
    },
  ];
  const advisorCall = {
    agent: ADVISOR_AGENT_NAME,
    task: "q",
    model: `${REVIEWED_PROVIDER}/advice-from-extension:high`,
  };
  const advisorCheck = inspectSubagentLaunch(advisorCall, active);
  assert.equal(advisorCheck.refusal, undefined);
  assert.equal(advisorCall.agent, ADVISOR_AGENT_NAME);
  assert.deepEqual(advisorCheck.corrections, []);
});

function inspectionOfBlockingProfile(blocking: RuntimeState) {
  return inspectSubagentLaunch(
    { agent: EXECUTION_AGENT, task: "t", model: `${REVIEWED_PROVIDER}/reviewed-model:high` },
    blocking,
  );
}

test("a model of no role, or a launch delegation does not check, keeps its own refusal", () => {
  // The provider check runs after the model and role checks, so an unknown model still says so.
  const unknown = inspectSubagentLaunch(
    { agent: "worker", task: "t", model: `${REVIEWED_PROVIDER}/not-a-role-model:high` },
    providerState(),
  );
  assert.equal(unknown.refusal?.code, "wrong-model");
  assert.match(unknown.refusal?.message ?? "", /not the model of any enabled role/);

  // With delegation off, an ordinary child is not this policy's to correct; the Advisor stays one.
  const advisorOnly = providerState();
  advisorOnly.effective.intensity = "off";
  const untouched = extensionCall();
  const before = structuredClone(untouched);
  assert.equal(inspectSubagentLaunch(untouched, advisorOnly).refusal, undefined);
  assert.deepEqual(untouched, before);
});

test("a reading Advisor is refused when the call asks the host to branch the session", () => {
  const active = state();
  active.advisorRead = [true];
  for (const input of [
    {
      agent: ADVISOR_READ_AGENT_NAME,
      task: "q",
      model: "advice/advisor-model:medium",
      context: "fork",
    },
    {
      agent: ADVISOR_READ_AGENT_NAME,
      task: "q",
      model: "advice/advisor-model:medium",
      options: { context: "fork" },
    },
  ]) {
    const before = structuredClone(input);
    const refused = inspectSubagentLaunch(input, active);
    assert.equal(refused.refusal?.code, "advisor-fork-context", JSON.stringify(input));
    assert.match(refused.refusal?.message ?? "", /fresh context with its brief/);
    assert.deepEqual(input, before, "the call is inspected, never rewritten");
  }
  // The same reading launch without a fork is accepted, so the refusal is specific to the context.
  assert.equal(
    inspectSubagentLaunch(
      { agent: ADVISOR_READ_AGENT_NAME, task: "q", model: "advice/advisor-model:medium" },
      active,
    ).refusal,
    undefined,
  );
});

// ---------------------------------------------------------------------------------------------
// The neutral directory of an admitted provider's Advisors. Their runtime reads the workspace rules
// of the directory the child runs in, so those two profiles run outside the project. What that buys
// is only the project's rules: the runtime keeps its global ones, its native tools and its own file
// reads, so a brief for such an Advisor has to name absolute paths.
// ---------------------------------------------------------------------------------------------
/** The Advisor served through the admission every case here uses. */
const neutralAdvisorModel = { provider: REVIEWED_PROVIDER, model: "neutral-advisor" };

function neutralState(overrides: Partial<RuntimeState> = {}): RuntimeState {
  const current = providerState();
  current.admissions = {
    [REVIEWED_PROVIDER]: { package: REVIEWED_PACKAGE_NAME, version: "1.0.0" },
  };
  current.advisorEntries = [
    {
      index: 0,
      setting: neutralAdvisorModel,
      status: { kind: "available", model: model(neutralAdvisorModel) as never },
      errors: [],
    },
  ];
  return { ...current, ...overrides };
}

/** One Advisor launch of that provider, as a call states it. */
const neutralCall = (agent: string): Record<string, unknown> => ({
  agent,
  task: "q",
  model: `${REVIEWED_PROVIDER}/neutral-advisor:high`,
});

test("an Advisor of an admitted provider runs in the neutral directory, and the note says why", () => {
  const input = neutralCall(PROVIDER_EXTENSION_ADVISOR_AGENT);
  const check = inspectSubagentLaunch(input, neutralState());
  assert.equal(check.refusal, undefined);
  assert.equal(input.cwd, ADVISOR_NEUTRAL_DIR, "the child carries the neutral directory");
  assert.deepEqual(check.corrections, [
    { code: "advisor-neutral-cwd", applied: ADVISOR_NEUTRAL_DIR },
  ]);
  assert.match(check.note ?? "", /cwd → "/);
  assert.match(check.note ?? "", /workspace rules/);
  assert.match(check.note ?? "", /absolute paths/);
});

test("the reading profile of that provider runs in the neutral directory too", () => {
  const active = neutralState();
  active.advisorRead = [true];
  const input = neutralCall(PROVIDER_EXTENSION_ADVISOR_READ_AGENT);
  const check = inspectSubagentLaunch(input, active);
  assert.equal(check.refusal, undefined);
  assert.equal(input.cwd, ADVISOR_NEUTRAL_DIR);
  assert.deepEqual(check.corrections, [
    { code: "advisor-neutral-cwd", applied: ADVISOR_NEUTRAL_DIR },
  ]);
});

test("an ordinary Advisor keeps the directory the call states", () => {
  const input: Record<string, unknown> = {
    agent: ADVISOR_AGENT_NAME,
    task: "q",
    model: "advice/advisor-model:medium",
    cwd: "/stated",
  };
  const check = inspectSubagentLaunch(input, state());
  assert.equal(check.refusal, undefined);
  assert.equal(input.cwd, "/stated");
  assert.deepEqual(check.corrections, []);
  assert.equal(check.note, undefined);
});

test("the execution and reading profiles of that provider keep the directory", () => {
  for (const agent of [EXECUTION_AGENT, READER_AGENT]) {
    const input: Record<string, unknown> = {
      agent,
      task: "t",
      model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
      cwd: "/stated",
    };
    const check = inspectSubagentLaunch(input, neutralState());
    assert.equal(check.refusal, undefined, agent);
    assert.equal(input.cwd, "/stated", agent);
    assert.deepEqual(check.corrections, [], agent);
  }
});

test("the Anthropic opt-in keeps the directory the call states", async () => {
  const directory = await mkdtemp(join(tmpdir(), "launch-guard-neutral-anthropic-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  const managed = join(directory, "npm", "node_modules", ANTHROPIC_PROVIDER_PACKAGE);
  try {
    await mkdir(managed, { recursive: true });
    await writeFile(
      join(managed, "package.json"),
      JSON.stringify({
        name: ANTHROPIC_PROVIDER_PACKAGE,
        version: "9.9.9",
        pi: { extensions: ["./index.js"] },
      }),
    );
    await writeFile(join(managed, "index.js"), "export default function () {}\n");
    await writeFile(
      join(directory, "settings.json"),
      JSON.stringify({ packages: [`npm:${ANTHROPIC_PROVIDER_PACKAGE}@3.4.3`] }),
    );
    const optIn = {
      provider: "anthropic",
      model: "claude",
      providerExtension: "anthropic-auth" as const,
    };
    const current = state({ advisors: [optIn] });
    current.cwd = process.cwd();
    current.packageRoot = join(directory, "npm", "node_modules", "pi-delegation-policy");
    current.advisorCwd = ADVISOR_NEUTRAL_DIR;
    current.advisorEntries = [
      {
        index: 0,
        setting: optIn,
        status: { kind: "available", model: model(optIn) as never },
        errors: [],
      },
    ];
    const input: Record<string, unknown> = {
      agent: ANTHROPIC_ADVISOR_AGENT,
      task: "q",
      model: "anthropic/claude:high",
      cwd: "/stated",
    };
    const check = inspectSubagentLaunch(input, current);
    assert.equal(check.refusal, undefined);
    assert.equal(input.cwd, "/stated");
    assert.deepEqual(check.corrections, []);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("only the Advisor child of a parallel call receives the neutral directory", () => {
  const input: Record<string, unknown> = {
    workflow: "parallel",
    cwd: "/stated-top",
    args: {
      tasks: [
        neutralCall(PROVIDER_EXTENSION_ADVISOR_AGENT),
        {
          agent: "worker",
          task: "t",
          model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
          cwd: "/stated-child",
        },
      ],
    },
  };
  const check = inspectSubagentLaunch(input, neutralState());
  assert.equal(check.refusal, undefined);
  const tasks = (input.args as { tasks: Array<Record<string, unknown>> }).tasks;
  assert.equal(tasks[0]?.cwd, ADVISOR_NEUTRAL_DIR, "the Advisor runs outside the project");
  assert.equal(tasks[1]?.cwd, "/stated-child", "the other child keeps its own directory");
  assert.equal(input.cwd, "/stated-top", "no directory is ever shared for the whole call");
  assert.deepEqual(check.corrections, [
    { code: "advisor-neutral-cwd", applied: ADVISOR_NEUTRAL_DIR, child: 1 },
  ]);
});

test("a child already stating the neutral directory is left alone", () => {
  const input = { ...neutralCall(PROVIDER_EXTENSION_ADVISOR_AGENT), cwd: ADVISOR_NEUTRAL_DIR };
  const check = inspectSubagentLaunch(input, neutralState());
  assert.equal(check.refusal, undefined);
  assert.equal(input.cwd, ADVISOR_NEUTRAL_DIR);
  assert.deepEqual(check.corrections, []);
  assert.equal(check.note, undefined);
});

test("the neutral directory is written with the launch correction off", () => {
  const input = neutralCall(PROVIDER_EXTENSION_ADVISOR_AGENT);
  const check = inspectSubagentLaunch(input, neutralState({ launchCorrection: "block" }));
  assert.equal(check.refusal, undefined);
  assert.equal(input.cwd, ADVISOR_NEUTRAL_DIR);
  assert.deepEqual(check.corrections, [
    { code: "advisor-neutral-cwd", applied: ADVISOR_NEUTRAL_DIR },
  ]);
  // The same mode still refuses a model no role uses: this is not a second, softer setting.
  assert.equal(
    inspectSubagentLaunch(
      { agent: "worker", task: "t", model: "example/other-model:high" },
      neutralState({ launchCorrection: "block" }),
    ).refusal?.code,
    "wrong-model",
  );
});

test("a session without a neutral directory refuses only that launch", () => {
  const active = neutralState({ advisorCwd: undefined });
  const input = neutralCall(PROVIDER_EXTENSION_ADVISOR_AGENT);
  const refused = inspectSubagentLaunch(input, active);
  assert.equal(refused.refusal?.code, "advisor-neutral-cwd-unavailable");
  assert.match(refused.refusal?.message ?? "", /neutral directory/);
  assert.equal(input.cwd, undefined, "a refused call is never rewritten");
  assert.deepEqual(refused.corrections, []);
  // The session keeps working for everything that does not need that directory.
  const worker: Record<string, unknown> = {
    agent: "worker",
    task: "t",
    model: `${REVIEWED_PROVIDER}/reviewed-model:high`,
  };
  assert.equal(
    inspectSubagentLaunch(worker, neutralState({ advisorCwd: undefined })).refusal,
    undefined,
  );
  assert.equal(worker.cwd, undefined);
  // An ordinary Advisor of a session with no such directory is not affected by that absence.
  const ordinary: Record<string, unknown> = {
    agent: ADVISOR_AGENT_NAME,
    task: "q",
    model: "advice/advisor-model:medium",
  };
  assert.equal(inspectSubagentLaunch(ordinary, state()).refusal, undefined);
  assert.equal(ordinary.cwd, undefined);
});
