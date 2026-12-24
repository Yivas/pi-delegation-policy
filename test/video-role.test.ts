import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getRoleEntriesPath, writeRoleEntries } from "../src/role-entries.ts";
import {
  VIDEO_SESSION_ENTRY_TYPE,
  copySessionVideoRole,
  emptySessionVideoRole,
  isEmptySessionVideoRole,
  mergeVideoRole,
  parseSessionVideoRole,
  sameSessionVideoRole,
  sessionVideoRole,
  sessionVideoRoleEntry,
  sessionVideoRoleKey,
  type SessionVideoRole,
} from "../src/session-overrides.ts";
import {
  emptyVideoRole,
  getVideoRolePath,
  parseVideoRoleFile,
  readVideoRole,
  writeVideoRole,
  VIDEO_ROLE_SCOPE,
  type VideoRoleSetting,
} from "../src/video-role.ts";
import {
  getVisualSpecialistsPath,
  writeVisualSpecialists,
  type VisualSpecialists,
} from "../src/visual-specialists.ts";
import {
  LAUNCH_ENTRY_KEYS,
  OPTIONAL_ROLE_ENTRY_KEYS,
  OPTIONAL_ROLE_FAMILIES,
  optionalRoleEntryKeys,
  ROLE_LABELS,
  THINKING_ROLE_KEYS,
  VIDEO_ENTRY_KEYS,
  VIDEO_FAMILY,
  VISUAL_ROLE_FAMILIES,
  VISUAL_SPECIALIST_ENTRY_KEYS,
  VISUAL_SPECIALIST_FAMILIES,
} from "../src/types.ts";

test("Video keeps its own three ordered keys and labels beside the other families", () => {
  assert.equal(VIDEO_FAMILY, "video");
  assert.deepEqual([...VIDEO_ENTRY_KEYS], ["video", "video2", "video3"]);
  assert.deepEqual(optionalRoleEntryKeys("video"), ["video", "video2", "video3"]);
  assert.deepEqual(
    [...VIDEO_ENTRY_KEYS].map((key) => ROLE_LABELS[key]),
    ["Video", "Video 2", "Video 3"],
  );
  assert.deepEqual([...OPTIONAL_ROLE_FAMILIES], ["uiDesign", "writing"]);
  assert.deepEqual([...VISUAL_SPECIALIST_FAMILIES], ["imageAnalysis", "design3d"]);
  assert.deepEqual([...VISUAL_ROLE_FAMILIES], ["imageAnalysis", "uiDesign", "design3d"]);
  assert.deepEqual([...OPTIONAL_ROLE_ENTRY_KEYS], [
    "uiDesign",
    "uiDesign2",
    "uiDesign3",
    "writing",
    "writing2",
    "writing3",
  ]);
  assert.deepEqual([...VISUAL_SPECIALIST_ENTRY_KEYS], [
    "imageAnalysis",
    "imageAnalysis2",
    "imageAnalysis3",
    "design3d",
    "design3d2",
    "design3d3",
  ]);
});

test("Video joins launch keys and stays out of the document thinking keys", () => {
  for (const key of VIDEO_ENTRY_KEYS) {
    assert.ok(LAUNCH_ENTRY_KEYS.includes(key));
    assert.ok(!THINKING_ROLE_KEYS.includes(key));
  }
});

const firstVideo = { provider: "example", model: "video-1" } as const;
const secondVideo = {
  provider: "example",
  model: "video-2",
  thinking: { min: "low", max: "high" } as const,
};
const thirdVideo = {
  provider: "example",
  model: "video-3",
  thinking: { level: "max" } as const,
};

function videoSelections(): {
  file: VideoRoleSetting;
  entries: (typeof firstVideo | typeof secondVideo | typeof thirdVideo)[];
} {
  const entries = [firstVideo, secondVideo, thirdVideo];
  return { file: { enabled: true, entries }, entries };
}

test("the video sidecar is strict and never overwrites a file it cannot read", async () => {
  const { file, entries } = videoSelections();
  assert.deepEqual(parseVideoRoleFile({ schemaVersion: 1, video: file }), file);
  assert.equal(parseVideoRoleFile({ schemaVersion: 2, video: file }), undefined);
  assert.equal(parseVideoRoleFile({ schemaVersion: 1 }), undefined);
  assert.equal(parseVideoRoleFile({ schemaVersion: 1, video: file, extra: true }), undefined);
  assert.equal(
    parseVideoRoleFile({ schemaVersion: 1, video: { enabled: "yes", entries: [] } }),
    undefined,
  );
  assert.equal(
    parseVideoRoleFile({
      schemaVersion: 1,
      video: { enabled: true, entries: [1, 2, 3, 4].map((slot) => ({
        provider: "example",
        model: `v-${slot}`,
      })) },
    }),
    undefined,
    "three entries are the limit",
  );
  assert.equal(
    parseVideoRoleFile({
      schemaVersion: 1,
      video: { enabled: true, entries: [firstVideo, firstVideo] },
    }),
    undefined,
    "one family cannot hold the same model twice",
  );
  assert.equal(
    parseVideoRoleFile({
      schemaVersion: 1,
      video: {
        enabled: true,
        entries: [{ ...firstVideo, thinking: { min: "high", max: "low" } }],
      },
    }),
    undefined,
  );

  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-video-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const videoFile = getVideoRolePath(path);
    const rolesFile = getRoleEntriesPath(path);
    const visualFile = getVisualSpecialistsPath(path);
    assert.equal(videoFile, join(directory, "delegation-policy.video.json"));

    const missing = await readVideoRole(path);
    assert.deepEqual(missing.setting, emptyVideoRole());
    assert.equal(missing.present, false);
    assert.equal(missing.invalid, false);
    assert.deepEqual(missing.diagnostics, []);

    await writeFile(videoFile, '{"schemaVersion":2,"video":{}}\n', "utf8");
    const before = await readFile(videoFile, "utf8");
    const invalid = await readVideoRole(path);
    assert.deepEqual(invalid.setting, emptyVideoRole());
    assert.equal(invalid.invalid, true);
    assert.equal(invalid.diagnostics.length, 1);
    assert.equal(invalid.diagnostics[0]!.scope, VIDEO_ROLE_SCOPE);
    assert.match(invalid.diagnostics[0]!.message, /Video settings are invalid/);
    assert.doesNotMatch(invalid.diagnostics[0]!.message, /Vision|3D Design/);
    assert.equal(await writeVideoRole(file, path), "unknown-state");
    assert.equal(await readFile(videoFile, "utf8"), before, "an unknown file is preserved");

    const legacyVisual: VisualSpecialists = {
      imageAnalysis: { enabled: true, entries: [firstVideo] },
      design3d: { enabled: false, entries: [secondVideo] },
    };
    assert.equal(await writeRoleEntries({ uiDesign: [firstVideo], writing: [] }, path), "saved");
    assert.equal(await writeVisualSpecialists(legacyVisual, path), "saved");
    const rolesBytes = await readFile(rolesFile, "utf8");
    const visualBytes = await readFile(visualFile, "utf8");

    await rm(videoFile);
    assert.equal(await writeVideoRole(file, path), "saved");
    assert.deepEqual((await readVideoRole(path)).setting, file);
    assert.equal(await writeVideoRole(file, path), "unchanged");
    assert.equal(await readFile(rolesFile, "utf8"), rolesBytes);
    assert.equal(await readFile(visualFile, "utf8"), visualBytes);

    const saved = await readFile(videoFile, "utf8");
    assert.equal(
      await writeVideoRole(
        {
          enabled: true,
          entries: [1, 2, 3, 4].map((slot) => ({ provider: "example", model: `v-${slot}` })),
        },
        path,
      ),
      "failed",
      "a list the reader rejects is never written",
    );
    assert.equal(await readFile(videoFile, "utf8"), saved);
    assert.equal(
      await writeVideoRole({ enabled: false, entries: [firstVideo, firstVideo] }, path),
      "failed",
    );
    assert.equal(await readFile(videoFile, "utf8"), saved);

    assert.equal(await writeVideoRole({ enabled: true, entries }, path), "unchanged");
    assert.equal(await writeVideoRole({ enabled: false, entries: [firstVideo] }, path), "saved");
    assert.deepEqual((await readVideoRole(path)).setting, {
      enabled: false,
      entries: [firstVideo],
    });
    assert.equal(await writeVideoRole({ enabled: false, entries: [] }, path), "saved");
    await assert.rejects(readFile(videoFile, "utf8"));
    assert.equal(await writeVideoRole({ enabled: false, entries: [] }, path), "unchanged");

    await mkdir(videoFile);
    const unreadable = await readVideoRole(path);
    assert.equal(unreadable.diagnostics.length, 1);
    assert.match(unreadable.diagnostics[0]!.message, /could not be read/);
    assert.equal(await writeVideoRole(file, path), "unknown-state");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("the video branch entry inherits, replaces one field and skips unknown entries", () => {
  const { file, entries } = videoSelections();
  assert.deepEqual(parseSessionVideoRole({ schemaVersion: 1 }), emptySessionVideoRole());
  assert.deepEqual(
    parseSessionVideoRole({ schemaVersion: 1, video: { enabled: false, entries: [] } }),
    { schemaVersion: 1, video: { enabled: false, entries: [] } },
  );

  const disabled = parseSessionVideoRole({ schemaVersion: 1, video: { enabled: false } });
  assert.ok(disabled);
  const disabledMerged = mergeVideoRole(file, disabled);
  assert.equal(disabledMerged.enabled, false);
  assert.deepEqual(disabledMerged.entries, entries, "an explicit false keeps the file list");

  const cleared = parseSessionVideoRole({ schemaVersion: 1, video: { entries: [] } });
  assert.ok(cleared);
  const clearedMerged = mergeVideoRole(file, cleared);
  assert.equal(clearedMerged.enabled, true);
  assert.deepEqual(clearedMerged.entries, [], "an explicit empty list keeps the file switch");

  const replaced = parseSessionVideoRole({
    schemaVersion: 1,
    video: { entries: [{ ...firstVideo, model: "branch-video" }] },
  });
  assert.ok(replaced);
  assert.deepEqual(mergeVideoRole(file, replaced).entries, [
    { ...firstVideo, model: "branch-video" },
  ]);
  assert.deepEqual(mergeVideoRole(file, undefined), file);

  assert.equal(parseSessionVideoRole({ schemaVersion: 2 }), undefined);
  assert.equal(
    parseSessionVideoRole({ schemaVersion: 1, video: { enabled: "yes" } }),
    undefined,
  );
  assert.equal(
    parseSessionVideoRole({ schemaVersion: 1, video: { entries: [firstVideo, firstVideo] } }),
    undefined,
  );
  assert.equal(parseSessionVideoRole({ schemaVersion: 1, video: [], extra: true }), undefined);
  assert.equal(parseSessionVideoRole({ schemaVersion: 1, visual: true }), undefined);

  const copied = copySessionVideoRole(replaced);
  assert.deepEqual(copied, replaced);
  assert.equal(sameSessionVideoRole(replaced, copied), true);
  assert.equal(
    sessionVideoRoleKey(replaced),
    sessionVideoRoleKey({ schemaVersion: 1, video: { entries: [{ ...firstVideo, model: "branch-video" }] } }),
  );
  assert.equal(isEmptySessionVideoRole(emptySessionVideoRole()), true);
  assert.equal(isEmptySessionVideoRole(replaced), false);

  const entry = (data: unknown) => ({ type: "custom", customType: VIDEO_SESSION_ENTRY_TYPE, data });
  const branch = [
    entry(sessionVideoRoleEntry({ ...emptySessionVideoRole(), video: { enabled: true } })),
    entry(sessionVideoRoleEntry(replaced)),
  ];
  assert.deepEqual(sessionVideoRole(branch), replaced);
  assert.deepEqual(
    sessionVideoRole([...branch, entry({ schemaVersion: 99 })]),
    replaced,
    "an entry this reader cannot parse is skipped",
  );
  const reset: SessionVideoRole = emptySessionVideoRole();
  assert.equal(
    isEmptySessionVideoRole(sessionVideoRole([...branch, entry(sessionVideoRoleEntry(reset))])),
    true,
  );
  assert.deepEqual(sessionVideoRole([entry({ schemaVersion: 1 })]), emptySessionVideoRole());
});
