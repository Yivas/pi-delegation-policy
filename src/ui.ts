import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  appendGuardedSessionState,
  defaultsFromEffectiveState,
  getGlobalConfigPath,
  readConfig,
  resolveDelegateState,
  writeConfig,
} from "./config.ts";
import { ANTHROPIC_PROVIDER_PACKAGE } from "./advisor-provider-extension.ts";
import { CURRENT_SCHEMA_VERSION } from "./types.ts";
import { DelegatePanel, type BranchWrite, type DelegatePanelResult } from "./delegate-panel.ts";
import { getProviderAdmissionsPath, writeProviderAdmissions } from "./provider-admissions.ts";
import { getLaunchCorrectionPath, writeLaunchCorrectionMode } from "./launch-correction-mode.ts";
import { getImageReadRoutingPath, writeImageReadRoutingMode } from "./image-read-routing-mode.ts";
import {
  ADVISOR_LEVEL_ENTRY_TYPE,
  advisorLevelEntry,
  readAdvisorLevelFile,
  writeAdvisorLevelFile,
} from "./advisor-level.ts";
import { readGuardMode, writeGuardMode } from "./guard-mode.ts";
import { readRoleEntries, writeRoleEntries } from "./role-entries.ts";
import { readAdvisorRead, trimAdvisorRead, writeAdvisorRead } from "./advisor-read-mode.ts";
import {
  readAdvisorFilters,
  trimAdvisorFilter,
  writeAdvisorFilters,
} from "./advisor-filter-mode.ts";
import {
  emptySessionOverrides,
  emptySessionVideoRole,
  emptySessionVisualSpecialists,
  isEmptySessionVideoRole,
  isEmptySessionVisualSpecialists,
  mergeVideoRole,
  mergeVisualSpecialists,
  VIDEO_SESSION_ENTRY_TYPE,
  VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
  sessionVideoRoleEntry,
  sessionVisualSpecialistsEntry,
  mergeGuardMode,
  mergeRoleEntries,
  SESSION_OVERRIDES_ENTRY_TYPE,
  sessionOverridesEntry,
} from "./session-overrides.ts";
import { readVisualSpecialists, writeVisualSpecialists } from "./visual-specialists.ts";
import { readVideoRole, writeVideoRole } from "./video-role.ts";
import { listProviderExtensionCandidates } from "./provider-package.ts";
import {
  hasRuntimeError,
  hasAdvisorError,
  isAdvisorEnabled,
  loadRuntime,
  modelCandidates,
  type RuntimeState,
  validateModelReference,
} from "./runtime.ts";

/**
 * Advisor continuity as the panel sees it: a status line and two explicit actions. The journal
 * itself stays private, so an operator never edits it by hand.
 */
export type ContinuityActions = {
  status: () => Promise<string>;
  recover: () => Promise<{ message: string; type: "info" | "error" }>;
  reset: () => Promise<{ message: string; type: "info" | "error" }>;
};

/**
 * Why the reviewer's configured model cannot run here, for a row that has to name the reason. The
 * picker offers only the models this host can already use, so this speaks about a model the
 * companion holds and the picker does not offer.
 */
function reviewerModelIssue(
  ctx: ExtensionContext,
  model: string,
): "no-credential" | "unavailable" | undefined {
  const separator = model.indexOf("/");
  if (separator <= 0) return "unavailable";
  const status = validateModelReference(ctx, {
    provider: model.slice(0, separator),
    model: model.slice(separator + 1),
  });
  if (status.kind === "available") return undefined;
  return status.kind === "no-credentials" ? "no-credential" : "unavailable";
}

export async function openDelegateEditor(
  ctx: ExtensionContext,
  pi: ExtensionAPI,
  continuity?: ContinuityActions,
): Promise<void> {
  if (!ctx.hasUI) return;
  if (ctx.mode !== "tui") {
    ctx.ui.notify(
      "The delegation editor requires TUI mode. Use /delegate off, normal, aggressive, orchestrator, status, reset, advisor off|on|with-delegation, or context off|observe|enforce|status here.",
      "warning",
    );
    return;
  }

  const state = await loadRuntime(ctx);
  const candidates = modelCandidates(ctx);
  // Never offered: this package, Anthropic's (it keeps its own opt-in) and the permission
  // runtime, which the host already adds to every child.
  const extensionCandidates = listProviderExtensionCandidates(ctx.cwd, [
    "pi-delegation-policy",
    ANTHROPIC_PROVIDER_PACKAGE,
    "@gotgenes/pi-permission-system",
  ]);
  const extensionProviders = ctx.modelRegistry?.getRegisteredProviderIds?.() ?? [];
  // A diagnostic that no error list reports yet stays informative in the panel instead of being
  // dropped, and it never becomes an Advisor error: an Advisor-scope diagnostic is already an error
  // while Advisor is on, and an ordinary one is already an error while delegation is active.
  const reportedErrors = new Set([...state.runtimeErrors, ...(state.advisorErrors ?? [])]);
  const advisorNotices = state.diagnostics
    .filter(({ message }) => !reportedErrors.has(message))
    .map(({ message }) => message);

  const result = await ctx.ui.custom<DelegatePanelResult>(
    (tui, theme, _keybindings, done) =>
      new DelegatePanel({
        tui,
        theme,
        global: state.global,
        session: state.session,
        candidates,
        diagnostics:
          state.effective.intensity === "off" && !isAdvisorEnabled(state.effective)
            ? state.diagnostics
                .filter(({ reportWhenOff }) => reportWhenOff)
                .map(({ message }) => message)
            : [
                ...state.runtimeErrors,
                ...(state.advisorErrors ?? []),
                ...(state.advisorWarnings ?? []),
                ...(state.roleWarnings ?? []),
                ...advisorNotices,
              ],
        hasRuntimeError: hasRuntimeError(state),
        hasAdvisorError: hasAdvisorError(state),
        admissions: state.admissions ?? {},
        // Every field is the file's own value: the branch snapshot is passed apart, so a row can show
        // what this conversation runs and still state what it inherits.
        roleEntries: state.sidecarFiles?.roleEntries,
        specialists: state.sidecarFiles?.visualSpecialists,
        specialistOverrides: state.visualSpecialistsOverrides,
        onSaveSpecialists: async (patch) => {
          const fresh = await readVisualSpecialists();
          if (fresh.invalid) return "unknown-state";
          const next = mergeVisualSpecialists(fresh.specialists, patch);
          const result = await writeVisualSpecialists(next);
          if (result === "saved" || result === "unchanged") {
            if (state.sidecarFiles) state.sidecarFiles.visualSpecialists = next;
            state.visualSpecialists = mergeVisualSpecialists(
              next,
              state.visualSpecialistsOverrides,
            );
          }
          return result;
        },
        videoRole: state.sidecarFiles?.videoRole,
        videoOverrides: state.videoRoleOverrides,
        onSaveVideo: async (patch) => {
          const fresh = await readVideoRole();
          if (fresh.invalid) return "unknown-state";
          const next = mergeVideoRole(fresh.setting, patch);
          const result = await writeVideoRole(next);
          if (result === "saved" || result === "unchanged") {
            if (state.sidecarFiles) state.sidecarFiles.videoRole = next;
            state.videoRole = mergeVideoRole(next, state.videoRoleOverrides);
          }
          return result;
        },
        advisorRead: state.sidecarFiles?.advisorRead,
        advisorFilter: state.sidecarFiles?.advisorFilters,
        launchCorrection: state.sidecarFiles?.launchCorrection,
        imageReadRouting: state.sidecarFiles?.imageReadRouting,
        advisorLevel: state.advisorLevelInherited,
        advisorLevelEntry: state.advisorLevelEntry,
        advisorLevelInvalid: state.advisorLevelInvalid,
        guardMode: state.sidecarFiles?.guardMode ?? state.guardMode?.mode,
        guardModeInvalid: state.guardMode?.invalid,
        overrides: state.sessionOverrides,
        mainModel: state.mainModel,
        effectiveLevel: state.advisorLevel?.level,
        reviewerModelIssue: (model) => reviewerModelIssue(ctx, model),
        extensionCandidates,
        extensionProviders,
        ...(continuity
          ? {
              continuityStatus: continuity.status,
              onRecoverContinuity: continuity.recover,
              onResetContinuity: continuity.reset,
            }
          : {}),
        onSaveAdmissions: async (admissions) => {
          await writeProviderAdmissions(
            admissions,
            getProviderAdmissionsPath(getGlobalConfigPath()),
          );
          state.admissions = admissions;
          return true;
        },
        onSaveAdvisorRead: async (patch) => {
          // Read the file again and apply only the slots this save answers, so a flag another session
          // set meanwhile survives instead of being overwritten by a snapshot from this editor.
          const fresh = await readAdvisorRead(getGlobalConfigPath());
          const merged = fresh.read.slice();
          for (const [index, flag] of patch.entries()) if (flag !== undefined) merged[index] = flag;
          const result = await writeAdvisorRead(merged, getGlobalConfigPath());
          if (result === "saved" || result === "unchanged")
            state.advisorRead = trimAdvisorRead(merged);
          return result;
        },
        onSaveAdvisorFilter: async (patch) => {
          const fresh = await readAdvisorFilters(getGlobalConfigPath());
          const merged = fresh.filters.slice();
          for (const [index, flag] of patch.entries()) if (flag !== undefined) merged[index] = flag;
          const result = await writeAdvisorFilters(merged, getGlobalConfigPath());
          if (result === "saved" || result === "unchanged")
            state.advisorFilters = trimAdvisorFilter(merged);
          return result;
        },
        onSaveRoleEntries: async (patch) => {
          // The families this save promotes replace the file's lists; the others stay as they are.
          const fresh = await readRoleEntries(getGlobalConfigPath());
          const merged = mergeRoleEntries(fresh.entries, patch);
          const result = await writeRoleEntries(merged, getGlobalConfigPath());
          if (result === "saved" || result === "unchanged") state.roleEntries = merged;
          return result;
        },
        onSaveLaunchCorrection: async (mode) => {
          const result = await writeLaunchCorrectionMode(
            mode,
            getLaunchCorrectionPath(getGlobalConfigPath()),
          );
          if (result === "saved" || result === "unchanged") state.launchCorrection = mode;
          return result;
        },
        onSaveImageReadRouting: async (mode) => {
          const result = await writeImageReadRoutingMode(
            mode,
            getImageReadRoutingPath(getGlobalConfigPath()),
          );
          if (result === "saved" || result === "unchanged") state.imageReadRouting = mode;
          return result;
        },
        onSaveGuardMode: async (patch) => {
          // The writer derives the companion name from this path, as the level and the role entries
          // do, so the caller passes the config path and never the sidecar path.
          const fresh = await readGuardMode(getGlobalConfigPath());
          if (fresh.invalid) return "unknown-state";
          const mode = mergeGuardMode(fresh.mode, patch);
          const result = await writeGuardMode(mode, getGlobalConfigPath());
          if (result === "saved" || result === "unchanged")
            state.guardMode = { mode, invalid: false };
          return result;
        },
        onSaveAdvisorLevel: async (level) => {
          // The file also holds the per-model overrides and the brief mode, so the level is written
          // into a fresh read of it and those keys are never taken from a snapshot.
          const fresh = await readAdvisorLevelFile(getGlobalConfigPath());
          if (fresh.invalid) return "unknown-state";
          const result = await writeAdvisorLevelFile(
            { ...fresh.file, level },
            getGlobalConfigPath(),
          );
          if (result === "saved" || result === "unchanged") {
            // The resolved level also follows the branch entry and the main model, and loadRuntime
            // already owns that rule; re-resolving it here would duplicate it.
            const refreshed = await loadRuntime(ctx);
            state.advisorLevel = refreshed.advisorLevel;
            state.advisorLevelFile = refreshed.advisorLevelFile;
            state.advisorLevelInvalid = refreshed.advisorLevelInvalid;
          }
          return result;
        },
        onApply: async (write) => {
          const committed = appendBranch(pi, write);
          if (write.session && !committed.session) {
            return {
              kind: "failed",
              message: "Could not apply session settings. Try again.",
              committed,
            };
          }
          if (!sameBranchGroups(committed, write)) {
            return {
              kind: "failed",
              message:
                "The session entries were appended; the other branch entries could not be. Apply again.",
              committed,
            };
          }
          try {
            adoptRuntime(state, await loadRuntime(ctx));
            return { kind: "applied" };
          } catch {
            // The appends already committed, so this is not a failed write: the editor simply could
            // not re-read the branch, and saying so keeps the retry from appending a second time.
            return {
              kind: "failed",
              message:
                "The branch was written, but the editor could not re-read it. Reopen /delegate to see it.",
              committed,
            };
          }
        },
        onSaveDefaults: async (draft) => {
          // Merge this conversation's keys over a fresh read of the document, so a value another
          // session wrote while this editor was open is kept instead of reverted.
          const fresh = await readConfig(getGlobalConfigPath());
          const defaults = defaultsFromEffectiveState(resolveDelegateState(fresh.defaults, draft));
          const result = await writeConfig(getGlobalConfigPath(), defaults);
          if (result === "partial") {
            // The pair could not be completed or confirmed: show what the files actually hold.
            const loaded = await readConfig(getGlobalConfigPath());
            state.global = loaded.defaults;
            state.diagnostics = loaded.diagnostics;
            return {
              kind: "partial",
              defaults: loaded.defaults,
              diagnostics: loaded.diagnostics.map(({ message }) => message),
            };
          }
          // `unchanged` means the writer could not read the previous pair and wrote nothing, so the
          // branch keeps its own values.
          if (result !== "saved") return { kind: "unchanged" };
          state.global = defaults;
          state.diagnostics = [];
          // The files hold what this conversation ran, so the branch returns to inheriting them. The
          // values are equal either way, so a failed append cannot change what the next run reads.
          appendInherit(pi);
          if (
            state.visualSpecialistsOverrides &&
            !isEmptySessionVisualSpecialists(state.visualSpecialistsOverrides)
          ) {
            try {
              pi.appendEntry(
                VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
                emptySessionVisualSpecialists(),
              );
            } catch {
              const message =
                "Defaults saved. Could not clear the visual specialist overrides for this branch.";
              return {
                kind: "partial",
                defaults,
                diagnostics: [message],
                message,
              };
            }
            state.visualSpecialistsOverrides = emptySessionVisualSpecialists();
          }
          if (state.videoRoleOverrides && !isEmptySessionVideoRole(state.videoRoleOverrides)) {
            try {
              pi.appendEntry(VIDEO_SESSION_ENTRY_TYPE, emptySessionVideoRole());
            } catch {
              const message =
                "Defaults saved. Could not clear the Video overrides for this branch.";
              return {
                kind: "partial",
                defaults,
                diagnostics: [message],
                message,
              };
            }
            state.videoRoleOverrides = emptySessionVideoRole();
          }
          return { kind: "saved", defaults };
        },
        onDone: done,
      }),
  );

  if (result === "applied") {
    try {
      ctx.ui.notify("Applied delegation settings to this session branch.", "info");
    } catch {
      // The session entry is authoritative; notification failure must not invite a retry.
    }
  }
}

/** The groups an Apply asked for, so the caller can state which of them reached the branch. */
function sameBranchGroups(committed: BranchWrite, write: BranchWrite): boolean {
  return (
    (write.session === undefined || committed.session !== undefined) &&
    (write.advisorLevel === undefined || committed.advisorLevel !== undefined) &&
    (write.overrides === undefined || committed.overrides !== undefined) &&
    (write.specialists === undefined || committed.specialists !== undefined) &&
    (write.video === undefined || committed.video !== undefined)
  );
}

/**
 * Append the branch groups one Apply staged, stopping at the first failure. The returned write names
 * what the branch holds now, so the panel keeps exactly those groups instead of retrying them.
 */
function appendBranch(pi: ExtensionAPI, write: BranchWrite): BranchWrite {
  const committed: BranchWrite = {};
  if (write.session) {
    if (appendGuardedSessionState(pi, structuredClone(write.session)) !== "success")
      return committed;
    committed.session = write.session;
  }
  if (write.advisorLevel !== undefined) {
    try {
      pi.appendEntry(ADVISOR_LEVEL_ENTRY_TYPE, advisorLevelEntry(write.advisorLevel));
      committed.advisorLevel = write.advisorLevel;
    } catch {
      return committed;
    }
  }
  if (write.overrides) {
    try {
      pi.appendEntry(SESSION_OVERRIDES_ENTRY_TYPE, sessionOverridesEntry(write.overrides));
      committed.overrides = write.overrides;
    } catch {
      return committed;
    }
  }
  if (write.specialists) {
    try {
      pi.appendEntry(
        VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE,
        sessionVisualSpecialistsEntry(write.specialists),
      );
      committed.specialists = write.specialists;
    } catch {
      return committed;
    }
  }
  if (write.video) {
    try {
      pi.appendEntry(VIDEO_SESSION_ENTRY_TYPE, sessionVideoRoleEntry(write.video));
      committed.video = write.video;
    } catch {
      return committed;
    }
  }
  return committed;
}

/**
 * The branch entries that say "inherit the shared files again". A Save promotes this conversation's
 * values, so these two entries keep the newest state the same values under the new defaults.
 */
function appendInherit(pi: ExtensionAPI): void {
  try {
    appendGuardedSessionState(pi, { schemaVersion: CURRENT_SCHEMA_VERSION });
    pi.appendEntry(ADVISOR_LEVEL_ENTRY_TYPE, advisorLevelEntry(null));
    pi.appendEntry(SESSION_OVERRIDES_ENTRY_TYPE, sessionOverridesEntry(emptySessionOverrides()));
  } catch {
    // The promoted values equal what the branch already ran, so nothing reads differently here.
  }
}

/** Copy a fresh load over the state the editor holds, after a write this session made. */
function adoptRuntime(state: RuntimeState, refreshed: RuntimeState): void {
  state.global = refreshed.global;
  state.session = refreshed.session;
  state.diagnostics = refreshed.diagnostics;
  state.effective = refreshed.effective;
  state.modelStatuses = refreshed.modelStatuses;
  state.runtimeErrors = refreshed.runtimeErrors;
  state.advisorErrors = refreshed.advisorErrors;
  state.advisorWarnings = refreshed.advisorWarnings;
  state.roleEntries = refreshed.roleEntries;
  state.visualSpecialists = refreshed.visualSpecialists;
  state.visualSpecialistsOverrides = refreshed.visualSpecialistsOverrides;
  state.visualSpecialistsInvalid = refreshed.visualSpecialistsInvalid;
  state.visualSpecialistsPresent = refreshed.visualSpecialistsPresent;
  state.videoRole = refreshed.videoRole;
  state.videoRoleOverrides = refreshed.videoRoleOverrides;
  state.videoRoleInvalid = refreshed.videoRoleInvalid;
  state.videoRolePresent = refreshed.videoRolePresent;
  state.roleWarnings = refreshed.roleWarnings;
  state.sessionOverrides = refreshed.sessionOverrides;
  state.sidecarFiles = refreshed.sidecarFiles;
  state.advisorRead = refreshed.advisorRead;
  state.advisorFilters = refreshed.advisorFilters;
  state.advisorEntries = refreshed.advisorEntries;
  state.admissions = refreshed.admissions;
  state.launchCorrection = refreshed.launchCorrection;
  state.imageReadRouting = refreshed.imageReadRouting;
  state.advisorReminder = refreshed.advisorReminder;
  state.advisorReminderInvalid = refreshed.advisorReminderInvalid;
  state.advisorLevel = refreshed.advisorLevel;
  state.advisorLevelEntry = refreshed.advisorLevelEntry;
  state.advisorLevelInherited = refreshed.advisorLevelInherited;
  state.advisorLevelFile = refreshed.advisorLevelFile;
  state.advisorLevelInvalid = refreshed.advisorLevelInvalid;
  state.guardMode = refreshed.guardMode;
  state.advisorContextMode = refreshed.advisorContextMode;
  state.mainModel = refreshed.mainModel;
}
