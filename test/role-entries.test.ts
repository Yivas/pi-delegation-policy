import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultsFromEffectiveState, parseConfig, resolveDelegateState } from "../src/config.ts";
import { parseCommand } from "../src/index.ts";
import { buildDelegationPolicy } from "../src/prompt.ts";
import {
  adoptLegacyRoleEntries,
  copyRoleEntries,
  getRoleEntriesPath,
  parseRoleEntries,
  parseRoleEntriesFile,
  parseRoleEntryList,
  readRoleEntries,
  writeRoleEntries,
} from "../src/role-entries.ts";
import { mergeRoleEntries } from "../src/session-overrides.ts";
import {
  emptyVisualSpecialists,
  firstUsableVisualEntry,
  firstUsableVisualSpecialistEntry,
  getVisualSpecialistsPath,
  parseVisualSpecialistsFile,
  readVisualSpecialists,
  writeVisualSpecialists,
  VISUAL_SPECIALISTS_SCOPE,
} from "../src/visual-specialists.ts";
import {
  CURRENT_SCHEMA_VERSION,
  emptyRoleEntries,
  optionalRoleEntryKeys,
  ROLE_LABELS,
  VISUAL_ROLE_FAMILIES,
  VISUAL_SPECIALIST_FAMILIES,
  type GlobalDefaults,
  type SessionDelegateState,
} from "../src/types.ts";

const small = { provider: "example", model: "small" } as const;
const medium = { provider: "example", model: "medium" } as const;
const large = { provider: "example", model: "large" } as const;
const visual = { provider: "example", model: "visual" } as const;
const uiDesign = { provider: "example", model: "ui-design" } as const;

const defaults: GlobalDefaults = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
  small,
  medium,
  large,
};

const activeSession: SessionDelegateState = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  intensity: "normal",
};

test("the entry file is strict: unknown keys, gaps, duplicates and bad thinking are rejected", () => {
  assert.deepEqual(parseRoleEntries({ schemaVersion: 1 }), emptyRoleEntries());
  assert.deepEqual(parseRoleEntries({ schemaVersion: 1, uiDesign: [uiDesign] })?.uiDesign, [
    uiDesign,
  ]);

  assert.equal(parseRoleEntries({ schemaVersion: 2 }), undefined, "another schema is not ours");
  assert.equal(
    parseRoleEntries({ schemaVersion: 1, somethingElse: [] }),
    undefined,
    "an unknown family is rejected instead of ignored",
  );
  assert.equal(
    parseRoleEntries({ schemaVersion: 1, uiDesign: [uiDesign, uiDesign] }),
    undefined,
    "the same model twice in one family makes the entry unanswerable",
  );
  assert.equal(
    parseRoleEntries({ schemaVersion: 1, uiDesign: [uiDesign, uiDesign, uiDesign, uiDesign] }),
    undefined,
    "three entries are the limit",
  );
  assert.equal(
    parseRoleEntries({ schemaVersion: 1, uiDesign: [{ provider: "example", model: "" }] }),
    undefined,
  );
  assert.equal(
    parseRoleEntries({
      schemaVersion: 1,
      uiDesign: [{ ...uiDesign, thinking: { min: "high", max: "low" } }],
    }),
    undefined,
    "an inverted range is not a policy",
  );
  assert.deepEqual(
    parseRoleEntries({
      schemaVersion: 1,
      uiDesign: [{ ...uiDesign, thinking: { level: "high" } }],
    })?.uiDesign,
    [{ ...uiDesign, thinking: { level: "high" } }],
  );
});

test("a missing file is the clean default and an unparseable one is reported, never replaced", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const missing = await readRoleEntries(path);
    assert.deepEqual(missing.entries, emptyRoleEntries());
    assert.deepEqual(missing.diagnostics, []);

    const brokenPath = getRoleEntriesPath(path);
    await writeFile(brokenPath, "{ not json", "utf8");
    const broken = await readRoleEntries(path);
    assert.deepEqual(broken.entries, emptyRoleEntries());
    assert.equal(broken.diagnostics.length, 1);
    assert.match(broken.diagnostics[0]!.message, /Optional role entries are invalid/);

    // The writer must not overwrite a state it cannot read.
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [uiDesign] }, path),
      "unknown-state",
    );
    assert.equal(await readFile(brokenPath, "utf8"), "{ not json");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("the writer refuses a family with the same model twice and keeps the file it read", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const stored = { ...emptyRoleEntries(), uiDesign: [uiDesign] };
    assert.equal(await writeRoleEntries(stored, path), "saved");
    const before = await readFile(getRoleEntriesPath(path), "utf8");

    // `/delegate visual-design 2 <entry 1's model>`: the list would answer "which entry" twice.
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [uiDesign, uiDesign] }, path),
      "failed",
      "a list this reader rejects is never written",
    );
    assert.equal(await readFile(getRoleEntriesPath(path), "utf8"), before);
    assert.deepEqual((await readRoleEntries(path)).entries, stored);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("an unreadable sidecar is reported without accusing its content", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    // The path exists and is not absent, so the reader cannot tell what it was meant to hold.
    await mkdir(getRoleEntriesPath(path));
    const loaded = await readRoleEntries(path);
    assert.deepEqual(loaded.entries, emptyRoleEntries());
    assert.equal(loaded.diagnostics.length, 1);
    assert.match(loaded.diagnostics[0]!.message, /could not be read/);
    assert.doesNotMatch(loaded.diagnostics[0]!.message, /are invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("entries persist, round-trip, and an empty list removes the file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const entries = {
      ...emptyRoleEntries(),
      uiDesign: [{ ...uiDesign, thinking: { level: "high" as const } }],
    };

    assert.equal(await writeRoleEntries(entries, path), "saved");
    const stored = await readRoleEntries(path);
    assert.deepEqual(stored.entries, entries);
    assert.equal(await writeRoleEntries(copyRoleEntries(entries), path), "unchanged");

    // The file holds the value this reader accepted, not the raw payload: a one-level range is the
    // fixed level it means, so the writer never stores a form its own parser would normalize.
    assert.equal(
      await writeRoleEntries(
        {
          ...emptyRoleEntries(),
          uiDesign: [
            {
              ...uiDesign,
              model: "ui-design-normalised",
              thinking: { min: "high", max: "high" },
            },
          ],
        },
        path,
      ),
      "saved",
    );
    assert.match(await readFile(getRoleEntriesPath(path), "utf8"), /"level": "high"/);
    assert.doesNotMatch(await readFile(getRoleEntriesPath(path), "utf8"), /"min"/);

    assert.equal(await writeRoleEntries(emptyRoleEntries(), path), "saved");
    const cleared = await readRoleEntries(path);
    assert.deepEqual(cleared.entries, emptyRoleEntries());
    assert.deepEqual(cleared.diagnostics, []);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("saving entries removes a legacy Vision key the file still holds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    await writeFile(
      getRoleEntriesPath(path),
      `${JSON.stringify({ schemaVersion: 1, vision: [uiDesign] }, null, 2)}\n`,
      "utf8",
    );
    const loaded = await readRoleEntries(path);
    assert.deepEqual(loaded.legacyVision, [uiDesign]);
    assert.deepEqual(loaded.entries, emptyRoleEntries(), "the legacy key is not a family");

    // A file that only held `vision` counts as a change, so the adopted list lands and the key an
    // older version wrote stops being read at all.
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: loaded.legacyVision }, path),
      "saved",
    );
    const text = await readFile(getRoleEntriesPath(path), "utf8");
    assert.doesNotMatch(text, /vision/);
    assert.match(text, /ui-design/);
    const reread = await readRoleEntries(path);
    assert.deepEqual(reread.legacyVision, []);
    assert.deepEqual(reread.entries.uiDesign, [uiDesign]);

    // Writing that same list again is now a no-op instead of another save.
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [uiDesign] }, path),
      "unchanged",
    );
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("a legacy Vision list is read beside the merged families instead of rejecting the file", () => {
  assert.deepEqual(parseRoleEntriesFile({ schemaVersion: 1, vision: [uiDesign] }), {
    entries: emptyRoleEntries(),
    legacyVision: [uiDesign],
  });
  assert.deepEqual(
    parseRoleEntriesFile({ schemaVersion: 1, uiDesign: [uiDesign], vision: [visual] }),
    { entries: { ...emptyRoleEntries(), uiDesign: [uiDesign] }, legacyVision: [visual] },
    "both lists survive the parse, so the resolver can tell them apart",
  );
  // The legacy key is a migration path, never one of the families this reader publishes.
  assert.deepEqual(parseRoleEntries({ schemaVersion: 1, vision: [uiDesign] }), emptyRoleEntries());
  assert.deepEqual(
    parseRoleEntriesFile({
      schemaVersion: 1,
      vision: [{ ...uiDesign, thinking: { min: "high", max: "low" } }],
    })?.legacyVision,
    undefined,
    "a legacy list the reader cannot trust is not a list",
  );
});

test("a lone Vision list is adopted as the Visual Design list", () => {
  const legacy = [
    { ...uiDesign, thinking: { level: "max" as const } },
    { ...uiDesign, model: "ui-design-2", thinking: { level: "low" as const } },
  ];
  // The loader folds the retired list before any branch override applies, so the branch still decides.
  const folded = adoptLegacyRoleEntries(emptyRoleEntries(), legacy);
  const adopted = resolveDelegateState(defaults, activeSession, folded);

  assert.deepEqual(adopted.uiDesign, uiDesign);
  assert.equal(adopted.uiDesign2?.model, "ui-design-2");
  assert.equal(adopted.uiDesign3, undefined);
  assert.deepEqual(
    adopted.thinking.uiDesign2,
    { level: "low" },
    "every adopted slot keeps the thinking the entry states",
  );
  assert.equal(adopted.source.roleEntries.uiDesign, "global");
  assert.equal(adopted.source.roleEntries.uiDesign2, "global");
  assert.equal(adopted.source.roleEntries.uiDesign3, "default");
  assert.equal(adopted.roleEntriesMigration, undefined, "an adoption leaves nothing pending");

  // Entry 1 is still the legacy document key, so its thinking is the document's when the document
  // states one, and the adopted entry's own value is what the entry list stops carrying.
  const withDocument = resolveDelegateState(
    { ...defaults, thinking: { uiDesign: { level: "high" } } },
    activeSession,
    folded,
  );
  assert.deepEqual(withDocument.thinking.uiDesign, { level: "high" });
  assert.deepEqual(withDocument.roleEntries.uiDesign[0], uiDesign);

  // A branch that suppresses the family keeps doing so: neither its own `null` nor an empty list
  // resurrects the adopted models.
  const suppressed = resolveDelegateState(defaults, { ...activeSession, uiDesign: null }, folded);
  assert.equal(suppressed.uiDesign, undefined);
  assert.equal(suppressed.source.roleEntries.uiDesign, "session");
  const emptied = resolveDelegateState(
    defaults,
    activeSession,
    mergeRoleEntries(folded, { uiDesign: [] }),
  );
  assert.equal(emptied.uiDesign, undefined);
});

test("the seed a file that only held Vision hands to a save keeps its models", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    await writeFile(
      getRoleEntriesPath(path),
      `${JSON.stringify({ schemaVersion: 1, vision: [uiDesign] }, null, 2)}\n`,
      "utf8",
    );
    const loaded = await readRoleEntries(path);
    // This is the seed both the panel and `/delegate <family> …` write back, so an entry added for
    // another family may not drop the adopted models.
    const seed = adoptLegacyRoleEntries(loaded.entries, loaded.legacyVision);
    const next = { ...copyRoleEntries(seed), writing: [uiDesign] };
    assert.equal(await writeRoleEntries(next, path), "saved");

    const reread = await readRoleEntries(path);
    assert.deepEqual(reread.entries.uiDesign, [uiDesign], "the adopted models survive the save");
    assert.deepEqual(reread.legacyVision, [], "the retired key is gone");
    assert.equal(reread.entries.writing.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("two different Vision and Visual Design lists leave the legacy one for confirmation", () => {
  const sidecar = { ...emptyRoleEntries(), uiDesign: [{ ...visual, model: "sidecar-visual" }] };
  const legacy = [{ ...uiDesign, model: "legacy-vision" }];
  const effective = resolveDelegateState(defaults, activeSession, sidecar, legacy);

  // The merged family stays exactly the list it already was: nothing is reordered, replaced or
  // appended without the operator saying so.
  assert.deepEqual(effective.uiDesign, { provider: "example", model: "sidecar-visual" });
  assert.deepEqual(
    effective.roleEntries.uiDesign.map(({ provider, model }) => `${provider}/${model}`),
    ["example/sidecar-visual"],
  );
  assert.equal(effective.uiDesign2, undefined);
  assert.equal(effective.source.roleEntries.uiDesign, "global");
  assert.deepEqual(effective.roleEntriesMigration, { legacy });
});

test("two equal Vision and Visual Design lists leave no pending migration", () => {
  const shared = [
    { ...uiDesign, thinking: { level: "high" as const } },
    { ...uiDesign, model: "ui-design-2" },
  ];
  const effective = resolveDelegateState(
    defaults,
    activeSession,
    { ...emptyRoleEntries(), uiDesign: shared },
    shared,
  );
  assert.equal(effective.roleEntriesMigration, undefined);
  assert.deepEqual(effective.uiDesign, uiDesign);
  assert.equal(effective.uiDesign2?.model, "ui-design-2");

  // An empty legacy list is not a second list either, so a normal file never reports a migration.
  assert.equal(
    resolveDelegateState(defaults, activeSession, emptyRoleEntries(), []).roleEntriesMigration,
    undefined,
  );
});

test("resolved entries become their own role keys with their own thinking", () => {
  const entries = {
    ...emptyRoleEntries(),
    uiDesign: [
      uiDesign,
      { ...uiDesign, model: "ui-design-2", thinking: { level: "high" as const } },
    ],
  };
  const effective = resolveDelegateState(defaults, activeSession, entries);

  assert.deepEqual(effective.uiDesign, uiDesign);
  assert.equal(effective.uiDesign2?.model, "ui-design-2");
  assert.equal(effective.uiDesign3, undefined);
  assert.deepEqual(effective.thinking.uiDesign2, { level: "high" });
  assert.equal(effective.source.roleEntries.uiDesign, "global");
  assert.equal(effective.source.roleEntries.uiDesign2, "global");
  assert.equal(effective.source.roleEntries.uiDesign3, "default");
});

test("the document keeps the first Visual Design entry and wins when it disagrees", () => {
  const withDocument = {
    ...defaults,
    uiDesign: visual,
    thinking: { uiDesign: { level: "low" as const } },
  };

  const first = resolveDelegateState(withDocument, activeSession, emptyRoleEntries());
  assert.deepEqual(first.uiDesign, visual);
  assert.deepEqual(
    first.thinking.uiDesign,
    { level: "low" },
    "the legacy key still carries entry 1",
  );

  const sidecar = {
    ...emptyRoleEntries(),
    uiDesign: [
      { ...visual, model: "other" },
      { ...visual, model: "second" },
    ],
  };
  const diverged = resolveDelegateState(withDocument, activeSession, sidecar);
  assert.deepEqual(diverged.uiDesign, visual, "an older writer edited the document, so it wins");
  assert.equal(diverged.uiDesign2?.model, "second", "the rest of the list survives");

  const disabled = resolveDelegateState(
    withDocument,
    { ...activeSession, uiDesign: null },
    sidecar,
  );
  assert.equal(disabled.uiDesign, undefined, "a session null disables the whole family");
  assert.equal(disabled.uiDesign2, undefined);
  // Clearing the family is the branch's decision, so no suppressed slot claims to be a default.
  for (const key of ["uiDesign", "uiDesign2", "uiDesign3"] as const)
    assert.equal(disabled.source.roleEntries[key], "session", key);
});

test("a model the document and the sidecar both hold is kept once and reported", () => {
  const shared = { provider: "example", model: "shared-visual" };
  const third = { provider: "example", model: "third-sidecar" };
  // The document gives entry 1 the model the sidecar holds in entry 2: the merged list would answer
  // "which entry" twice, and the writer would refuse it without saying why.
  const sidecar = {
    ...emptyRoleEntries(),
    uiDesign: [{ ...visual, model: "first-sidecar" }, shared, third],
  };
  const effective = resolveDelegateState({ ...defaults, uiDesign: shared }, activeSession, sidecar);

  assert.deepEqual(effective.uiDesign, shared);
  assert.deepEqual(effective.uiDesign2, third, "the entry behind the repeat keeps its slot");
  assert.equal(effective.uiDesign3, undefined, "the repeat is not a third entry");
  assert.deepEqual(
    effective.roleEntries.uiDesign.map(({ provider, model }) => `${provider}/${model}`),
    ["example/shared-visual", "example/third-sidecar"],
  );
  assert.deepEqual(effective.repeatedRoleEntries, [
    { key: "uiDesign2", index: 2, provider: "example", model: "shared-visual" },
  ]);
});

test("saving defaults never carries an optional entry's thinking into the document", () => {
  const entries = {
    ...emptyRoleEntries(),
    uiDesign: [
      { ...visual, model: "first-sidecar" },
      { ...visual, model: "ui-design-2", thinking: { level: "high" as const } },
    ],
    writing: [{ ...uiDesign, model: "writer", thinking: { level: "low" as const } }],
  };
  const effective = resolveDelegateState(
    {
      ...defaults,
      uiDesign: visual,
      thinking: { uiDesign: { level: "low" as const } },
    },
    activeSession,
    entries,
  );
  assert.deepEqual(effective.thinking.uiDesign2, { level: "high" });
  assert.deepEqual(effective.thinking.writing, { level: "low" });

  const document = defaultsFromEffectiveState(effective);
  assert.deepEqual(
    document.thinking,
    { uiDesign: { level: "low" } },
    "entry thinking lives in the sidecar; the document only carries its own keys",
  );
  // What this produced has to be a document the reader accepts, not one it would reject.
  assert.deepEqual(parseConfig(document), document);
});

test("entry 1 keeps the document's thinking and only entry 1 follows the branch", () => {
  const document = {
    ...defaults,
    uiDesign: visual,
    thinking: { uiDesign: { level: "low" as const } },
  };
  const sidecar = {
    ...emptyRoleEntries(),
    uiDesign: [
      { ...visual, thinking: { level: "high" as const } },
      { ...visual, model: "second" },
      { ...visual, model: "third" },
    ],
  };

  const inherited = resolveDelegateState(document, activeSession, sidecar);
  assert.deepEqual(
    inherited.thinking.uiDesign,
    { level: "low" },
    "entry 1 thinking is the document's, never the sidecar's",
  );
  // The list agrees with the resolved policy: entry 1 carries no thinking the effective state ignores.
  assert.deepEqual(inherited.roleEntries.uiDesign[0], visual);
  assert.equal(inherited.thinking.uiDesign2, undefined, "entries 2 and 3 own their own thinking");
  assert.equal(inherited.source.uiDesign, "global");
  assert.equal(inherited.source.roleEntries.uiDesign, "global");
  assert.equal(inherited.source.roleEntries.uiDesign2, "global");

  const branch = resolveDelegateState(
    document,
    { ...activeSession, uiDesign: { provider: "example", model: "branch-visual" } },
    sidecar,
  );
  assert.deepEqual(branch.uiDesign, { provider: "example", model: "branch-visual" });
  assert.equal(branch.source.uiDesign, "session");
  assert.equal(branch.source.roleEntries.uiDesign, "session");
  assert.equal(
    branch.source.roleEntries.uiDesign2,
    "global",
    "entries 2 and 3 keep the sidecar's provenance",
  );
  assert.equal(branch.source.roleEntries.uiDesign3, "global");
});

test("the command parses each entry slot and refuses the legacy first Visual Design entry", () => {
  assert.deepEqual(parseCommand("writing example/writer"), {
    kind: "role-entry",
    key: "writing",
    values: ["example/writer"],
  });
  assert.deepEqual(parseCommand("visual-design 3 example/ui-design-3"), {
    kind: "role-entry",
    key: "uiDesign3",
    values: ["example/ui-design-3"],
  });
  assert.deepEqual(parseCommand("visual-design 2 example/ui-design-2"), {
    kind: "role-entry",
    key: "uiDesign2",
    values: ["example/ui-design-2"],
  });
  assert.deepEqual(parseCommand("writing remove"), {
    kind: "role-entry",
    key: "writing",
    values: ["remove"],
  });
  // Entry 1 of Visual Design is the legacy document key; the panel owns it.
  assert.deepEqual(parseCommand("visual-design example/visual"), { kind: "invalid" });
  assert.deepEqual(parseCommand("writing 4 example/w4"), { kind: "invalid" });
});

test("the Writing family reaches the effective state and the policy block", () => {
  const writer = { provider: "example", model: "writer" } as const;
  const state = resolveDelegateState(defaults, activeSession, {
    ...emptyRoleEntries(),
    writing: [{ ...writer, thinking: { level: "high" } }],
  });
  assert.deepEqual(state.writing, writer);
  assert.equal(state.source.roleEntries.writing, "global");
  assert.deepEqual(state.thinking.writing, { level: "high" });
  assert.equal(state.writing2, undefined);

  const policy =
    buildDelegationPolicy({
      effective: state,
      diagnostics: [],
      runtimeErrors: [],
      advisorEntries: [],
      advisorWarnings: [],
      advisorErrors: [],
      modelStatuses: new Map(),
      admissions: {},
    } as never) ?? "";
  assert.match(policy, /Writing: these entries are the models the user chose for text/);
  assert.match(policy, /- Writing: exact model base: "example\/writer"/);
  assert.match(policy, /- Writing: public prose and microcopy only/);
  assert.match(policy, /that deliverable is Writing work even when the task also touches code/);

  // The claim belongs to a role the same block lists: without an advertised entry it is not emitted.
  const withoutWriting = resolveDelegateState(defaults, activeSession, emptyRoleEntries());
  const plain =
    buildDelegationPolicy({
      effective: withoutWriting,
      diagnostics: [],
      runtimeErrors: [],
      advisorEntries: [],
      advisorWarnings: [],
      advisorErrors: [],
      modelStatuses: new Map(),
      admissions: {},
    } as never) ?? "";
  assert.doesNotMatch(plain, /that deliverable is Writing work/);
});

test("each visual family keeps three ordered keys beside Writing", () => {
  assert.deepEqual([...VISUAL_ROLE_FAMILIES], ["imageAnalysis", "uiDesign", "design3d"]);
  assert.deepEqual([...VISUAL_SPECIALIST_FAMILIES], ["imageAnalysis", "design3d"]);
  assert.deepEqual(optionalRoleEntryKeys("imageAnalysis"), [
    "imageAnalysis",
    "imageAnalysis2",
    "imageAnalysis3",
  ]);
  assert.deepEqual(optionalRoleEntryKeys("uiDesign"), ["uiDesign", "uiDesign2", "uiDesign3"]);
  assert.deepEqual(optionalRoleEntryKeys("design3d"), ["design3d", "design3d2", "design3d3"]);
  assert.deepEqual(optionalRoleEntryKeys("writing"), ["writing", "writing2", "writing3"]);

  const labels = [
    ...VISUAL_ROLE_FAMILIES.flatMap((family) => optionalRoleEntryKeys(family)),
    ...optionalRoleEntryKeys("writing"),
  ].map((key) => ROLE_LABELS[key]);
  assert.deepEqual(labels, [
    "Vision",
    "Vision 2",
    "Vision 3",
    "Visual Design",
    "Visual Design 2",
    "Visual Design 3",
    "3D Design",
    "3D Design 2",
    "3D Design 3",
    "Writing",
    "Writing 2",
    "Writing 3",
  ]);
});

test("nine visual slots coexist with Writing, independent levels and per-list limits", () => {
  const shared = { provider: "example", model: "shared-visual" } as const;
  const roles = parseRoleEntriesFile({
    schemaVersion: 1,
    uiDesign: [
      { ...shared, thinking: { level: "low" as const } },
      { provider: "example", model: "visual-2" },
      { provider: "example", model: "visual-3" },
    ],
    writing: [
      { provider: "example", model: "writer-1" },
      {
        provider: "example",
        model: "writer-2",
        thinking: { min: "low" as const, max: "high" as const },
      },
      { provider: "example", model: "writer-3", thinking: { level: "max" as const } },
    ],
  });
  const specialists = parseVisualSpecialistsFile({
    schemaVersion: 1,
    imageAnalysis: {
      enabled: true,
      entries: [
        { ...shared, thinking: { level: "high" as const } },
        { provider: "example", model: "vision-2" },
        {
          provider: "example",
          model: "vision-3",
          thinking: { min: "low" as const, max: "medium" as const },
        },
      ],
    },
    design3d: {
      enabled: false,
      entries: [
        { ...shared, thinking: { min: "low" as const, max: "high" as const } },
        { provider: "example", model: "mesh-2", thinking: { level: "max" as const } },
        { provider: "example", model: "mesh-3" },
      ],
    },
  });
  assert.ok(roles);
  assert.ok(specialists);

  const nineSlots = [
    ...specialists.imageAnalysis.entries,
    ...roles.entries.uiDesign,
    ...specialists.design3d.entries,
  ];
  assert.equal(nineSlots.length, 9, "the nine visual slots are occupied at once");
  assert.equal(roles.entries.writing.length, 3, "Writing keeps its three slots beside them");
  assert.deepEqual(specialists.imageAnalysis.entries[0]!.thinking, { level: "high" });
  assert.deepEqual(roles.entries.uiDesign[0]!.thinking, { level: "low" });
  assert.deepEqual(specialists.design3d.entries[0]!.thinking, { min: "low", max: "high" });
  assert.equal(specialists.imageAnalysis.entries[1]!.thinking, undefined);

  for (const family of ["imageAnalysis", "uiDesign", "design3d", "writing"]) {
    const entries = [1, 2, 3].map((slot) => ({ provider: "example", model: `${family}-${slot}` }));
    assert.equal(parseRoleEntryList(entries)?.length, 3, `${family} accepts three entries`);
    assert.equal(
      parseRoleEntryList([...entries, { provider: "example", model: `${family}-4` }]),
      undefined,
      `${family} rejects a fourth entry`,
    );
    assert.equal(
      parseRoleEntryList([entries[0], entries[0]]),
      undefined,
      `${family} rejects a repeated entry`,
    );
  }

  assert.equal(
    parseRoleEntriesFile({
      schemaVersion: 1,
      writing: [1, 2, 3, 4].map((slot) => ({ provider: "example", model: `w-${slot}` })),
    }),
    undefined,
  );
  assert.equal(
    parseVisualSpecialistsFile({
      schemaVersion: 1,
      imageAnalysis: {
        enabled: false,
        entries: [1, 2, 3, 4].map((slot) => ({ provider: "example", model: `v-${slot}` })),
      },
      design3d: { enabled: false, entries: [] },
    }),
    undefined,
  );
});

test("selection walks one ordered family list and never borrows from another role", () => {
  const first = { provider: "example", model: "vision-1" };
  const second = { provider: "example", model: "vision-2", thinking: { level: "high" as const } };
  const third = { provider: "example", model: "vision-3" };
  const entries = [first, second, third];

  assert.deepEqual(
    firstUsableVisualEntry("imageAnalysis", entries, (entry) => entry.model === second.model),
    { family: "imageAnalysis", key: "imageAnalysis2", entry: second },
  );
  assert.equal(
    firstUsableVisualEntry("imageAnalysis", entries, () => true)?.entry,
    first,
    "the first apt entry in list order wins",
  );
  assert.equal(
    firstUsableVisualEntry("imageAnalysis", [], () => true),
    undefined,
  );

  const specialists = {
    imageAnalysis: { enabled: true, entries: [first, second] },
    design3d: { enabled: true, entries: [third] },
  };
  assert.equal(
    firstUsableVisualSpecialistEntry(
      specialists,
      "imageAnalysis",
      (entry) => entry.model === second.model,
    )?.key,
    "imageAnalysis2",
  );
  assert.equal(
    firstUsableVisualSpecialistEntry(
      { imageAnalysis: { enabled: true, entries: [] }, design3d: specialists.design3d },
      "imageAnalysis",
      () => true,
    ),
    undefined,
    "an empty Vision list is not filled from 3D Design",
  );
  specialists.imageAnalysis.enabled = false;
  assert.equal(
    firstUsableVisualSpecialistEntry(specialists, "imageAnalysis", () => true),
    undefined,
  );
});

test("visual specialists start off and a switch cycle keeps entries and levels", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const missing = await readVisualSpecialists(path);
    assert.deepEqual(missing.specialists, emptyVisualSpecialists());
    assert.equal(missing.present, false);
    assert.equal(missing.invalid, false);
    assert.deepEqual(missing.diagnostics, []);

    const entries = [
      { provider: "example", model: "vision-1" },
      {
        provider: "example",
        model: "vision-2",
        thinking: { min: "low" as const, max: "high" as const },
      },
      { provider: "example", model: "vision-3", thinking: { level: "max" as const } },
    ];
    const enabled = {
      imageAnalysis: { enabled: true, entries },
      design3d: { enabled: false, entries: [{ provider: "example", model: "mesh-1" }] },
    };
    assert.equal(await writeVisualSpecialists(enabled, path), "saved");

    const opened = await readVisualSpecialists(path);
    assert.equal(opened.specialists.imageAnalysis.enabled, true);
    assert.equal(
      opened.specialists.design3d.enabled,
      false,
      "choosing models does not activate the other switch",
    );
    assert.deepEqual(opened.specialists.imageAnalysis.entries, entries);

    const switchedOff = {
      ...opened.specialists,
      imageAnalysis: {
        enabled: false,
        entries: opened.specialists.imageAnalysis.entries,
      },
    };
    assert.equal(await writeVisualSpecialists(switchedOff, path), "saved");
    const reopened = await readVisualSpecialists(path);
    assert.equal(reopened.specialists.imageAnalysis.enabled, false);
    assert.deepEqual(
      reopened.specialists.imageAnalysis.entries,
      entries,
      "turning the switch off keeps order and thinking levels",
    );
    assert.equal(await writeVisualSpecialists(switchedOff, path), "unchanged");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("unknown visual specialists formats are diagnosed and never overwritten", async () => {
  const valid = {
    imageAnalysis: { enabled: true, entries: [{ provider: "example", model: "vision-1" }] },
    design3d: { enabled: false, entries: [] },
  };
  assert.deepEqual(parseVisualSpecialistsFile({ schemaVersion: 1, ...valid }), valid);
  assert.equal(
    parseVisualSpecialistsFile({ schemaVersion: 2, ...valid }),
    undefined,
    "another schema is not ours",
  );
  assert.equal(
    parseVisualSpecialistsFile({ schemaVersion: 1, imageAnalysis: valid.imageAnalysis }),
    undefined,
    "both families state their switch and list",
  );
  assert.equal(
    parseVisualSpecialistsFile({
      schemaVersion: 1,
      ...valid,
      imageAnalysis: { ...valid.imageAnalysis, enabled: "yes" },
    }),
    undefined,
  );
  assert.equal(parseVisualSpecialistsFile({ schemaVersion: 1, ...valid, extra: true }), undefined);

  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const file = getVisualSpecialistsPath(path);
    await writeFile(file, '{"schemaVersion":2,"imageAnalysis":{}}\n', "utf8");
    const before = await readFile(file, "utf8");
    const loaded = await readVisualSpecialists(path);
    assert.deepEqual(loaded.specialists, emptyVisualSpecialists());
    assert.equal(loaded.invalid, true);
    assert.equal(loaded.diagnostics.length, 1);
    assert.equal(loaded.diagnostics[0]!.scope, VISUAL_SPECIALISTS_SCOPE);
    assert.match(loaded.diagnostics[0]!.message, /Visual specialists settings are invalid/);
    assert.equal(await writeVisualSpecialists(valid, path), "unknown-state");
    assert.equal(
      await readFile(file, "utf8"),
      before,
      "an unknown file is preserved byte for byte",
    );

    await rm(file);
    assert.equal(await writeVisualSpecialists(valid, path), "saved");
    const saved = await readFile(file, "utf8");
    assert.equal(
      await writeVisualSpecialists(
        {
          imageAnalysis: {
            enabled: true,
            entries: [1, 2, 3, 4].map((slot) => ({ provider: "example", model: `v-${slot}` })),
          },
          design3d: { enabled: false, entries: [] },
        },
        path,
      ),
      "failed",
      "a list the reader rejects is never written",
    );
    assert.equal(await readFile(file, "utf8"), saved);
    assert.equal(
      await writeVisualSpecialists(
        {
          imageAnalysis: {
            enabled: true,
            entries: [
              { provider: "example", model: "same" },
              { provider: "example", model: "same" },
            ],
          },
          design3d: { enabled: false, entries: [] },
        },
        path,
      ),
      "failed",
    );

    await rm(file);
    await mkdir(file);
    const unreadable = await readVisualSpecialists(path);
    assert.equal(unreadable.diagnostics.length, 1);
    assert.match(unreadable.diagnostics[0]!.message, /could not be read/);
    assert.equal(await writeVisualSpecialists(valid, path), "unknown-state");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("roles v1 keeps its keys and legacy Vision only feeds the existing migration", () => {
  assert.equal(
    parseRoleEntriesFile({ schemaVersion: 1, imageAnalysis: [uiDesign] }),
    undefined,
    "Vision entries live in the visual-specialists sidecar",
  );
  assert.equal(
    parseRoleEntriesFile({ schemaVersion: 1, design3d: [uiDesign] }),
    undefined,
    "3D Design entries live in the visual-specialists sidecar",
  );
  assert.deepEqual(parseRoleEntriesFile({ schemaVersion: 1, vision: [uiDesign] }), {
    entries: emptyRoleEntries(),
    legacyVision: [uiDesign],
  });
});

test("reading twice keeps the old roles models and the pending Vision conflict", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    await writeFile(
      getRoleEntriesPath(path),
      `${JSON.stringify({ schemaVersion: 1, uiDesign: [visual], vision: [uiDesign] }, null, 2)}\n`,
      "utf8",
    );
    const first = await readRoleEntries(path);
    const second = await readRoleEntries(path);
    assert.deepEqual(first.entries, second.entries);
    assert.deepEqual(first.legacyVision, second.legacyVision);
    for (const loaded of [first, second]) {
      const effective = resolveDelegateState(
        defaults,
        activeSession,
        loaded.entries,
        loaded.legacyVision,
      );
      assert.deepEqual(effective.uiDesign, visual);
      assert.deepEqual(effective.roleEntriesMigration, { legacy: [uiDesign] });
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("an old-format roles save leaves the visual specialists file intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-roles-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const specialists = {
      imageAnalysis: { enabled: true, entries: [{ provider: "example", model: "vision-1" }] },
      design3d: { enabled: false, entries: [] },
    };
    assert.equal(await writeVisualSpecialists(specialists, path), "saved");
    const before = await readFile(getVisualSpecialistsPath(path), "utf8");
    assert.equal(
      await writeRoleEntries({ ...emptyRoleEntries(), uiDesign: [uiDesign] }, path),
      "saved",
    );
    assert.equal(await readFile(getVisualSpecialistsPath(path), "utf8"), before);
    const reread = await readVisualSpecialists(path);
    assert.deepEqual(reread.specialists, specialists);
    assert.deepEqual((await readRoleEntries(path)).entries.uiDesign, [uiDesign]);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
