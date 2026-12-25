import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readAdvisorCompletion, type AdvisorSlotIdentity } from "../src/advisor-async.ts";
import { ADVISOR_AGENT_NAME } from "../src/advisor-executor.ts";
import { getAdvisorFiltersPath } from "../src/advisor-filter-mode.ts";
import { getAdvisorReadPath } from "../src/advisor-read-mode.ts";
import {
  ADVISOR_SPECIALTIES_SCOPE,
  advisorSpecialtiesAt,
  advisorSpecialtiesDiagnostic,
  emptyAdvisorSpecialties,
  getAdvisorSpecialtiesPath,
  parseAdvisorSpecialties,
  readAdvisorSpecialties,
  trimAdvisorSpecialties,
  writeAdvisorSpecialties,
} from "../src/advisor-specialties.ts";
import { CURRENT_SCHEMA_VERSION, type GlobalDefaults, type ModelRef } from "../src/types.ts";
import { getGlobalConfigPath, writeConfig } from "../src/config.ts";
import { parseCommand, statusText } from "../src/index.ts";
import { inspectSubagentLaunch } from "../src/launch-guard.ts";
import { buildDelegationPolicy } from "../src/prompt.ts";
import {
  advisorStatusLabel,
  hasAdvisorError,
  hasRuntimeError,
  loadRuntime,
  statusLabel,
} from "../src/runtime.ts";

delete process.env.PI_SUBAGENT_CHILD;
delete process.env.PI_SUBAGENT_RUNNER_PID;

const small: ModelRef = { provider: "example", model: "small" };
const medium: ModelRef = { provider: "example", model: "medium" };
const large: ModelRef = { provider: "example", model: "large" };
const first: ModelRef = { provider: "example", model: "first" };
const second: ModelRef = { provider: "example", model: "second" };

function model(reference: ModelRef) {
  return {
    provider: reference.provider,
    id: reference.model,
    name: reference.model,
    reasoning: true,
  };
}

const MODELS = [small, medium, large, first, second].map(model);

const defaults: GlobalDefaults = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
  small,
  medium,
  large,
  advisors: [first, second],
  advisorMode: "on",
  advisorLaunch: "role",
};

const theme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
};

function context(available = MODELS): ExtensionContext {
  return {
    cwd: "/project",
    hasUI: true,
    mode: "tui",
    scopedModels: [],
    sessionManager: {
      getBranch: () => [],
      getHeader: () => ({}),
      getSessionId: () => "specialties-session",
      getSessionFile: () => "/sessions/specialties.jsonl",
    },
    modelRegistry: {
      find: (provider: string, id: string) =>
        available.find((candidate) => candidate.provider === provider && candidate.id === id),
      getAvailable: () => available,
      hasConfiguredAuth: () => true,
    },
    ui: {
      theme,
      setStatus: () => undefined,
      notify: () => undefined,
    },
  } as unknown as ExtensionContext;
}

async function withDirectory(callback: (path: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "advisor-specialties-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  try {
    await callback(getGlobalConfigPath(directory));
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

test("the specialties sidecar is strict and a missing file means no specialties", async () => {
  assert.deepEqual(emptyAdvisorSpecialties(), []);
  assert.deepEqual(parseAdvisorSpecialties({ schemaVersion: 1 }), []);
  const valid = [["video", "vision", "3d"], ["writing"]];
  assert.deepEqual(parseAdvisorSpecialties({ schemaVersion: 1, specialties: valid }), valid);
  assert.equal(parseAdvisorSpecialties({ schemaVersion: 2, specialties: [["video"]] }), undefined);
  assert.equal(
    parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["video"]], extra: true }),
    undefined,
  );
  assert.equal(parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["Video"]] }), undefined);
  assert.equal(parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["-video"]] }), undefined);
  assert.equal(parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["none"]] }), undefined);
  assert.equal(
    parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["video", "none"]] }),
    undefined,
  );
  assert.equal(
    parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["a".repeat(25)]] }),
    undefined,
  );
  assert.equal(
    parseAdvisorSpecialties({ schemaVersion: 1, specialties: [["video", "video"]] }),
    undefined,
  );
  assert.equal(
    parseAdvisorSpecialties({
      schemaVersion: 1,
      specialties: [Array.from({ length: 9 }, (_, index) => `tag-${index}`)],
    }),
    undefined,
  );
  assert.equal(
    parseAdvisorSpecialties({
      schemaVersion: 1,
      specialties: Array.from({ length: 5 }, () => ["video"]),
    }),
    undefined,
  );
  assert.deepEqual(parseAdvisorSpecialties({ schemaVersion: 1, specialties: [[]] }), [[]]);
  assert.deepEqual(advisorSpecialtiesAt(undefined, 0), []);
  assert.deepEqual(advisorSpecialtiesAt([["video"]], 0), ["video"]);
  assert.deepEqual(trimAdvisorSpecialties([["video"], [], []]), [["video"]]);
  assert.deepEqual(trimAdvisorSpecialties([[], ["writing"], []]), [[], ["writing"]]);

  await withDirectory(async (path) => {
    const sidecar = getAdvisorSpecialtiesPath(path);
    assert.deepEqual(await readAdvisorSpecialties(path), {
      specialties: [],
      invalid: false,
    });
    await writeFile(
      sidecar,
      `${JSON.stringify({ schemaVersion: 1, specialties: [["none"]] })}\n`,
      "utf8",
    );
    assert.deepEqual(await readAdvisorSpecialties(path), { specialties: [], invalid: true });
    await writeFile(sidecar, "{ broken", "utf8");
    assert.equal((await readAdvisorSpecialties(path)).invalid, true);
    const before = await readFile(sidecar, "utf8");
    assert.equal(await writeAdvisorSpecialties([["video"]], path), "unknown-state");
    assert.equal(await readFile(sidecar, "utf8"), before);
  });
});

test("writing trims trailing empties, deletes the file when empty and refuses invalid tags", async () => {
  await withDirectory(async (path) => {
    const sidecar = getAdvisorSpecialtiesPath(path);
    assert.equal(await writeAdvisorSpecialties([], path), "unchanged");
    assert.equal(
      await writeAdvisorSpecialties([["video", "vision", "3d"], ["writing"]], path),
      "saved",
    );
    assert.deepEqual((await readAdvisorSpecialties(path)).specialties, [
      ["video", "vision", "3d"],
      ["writing"],
    ]);
    assert.equal(
      await writeAdvisorSpecialties([["video", "vision", "3d"], ["writing"]], path),
      "unchanged",
    );
    assert.equal(await writeAdvisorSpecialties([["video"], [], []], path), "saved");
    assert.deepEqual((await readAdvisorSpecialties(path)).specialties, [["video"]]);
    assert.equal(await writeAdvisorSpecialties([[], ["writing"], []], path), "saved");
    assert.deepEqual((await readAdvisorSpecialties(path)).specialties, [[], ["writing"]]);
    const beforeInvalid = await readFile(sidecar, "utf8");
    assert.equal(await writeAdvisorSpecialties([["Video"]], path), "failed");
    assert.equal(await readFile(sidecar, "utf8"), beforeInvalid);
    assert.equal(await writeAdvisorSpecialties([[], []], path), "saved");
    await assert.rejects(readFile(sidecar, "utf8"));
    assert.equal(await writeAdvisorSpecialties([], path), "unchanged");

    await mkdir(sidecar);
    const unreadable = await readAdvisorSpecialties(path);
    assert.equal(unreadable.invalid, true);
    assert.equal(await writeAdvisorSpecialties([["video"]], path), "unknown-state");
    await rm(sidecar, { recursive: true, force: true });
    await writeFile(sidecar, '{"schemaVersion":2,"specialties":[["video"]]}\n', "utf8");
    const future = await readAdvisorSpecialties(path);
    assert.equal(future.invalid, true);
    assert.deepEqual(future.specialties, []);
    assert.equal(await writeAdvisorSpecialties([["video"]], path), "unknown-state");
  });
});

test("an invalid specialties file is a side diagnostic and never invalidates the Advisor", async () => {
  await withDirectory(async (path) => {
    await writeConfig(path, defaults);
    const sidecar = getAdvisorSpecialtiesPath(path);
    const configBytes = await readFile(path, "utf8");
    const readBytes = "{broken advisor-read";
    const filterBytes = "{broken advisor-filters";
    await writeFile(getAdvisorReadPath(path), readBytes, "utf8");
    await writeFile(getAdvisorFiltersPath(path), filterBytes, "utf8");
    await writeFile(sidecar, '{"schemaVersion":9,"specialties":[]}\n', "utf8");
    const sidecarBytes = await readFile(sidecar, "utf8");
    const state = await loadRuntime(context());
    const diagnostic = state.diagnostics.find(({ scope }) => scope === ADVISOR_SPECIALTIES_SCOPE);
    assert.equal(diagnostic?.reportWhenOff, true);
    assert.match(diagnostic?.message ?? "", /delegation-policy\.advisor-specialties\.json/);
    assert.equal(hasRuntimeError(state), false);
    assert.equal(statusLabel(state), "D:NORM");
    assert.equal(advisorStatusLabel(state), "A:ON");
    assert.equal(hasAdvisorError(state), false);
    assert.equal(await readFile(sidecar, "utf8"), sidecarBytes);
    assert.equal(await readFile(path, "utf8"), configBytes);
    assert.equal(await readFile(getAdvisorReadPath(path), "utf8"), readBytes);
    assert.equal(await readFile(getAdvisorFiltersPath(path), "utf8"), filterBytes);
    const diagnosticText = advisorSpecialtiesDiagnostic(true);
    assert.equal(diagnosticText?.scope, ADVISOR_SPECIALTIES_SCOPE);
    assert.match(diagnosticText?.message ?? "", /delegation-policy\.advisor-specialties\.json/);
    assert.equal(advisorSpecialtiesDiagnostic(false), undefined);
  });
});

test("policy, status and commands expose specialties only when configured", async () => {
  await withDirectory(async (path) => {
    await writeConfig(path, defaults);
    const baseline = await loadRuntime(context());
    const baselinePolicy = buildDelegationPolicy(baseline);
    const baselineStatus = statusText(baseline);
    assert.doesNotMatch(baselinePolicy ?? "", /Advisor specialties/);
    assert.match(baselinePolicy ?? "", /Advisor 1 \(required for each consultation\)/);
    assert.match(baselinePolicy ?? "", /Advisor 2 \(required for each consultation\)/);
    assert.doesNotMatch(baselineStatus, /specialties=/);

    await writeFile(
      getAdvisorSpecialtiesPath(path),
      `${JSON.stringify({ schemaVersion: 1, specialties: [["video", "vision", "3d"], ["writing"]] })}\n`,
      "utf8",
    );
    const configured = await loadRuntime(context());
    const policy = buildDelegationPolicy(configured) ?? "";
    assert.match(
      policy,
      /Advisor specialties: Advisor 1 = video, vision, 3d\. Advisor 2 = writing\./,
    );
    assert.match(policy, /consult only the valid Advisors that list it/);
    assert.doesNotMatch(policy, /required for each consultation/);
    assert.match(
      policy,
      /Advisor 1 \(required for general consultations and directed consultations in its specialties\)/,
    );
    assert.match(
      policy,
      /Advisor 2 \(required for general consultations and directed consultations in its specialties\)/,
    );
    assert.match(
      statusText(configured),
      /advisor-1=example\/first; profile=[^;]+; reading=off; filter=off; specialties=video,vision,3d/,
    );
    assert.match(
      statusText(configured),
      /advisor-2=example\/second; profile=[^;]+; reading=off; filter=off; specialties=writing/,
    );

    await writeFile(
      getAdvisorSpecialtiesPath(path),
      `${JSON.stringify({ schemaVersion: 1, specialties: [[], ["writing"]] })}\n`,
      "utf8",
    );
    const secondOnly = statusText(await loadRuntime(context()));
    assert.doesNotMatch(secondOnly, /advisor-1=[^|]*specialties=/);
    assert.match(secondOnly, /advisor-2=[^|]*specialties=writing/);

    await writeFile(
      getAdvisorSpecialtiesPath(path),
      `${JSON.stringify({ schemaVersion: 1, specialties: [] })}\n`,
      "utf8",
    );
    const emptyFile = await loadRuntime(context());
    assert.equal(buildDelegationPolicy(emptyFile), baselinePolicy);
    assert.equal(statusText(emptyFile), baselineStatus);

    assert.deepEqual(parseCommand("advisor specialty 1 video,vision,3d"), {
      kind: "advisor-specialty",
      index: 0,
      tags: ["video", "vision", "3d"],
    });
    assert.deepEqual(parseCommand("advisor specialty 4 none"), {
      kind: "advisor-specialty",
      index: 3,
      tags: [],
    });
    for (const input of [
      "advisor specialty 5 video",
      "advisor specialty 0 video",
      "advisor specialty 1",
      "advisor specialty 1 bad_tag",
      "advisor specialty 1 video,video",
      "advisor specialty 1 video extra",
      "advisor specialty 1 -video",
      "advisor specialty 1 none,video",
      "advisor specialty 1 video,none",
      `advisor specialty 1 ${Array.from({ length: 9 }, (_, index) => `tag-${index}`).join(",")}`,
    ])
      assert.equal(parseCommand(input).kind, "invalid", input);
  });
});

test("role launch accepts a subset of valid Advisors and background completion reads only them", async () => {
  await withDirectory(async (path) => {
    await writeConfig(path, defaults);
    await writeFile(
      getAdvisorSpecialtiesPath(path),
      `${JSON.stringify({ schemaVersion: 1, specialties: [["video"], ["writing"]] })}\n`,
      "utf8",
    );
    const state = await loadRuntime(context());
    const firstOnly = {
      agent: ADVISOR_AGENT_NAME,
      task: "question",
      model: "example/first:high",
    };
    const check = inspectSubagentLaunch(firstOnly, state);
    assert.equal(check.refusal, undefined);
    assert.deepEqual(check.children, ["advisor"]);
    const secondOnly = {
      agent: ADVISOR_AGENT_NAME,
      task: "question",
      model: "example/second:high",
    };
    assert.equal(inspectSubagentLaunch(secondOnly, state).refusal, undefined);

    const slots: AdvisorSlotIdentity[] = [
      { agent: ADVISOR_AGENT_NAME, model: "example/first" },
      { agent: ADVISOR_AGENT_NAME, model: "example/second" },
    ];
    const payload = {
      runId: "run-1",
      sessionId: "specialties-session",
      state: "complete",
      success: true,
      results: [
        {
          agent: ADVISOR_AGENT_NAME,
          model: "example/first:high",
          output: "an answer",
          outputState: "present",
        },
      ],
    };
    assert.equal(
      readAdvisorCompletion(payload, { sessions: ["specialties-session"], slots }),
      "answered",
    );
    assert.equal(
      readAdvisorCompletion(
        { ...payload, results: [{ agent: ADVISOR_AGENT_NAME, model: "example/other" }] },
        { sessions: ["specialties-session"], slots },
      ),
      "ignored",
    );
  });
});
