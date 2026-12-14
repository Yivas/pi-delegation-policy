import assert from "node:assert/strict";
import test from "node:test";
import type { Component } from "@earendil-works/pi-tui";
import {
  DelegatePanel,
  type BranchWrite,
  type DelegatePanelOptions,
  type DelegatePanelResult,
} from "../src/delegate-panel.ts";
import {
  SESSION_OVERRIDES_ENTRY_TYPE,
  emptySessionOverrides,
  mergeLaunchCorrection,
  sessionOverrides,
  sessionOverridesEntry,
  type SessionOverrides,
} from "../src/session-overrides.ts";
import { CURRENT_SCHEMA_VERSION, type GlobalDefaults, type ModelRef } from "../src/types.ts";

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
    /^> Launch correction\s+block · measurement · session/m,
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
  assert.match(panel.render(120).join("\n"), /^> Launch correction\s+correct\s*$/m);
  sendKeys(panel, "a");
  await settle();
  assert.deepEqual(applied.at(-1)?.overrides, emptySessionOverrides());
});
