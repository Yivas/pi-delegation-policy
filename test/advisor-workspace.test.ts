import assert from "node:assert/strict";
import { realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  ADVISOR_WORKSPACE_PREFIX,
  acceptsConsultationChildCwd,
  createAdvisorWorkspace,
  usesNeutralAdvisorWorkspace,
} from "../src/advisor-workspace.ts";
import {
  ANTHROPIC_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
} from "../src/advisor-provider-extension.ts";
import { ADVISOR_AGENT_NAME, ADVISOR_READ_AGENT_NAME } from "../src/advisor-executor.ts";

/**
 * The rule behind the neutral directory: only the profiles whose provider runtime reads the workspace
 * rules of the directory the child runs in need one, and only they may carry it in a nested call.
 */
test("only the admitted provider's Advisor profiles run in a neutral workspace", () => {
  for (const agent of [PROVIDER_EXTENSION_ADVISOR_AGENT, PROVIDER_EXTENSION_ADVISOR_READ_AGENT])
    assert.equal(usesNeutralAdvisorWorkspace(agent), true, agent);
  for (const agent of [
    ADVISOR_AGENT_NAME,
    ADVISOR_READ_AGENT_NAME,
    ANTHROPIC_ADVISOR_AGENT,
    "pi-delegation-policy.execution-antigravity-acp",
    "pi-delegation-policy.reader-antigravity-acp",
    "writer",
    "",
  ])
    assert.equal(usesNeutralAdvisorWorkspace(agent), false, agent);
});

test("a consultation child may carry the session directory, and the neutral one only there", () => {
  const session = "/project";
  const neutral = "/tmp/pi-delegation-policy-advisor-synthetic";
  // A child of an ordinary Advisor keeps the session's directory, exactly as before.
  assert.equal(acceptsConsultationChildCwd(ADVISOR_AGENT_NAME, session, session, neutral), true);
  // The neutral directory is the child of the two profiles that run there, and of nobody else.
  for (const agent of [PROVIDER_EXTENSION_ADVISOR_AGENT, PROVIDER_EXTENSION_ADVISOR_READ_AGENT]) {
    assert.equal(acceptsConsultationChildCwd(agent, neutral, session, neutral), true, agent);
    assert.equal(acceptsConsultationChildCwd(agent, session, session, neutral), true, agent);
    // A session with no neutral directory accepts none, and the session's own value still passes.
    assert.equal(acceptsConsultationChildCwd(agent, neutral, session, undefined), false, agent);
  }
  for (const agent of [ADVISOR_AGENT_NAME, ANTHROPIC_ADVISOR_AGENT, "", "writer"]) {
    assert.equal(acceptsConsultationChildCwd(agent, neutral, session, neutral), false, agent);
  }
  // Nothing else is a directory this policy knows: a foreign path, a missing value or another type.
  for (const stated of ["/elsewhere", undefined, null, 7, {}])
    assert.equal(
      acceptsConsultationChildCwd(PROVIDER_EXTENSION_ADVISOR_AGENT, stated, session, neutral),
      false,
      JSON.stringify(stated),
    );
});

test("the workspace creates one private directory and reuses it", () => {
  const workspace = createAdvisorWorkspace();
  const created: string[] = [];
  try {
    // Nothing exists until the session asks for it, so a launch that only reads the value gets none.
    assert.equal(workspace.directory(), undefined);
    const first = workspace.ensure();
    assert.ok(first, "the session creates its directory");
    created.push(first);
    assert.ok(first.startsWith(join(tmpdir(), ADVISOR_WORKSPACE_PREFIX)), first);
    assert.equal(dirname(first), realpathSync.native(tmpdir()), "outside any project");
    assert.equal(workspace.directory(), first, "the canonical path is what every reader sees");
    assert.equal(workspace.ensure(), first, "a session reuses the directory it has");
    if (process.platform !== "win32")
      assert.equal(statSync(first).mode & 0o777, 0o700, "only this user may enter it");
    // A directory the system cleaned up between sessions is created again, never reused as absent.
    rmSync(first, { recursive: true, force: true });
    const second = workspace.ensure();
    assert.ok(second, "a missing directory is created again");
    created.push(second);
    assert.equal(workspace.directory(), second);
  } finally {
    for (const path of created) rmSync(path, { recursive: true, force: true });
  }
});

test("a pinned workspace directory is used as stated and never created", () => {
  const pinned = createAdvisorWorkspace({ directory: "/synthetic-neutral" });
  assert.equal(pinned.directory(), "/synthetic-neutral");
  assert.equal(pinned.ensure(), "/synthetic-neutral");
  // `null` is the session that could not create one: every reader sees no directory at all.
  const missing = createAdvisorWorkspace({ directory: null });
  assert.equal(missing.directory(), undefined);
  assert.equal(missing.ensure(), undefined);
});
