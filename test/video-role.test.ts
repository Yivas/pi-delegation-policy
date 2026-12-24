import assert from "node:assert/strict";
import test from "node:test";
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
