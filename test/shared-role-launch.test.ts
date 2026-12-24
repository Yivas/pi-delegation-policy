import assert from "node:assert/strict";
import test from "node:test";
import { resolveDelegateState } from "../src/config.ts";
import { inspectSubagentLaunch } from "../src/launch-guard.ts";
import { buildDelegationPolicy } from "../src/prompt.ts";
import type { RuntimeState } from "../src/runtime.ts";
import { CURRENT_SCHEMA_VERSION } from "../src/types.ts";

const shared = { provider: "example", model: "shared" };
function fixture(): RuntimeState {
  const session = { schemaVersion: CURRENT_SCHEMA_VERSION };
  const effective = resolveDelegateState(
    {
      ...session,
      intensity: "normal",
      small: null,
      medium: null,
      large: shared,
      advisorMode: "off",
    },
    session,
  );
  const modelStatuses: RuntimeState["modelStatuses"] = new Map();
  for (const role of ["large", "imageAnalysis", "design3d", "design3d2"] as const) {
    effective[role] = shared;
    modelStatuses.set(role, {
      kind: "available",
      model: {
        provider: shared.provider,
        id: shared.model,
        api: "openai-completions",
        reasoning: true,
        input: ["text", "image"],
      } as never,
    });
  }
  effective.thinking.design3d = { level: "low" };
  return {
    effective,
    session,
    global: session,
    diagnostics: [],
    runtimeErrors: [],
    advisorErrors: [],
    modelStatuses,
    visualSpecialists: {
      imageAnalysis: { enabled: true, entries: [shared] },
      design3d: { enabled: true, entries: [shared, shared] },
    },
  };
}

test("shared execution roles advertise usable model aliases without changing the agent", () => {
  const state = fixture();
  const policy = buildDelegationPolicy(state) ?? "";
  const raw = { agent: "implementer", model: "example/shared:high" };
  const refused = inspectSubagentLaunch(raw, state).refusal;
  assert.equal(refused?.code, "shared-model-conflict");
  assert.doesNotMatch(refused!.message, /model: "3D Design:high"|Allowed launches/);
  const tasks = [...refused!.message.matchAll(/model: "([^"]+)"/g)].map(([, model]) => ({
    agent: "implementer",
    model,
  }));
  assert.deepEqual(
    tasks.map((t) => t.model),
    ["Large:high", "Vision:high", "3D Design 2:high"],
  );
  for (const { model } of tasks)
    assert.ok(policy.includes(`pi-subagents form: "${model!.replace(":high", ":LEVEL")}"`));
  const single = { ...tasks[0]! };
  assert.deepEqual(inspectSubagentLaunch(single, state).children, ["large"]);
  assert.deepEqual(single, raw);
  const parallel = inspectSubagentLaunch({ workflow: "parallel", args: { tasks } }, state);
  assert.equal(parallel.refusal, undefined);
  assert.deepEqual(parallel.children, ["large", "imageAnalysis", "design3d2"]);
  for (const task of tasks) assert.deepEqual(task, raw);
});

test("a shared Video slot advertises its own alias without changing the agent", () => {
  const state = fixture();
  state.videoRole = { enabled: true, entries: [shared] };
  state.effective.video = shared;
  state.modelStatuses.set("video", {
    kind: "available",
    model: {
      provider: shared.provider,
      id: shared.model,
      api: "openai-completions",
      reasoning: true,
      input: ["text", "image"],
    } as never,
  });
  const policy = buildDelegationPolicy(state) ?? "";
  const raw = { agent: "implementer", model: "example/shared:high" };
  const refused = inspectSubagentLaunch(raw, state).refusal;
  assert.equal(refused?.code, "shared-model-conflict");
  assert.match(refused!.message, /model: "Video:high"/);
  assert.ok(policy.includes('pi-subagents form: "Video:LEVEL"'));
});

test("measurement mode does not suggest aliases it refuses", () => {
  const state = fixture();
  state.launchCorrection = "block";
  const check = (model: string) => inspectSubagentLaunch({ agent: "implementer", model }, state);
  const why = check("example/shared:high").refusal;
  assert.equal(why?.code, "shared-model-conflict");
  assert.match(why!.message, /block/);
  assert.doesNotMatch(why!.message, /Large:high/);
  assert.equal(check("Large:high").refusal?.code, "wrong-model");
  const policy = buildDelegationPolicy(state) ?? "";
  assert.doesNotMatch(policy, /pi-subagents form: "Large:/);
  assert.doesNotMatch(policy, /pi-subagents form: "example\/shared:/);
  assert.match(policy, /pi-subagents form: conflict/);
});

test("negative refusals list only unambiguous names when Vision or 3D Design shares the model", () => {
  const state = fixture();
  for (const input of [
    { agent: "implementer", model: "example/unknown:high" },
    { workflow: "parallel", args: { tasks: [] } },
  ]) {
    const message = inspectSubagentLaunch(input, state).refusal?.message ?? "";
    assert.match(message, /Allowed launches:/);
    assert.doesNotMatch(message, /example\/shared/);
    assert.match(message, /- Large: model "Large:LEVEL"/);
    assert.match(message, /- Vision: model "Vision:LEVEL"/);
    assert.match(message, /- 3D Design: model "3D Design:low"/);
    assert.match(message, /- 3D Design 2: model "3D Design 2:LEVEL"/);
  }
});

test("block mode states the shared-model conflict in the allowed list", () => {
  const state = fixture();
  state.launchCorrection = "block";
  for (const input of [
    { agent: "implementer", model: "example/unknown:high" },
    { workflow: "parallel", args: { tasks: [] } },
  ]) {
    const message = inspectSubagentLaunch(input, state).refusal?.message ?? "";
    assert.match(message, /Allowed launches:/);
    assert.match(message, /conflict/);
    assert.doesNotMatch(message, /example\/shared/);
    assert.doesNotMatch(message, /- (Large|Vision|3D Design(?: 2)?): model/);
  }
});

test("the prompt offers a shared role alias only when that model resolved", () => {
  const state = fixture();
  state.effective.writing = shared;
  const unresolved = buildDelegationPolicy(state) ?? "";
  assert.match(
    unresolved,
    /- Writing: exact model base: "example\/shared"; pi-subagents form: conflict/,
  );
  assert.doesNotMatch(unresolved, /pi-subagents form: "Writing:/);
  assert.doesNotMatch(unresolved, /pi-subagents form: "example\/shared:/);

  state.modelStatuses.set("writing", {
    kind: "available",
    model: {
      provider: shared.provider,
      id: shared.model,
      api: "openai-completions",
      reasoning: true,
      input: ["text"],
    } as never,
  });
  const resolved = buildDelegationPolicy(state) ?? "";
  assert.match(resolved, /pi-subagents form: "Writing:LEVEL"/);
  assert.doesNotMatch(resolved, /pi-subagents form: "example\/shared:/);
});

test("disjoint levels, unique roles and Advisors keep their exact models", () => {
  const state = fixture();
  state.effective.thinking = {
    ...state.effective.thinking,
    large: { level: "medium" },
    imageAnalysis: { level: "low" },
    design3d: { level: "high" },
    design3d2: { level: "minimal" },
  };
  const message =
    inspectSubagentLaunch({ agent: "implementer", model: "example/unknown:high" }, state).refusal
      ?.message ?? "";
  assert.match(message, /- Large: model "example\/shared:medium"/);
  assert.match(message, /- Vision: model "example\/shared:low"/);
  assert.match(message, /- 3D Design: model "example\/shared:high"/);
  assert.match(message, /- 3D Design 2: model "example\/shared:minimal"/);
  assert.doesNotMatch(message, /conflict/);
  for (const [model, role] of [
    ["example/shared:medium", "large"],
    ["example/shared:low", "imageAnalysis"],
    ["example/shared:high", "design3d"],
    ["example/shared:minimal", "design3d2"],
  ] as const) {
    const check = inspectSubagentLaunch({ agent: "implementer", model }, state);
    assert.equal(check.refusal, undefined, model);
    assert.deepEqual(check.children, [role], model);
  }
  const policy = buildDelegationPolicy(state) ?? "";
  assert.match(policy, /pi-subagents form: "example\/shared:medium"/);
  assert.match(policy, /pi-subagents form: "example\/shared:low"/);
  assert.match(policy, /pi-subagents form: "example\/shared:high"/);
  assert.match(policy, /pi-subagents form: "example\/shared:minimal"/);
  assert.doesNotMatch(policy, /pi-subagents form: "(Large|Vision|3D Design)/);

  const unique = fixture();
  const solo = { provider: "example", model: "solo" };
  unique.effective.large = solo;
  unique.modelStatuses.set("large", {
    kind: "available",
    model: {
      provider: solo.provider,
      id: solo.model,
      api: "openai-completions",
      reasoning: true,
      input: ["text", "image"],
    } as never,
  });
  assert.match(buildDelegationPolicy(unique) ?? "", /pi-subagents form: "example\/solo:LEVEL"/);
  const uniqueMessage =
    inspectSubagentLaunch({ agent: "implementer", model: "example/unknown:high" }, unique).refusal
      ?.message ?? "";
  assert.match(uniqueMessage, /- Large: model "example\/solo:LEVEL"/);
  assert.doesNotMatch(uniqueMessage, /- Large: conflict/);

  const advised = fixture();
  advised.effective.advisorMode = "on";
  advised.effective.advisors = [shared];
  advised.modelStatuses.set("advisor", {
    kind: "available",
    model: {
      provider: shared.provider,
      id: shared.model,
      api: "openai-completions",
      reasoning: true,
      input: ["text", "image"],
    } as never,
  });
  const advisedMessage =
    inspectSubagentLaunch({ agent: "implementer", model: "example/unknown:high" }, advised).refusal
      ?.message ?? "";
  assert.match(advisedMessage, /- Advisor 1: agent "[^"]+", model "example\/shared:LEVEL"/);
  assert.match(advisedMessage, /- Large: model "Large:LEVEL"/);
  assert.match(buildDelegationPolicy(advised) ?? "", /pi-subagents form: "example\/shared:LEVEL"/);
});
