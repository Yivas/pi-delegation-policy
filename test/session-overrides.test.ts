import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { getGlobalConfigPath, writeConfig } from "../src/config.ts";
import {
  DelegatePanel,
  type BranchWrite,
  type DelegatePanelOptions,
  type DelegatePanelResult,
} from "../src/delegate-panel.ts";
import { writeRoleEntries } from "../src/role-entries.ts";
import { loadRuntime } from "../src/runtime.ts";
import {
  SESSION_OVERRIDES_ENTRY_TYPE,
  VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
  copySessionVisualSpecialists,
  emptySessionOverrides,
  emptySessionVisualSpecialists,
  isEmptySessionVisualSpecialists,
  mergeLaunchCorrection,
  mergeVisualSpecialists,
  parseSessionOverrides,
  parseSessionVisualSpecialists,
  sameSessionVisualSpecialists,
  sessionOverrides,
  sessionOverridesEntry,
  sessionVisualSpecialists,
  sessionVisualSpecialistsEntry,
  sessionVisualSpecialistsKey,
  type SessionOverrides,
} from "../src/session-overrides.ts";
import {
  emptyVisualSpecialists,
  getVisualSpecialistsPath,
  readVisualSpecialists,
  writeVisualSpecialists,
  type VisualSpecialists,
} from "../src/visual-specialists.ts";
import {
  CURRENT_SCHEMA_VERSION,
  emptyRoleEntries,
  type GlobalDefaults,
  type ModelRef,
} from "../src/types.ts";

const small: ModelRef = { provider: "example", model: "small" };
const medium: ModelRef = { provider: "example", model: "medium" };
const large: ModelRef = { provider: "example", model: "large" };
const advisor: ModelRef = { provider: "example", model: "advisor" };
const defaults: GlobalDefaults = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
  small,
  medium,
  large,
  advisors: [advisor],
  advisorMode: "on",
  advisorLaunch: "role",
};

const KEY_DOWN = "\x1b[B";
const KEY_UP = "\x1b[A";
const KEY_HOME = "\x1b[H";
const KEY_ENTER = "\r";
const KEY_ESCAPE = "\x1b";

type InteractiveComponent = Component & { focused?: boolean };

function sendKeys(panel: InteractiveComponent, ...keys: string[]): void {
  for (const key of keys) panel.handleInput?.(key);
}

function model(reference: ModelRef) {
  return {
    provider: reference.provider,
    id: reference.model,
    name: reference.model,
    reasoning: true,
  };
}

/** Every shared writer the panel can reach records its call, so a case can tell who wrote what. */
function createPanelHarness(overrides?: SessionOverrides) {
  const shared: string[] = [];
  const applied: BranchWrite[] = [];
  const done: DelegatePanelResult[] = [];
  const record =
    <T>(name: string, result: T) =>
    async () => {
      shared.push(name);
      return result;
    };
  const options: DelegatePanelOptions = {
    tui: { terminal: { rows: 60 }, requestRender: () => undefined } as never,
    theme: {
      fg: (_color: string, text: string) => text,
      bg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as never,
    global: defaults,
    session: { schemaVersion: CURRENT_SCHEMA_VERSION },
    candidates: [small, medium, large, advisor].map(model) as never,
    diagnostics: [],
    hasRuntimeError: false,
    overrides,
    advisorRead: [false],
    advisorFilter: [false],
    launchCorrection: "correct",
    advisorLevel: "standard",
    effectiveLevel: "guard",
    onApply: async (write) => {
      applied.push(write);
      return { kind: "applied" };
    },
    onSaveDefaults: async () => {
      shared.push("defaults");
      return { kind: "unchanged" };
    },
    onSaveAdmissions: record("admissions", true),
    onSaveAdvisorRead: record("advisorRead", "saved" as const),
    onSaveAdvisorFilter: record("advisorFilter", "saved" as const),
    onSaveRoleEntries: record("roleEntries", "saved" as const),
    onSaveLaunchCorrection: record("launchCorrection", "saved" as const),
    onSaveAdvisorLevel: record("advisorLevel", "saved" as const),
    onSaveGuardMode: record("guardMode", "saved" as const),
    onDone: (result) => done.push(result),
  };
  const panel = new DelegatePanel(options);
  panel.focused = true;
  return { panel, shared, applied, done };
}

function focusField(panel: DelegatePanel, field: string): boolean {
  sendKeys(panel, KEY_HOME);
  const target = (panel.visibleFields() as string[]).indexOf(field);
  if (target < 0) return false;
  sendKeys(panel, ...Array.from({ length: target }, () => KEY_DOWN));
  return true;
}

/** Leave whatever step a choice opened, answering a leave question with "keep editing". */
function backToList(panel: DelegatePanel): void {
  for (let step = 0; step < 6; step += 1) {
    const title = panel.render(120)[0] ?? "";
    if (!title.includes(" / ")) return;
    sendKeys(panel, KEY_ESCAPE);
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("an Apply writes no shared file, whatever row or Advisor step was changed", async () => {
  const fields = createPanelHarness().panel.visibleFields() as string[];
  let changed = 0;
  for (const field of fields) {
    // Two different choices per row, so a picker that opens on its current value still moves.
    for (const steps of [1, 2]) {
      const { panel, shared, applied } = createPanelHarness();
      assert.ok(focusField(panel, field));
      sendKeys(panel, KEY_ENTER, ...Array.from({ length: steps }, () => KEY_DOWN), KEY_ENTER);
      // An Advisor model choice continues to its package and reading steps: answer them too.
      sendKeys(panel, KEY_DOWN, KEY_ENTER);
      backToList(panel);
      await settle();
      // A provider admission is stored at the edit, before any Apply; only the Apply is measured.
      const before = shared.length;
      sendKeys(panel, "a");
      await settle();
      await settle();
      assert.deepEqual(
        shared.slice(before),
        [],
        `Apply after editing ${field} wrote a shared file`,
      );
      if (applied.length) changed += 1;
    }
  }
  // The invariant is only worth something if the edits actually reached an Apply.
  assert.ok(changed >= fields.length, `only ${changed} edits reached an Apply`);
});

test("a branch that only names the retired vision family supplies Visual Design", () => {
  const entry = { provider: "example", model: "ui-design-one" };
  const earlier = {
    type: "custom",
    customType: SESSION_OVERRIDES_ENTRY_TYPE,
    data: { schemaVersion: 1 },
  };
  // A branch written before the merge names `vision`; the family it means still resolves.
  const legacy = sessionOverrides([
    earlier,
    {
      type: "custom",
      customType: SESSION_OVERRIDES_ENTRY_TYPE,
      data: { schemaVersion: 1, roleEntries: { vision: [entry] } },
    },
  ]);
  assert.deepEqual(legacy.roleEntries, { uiDesign: [entry] });

  // The branch's own Visual Design list wins, so an entry is never replaced by the retired key.
  const other = { provider: "example", model: "ui-design-two" };
  const both = sessionOverrides([
    earlier,
    {
      type: "custom",
      customType: SESSION_OVERRIDES_ENTRY_TYPE,
      data: { schemaVersion: 1, roleEntries: { uiDesign: [other], vision: [entry] } },
    },
  ]);
  assert.deepEqual(both.roleEntries, { uiDesign: [other] });

  // An explicit empty list is the conversation's "none", and it is not a list to adopt.
  const cleared = sessionOverrides([
    earlier,
    {
      type: "custom",
      customType: SESSION_OVERRIDES_ENTRY_TYPE,
      data: { schemaVersion: 1, roleEntries: { vision: [] } },
    },
  ]);
  assert.deepEqual(cleared.roleEntries, {});
});

test("a session override wins over the file and survives a restore from the branch", () => {
  const overrides: SessionOverrides = { ...emptySessionOverrides(), launchCorrection: "block" };
  // The entry an Apply appends is what a reload reads back, whole.
  const branch = [
    { type: "custom", customType: SESSION_OVERRIDES_ENTRY_TYPE, data: { schemaVersion: 1 } },
    {
      type: "custom",
      customType: SESSION_OVERRIDES_ENTRY_TYPE,
      data: sessionOverridesEntry(overrides),
    },
  ];
  const restored = sessionOverrides(branch);
  assert.deepEqual(restored, overrides);
  assert.equal(mergeLaunchCorrection("correct", restored.launchCorrection), "block");
  assert.equal(
    mergeLaunchCorrection("correct", emptySessionOverrides().launchCorrection),
    "correct",
  );

  // The editor reopened on that branch shows the session's value and says where it comes from.
  const { panel } = createPanelHarness(restored);
  focusField(panel, "launchCorrection");
  assert.match(
    panel.render(120).join("\n"),
    /^(?:\S+\s+)?> Launch correction\s+block · measurement · session/m,
  );
});

test("Use global default drops the session's value, and the next Apply clears it", async () => {
  const { panel, applied } = createPanelHarness({
    ...emptySessionOverrides(),
    launchCorrection: "block",
  });
  focusField(panel, "launchCorrection");
  // The picker opens on the session's value; the first choice inherits the file again.
  sendKeys(panel, KEY_ENTER, KEY_UP, KEY_UP, KEY_ENTER);
  assert.match(panel.render(120).join("\n"), /^(?:\S+\s+)?> Launch correction\s+correct\s*$/m);
  sendKeys(panel, "a");
  await settle();
  assert.deepEqual(applied.at(-1)?.overrides, emptySessionOverrides());
});

function visualSelections() {
  const visionImage: ModelRef = { provider: "example", model: "vision-image" };
  const visionSecond: ModelRef = { provider: "example", model: "vision-second" };
  const mesh: ModelRef = { provider: "example", model: "mesh-basic" };
  const file: VisualSpecialists = {
    imageAnalysis: { enabled: true, entries: [visionImage, visionSecond] },
    design3d: { enabled: true, entries: [mesh] },
  };
  return { visionImage, visionSecond, mesh, file };
}

test("the visual-specialists branch entry inherits, disables and replaces one field at a time", () => {
  const { visionImage, visionSecond, mesh, file } = visualSelections();
  const parsed = parseSessionVisualSpecialists({
    schemaVersion: 1,
    imageAnalysis: { enabled: false, entries: [] },
    design3d: { entries: [{ ...mesh, model: "mesh-branch" }] },
  });
  assert.ok(parsed);
  assert.deepEqual(parsed, {
    schemaVersion: 1,
    imageAnalysis: { enabled: false, entries: [] },
    design3d: { entries: [{ ...mesh, model: "mesh-branch" }] },
  });

  const merged = mergeVisualSpecialists(file, parsed);
  assert.equal(merged.imageAnalysis.enabled, false, "an explicit false overrides the switch");
  assert.deepEqual(merged.imageAnalysis.entries, [], "an explicit [] overrides the list");
  assert.equal(merged.design3d.enabled, true, "an absent switch inherits the file");
  assert.deepEqual(merged.design3d.entries, [{ ...mesh, model: "mesh-branch" }]);

  const inheritedEntries = mergeVisualSpecialists(
    file,
    parseSessionVisualSpecialists({ schemaVersion: 1, imageAnalysis: { enabled: false } }),
  );
  assert.equal(inheritedEntries.imageAnalysis.enabled, false);
  assert.deepEqual(inheritedEntries.imageAnalysis.entries, [visionImage, visionSecond]);

  const clearedList = mergeVisualSpecialists(
    file,
    parseSessionVisualSpecialists({ schemaVersion: 1, design3d: { entries: [] } }),
  );
  assert.equal(clearedList.design3d.enabled, true, "an absent switch still inherits the file");
  assert.deepEqual(clearedList.design3d.entries, [], "an explicit [] is not inheritance");

  assert.equal(parseSessionVisualSpecialists({ schemaVersion: 2 }), undefined);
  assert.equal(
    parseSessionVisualSpecialists({ schemaVersion: 1, imageAnalysis: { enabled: "yes" } }),
    undefined,
  );
  assert.equal(
    parseSessionVisualSpecialists({ schemaVersion: 1, design3d: { entries: [mesh, mesh] } }),
    undefined,
  );
  assert.equal(parseSessionVisualSpecialists({ schemaVersion: 1, vision: [] }), undefined);
  assert.equal(
    parseSessionVisualSpecialists({
      schemaVersion: 1,
      imageAnalysis: {
        entries: [1, 2, 3, 4].map((slot) => ({ provider: "example", model: `v-${slot}` })),
      },
    }),
    undefined,
  );

  const copied = copySessionVisualSpecialists(parsed);
  assert.deepEqual(copied, parsed);
  assert.equal(sameSessionVisualSpecialists(parsed, copied), true);
  assert.equal(
    sessionVisualSpecialistsKey(parsed),
    sessionVisualSpecialistsKey({
      schemaVersion: 1,
      design3d: { entries: [{ ...mesh, model: "mesh-branch" }] },
      imageAnalysis: { entries: [], enabled: false },
    }),
  );
  assert.equal(isEmptySessionVisualSpecialists(emptySessionVisualSpecialists()), true);
  assert.equal(isEmptySessionVisualSpecialists(parsed), false);
});

test("the newest visual-specialists branch entry decides and reset recovers inheritance", () => {
  const { mesh, file } = visualSelections();
  const entry = (data: unknown) => ({
    type: "custom",
    customType: VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
    data,
  });
  const branch = [
    entry({ schemaVersion: 1, imageAnalysis: { enabled: false, entries: [] } }),
    entry({ schemaVersion: 1, design3d: { enabled: false } }),
  ];
  assert.deepEqual(sessionVisualSpecialists(branch), {
    schemaVersion: 1,
    design3d: { enabled: false },
  });
  assert.deepEqual(
    sessionVisualSpecialists([...branch, entry({ schemaVersion: 99 })]),
    { schemaVersion: 1, design3d: { enabled: false } },
    "an entry this reader cannot parse is skipped",
  );

  const reset = [...branch, entry(sessionVisualSpecialistsEntry(emptySessionVisualSpecialists()))];
  assert.equal(isEmptySessionVisualSpecialists(sessionVisualSpecialists(reset)), true);
  assert.deepEqual(mergeVisualSpecialists(file, sessionVisualSpecialists(reset)), file);

  // Two branches keep independent overrides while the global file stays the same.
  const branchA = [entry({ schemaVersion: 1, imageAnalysis: { enabled: false } })];
  const branchB = [entry({ schemaVersion: 1, design3d: { entries: [mesh] } })];
  assert.equal(
    mergeVisualSpecialists(file, sessionVisualSpecialists(branchA)).imageAnalysis.enabled,
    false,
  );
  assert.equal(
    mergeVisualSpecialists(file, sessionVisualSpecialists(branchA)).design3d.enabled,
    true,
  );
  assert.deepEqual(
    mergeVisualSpecialists(file, sessionVisualSpecialists(branchB)).design3d.entries,
    [mesh],
  );
  assert.equal(
    mergeVisualSpecialists(file, sessionVisualSpecialists(branchB)).imageAnalysis.enabled,
    true,
  );
});

test("the old session override entry still reads beside the independent visual-specialists entry", () => {
  const { visionImage } = visualSelections();
  const legacy = {
    type: "custom",
    customType: SESSION_OVERRIDES_ENTRY_TYPE,
    data: {
      schemaVersion: 1,
      launchCorrection: "block",
      roleEntries: { vision: [visionImage] },
    },
  };
  const specialists = {
    type: "custom",
    customType: VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
    data: { schemaVersion: 1, design3d: { enabled: true } },
  };
  const branch = [legacy, specialists];
  const restored = sessionOverrides(branch);
  assert.equal(restored.launchCorrection, "block");
  assert.deepEqual(restored.roleEntries, { uiDesign: [visionImage] });
  assert.deepEqual(sessionVisualSpecialists(branch), {
    schemaVersion: 1,
    design3d: { enabled: true },
  });
  // The old strict snapshot rejects new family keys, and legacy vision never becomes Vision.
  assert.equal(
    parseSessionOverrides({ schemaVersion: 1, roleEntries: { imageAnalysis: [visionImage] } }),
    undefined,
  );
  assert.deepEqual(sessionVisualSpecialists([legacy]), emptySessionVisualSpecialists());
});

function runtimeContext(branch: unknown[]): ExtensionContext {
  const models = [small, medium, large].map((reference) => ({
    provider: reference.provider,
    id: reference.model,
    name: reference.model,
    reasoning: true,
    input: ["text", "image"],
  }));
  return {
    cwd: "/project",
    sessionManager: { getBranch: () => branch },
    modelRegistry: {
      find: (provider: string, id: string) =>
        models.find((candidate) => candidate.provider === provider && candidate.id === id),
      getAvailable: () => models,
      hasConfiguredAuth: () => true,
      getRegisteredProviderIds: () => [],
    },
  } as unknown as ExtensionContext;
}

async function withAgentDirectory(callback: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-visual-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  try {
    await callback(directory);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

test("applying visual-specialists in session keeps global files and reset recovers them", async () => {
  await withAgentDirectory(async (directory) => {
    const path = getGlobalConfigPath(directory);
    await writeConfig(path, {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      intensity: "normal",
      small,
      medium,
      large,
    });
    const { visionImage, mesh, file } = visualSelections();
    assert.equal(await writeVisualSpecialists(file, path), "saved");
    const globalBytes = await readFile(getVisualSpecialistsPath(path), "utf8");

    const apply = {
      type: "custom",
      customType: VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
      data: {
        schemaVersion: 1,
        imageAnalysis: { enabled: false, entries: [] },
        design3d: { entries: [{ ...mesh, model: "mesh-branch" }] },
      },
    };
    const state = await loadRuntime(runtimeContext([apply]));
    assert.deepEqual(state.visualSpecialists, {
      imageAnalysis: { enabled: false, entries: [] },
      design3d: { enabled: true, entries: [{ ...mesh, model: "mesh-branch" }] },
    });
    assert.deepEqual(state.visualSpecialistsOverrides, parseSessionVisualSpecialists(apply.data));
    assert.deepEqual(state.sidecarFiles?.visualSpecialists, file);
    assert.equal(state.visualSpecialistsInvalid, false);
    assert.equal(await readFile(getVisualSpecialistsPath(path), "utf8"), globalBytes);

    const reset = {
      type: "custom",
      customType: VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
      data: sessionVisualSpecialistsEntry(emptySessionVisualSpecialists()),
    };
    const inherited = await loadRuntime(runtimeContext([apply, reset]));
    assert.deepEqual(inherited.visualSpecialists, file);
    assert.equal(await readFile(getVisualSpecialistsPath(path), "utf8"), globalBytes);

    // A 0.43.0-style save of the roles sidecar leaves the new file untouched.
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [visionImage] }, path),
      "saved",
    );
    assert.equal(await readFile(getVisualSpecialistsPath(path), "utf8"), globalBytes);
    assert.deepEqual((await readVisualSpecialists(path)).specialists, file);

    // A malformed new file is diagnosed as a side setting and preserved by old writers too.
    await writeFile(getVisualSpecialistsPath(path), "{\n", "utf8");
    const malformedBytes = await readFile(getVisualSpecialistsPath(path), "utf8");
    const broken = await loadRuntime(runtimeContext([]));
    assert.equal(broken.visualSpecialistsInvalid, true);
    assert.deepEqual(broken.visualSpecialists, emptyVisualSpecialists());
    assert.ok(
      broken.diagnostics.some(({ message }) =>
        /Visual specialists settings are invalid/.test(message),
      ),
    );
    assert.equal(
      broken.runtimeErrors.some((message) => /Visual specialists/.test(message)),
      false,
      "a side setting never invalidates the delegation axis",
    );
    await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [visionImage] }, path);
    assert.equal(await readFile(getVisualSpecialistsPath(path), "utf8"), malformedBytes);
  });
});
