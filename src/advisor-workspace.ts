/**
 * The neutral working directory the Advisors of an admitted provider run in.
 *
 * A provider extension may open its own session with the working directory of the child, and the
 * runtime behind it reads the workspace rules of that directory. Launched in the project, such an
 * Advisor would carry the project's own instruction files on top of the brief this extension writes,
 * and nothing in that brief could remove them. The two profiles that load the reviewed package
 * therefore run in a directory of their own, created when the session starts and outside the launch
 * path, and the launch hands its canonical path to the child.
 *
 * What it buys is exactly that: the project's rules are not read. The runtime keeps its own global
 * rules and skills, its native tools still run there, and nothing confines its own file reads to this
 * directory, so a task for such an Advisor has to name absolute paths.
 *
 * `antigravity-acp` is the provider that needs it. The Anthropic opt-in and the ordinary Advisor
 * profiles keep the session's directory: their runtimes are not known to read workspace rules.
 */
import { mkdtempSync, realpathSync, rmdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
} from "./advisor-provider-extension.ts";

/** The prefix of a directory this module creates, so it is recognizable in a temporary tree. */
export const ADVISOR_WORKSPACE_PREFIX = "pi-delegation-policy-advisor-";

/** Whether this profile runs a runtime that reads the workspace rules of the directory it runs in. */
export function usesNeutralAdvisorWorkspace(agent: string): boolean {
  return (
    agent === PROVIDER_EXTENSION_ADVISOR_AGENT || agent === PROVIDER_EXTENSION_ADVISOR_READ_AGENT
  );
}

/**
 * Whether a `cwd` a nested call states is one a consultation child of this profile may carry. The
 * session's own directory always is; the neutral one only for the profiles that run there, so a
 * foreign directory is never accepted as the child of a verified consultation.
 */
export function acceptsConsultationChildCwd(
  agent: string,
  stated: unknown,
  sessionCwd: string,
  advisorCwd: string | undefined,
): boolean {
  if (stated === sessionCwd) return true;
  return advisorCwd !== undefined && stated === advisorCwd && usesNeutralAdvisorWorkspace(agent);
}

/**
 * What the launch needs from the directory: the path in use, the moment it is created and the moment
 * the session that created it ends.
 */
export type AdvisorWorkspace = Readonly<{
  /** The canonical path in use, or undefined when this session has none. */
  directory(): string | undefined;
  /**
   * Report the directory this process uses, creating it when there is none. At most one exists per
   * process, so a later session reuses the one still on disk and a directory the system cleaned up
   * between sessions is created again here; nothing is created anywhere else, so a hook that only
   * checks a launch never touches the filesystem.
   */
  ensure(): string | undefined;
  /**
   * Remove the directory this session created, when it is still the one in use and it is empty. The
   * removal is never recursive: a directory with anything inside stays, and a failure is ignored, so
   * a shutdown never throws into the host and never discards what it did not create.
   */
  release(): void;
}>;

export type AdvisorWorkspaceOptions = {
  /**
   * A directory to use instead of creating one: a test pins the value it asserts and a fixed path is
   * never created here. `null` stands for a session that could not create one.
   */
  directory?: string | null;
};

/** The real path of a directory, or the path itself when it cannot be resolved. */
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The one directory this process created, shared by every session it runs: a session reuses it while
 * it is still on disk, and nothing else in the process creates a second one. It stays empty, so the
 * session that created it can take it back at shutdown without ever removing content.
 */
let live: string | undefined;

/**
 * The neutral directory of the process, owned by the session that created it. `ensure` creates it at
 * session start and `release` removes it at shutdown; a directory the session found already there is
 * left to whichever session created it.
 */
export function createAdvisorWorkspace(options: AdvisorWorkspaceOptions = {}): AdvisorWorkspace {
  const fixed = options.directory;
  if (fixed !== undefined) {
    // A directory the caller states is neither created nor removed here: `null` is the session that
    // could not create one, and any path is a value this module only reports.
    const stated = fixed === null ? undefined : canonical(fixed);
    return { directory: () => stated, ensure: () => stated, release: () => undefined };
  }
  // True while this session is the one that created the directory in use.
  let created = false;
  // The path this session reads: what it created or what it found, and nothing after it ends.
  let current: string | undefined;
  const create = (): string | undefined => {
    try {
      // `mkdtemp` creates the directory with mode 0700, so only this user can enter it. Nothing is
      // written inside, so a filesystem that ignores the mode exposes no content either way.
      return canonical(mkdtempSync(join(tmpdir(), ADVISOR_WORKSPACE_PREFIX)));
    } catch {
      return undefined;
    }
  };
  const ensure = (): string | undefined => {
    if (live === undefined || !isDirectory(live)) {
      live = create();
      created = live !== undefined;
    }
    current = live;
    return current;
  };
  const release = (): void => {
    const owned = created;
    created = false;
    current = undefined;
    if (!owned || live === undefined) return;
    const path = live;
    live = undefined;
    try {
      // Non-recursive on purpose: only a directory this session left empty goes away, and anything
      // a provider runtime put inside keeps the directory and its content in place.
      rmdirSync(path);
    } catch {
      // Another session took it, or it is not empty: a shutdown reports nothing and changes nothing.
    }
  };
  return { directory: () => current, ensure, release };
}
