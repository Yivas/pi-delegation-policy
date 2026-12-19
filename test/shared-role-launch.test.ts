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

test("measurement mode does not suggest aliases it refuses", () => {
  const state = fixture();
  state.launchCorrection = "block";
  const check = (model: string) => inspectSubagentLaunch({ agent: "implementer", model }, state);
  const why = check("example/shared:high").refusal;
  assert.equal(why?.code, "shared-model-conflict");
  assert.match(why!.message, /block/);
  assert.doesNotMatch(why!.message, /Large:high/);
  assert.equal(check("Large:high").refusal?.code, "wrong-model");
  assert.doesNotMatch(buildDelegationPolicy(state) ?? "", /pi-subagents form: "Large:/);
});
