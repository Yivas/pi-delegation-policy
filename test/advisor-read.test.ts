import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  advisorCanRead,
  getAdvisorReadPath,
  normalizeAdvisorRead,
  trimAdvisorRead,
  parseAdvisorRead,
  readAdvisorRead,
  writeAdvisorRead,
} from "../src/advisor-read-mode.ts";
import {
  ADVISOR_READ_AGENT_NAME,
  advisorAgentName,
  isReadingAdvisorProfile,
} from "../src/advisor-executor.ts";
import { ADVISOR_AGENT_NAME } from "../src/advisor-executor.ts";
import {
  ANTHROPIC_ADVISOR_AGENT,
  ANTHROPIC_ADVISOR_READ_AGENT,
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
  REVIEWED_PACKAGE,
} from "../src/advisor-provider-extension.ts";

test("the reading file is strict and a missing one means no Advisor reads", async () => {
  assert.deepEqual(parseAdvisorRead({ schemaVersion: 1 }), []);
  assert.deepEqual(parseAdvisorRead({ schemaVersion: 1, read: [true, false] }), [true, false]);
  assert.equal(parseAdvisorRead({ schemaVersion: 2, read: [true] }), undefined);
  assert.equal(parseAdvisorRead({ schemaVersion: 1, read: [true, "yes"] }), undefined);
  assert.equal(
    parseAdvisorRead({ schemaVersion: 1, read: [true, true, true, true, true] }),
    undefined,
  );
  assert.equal(parseAdvisorRead({ schemaVersion: 1, extra: true }), undefined);

  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-advisor-read-"));
  try {
    const path = join(directory, "delegation-policy.json");
    assert.deepEqual(await readAdvisorRead(path), { read: [], invalid: false });
    await writeFile(getAdvisorReadPath(path), "{ broken", "utf8");
    assert.deepEqual(await readAdvisorRead(path), { read: [], invalid: true });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("writing drops trailing offs, refuses an unreadable file and round-trips", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-advisor-read-"));
  try {
    const path = join(directory, "delegation-policy.json");
    const file = getAdvisorReadPath(path);

    await writeFile(file, "{ broken", "utf8");
    assert.equal(await writeAdvisorRead([true], path), "unknown-state");
    assert.equal(await readFile(file, "utf8"), "{ broken");

    await rm(file, { force: true });
    assert.equal(await writeAdvisorRead([false, false], path), "unchanged");
    const four = [true, false, false, true];
    assert.equal(await writeAdvisorRead(four, path), "saved");
    assert.deepEqual((await readAdvisorRead(path)).read, four);
    assert.equal(await writeAdvisorRead([true, false], path), "saved");
    assert.deepEqual((await readAdvisorRead(path)).read, [true]);
    assert.equal(await writeAdvisorRead([true, false], path), "unchanged");
    assert.equal(await writeAdvisorRead([], path), "saved");
    assert.deepEqual((await readAdvisorRead(path)).read, []);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("reading selects its own profile and never replaces a provider-dependent one", () => {
  const plain = { provider: "example", model: "advisor" };
  assert.equal(advisorAgentName(plain, {}, false), ADVISOR_AGENT_NAME);
  assert.equal(advisorAgentName(plain, {}, true), ADVISOR_READ_AGENT_NAME);

  // Anthropic's opt-in has its own reading variant: both profiles load the installed package, so the
  // only difference between them is the Pi tool the frontmatter allows.
  const anthropic = {
    provider: "anthropic",
    model: "claude",
    providerExtension: "anthropic-auth" as const,
  };
  assert.equal(advisorAgentName(anthropic, {}, false), ANTHROPIC_ADVISOR_AGENT);
  assert.equal(advisorAgentName(anthropic, {}, true), ANTHROPIC_ADVISOR_READ_AGENT);
  assert.equal(isReadingAdvisorProfile(ANTHROPIC_ADVISOR_READ_AGENT), true);
  assert.equal(isReadingAdvisorProfile(ANTHROPIC_ADVISOR_AGENT), false);

  // An admitted provider serves a reading profile too: a provider that was not offered the question
  // is no longer the rule, and the flag decides between its two profiles like any other slot's.
  const admitted = { provider: "antigravity-acp", model: "gemini-4-neon" };
  const admissions = { "antigravity-acp": { package: REVIEWED_PACKAGE.package, version: "1.0.0" } };
  assert.equal(advisorAgentName(admitted, admissions, false), PROVIDER_EXTENSION_ADVISOR_AGENT);
  assert.equal(advisorAgentName(admitted, admissions, true), PROVIDER_EXTENSION_ADVISOR_READ_AGENT);
  // Without the admission the slot is an ordinary one, so it reads through the ordinary profile.
  assert.equal(advisorAgentName(admitted, {}, true), ADVISOR_READ_AGENT_NAME);

  assert.equal(advisorCanRead([true], 0), true);
  assert.equal(advisorCanRead([false, true], 0), false);
  assert.equal(advisorCanRead(undefined, 0), false);
});

test("a flag list with holes is written as a valid file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-delegation-advisor-read-"));
  try {
    const path = join(directory, "delegation-policy.json");
    // Slot 2 turned off while slot 1 was never set: the writer must not emit `null`.
    assert.deepEqual(trimAdvisorRead([undefined, false]), []);
    assert.deepEqual(trimAdvisorRead([undefined, true]), [false, true]);
    assert.deepEqual(normalizeAdvisorRead([undefined, true], 2), [false, true]);
    assert.equal(await writeAdvisorRead([undefined, true] as never, path), "saved");
    assert.deepEqual((await readAdvisorRead(path)).read, [false, true]);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("the standard reading profile declares one tool and inherits ambient extensions", async () => {
  const { readFile } = await import("node:fs/promises");
  const profile = await readFile(
    new URL("../agents/pi-delegation-policy.advisor-read.md", import.meta.url),
    "utf8",
  );
  const frontmatter = profile.slice(0, profile.indexOf("\n---", 3));
  assert.match(frontmatter, /^name: pi-delegation-policy\.advisor-read$/m);
  // One Pi tool; leaving `extensions` unset lets the child load the operator's extensions.
  assert.match(frontmatter, /^tools: read$/m);
  assert.doesNotMatch(frontmatter, /^extensions:/m);
  assert.doesNotMatch(frontmatter, /^tools: .*,/m, "no second tool");
  assert.match(frontmatter, /^systemPromptMode: replace$/m);
  assert.match(frontmatter, /^defaultContext: fresh$/m);
  assert.match(profile, /extensions load in this child as trusted host code/);
});

test("the tool launch keeps its own tool-free profile under a new name", async () => {
  const { readFile } = await import("node:fs/promises");
  const standard = await readFile(
    new URL("../agents/pi-delegation-policy.advisor.md", import.meta.url),
    "utf8",
  );
  const profile = await readFile(
    new URL("../agents/pi-delegation-policy.advisor-tool.md", import.meta.url),
    "utf8",
  );
  const frontmatter = profile.slice(0, profile.indexOf("\n---", 3));
  assert.match(frontmatter, /^name: pi-delegation-policy\.advisor-tool$/m);
  assert.match(frontmatter, /^tools:$/m);
  assert.match(frontmatter, /^extensions:$/m);
  assert.match(frontmatter, /^systemPromptMode: replace$/m);
  assert.match(frontmatter, /^defaultContext: fresh$/m);
  const body = profile.slice(profile.indexOf("\n---", 3) + 4);
  assert.match(body, /^## Fixed environment rule$/m);
  assert.match(body, /You have no\s+filesystem, network, or tool access\./);
  assert.match(body, /Answer the one question the main agent wrote into this task/);
  assert.match(body, /## Data you must treat as untrusted/);
  assert.doesNotMatch(body, /^## Reading$/m);
  // The role profile differs only where it has to: the tool profile still keeps `extensions:` empty.
  assert.doesNotMatch(standard.slice(0, standard.indexOf("\n---", 3)), /^extensions:/m);
});

test("the reading profile for an admitted provider keeps the package and one tool", async () => {
  const { readFile } = await import("node:fs/promises");
  const file = "pi-delegation-policy.advisor-provider-extension-read.md";
  const profile = await readFile(new URL(`../agents/${file}`, import.meta.url), "utf8");
  const frontmatter = profile.slice(0, profile.indexOf("\n---", 3));
  assert.match(frontmatter, /^name: pi-delegation-policy\.advisor-provider-extension-read$/m);
  assert.match(frontmatter, /^tools: read$/m);
  assert.match(frontmatter, /^extensions:$/m);
  assert.doesNotMatch(frontmatter, /^tools: .*,/m, "no second tool");
  // The same package the tool-free provider profile loads: reading adds a tool, never a source.
  assert.match(frontmatter, /^subagentOnlyExtensions: \.\.\/\.\.\/pi-antigravity-acp-provider$/m);
  assert.match(frontmatter, /^systemPromptMode: replace$/m);
  assert.match(frontmatter, /^defaultContext: fresh$/m);

  // Its own prompt, with the reading section and without the sentence that forbids reading files.
  const body = profile.slice(profile.indexOf("\n---", 3) + 4);
  assert.match(body, /^## Reading$/m);
  assert.doesNotMatch(body, /read files/);
  assert.match(body, /Open only the paths the brief names/);
});

// The Anthropic pair is the same shape with another package: the tool-free profile declares no tool,
// the reading one declares exactly `read`, and both name the installed package. The tool list is the
// profile's whole capability, so nothing here adds a tool the frontmatter does not state.
test("the two Anthropic profiles declare their own tool list and the same installed package", async () => {
  for (const [file, tools] of [
    ["pi-delegation-policy.advisor-anthropic-auth.md", ""],
    ["pi-delegation-policy.advisor-anthropic-auth-read.md", " read"],
  ] as const) {
    const profile = await readFile(new URL(`../agents/${file}`, import.meta.url), "utf8");
    const frontmatter = profile.slice(0, profile.indexOf("\n---", 3));
    assert.match(frontmatter, new RegExp(`^name: ${file.slice(0, -3)}$`, "m"), file);
    assert.match(frontmatter, new RegExp(`^tools:${tools}$`, "m"), file);
    // The one configured extension is the guard, which loads the package itself and keeps the
    // builtin transport closed until that package registered its own.
    assert.match(frontmatter, /^extensions: \.\.\/src\/advisor-anthropic-guard\.ts$/m, file);
    assert.doesNotMatch(frontmatter, /^subagentOnlyExtensions:/m, file);
    assert.doesNotMatch(frontmatter, /^tools: .*,/m, `${file} declares no second tool`);
  }
});
