import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  ANTHROPIC_PROVIDER_PACKAGE,
  isPackagedAdmission,
  KNOWN_TOOL_SURFACE,
} from "./advisor-provider-extension.ts";
import { ADVISOR_TOOL_AGENT_NAME, advisorAgentName, advisorProfile } from "./advisor-executor.ts";
import {
  admissionFor,
  getProviderAdmissionsPath,
  type ProviderAdmissions,
  readProviderAdmissions,
  RESERVED_PROVIDER,
} from "./provider-admissions.ts";
import { locateSiblingPackage, PACKAGE_ROOT } from "./provider-package.ts";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import {
  getGlobalConfigPath,
  readConfig,
  resolveDelegateState,
  restoreSessionStateWithDiagnostics,
  type ConfigDiagnostic,
} from "./config.ts";
import {
  getLaunchCorrectionPath,
  readLaunchCorrectionMode,
  type LaunchCorrectionMode,
} from "./launch-correction-mode.ts";
import {
  getImageReadRoutingPath,
  readImageReadRoutingMode,
  type ImageReadRoutingMode,
} from "./image-read-routing-mode.ts";
import {
  getAdvisorRemindersPath,
  readAdvisorReminderMode,
  type AdvisorReminderMode,
} from "./advisor-reminders.ts";
import { adoptLegacyRoleEntries, readRoleEntries } from "./role-entries.ts";
import {
  advisorLevelDiagnostic,
  DEFAULT_ADVISOR_CONTEXT_MODE,
  mainModelKey,
  readAdvisorLevelFile,
  resolveAdvisorLevel,
  sessionAdvisorContext,
  sessionAdvisorLevel,
  type AdvisorContextMode,
  type AdvisorLevel,
  type AdvisorLevelFile,
  type ResolvedAdvisorLevel,
} from "./advisor-level.ts";
import {
  advisorCanRead,
  advisorReadDiagnostic,
  readAdvisorRead,
  type AdvisorRead,
} from "./advisor-read-mode.ts";
import {
  advisorFilterDiagnostic,
  readAdvisorFilters,
  type AdvisorFilters,
} from "./advisor-filter-mode.ts";
import {
  advisorSpecialtiesAt,
  advisorSpecialtiesDiagnostic,
  readAdvisorSpecialties,
  type AdvisorSpecialties,
} from "./advisor-specialties.ts";
import {
  guardModeDiagnostic,
  readGuardMode,
  type GuardMode,
  type LoadedGuardMode,
} from "./guard-mode.ts";
import {
  mergeAdvisorFlags,
  mergeGuardMode,
  mergeLaunchCorrection,
  mergeRoleEntries,
  mergeVideoRole,
  mergeVisualSpecialists,
  type SessionOverrides,
  type SessionVideoRole,
  type SessionVisualSpecialists,
  sessionOverrides,
  sessionVideoRole,
  sessionVisualSpecialists,
} from "./session-overrides.ts";
import {
  readVisualSpecialists,
  VISUAL_SPECIALISTS_SCOPE,
  type VisualSpecialists,
} from "./visual-specialists.ts";
import { readVideoRole, VIDEO_ROLE_SCOPE, type VideoRoleSetting } from "./video-role.ts";
import {
  type AdvisorSetting,
  MODEL_ROLES,
  LAUNCH_ENTRY_KEYS,
  optionalRoleEntryKeys,
  VISUAL_SPECIALIST_FAMILIES,
  ROLE_LABELS,
  type EffectiveDelegateState,
  type GlobalDefaults,
  type ModelConfigKey,
  type ModelRef,
  type ModelRole,
  type ModelStatus,
  type OrdinaryRoleSetting,
  type RoleEntries,
  type RoleEntry,
  type SessionDelegateState,
  THINKING_LEVEL_NAMES,
  type ThinkingLevelName,
  type ThinkingPolicy,
} from "./types.ts";

/** The user-scope sidecars as they are on disk: what a row inherits when the branch says nothing. */
export type SidecarFiles = {
  /** The merged seed: a retired `vision` list supplies Visual Design while it holds nothing. */
  roleEntries: RoleEntries;
  /** Vision and 3D Design switches and lists as the global sidecar holds them. */
  visualSpecialists: VisualSpecialists;
  /** Video switch and list as the global sidecar holds them. */
  videoRole: VideoRoleSetting;
  advisorRead: boolean[];
  advisorFilters: boolean[];
  advisorSpecialties: AdvisorSpecialties;
  guardMode: GuardMode;
  launchCorrection: LaunchCorrectionMode;
  imageReadRouting: ImageReadRoutingMode;
};

export type RuntimeState = {
  effective: EffectiveDelegateState;
  global: GlobalDefaults;
  session: SessionDelegateState;
  /** Optional-role lists this branch runs: the file's, with the session's families in place. */
  roleEntries?: RoleEntries;
  /** Vision and 3D Design settings this branch runs: file switches and lists with branch fields in place. */
  visualSpecialists?: VisualSpecialists;
  /** The branch snapshot that overrides Vision and 3D Design; absent means none was written. */
  visualSpecialistsOverrides?: SessionVisualSpecialists;
  /** The visual-specialists sidecar was unreadable or invalid and was left in place. */
  visualSpecialistsInvalid?: boolean;
  visualSpecialistsPresent?: boolean;
  /** Video settings this branch runs: file switch and list with branch fields in place. */
  videoRole?: VideoRoleSetting;
  /** The branch snapshot that overrides Video; absent means none was written. */
  videoRoleOverrides?: SessionVideoRole;
  /** The video sidecar was unreadable or invalid and was left in place. */
  videoRoleInvalid?: boolean;
  videoRolePresent?: boolean;
  /** A retired `vision` list the file still holds, kept so the merge survives re-validation. */
  legacyVision?: RoleEntry[];
  /** The branch snapshot that decides every session-scoped value; absent means none was written. */
  sessionOverrides?: SessionOverrides;
  /** The files those values inherit from, so the panel can show and re-state the global answer. */
  sidecarFiles?: SidecarFiles;
  /** One flag per Advisor slot: whether that Advisor may open the files its brief names. */
  advisorRead?: AdvisorRead;
  /** One flag per Advisor slot: whether the user flagged that Advisor's model with a content filter. */
  advisorFilters?: AdvisorFilters;
  /** One tag list per Advisor slot: which specialties each Advisor covers. */
  advisorSpecialties?: AdvisorSpecialties;
  /** The specialties sidecar was unreadable or invalid and was left in place. */
  advisorSpecialtiesInvalid?: boolean;
  diagnostics: ConfigDiagnostic[];
  modelStatuses: Map<ModelConfigKey, ModelStatus>;
  runtimeErrors: string[];
  /** Non-blocking notes about optional entries; an entry never invalidates the delegation axis. */
  roleWarnings?: string[];
  advisorErrors?: string[];
  /** Global provider-extension admissions; absent means none. */
  admissions?: ProviderAdmissions;
  /** How the launch check treats a call it can correct; absent means `correct`. */
  launchCorrection?: LaunchCorrectionMode;
  /** Whether image analysis is routed to Visual Design; absent means `off`. */
  imageReadRouting?: ImageReadRoutingMode;
  /** Whether the extension may add its short Advisor reminder; absent means `remind`. */
  advisorReminder?: AdvisorReminderMode;
  /** How hard this session nudges towards a consultation, and which setting decided it. */
  advisorLevel?: ResolvedAdvisorLevel;
  /** The level entry this branch holds; absent means it inherits the file's level. */
  advisorLevelEntry?: AdvisorLevel;
  /** The level this branch inherits: the file, the per-model override, or the default. */
  advisorLevelInherited?: AdvisorLevel;
  /** The level companion as read, so a write preserves the level, models and context it holds. */
  advisorLevelFile?: AdvisorLevelFile;
  /** The level companion was unreadable or invalid, so the level above is suspended. */
  advisorLevelInvalid?: boolean;
  /** Who writes a consultation brief: the extension from what it observed, or the agent. */
  advisorContextMode?: AdvisorContextMode;
  /** The user's own `guard` settings, in user scope only, as the companion holds them. */
  guardMode?: LoadedGuardMode;
  /** "provider/id" of the host's current main model; absent when it cannot be named. */
  mainModel?: string;
  /** The reminder companion was unreadable or invalid, so the mode above is suspended. */
  advisorReminderInvalid?: boolean;
  /** Advisor notes that never remove an Advisor or change the footer. */
  advisorWarnings?: string[];
  advisorEntries?: Array<{
    index: number;
    setting: AdvisorSetting;
    status: ModelStatus;
    errors: string[];
  }>;
  /** Provider ids an extension registered in this session. The registry names no package. */
  extensionProviders?: readonly string[];
  /**
   * Installed version of each package a packaged profile loads, by package name, for the status line
   * only. It is reported as information: nothing compares it and nothing is refused because of it.
   */
  providerPackageVersions?: Record<string, string>;
  /**
   * The working directory and the running package root the launch check repeats the sibling check
   * with, at launch time, so a package removed or replaced after validation is refused instead of
   * loaded.
   */
  cwd?: string;
  packageRoot?: string;
  /**
   * The neutral directory the Advisors of an admitted provider run in this session, or undefined
   * when this session has none. The launch check reads it here so it never does filesystem work of
   * its own, and a missing value is a refusal instead of a launch in the project.
   */
  advisorCwd?: string;
};

/**
 * The profile a launch must name for this Advisor: the packaged one, or its reading variant when the user
 * turned reading on for that slot. A caller that reports the profile a slot actually launches uses
 * `launchedAdvisorProfile`, which adds the tool-launch profile this one does not know about.
 * Reading belongs to a role launch; a tool launch always runs a tool-free profile, so a flag set
 * there is never reported as a capability the launch has.
 */
export function advisorAgentNameFor(
  state: RuntimeState,
  setting: AdvisorSetting,
  slot?: number,
): string {
  // The slot wins when the caller knows it: two Advisors may share one model, and a lookup by
  // reference would then give the second slot the first slot's flag.
  const index =
    slot ??
    state.effective.advisors.findIndex(
      (candidate) => candidate.provider === setting.provider && candidate.model === setting.model,
    );
  const reads =
    state.effective.advisorLaunch === "role" && advisorCanRead(state.advisorRead, index);
  return advisorAgentName(setting, state.admissions, reads);
}

/**
 * The profile a configured slot actually launches. Tool launch has one profile of its own: the one
 * with an empty `extensions:` list, which is the standard profile unless a packaged package serves
 * the model. Role launch inherits the operator's extensions, so it keeps the pair by capability.
 */
export function launchedAdvisorProfile(
  state: RuntimeState,
  setting: AdvisorSetting,
  slot?: number,
): string {
  return state.effective.advisorLaunch === "tool" &&
    advisorProfile(setting, state.admissions) === undefined
    ? ADVISOR_TOOL_AGENT_NAME
    : advisorAgentName(
        setting,
        state.admissions,
        slot === undefined
          ? undefined
          : state.effective.advisorLaunch === "role" && advisorCanRead(state.advisorRead, slot),
      );
}

export function isAdvisorEnabled(effective: EffectiveDelegateState): boolean {
  return (
    effective.advisorMode === "on" ||
    (effective.advisorMode === "with-delegation" &&
      effective.intensity !== "off" &&
      effective.advisors.length > 0)
  );
}

export function advisorStatusLabel(state: RuntimeState): string {
  if (hasAdvisorError(state)) return "A:ERR";
  if (!isAdvisorEnabled(state.effective)) return "A:OFF";
  return (state.advisorErrors?.length ?? 0) > 0 ? "A:PART" : "A:ON";
}

export function isRoleEnabled(setting: OrdinaryRoleSetting | undefined): setting is ModelRef {
  return setting !== undefined && setting !== null;
}

export function isRoleDisabled(setting: OrdinaryRoleSetting | undefined): setting is null {
  return setting === null;
}

export function enabledOrdinaryRoles(effective: EffectiveDelegateState): ModelRole[] {
  return MODEL_ROLES.filter((role) => isRoleEnabled(effective[role]));
}

/**
 * Whether a model can honour a thinking policy: a fixed level must be one the model supports, and a
 * range needs at least one supported level inside it, which is exactly what the launch check accepts.
 * Exported because the launch check reads the same rule twice: for an optional entry before it is
 * advertised, and for a role before a refusal lists it as an allowed launch.
 */
export function thinkingSatisfiable(
  model: Model<Api>,
  policy: ThinkingPolicy | undefined,
): boolean {
  if (!policy) return true;
  const supported = getSupportedThinkingLevels(model);
  if ("level" in policy) return supported.includes(policy.level);
  const order = THINKING_LEVEL_NAMES as readonly string[];
  return supported.some(
    (level) =>
      order.indexOf(level) >= order.indexOf(policy.min) &&
      order.indexOf(level) <= order.indexOf(policy.max),
  );
}

/**
 * Whether an optional entry's model resolved to a usable status. Vision, 3D Design and Video require
 * an available status; Vision also requires image input. Visual Design and Writing tolerate an absent
 * status because no validation has run, though a known non-available status cannot launch.
 */
export function isOptionalEntryModelUsable(state: RuntimeState, key: ModelConfigKey): boolean {
  const status = state.modelStatuses.get(key);
  if (key.startsWith("imageAnalysis"))
    return status?.kind === "available" && status.model.input?.includes("image") === true;
  if (key.startsWith("design3d")) return status?.kind === "available";
  if (key.startsWith("video")) return status?.kind === "available";
  return status === undefined || status.kind === "available";
}

/**
 * An optional entry is offered only while it could launch: a model that resolved to a non-available
 * status is refused by the launch check, and so is an entry whose own thinking policy its model cannot
 * honour, so the policy block and the allowed list must not name either as an exact launch. Vision,
 * 3D Design and Video require an available model. Vision also requires image input. Visual Design
 * and Writing stay listed as unverified until validation runs.
 */
export function isAdvertisedOptionalEntry(state: RuntimeState, key: ModelConfigKey): boolean {
  const status = state.modelStatuses.get(key);
  if (!isOptionalEntryModelUsable(state, key)) return false;
  return (
    status === undefined ||
    (status.kind === "available" &&
      thinkingSatisfiable(status.model, state.effective.thinking[key]))
  );
}

function matchesReference(model: Model<Api>, reference: ModelRef): boolean {
  return model.provider === reference.provider && model.id === reference.model;
}

function uniqueModels(models: readonly Model<Api>[]): Model<Api>[] {
  const seen = new Set<string>();
  return models.filter((model) => {
    const key = `${model.provider}\u0000${model.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function modelCandidates(ctx: ExtensionContext): Model<Api>[] {
  const scopedModels = ctx.scopedModels ?? [];
  const models = scopedModels.length
    ? scopedModels.map(({ model }) => model)
    : ctx.modelRegistry.getAvailable();
  return uniqueModels(models).filter((model) => ctx.modelRegistry.hasConfiguredAuth(model));
}

export function validateModelReference(ctx: ExtensionContext, reference: ModelRef): ModelStatus {
  const registered = ctx.modelRegistry.find(reference.provider, reference.model);
  if (!registered) return { kind: "missing-model" };

  const scopedModels = ctx.scopedModels ?? [];
  if (scopedModels.length > 0) {
    const scoped = scopedModels
      .map(({ model }) => model)
      .find((model) => matchesReference(model, reference));
    if (!scoped) return { kind: "outside-scope" };
    if (!ctx.modelRegistry.hasConfiguredAuth(scoped)) return { kind: "no-credentials" };
    return { kind: "available", model: scoped };
  }

  const available = ctx.modelRegistry
    .getAvailable()
    .find((model) => matchesReference(model, reference));
  if (!available) return { kind: "unavailable" };
  if (!ctx.modelRegistry.hasConfiguredAuth(available)) return { kind: "no-credentials" };
  return { kind: "available", model: available };
}

function statusDetail(status: ModelStatus): string {
  switch (status.kind) {
    case "missing-model":
      return "is not registered in Pi";
    case "outside-scope":
      return "is outside the current model scope";
    case "unavailable":
      return "is not available";
    case "no-credentials":
      return "has no configured authentication";
    case "available":
      return "is available";
  }
}

function policyLevels(policy: ThinkingPolicy): ThinkingLevelName[] {
  return "level" in policy ? [policy.level] : [policy.min, policy.max];
}
function roleErrors(state: RuntimeState, role: ModelConfigKey): string[] {
  if (role !== "advisor") return state.runtimeErrors;
  if (!state.advisorErrors) state.advisorErrors = [];
  return state.advisorErrors;
}
/** Unsupported levels disable only the feature that owns the role. */
function validateThinkingPolicy(
  state: RuntimeState,
  role: ModelConfigKey,
  reference: ModelRef,
  status: ModelStatus,
): void {
  const policy = state.effective.thinking[role];
  if (!policy || status.kind !== "available") return;
  const supported = getSupportedThinkingLevels(status.model);
  for (const level of policyLevels(policy)) {
    if (!supported.includes(level)) {
      roleErrors(state, role).push(
        `${ROLE_LABELS[role]} thinking level "${level}" is not supported by ${reference.provider}/${reference.model}.`,
      );
    }
  }
}

function validateEnabledRole(
  ctx: ExtensionContext,
  state: RuntimeState,
  role: ModelConfigKey,
  reference: ModelRef,
): void {
  const status = validateModelReference(ctx, reference);
  state.modelStatuses.set(role, status);
  if (status.kind !== "available") {
    roleErrors(state, role).push(`${ROLE_LABELS[role]} model ${statusDetail(status)}.`);
  }
  validateThinkingPolicy(state, role, reference, status);
}

/**
 * A file that still holds the retired `vision` family beside a different Visual Design list: the
 * current list stands and the operator confirms the merge by saving the entries once.
 */
function roleEntriesMigrationDiagnostic(): ConfigDiagnostic {
  return {
    scope: "role-entries-migration",
    reportWhenOff: true,
    message:
      "delegation-policy.roles.json still holds a Vision list that differs from Visual Design. The current Visual Design list applies. Review the entries in /delegate and save once to confirm the merged list.",
  };
}

function readerRoleDiagnostic(state: RuntimeState): string | undefined {
  const { contextShunt } = state.effective;
  if (!contextShunt.readerEnabled) return undefined;

  const role = contextShunt.readerRole;
  const setting = state.effective[role];
  const label = ROLE_LABELS[role];
  if (setting === null) return `Reader role ${label} is disabled; choose an enabled ordinary role.`;
  if (setting === undefined)
    return `Reader role ${label} is not configured; configure it or choose an enabled ordinary role.`;

  const status = state.modelStatuses.get(role);
  return status?.kind === "available"
    ? undefined
    : `Reader role ${label} model ${statusDetail(status ?? { kind: "unavailable" })}.`;
}

export async function loadRuntime(ctx: ExtensionContext): Promise<RuntimeState> {
  const path = getGlobalConfigPath();
  const loaded = await readConfig(path);
  const admissions = await readProviderAdmissions(getProviderAdmissionsPath(path));
  const correction = await readLaunchCorrectionMode(getLaunchCorrectionPath(path));
  const imageReadRouting = await readImageReadRoutingMode(getImageReadRoutingPath(path));
  const reminder = await readAdvisorReminderMode(getAdvisorRemindersPath(path));
  const level = await readAdvisorLevelFile(path);
  const mainModel = mainModelKey(ctx.model);
  const branch = ctx.sessionManager.getBranch();
  const roleFiles = await readRoleEntries(path);
  const visualSpecialistsFile = await readVisualSpecialists(path);
  const videoRoleFile = await readVideoRole(path);
  const advisorReading = await readAdvisorRead(path);
  const advisorFilterFile = await readAdvisorFilters(path);
  const advisorSpecialtiesFile = await readAdvisorSpecialties(path);
  const guard = await readGuardMode(path);
  const restored = restoreSessionStateWithDiagnostics(branch);
  // A branch value wins over the file it shadows, so every reader below sees the effective answer:
  // the panel, the status line, the policy text and the guard all read these fields.
  const overrides = sessionOverrides(branch);
  const visualSpecialistsOverrides = sessionVisualSpecialists(branch);
  const visualSpecialists = mergeVisualSpecialists(
    visualSpecialistsFile.specialists,
    visualSpecialistsOverrides,
  );
  const videoRoleOverrides = sessionVideoRole(branch);
  const videoRole = mergeVideoRole(videoRoleFile.setting, videoRoleOverrides);
  // A file that still holds only the retired `vision` family supplies Visual Design before any branch
  // override applies, so the branch decides as it always did and the models survive the upgrade.
  const fileEntries = adoptLegacyRoleEntries(roleFiles.entries, roleFiles.legacyVision);
  const roleEntries = mergeRoleEntries(fileEntries, overrides.roleEntries);
  const resolved = resolveDelegateState(
    loaded.defaults,
    restored.session,
    roleEntries,
    roleFiles.legacyVision,
  );
  const advisorRead = mergeAdvisorFlags(
    advisorReading.read,
    overrides.advisorRead,
    resolved.advisors,
  );
  const advisorFilters = mergeAdvisorFlags(
    advisorFilterFile.filters,
    overrides.advisorFilters,
    resolved.advisors,
  );
  const guardMode = mergeGuardMode(guard.mode, overrides.guard);
  const advisorLevelEntry = sessionAdvisorLevel(branch);
  const state: RuntimeState = {
    effective: resolved,
    global: loaded.defaults,
    session: restored.session,
    roleEntries,
    visualSpecialists,
    visualSpecialistsOverrides,
    visualSpecialistsInvalid: visualSpecialistsFile.invalid,
    visualSpecialistsPresent: visualSpecialistsFile.present,
    videoRole,
    videoRoleOverrides,
    videoRoleInvalid: videoRoleFile.invalid,
    videoRolePresent: videoRoleFile.present,
    legacyVision: roleFiles.legacyVision,
    sessionOverrides: overrides,
    sidecarFiles: {
      // The seed the panel and the entry command share: the file's own lists, with a lone retired
      // `vision` list already folded into Visual Design.
      roleEntries: fileEntries,
      visualSpecialists: visualSpecialistsFile.specialists,
      videoRole: videoRoleFile.setting,
      advisorRead: advisorReading.read,
      advisorFilters: advisorFilterFile.filters,
      advisorSpecialties: advisorSpecialtiesFile.specialties,
      guardMode: guard.mode,
      launchCorrection: correction.mode,
      imageReadRouting: imageReadRouting.mode,
    },
    advisorRead,
    advisorFilters,
    advisorSpecialties: advisorSpecialtiesFile.specialties,
    advisorSpecialtiesInvalid: advisorSpecialtiesFile.invalid,
    diagnostics: [
      ...loaded.diagnostics,
      ...roleFiles.diagnostics,
      ...visualSpecialistsFile.diagnostics,
      ...videoRoleFile.diagnostics,
      ...(resolved.roleEntriesMigration ? [roleEntriesMigrationDiagnostic()] : []),
      ...(advisorReadDiagnostic(advisorReading.invalid)
        ? [advisorReadDiagnostic(advisorReading.invalid)!]
        : []),
      ...(advisorFilterDiagnostic(advisorFilterFile.invalid)
        ? [advisorFilterDiagnostic(advisorFilterFile.invalid)!]
        : []),
      ...(advisorSpecialtiesDiagnostic(advisorSpecialtiesFile.invalid)
        ? [advisorSpecialtiesDiagnostic(advisorSpecialtiesFile.invalid)!]
        : []),
      ...(guardModeDiagnostic(guard.invalid) ? [guardModeDiagnostic(guard.invalid)!] : []),
      ...restored.diagnostics,
      ...(admissions.diagnostic ? [admissions.diagnostic] : []),
      ...(correction.diagnostic ? [correction.diagnostic] : []),
      ...(imageReadRouting.diagnostic ? [imageReadRouting.diagnostic] : []),
      ...(reminder.diagnostic ? [reminder.diagnostic] : []),
      ...(advisorLevelDiagnostic(level.invalid) ? [advisorLevelDiagnostic(level.invalid)!] : []),
    ],
    admissions: admissions.admissions,
    launchCorrection: mergeLaunchCorrection(correction.mode, overrides.launchCorrection),
    imageReadRouting: imageReadRouting.mode,
    advisorReminder: reminder.mode,
    advisorReminderInvalid: reminder.invalid === true,
    advisorLevelEntry,
    advisorLevelInherited: resolveAdvisorLevel({
      file: level.file,
      filePresent: level.present,
      reminderMode: reminder.mode,
      model: mainModel,
    }).level,
    advisorLevel: resolveAdvisorLevel({
      session: advisorLevelEntry,
      file: level.file,
      filePresent: level.present,
      // The old on/off reminder only survives here as its own `off`: on its own it never carried
      // a level.
      reminderMode: reminder.mode,
      model: mainModel,
    }),
    advisorLevelFile: level.file,
    advisorLevelInvalid: level.invalid,
    // The mode is a behaviour of one conversation, so its branch entry wins over the shared file.
    advisorContextMode:
      sessionAdvisorContext(branch) ?? level.file.context ?? DEFAULT_ADVISOR_CONTEXT_MODE,
    // An unreadable companion still reports itself invalid, and the branch's own values stand over
    // the defaults it resolves to.
    guardMode: { mode: guardMode, invalid: guard.invalid },
    ...(mainModel === undefined ? {} : { mainModel }),
    modelStatuses: new Map(),
    runtimeErrors: [],
  };
  validateRuntime(ctx, state);
  return state;
}

/** Scopes that report a side setting and never invalidate the delegation axis. */
const SIDE_SETTING_SCOPES: ReadonlySet<string> = new Set([
  "advisor-extension",
  "advisor-read",
  "advisor-filters",
  "advisor-specialties",
  "launch-correction",
  "image-read-routing",
  "advisor-reminder",
  "advisor-level",
  "role-entries",
  "role-entries-migration",
  "guard",
  VISUAL_SPECIALISTS_SCOPE,
  VIDEO_ROLE_SCOPE,
]);

export function validateRuntime(ctx: ExtensionContext, state: RuntimeState): void {
  // Re-resolving must keep the sidecar entries; without them every optional role disappears.
  state.effective = resolveDelegateState(
    state.global,
    state.session,
    state.roleEntries,
    state.legacyVision,
  );
  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    const setting = state.visualSpecialists?.[family];
    if (!setting?.enabled) continue;
    for (const [index, key] of optionalRoleEntryKeys(family).entries()) {
      const entry = setting.entries[index];
      if (!entry) continue;
      state.effective[key] = { provider: entry.provider, model: entry.model };
      if (entry.thinking) state.effective.thinking[key] = entry.thinking;
      state.effective.source.thinking[key] = state.visualSpecialistsOverrides?.[family]?.entries
        ? "session"
        : "global";
    }
  }
  if (state.videoRole?.enabled) {
    for (const [index, key] of optionalRoleEntryKeys("video").entries()) {
      const entry = state.videoRole.entries[index];
      if (!entry) continue;
      state.effective[key] = { provider: entry.provider, model: entry.model };
      if (entry.thinking) state.effective.thinking[key] = entry.thinking;
      state.effective.source.thinking[key] = state.videoRoleOverrides?.video?.entries
        ? "session"
        : "global";
    }
  }
  state.modelStatuses.clear();
  // A version read in an earlier pass describes an install that may be gone: the status line must
  // report this pass or nothing, never a stale number beside a real error.
  state.providerPackageVersions = {};
  state.runtimeErrors = [];
  state.advisorErrors = [];
  state.advisorWarnings = [];
  state.roleWarnings = [];

  const advisorEnabled = isAdvisorEnabled(state.effective);
  for (const diagnostic of state.diagnostics) {
    if (diagnostic.scope === "advisor") {
      // An unusable Advisor state is only an error while Advisor is on; otherwise the diagnostic
      // stays informative in `details=` and the footer keeps reporting A:OFF.
      if (advisorEnabled) state.advisorErrors.push(diagnostic.message);
    } else if (
      !SIDE_SETTING_SCOPES.has(diagnostic.scope ?? "") &&
      state.effective.intensity !== "off"
    ) {
      // Every other diagnostic belongs to the delegation axis, so a valid enabled Advisor keeps
      // working while delegation is reported broken.
      state.runtimeErrors.push(diagnostic.message);
    }
  }
  if (state.effective.intensity === "off" && !advisorEnabled) return;
  state.advisorEntries = [];
  if (advisorEnabled) {
    if (!state.effective.advisors.length)
      state.advisorErrors.push("Advisor model is not configured.");
    for (const [index, setting] of state.effective.advisors.entries()) {
      const status = validateModelReference(ctx, setting);
      const errors: string[] = [];
      const label = index === 0 ? "Advisor" : `Advisor ${index + 1}`;
      if (status.kind !== "available") errors.push(`${label} model ${statusDetail(status)}.`);
      if (setting.providerExtension) {
        if (setting.provider !== "anthropic")
          errors.push(
            `${label} Anthropic provider extension requires provider anthropic; the configured model is unchanged.`,
          );
        else if (status.kind === "available") {
          const located = locateSiblingPackage(ctx.cwd, PACKAGE_ROOT, ANTHROPIC_PROVIDER_PACKAGE, {
            configured: true,
          });
          if (!located.ok)
            errors.push(
              `${label} Anthropic provider extension ${ANTHROPIC_PROVIDER_PACKAGE} cannot be loaded: ${located.message}.`,
            );
          else if (located.version)
            state.providerPackageVersions[ANTHROPIC_PROVIDER_PACKAGE] = located.version;
        }
      } else if (status.kind === "available") {
        const check = providerExtensionCheck(ctx, label, setting, state);
        if (check?.kind === "error") errors.push(check.message);
        else if (check) state.advisorWarnings.push(check.message);
      }
      if (index === 0) state.modelStatuses.set("advisor", status);
      state.advisorEntries.push({ index, setting, status, errors });
      state.advisorErrors.push(...errors);
    }
  }
  // A packaged profile can be launched as soon as either axis is on: an ordinary child needs
  // delegation, and the Advisor profile that serves an admitted provider needs only an enabled
  // Advisor, which survives delegation being off. The directory pair and the registered providers are
  // therefore resolved before either early return, or a healthy consultation would be refused for a
  // check the session never ran.
  resolveProviderProfiles(ctx, state);
  if (state.effective.intensity === "off") return;
  for (const role of MODEL_ROLES) {
    const setting = state.effective[role];
    if (setting === undefined) {
      state.runtimeErrors.push(
        `${ROLE_LABELS[role]} model is not configured; configure it or explicitly disable it.`,
      );
    } else if (isRoleEnabled(setting)) {
      validateEnabledRole(ctx, state, role, setting);
    }
  }
  if (enabledOrdinaryRoles(state.effective).length === 0) {
    state.runtimeErrors.push("At least one ordinary role must be enabled.");
  }
  // Optional entries never touch the delegation axis: an unusable entry is reported as a warning and
  // simply cannot be launched, while every other role keeps working.
  // A merge that dropped a repeat is reported for the same reason: the list on disk is not the list
  // the roles resolve to, and the writer would refuse to save it back without saying why.
  for (const repeated of state.effective.repeatedRoleEntries) {
    state.roleWarnings.push(
      `${ROLE_LABELS[repeated.key]} entry ${repeated.index} repeats ${repeated.provider}/${repeated.model} and was ignored.`,
    );
  }
  for (const key of LAUNCH_ENTRY_KEYS) {
    const reference = state.effective[key];
    if (!reference) continue;
    const status = validateModelReference(ctx, reference);
    state.modelStatuses.set(key, status);
    if (status.kind !== "available") {
      state.roleWarnings.push(`${ROLE_LABELS[key]} model ${statusDetail(status)}.`);
    }
    const policy = state.effective.thinking[key];
    if (policy && status.kind === "available") {
      const supported = getSupportedThinkingLevels(status.model);
      for (const level of policyLevels(policy)) {
        if (supported.includes(level)) continue;
        state.roleWarnings.push(
          `${ROLE_LABELS[key]} thinking level "${level}" is not supported by ${reference.provider}/${reference.model}.`,
        );
      }
    }
    // Image analysis needs a model that can see. A text-only entry still serves presentation edits,
    // so this is a warning about that half of the role, never a refusal.
    if (
      key.startsWith("imageAnalysis") &&
      status.kind === "available" &&
      !status.model.input?.includes("image")
    ) {
      state.roleWarnings.push(`${ROLE_LABELS[key]} requires confirmed image input.`);
    }
    if (key.startsWith("uiDesign") && status.kind === "available") {
      const input = status.model.input as readonly string[] | undefined;
      if (Array.isArray(input) && !input.includes("image")) {
        state.roleWarnings.push(
          `${ROLE_LABELS[key]} model ${reference.provider}/${reference.model} does not accept image input.`,
        );
      }
    }
    if (key.startsWith("video") && status.kind === "available") {
      const input = status.model.input as readonly string[] | undefined;
      if (Array.isArray(input) && !input.includes("image")) {
        state.roleWarnings.push(
          `${ROLE_LABELS[key]} requires confirmed image input to review frames.`,
        );
      }
    }
  }

  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    if (
      state.visualSpecialists?.[family].enabled &&
      !optionalRoleEntryKeys(family).some(
        (key) => state.effective[key] && isAdvertisedOptionalEntry(state, key),
      )
    ) {
      state.roleWarnings.push(`${ROLE_LABELS[family]} is on but has no usable model.`);
    }
  }
  if (
    state.videoRole?.enabled &&
    !optionalRoleEntryKeys("video").some(
      (key) => state.effective[key] && isAdvertisedOptionalEntry(state, key),
    )
  ) {
    state.roleWarnings.push(`${ROLE_LABELS.video} is on but has no usable model.`);
  }
  const readerDiagnostic = readerRoleDiagnostic(state);
  if (readerDiagnostic) state.runtimeErrors.push(readerDiagnostic);
}

/**
 * The provider ids an extension registered in this session, and the directory pair the launch check
 * needs to repeat the sibling check at launch time. The warning below is only a warning: a reviewed
 * provider whose package is not installed where the profile resolves it must not invalidate the
 * delegation axis, and the launch that needs it is refused with the cause when it happens.
 */
function resolveProviderProfiles(ctx: ExtensionContext, state: RuntimeState): void {
  state.cwd = ctx.cwd;
  state.packageRoot = PACKAGE_ROOT;
  state.extensionProviders = [...(ctx.modelRegistry?.getRegisteredProviderIds?.() ?? [])];
  for (const reviewed of KNOWN_TOOL_SURFACE) {
    const located = locateSiblingPackage(ctx.cwd, PACKAGE_ROOT, reviewed.package, {
      configured: true,
    });
    if (located.ok) continue;
    const roles = [...MODEL_ROLES, ...LAUNCH_ENTRY_KEYS]
      .filter((key) => state.effective[key]?.provider === reviewed.provider)
      .map((key) => ROLE_LABELS[key]);
    if (roles.length)
      (state.roleWarnings ??= []).push(
        `${roles.join(", ")}: provider "${reviewed.provider}" needs ${reviewed.package} where the packaged profile resolves it: ${located.message}.`,
      );
  }
}

/**
 * A package a packaged profile loads must pass the identity check the parent applies. The child
 * does not repeat the check, so a failure here leaves the Advisor out instead of launching a profile
 * that cannot serve it. A role launch inherits the operator's extensions, so another admitted package
 * needs no profile there. The tool launch's own profile keeps `extensions:` empty: for it, a provider
 * an extension supplies is only a warning, because the built-in provider may still answer with its
 * own credentials. Auth sources are not used as proof: a native provider reports its own key as an
 * environment source.
 */
function providerExtensionCheck(
  ctx: ExtensionContext,
  label: string,
  setting: AdvisorSetting,
  state: RuntimeState,
): { kind: "error" | "warning"; message: string } | undefined {
  const pkg = admissionFor(state.admissions ?? {}, setting.provider);
  if (pkg) {
    if (!isPackagedAdmission(pkg))
      return state.effective.advisorLaunch === "tool"
        ? {
            kind: "warning",
            message: `${label} provider extension ${pkg.package} is admitted, but the tool-launch Advisor profile loads no ambient extension; switch Advisor launch to "role" to have it inherit your extensions.`,
          }
        : undefined;
    const located = locateSiblingPackage(ctx.cwd, PACKAGE_ROOT, pkg.package, { configured: true });
    return located.ok
      ? undefined
      : {
          kind: "error",
          message: `${label} provider extension ${pkg.package} cannot be loaded: ${located.message}.`,
        };
  }
  if (setting.provider === RESERVED_PROVIDER) return undefined;
  const native = ctx.modelRegistry?.getRegisteredNativeProvider?.(setting.provider);
  return native && state.effective.advisorLaunch === "tool"
    ? {
        kind: "warning",
        message: `${label} provider ${setting.provider} is supplied by an extension here, and the tool-launch Advisor profile loads no ambient extension; switch Advisor launch to "role" so the Advisor inherits it.`,
      }
    : undefined;
}

export function hasAdvisorError(state: RuntimeState): boolean {
  return (state.advisorErrors?.length ?? 0) > 0 && validAdvisors(state).length === 0;
}

export function validAdvisors(
  state: RuntimeState,
): Array<{ index: number; setting: AdvisorSetting; model: Model<Api> }> {
  if (!isAdvisorEnabled(state.effective) || state.diagnostics.some((d) => d.scope === "advisor"))
    return [];
  if (state.advisorEntries)
    return state.advisorEntries.flatMap((entry) =>
      entry.status.kind === "available" && !entry.errors.length
        ? [{ index: entry.index, setting: entry.setting, model: entry.status.model }]
        : [],
    );
  // Callers that construct a validated single-advisor state directly use the original map.
  const status = state.modelStatuses.get("advisor");
  return status?.kind === "available" && !state.advisorErrors?.length && state.effective.advisors[0]
    ? [{ index: 0, setting: state.effective.advisors[0], model: status.model }]
    : [];
}

/** Tags configured for one Advisor slot, empty when none. */
export function advisorSpecialtiesFor(state: RuntimeState, slot: number): readonly string[] {
  return advisorSpecialtiesAt(state.advisorSpecialties, slot);
}

/** True when at least one valid Advisor slot lists a specialty. */
export function hasActiveAdvisorSpecialties(state: RuntimeState): boolean {
  return validAdvisors(state).some(({ index }) => advisorSpecialtiesFor(state, index).length > 0);
}

/**
 * Every configured Advisor in its original position. A slot that cannot run keeps its index and an
 * own-text cause, so a group never silently shrinks to the valid advisors.
 */
export type AdvisorSlot = Readonly<{
  index: number;
  setting: AdvisorSetting;
  model?: Model<Api>;
  unavailable?: string;
}>;

export function advisorSlots(state: RuntimeState): AdvisorSlot[] {
  if (!isAdvisorEnabled(state.effective)) return [];
  // A stale or invalid Advisor companion disables the whole axis, exactly as `validAdvisors` does.
  const stale = state.diagnostics.find((diagnostic) => diagnostic.scope === "advisor");
  if (stale)
    return state.effective.advisors.map((setting, index) => ({
      index,
      setting,
      unavailable: stale.message,
    }));
  return state.effective.advisors.map((setting, index) => {
    const entry = state.advisorEntries?.find((candidate) => candidate.index === index);
    if (entry)
      return entry.status.kind === "available" && !entry.errors.length
        ? { index, setting, model: entry.status.model }
        : {
            index,
            setting,
            unavailable:
              entry.errors[0] ??
              `${index === 0 ? "Advisor" : `Advisor ${index + 1}`} model is unavailable.`,
          };
    // A directly constructed state (tests, single-advisor callers) uses the original map.
    const status = state.modelStatuses.get("advisor");
    return index === 0 && status?.kind === "available" && !state.advisorErrors?.length
      ? { index, setting, model: status.model }
      : {
          index,
          setting,
          unavailable: state.advisorErrors?.[0] ?? "Advisor model is unavailable.",
        };
  });
}

export function hasRuntimeError(state: RuntimeState): boolean {
  return state.runtimeErrors.length > 0;
}

export function statusLabel(state: RuntimeState): string {
  if (state.effective.intensity === "off") return "D:OFF";
  if (hasRuntimeError(state)) return "D:ERR";
  const labels = {
    normal: "D:NORM",
    aggressive: "D:AGG",
    orchestrator: "D:ORCH",
  } as const;
  return labels[state.effective.intensity];
}

export function formatModelRef(reference: ModelRef | null | undefined): string {
  if (reference === null) return "disabled";
  return reference ? `${reference.provider}/${reference.model}` : "not configured";
}
