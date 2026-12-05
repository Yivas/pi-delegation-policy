/**
 * The neutral working directory the Advisors of an admitted provider run in.
 *
 * A provider extension may open its own session with the working directory of the child, and the
 * runtime behind it reads the workspace rules of that directory. Launched in the project, such an
 * Advisor would carry the project's own instruction files on top of the brief this extension writes,
 * and nothing in that brief could remove them. The two profiles that load the reviewed package
 * therefore run in a directory of their own, created once per session outside every hook, and the
 * launch hands its canonical path to the child.
 *
 * What it buys is exactly that: the project's rules are not read. The runtime keeps its own global
 * rules and skills, its native tools still run there, and nothing confines its own file reads to this
 * directory, so a task for such an Advisor has to name absolute paths.
 *
 * `antigravity-acp` is the provider that needs it. The Anthropic opt-in and the ordinary Advisor
 * profiles keep the session's directory: their runtimes are not known to read workspace rules.
 */
import { mkdtempSync, realpathSync, statSync } from "node:fs";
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

/** What the launch needs from the directory: the path in use, and the one moment it is created. */
export type AdvisorWorkspace = Readonly<{
  /** The canonical path in use, or undefined when this session has none. */
  directory(): string | undefined;
  /**
   * Create the directory when this session has none, and report the path in use. A directory the
   * system cleaned up between sessions is created again here; nothing is created anywhere else, so a
   * hook that only checks a launch never touches the filesystem.
   */
  ensure(): string | undefined;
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
 * One neutral directory per extension instance, which is one per session in practice. It is created
 * by `ensure` and never removed here: a running Advisor may still be inside it, and a temporary
 * directory is the system's to clean.
 */
export function createAdvisorWorkspace(options: AdvisorWorkspaceOptions = {}): AdvisorWorkspace {
  const fixed = options.directory;
  let current = fixed === undefined || fixed === null ? undefined : canonical(fixed);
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
    if (fixed !== undefined) return current;
    if (current !== undefined && isDirectory(current)) return current;
    current = create();
    return current;
  };
  return { directory: () => current, ensure };
}
