import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getGlobalConfigPath } from "../src/config.ts";
import {
  DEFAULT_IMAGE_READ_ROUTING_MODE,
  getImageReadRoutingPath,
  IMAGE_READ_ROUTING_MODES,
  parseImageReadRoutingMode,
  readImageReadRoutingMode,
  writeImageReadRoutingMode,
} from "../src/image-read-routing-mode.ts";

async function withTempDirectory(callback: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "image-read-routing-"));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

test("the default mode is off and the accepted modes are off and on", () => {
  assert.equal(DEFAULT_IMAGE_READ_ROUTING_MODE, "off");
  assert.deepEqual([...IMAGE_READ_ROUTING_MODES], ["off", "on"]);
  assert.equal(
    getImageReadRoutingPath("/config/delegation-policy.json"),
    "/config/delegation-policy.image-read-routing.json",
  );
  assert.equal(
    getImageReadRoutingPath("/config/delegation-policy"),
    "/config/delegation-policy.image-read-routing.json",
  );
});

test("the parser accepts only the exact schema and mode", () => {
  assert.equal(parseImageReadRoutingMode({ schemaVersion: 1, mode: "on" }), "on");
  assert.equal(parseImageReadRoutingMode({ schemaVersion: 1, mode: "off" }), "off");
  for (const invalid of [
    null,
    [],
    "on",
    { schemaVersion: 1 },
    { schemaVersion: 2, mode: "on" },
    { schemaVersion: 1, mode: "auto" },
    { schemaVersion: 1, mode: "on", extra: true },
  ])
    assert.equal(parseImageReadRoutingMode(invalid), undefined, JSON.stringify(invalid));
});

test("an absent file resolves to off with no diagnostic", async () => {
  await withTempDirectory(async (directory) => {
    const path = getImageReadRoutingPath(getGlobalConfigPath(directory));
    assert.deepEqual(await readImageReadRoutingMode(path), { mode: "off" });
  });
});

test("a valid file resolves to its mode", async () => {
  await withTempDirectory(async (directory) => {
    const path = getImageReadRoutingPath(getGlobalConfigPath(directory));
    await writeFile(path, `${JSON.stringify({ schemaVersion: 1, mode: "on" })}\n`);
    assert.deepEqual(await readImageReadRoutingMode(path), { mode: "on" });
  });
});

test("an invalid file resolves to off with a suppressed diagnostic", async () => {
  await withTempDirectory(async (directory) => {
    const path = getImageReadRoutingPath(getGlobalConfigPath(directory));
    for (const text of ["{ not json", JSON.stringify({ schemaVersion: 2, mode: "on" })]) {
      await writeFile(path, text);
      const loaded = await readImageReadRoutingMode(path);
      assert.equal(loaded.mode, "off");
      assert.equal(loaded.diagnostic?.scope, "image-read-routing");
      assert.equal(loaded.diagnostic?.reportWhenOff, false);
      assert.match(loaded.diagnostic?.message ?? "", /delegation-policy\.image-read-routing\.json/);
    }
  });
});

test("saving the same value returns unchanged and an invalid file is never overwritten", async () => {
  await withTempDirectory(async (directory) => {
    const path = getImageReadRoutingPath(getGlobalConfigPath(directory));
    assert.equal(await writeImageReadRoutingMode("on", path), "saved");
    assert.deepEqual(await readImageReadRoutingMode(path), { mode: "on" });
    assert.equal(await writeImageReadRoutingMode("on", path), "unchanged");
    assert.equal(await writeImageReadRoutingMode("off", path), "saved");
    assert.deepEqual(await readImageReadRoutingMode(path), { mode: "off" });

    const malformed = '{ "schemaVersion": 1, "mode": "on"';
    await writeFile(path, malformed);
    assert.equal(await writeImageReadRoutingMode("off", path), "unknown-state");
    assert.equal(await readFile(path, "utf8"), malformed);

    const blocked = join(directory, "blocked");
    await writeFile(blocked, "not a directory");
    assert.equal(
      await writeImageReadRoutingMode(
        "on",
        join(blocked, "delegation-policy.image-read-routing.json"),
      ),
      "failed",
    );
  });
});
