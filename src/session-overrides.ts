import { isModelKey } from "./advisor-level.ts";
import {
  DEFAULT_LAUNCH_CORRECTION_MODE,
  LAUNCH_CORRECTION_MODES,
  type LaunchCorrectionMode,
} from "./launch-correction-mode.ts";
import { type GuardMode, type GuardReviewer, parseGuardReviewer } from "./guard-mode.ts";
import { LEGACY_VISION_FAMILY, parseRoleEntryList } from "./role-entries.ts";
import { emptyVisualSpecialists, type VisualSpecialists } from "./visual-specialists.ts";
import type { VideoRoleSetting } from "./video-role.ts";
import {
  emptyRoleEntries,
  OPTIONAL_ROLE_FAMILIES,
  VISUAL_SPECIALIST_FAMILIES,
  type ModelRef,
  type OptionalRoleFamily,
  type RoleEntries,
  type RoleEntry,
} from "./types.ts";

/**
 * Everything the panel may set for one conversation without writing a shared file. One entry type,
 * one full snapshot per Apply, and the newest valid entry on the branch decides: a key that is
 * present is this branch's value, an absent key inherits the user-scope file, and `reviewer: null`
 * is the one value that says "no reviewer here" where inheriting would name one.
 *
 * A separate entry type is deliberate. Extending the schema-7 `:session` state would make every
 * older reader reject the entry and fall back to `off`, and extending `:advisor-extension` would
 * drop the Advisor on a downgrade; a type those readers skip costs them these keys only.
 */
export const SESSION_OVERRIDES_ENTRY_TYPE = "pi-delegation-policy:session-overrides";
export const SESSION_OVERRIDES_SCHEMA_VERSION = 1;
/** A hand-edited flag map is bounded like the per-model map of the level companion. */
const MAX_FLAG_KEYS = 64;

export type SessionGuardOverrides = {
  /** Hold the first change of every `guard` task until a consultation answers. */
  consultBeforeFirstChange?: boolean;
  /** A reviewer for this conversation, or none; absent inherits the companion's reviewer. */
  reviewer?: GuardReviewer | null;
};

export type SessionOverrides = {
  schemaVersion: typeof SESSION_OVERRIDES_SCHEMA_VERSION;
  /** A family that is present replaces the whole file list; `[]` is "none in this session". */
  roleEntries?: Partial<Record<OptionalRoleFamily, RoleEntry[]>>;
  guard?: SessionGuardOverrides;
  launchCorrection?: LaunchCorrectionMode;
  /**
   * Reading and content-filter flags keyed by "provider/id" of the Advisor model. They follow the
   * model, so a slot swapped or removed in this session cannot hand its flag to another model.
   */
  advisorRead?: Record<string, boolean>;
  advisorFilters?: Record<string, boolean>;
};

/**
 * Vision and 3D Design branch state is its own versioned entry type. Adding these fields to
 * `SessionOverrides` schema 1 would make a 0.43.0 reader reject that whole entry and lose its
 * guard, launch and entry overrides. Older readers skip an unknown custom type instead.
 */
export const VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE = "pi-delegation-policy:visual-specialists";
export const VISUAL_SPECIALISTS_SESSION_SCHEMA_VERSION = 1;

/** Each field is inherited from the file when absent; `false` and `[]` are explicit overrides. */
export type SessionFieldOverride = {
  enabled?: boolean;
  entries?: RoleEntry[];
};
export type VisualSpecialistSessionOverride = SessionFieldOverride;
export type SessionVisualSpecialists = {
  schemaVersion: typeof VISUAL_SPECIALISTS_SESSION_SCHEMA_VERSION;
  imageAnalysis?: VisualSpecialistSessionOverride;
  design3d?: VisualSpecialistSessionOverride;
};

/** Video branch state is its own versioned entry type for the same reason. */
export const VIDEO_SESSION_ENTRY_TYPE = "pi-delegation-policy:video";
export const VIDEO_SESSION_SCHEMA_VERSION = 1;

export type VideoSessionOverride = SessionFieldOverride;
export type SessionVideoRole = {
  schemaVersion: typeof VIDEO_SESSION_SCHEMA_VERSION;
  video?: VideoSessionOverride;
};

export function emptySessionVisualSpecialists(): SessionVisualSpecialists {
  return { schemaVersion: VISUAL_SPECIALISTS_SESSION_SCHEMA_VERSION };
}

export function emptySessionVideoRole(): SessionVideoRole {
  return { schemaVersion: VIDEO_SESSION_SCHEMA_VERSION };
}

export function emptySessionOverrides(): SessionOverrides {
  return { schemaVersion: SESSION_OVERRIDES_SCHEMA_VERSION };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFamilyList(value: unknown): RoleEntry[] | undefined {
  // A present family is a complete list, so the snapshot states the whole answer; an empty list is
  // the explicit "none in this session" and a missing key inherits the file.
  return parseRoleEntryList(value);
}

function parseFlags(value: unknown): Record<string, boolean> | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length > MAX_FLAG_KEYS) return undefined;
  const flags: Record<string, boolean> = {};
  for (const key of keys) {
    if (!isModelKey(key) || typeof value[key] !== "boolean") return undefined;
    flags[key] = value[key] as boolean;
  }
  return flags;
}

/** Strict: the version, the five groups, and nothing else. An unreadable entry is skipped. */
export function parseSessionOverrides(value: unknown): SessionOverrides | undefined {
  if (!isRecord(value) || value.schemaVersion !== SESSION_OVERRIDES_SCHEMA_VERSION)
    return undefined;
  const allowed = [
    "schemaVersion",
    "roleEntries",
    "guard",
    "launchCorrection",
    "advisorRead",
    "advisorFilters",
  ];
  if (!Object.keys(value).every((key) => allowed.includes(key))) return undefined;
  const overrides = emptySessionOverrides();
  if (value.roleEntries !== undefined) {
    if (!isRecord(value.roleEntries)) return undefined;
    // A branch file written before Visual Design absorbed image reading still names `vision`.
    const legacy = LEGACY_VISION_FAMILY;
    if (
      !Object.keys(value.roleEntries).every((key) =>
        [legacy, ...OPTIONAL_ROLE_FAMILIES].includes(key),
      )
    )
      return undefined;
    const roleEntries: Partial<Record<OptionalRoleFamily, RoleEntry[]>> = {};
    for (const family of OPTIONAL_ROLE_FAMILIES) {
      if (!Object.hasOwn(value.roleEntries, family)) continue;
      const list = parseFamilyList(value.roleEntries[family]);
      if (!list) return undefined;
      roleEntries[family] = list;
    }
    // The branch's own Visual Design list wins. A branch that only spoke of `vision` supplies the
    // merged family, so its model keeps working instead of silently disappearing.
    if (!roleEntries.uiDesign && Object.hasOwn(value.roleEntries, legacy)) {
      const list = parseFamilyList(value.roleEntries[legacy]);
      if (!list) return undefined;
      if (list.length) roleEntries.uiDesign = list;
    }
    overrides.roleEntries = roleEntries;
  }
  if (value.guard !== undefined) {
    if (!isRecord(value.guard)) return undefined;
    if (
      !Object.keys(value.guard).every(
        (key) => key === "consultBeforeFirstChange" || key === "reviewer",
      )
    )
      return undefined;
    const guard: SessionGuardOverrides = {};
    if (value.guard.consultBeforeFirstChange !== undefined) {
      if (typeof value.guard.consultBeforeFirstChange !== "boolean") return undefined;
      guard.consultBeforeFirstChange = value.guard.consultBeforeFirstChange;
    }
    if (value.guard.reviewer !== undefined) {
      if (value.guard.reviewer === null) guard.reviewer = null;
      else {
        const reviewer = parseGuardReviewer(value.guard.reviewer);
        if (!reviewer) return undefined;
        guard.reviewer = reviewer;
      }
    }
    overrides.guard = guard;
  }
  if (value.launchCorrection !== undefined) {
    if (!LAUNCH_CORRECTION_MODES.includes(value.launchCorrection as LaunchCorrectionMode))
      return undefined;
    overrides.launchCorrection = value.launchCorrection as LaunchCorrectionMode;
  }
  if (value.advisorRead !== undefined) {
    const read = parseFlags(value.advisorRead);
    if (!read) return undefined;
    overrides.advisorRead = read;
  }
  if (value.advisorFilters !== undefined) {
    const filters = parseFlags(value.advisorFilters);
    if (!filters) return undefined;
    overrides.advisorFilters = filters;
  }
  return overrides;
}

function copyEntry(entry: RoleEntry): RoleEntry {
  return {
    provider: entry.provider,
    model: entry.model,
    ...(entry.thinking
      ? {
          thinking:
            "level" in entry.thinking
              ? { level: entry.thinking.level }
              : { min: entry.thinking.min, max: entry.thinking.max },
        }
      : {}),
  };
}

function sortedFlags(
  flags: Record<string, boolean> | undefined,
): Record<string, boolean> | undefined {
  if (!flags) return undefined;
  const sorted: Record<string, boolean> = {};
  for (const key of Object.keys(flags).sort()) sorted[key] = flags[key]!;
  return sorted;
}

export function copySessionOverrides(overrides: SessionOverrides): SessionOverrides {
  const copy = emptySessionOverrides();
  if (overrides.roleEntries) {
    const roleEntries: Partial<Record<OptionalRoleFamily, RoleEntry[]>> = {};
    for (const family of OPTIONAL_ROLE_FAMILIES) {
      const list = overrides.roleEntries[family];
      if (list) roleEntries[family] = list.map(copyEntry);
    }
    copy.roleEntries = roleEntries;
  }
  if (overrides.guard) {
    copy.guard = {
      ...(overrides.guard.consultBeforeFirstChange === undefined
        ? {}
        : { consultBeforeFirstChange: overrides.guard.consultBeforeFirstChange }),
      ...(overrides.guard.reviewer === undefined
        ? {}
        : {
            reviewer: overrides.guard.reviewer === null ? null : { ...overrides.guard.reviewer },
          }),
    };
  }
  if (overrides.launchCorrection !== undefined) copy.launchCorrection = overrides.launchCorrection;
  const read = sortedFlags(overrides.advisorRead);
  if (read) copy.advisorRead = read;
  const filters = sortedFlags(overrides.advisorFilters);
  if (filters) copy.advisorFilters = filters;
  return copy;
}

/** Canonical text of a snapshot, so two snapshots compare by what they say and not by key order. */
export function sessionOverridesKey(overrides: SessionOverrides): string {
  const copy = copySessionOverrides(overrides);
  return JSON.stringify({
    schemaVersion: copy.schemaVersion,
    ...(copy.roleEntries
      ? {
          roleEntries: Object.fromEntries(
            OPTIONAL_ROLE_FAMILIES.filter((family) => copy.roleEntries?.[family]).map((family) => [
              family,
              copy.roleEntries![family],
            ]),
          ),
        }
      : {}),
    ...(copy.guard ? { guard: copy.guard } : {}),
    ...(copy.launchCorrection ? { launchCorrection: copy.launchCorrection } : {}),
    ...(copy.advisorRead ? { advisorRead: copy.advisorRead } : {}),
    ...(copy.advisorFilters ? { advisorFilters: copy.advisorFilters } : {}),
  });
}

export function sameSessionOverrides(left: SessionOverrides, right: SessionOverrides): boolean {
  return sessionOverridesKey(left) === sessionOverridesKey(right);
}

/** True when the snapshot states nothing, which is how an Apply clears every override. */
export function isEmptySessionOverrides(overrides: SessionOverrides): boolean {
  return sessionOverridesKey(overrides) === sessionOverridesKey(emptySessionOverrides());
}

/**
 * The newest valid entry of this type on the branch, or the empty snapshot. A later entry replaces
 * the earlier one whole, because every Apply writes the complete answer of that moment.
 */
export function sessionOverrides(branch: readonly unknown[]): SessionOverrides {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (
      !isRecord(entry) ||
      entry.type !== "custom" ||
      entry.customType !== SESSION_OVERRIDES_ENTRY_TYPE
    )
      continue;
    const parsed = parseSessionOverrides(entry.data);
    if (parsed) return parsed;
  }
  return emptySessionOverrides();
}

/** The entry payload an Apply appends: a version and the snapshot's own groups. */
export function sessionOverridesEntry(overrides: SessionOverrides): unknown {
  return copySessionOverrides(overrides);
}

function parseSpecialistSessionOverride(value: unknown): SessionFieldOverride | undefined {
  if (!isRecord(value)) return undefined;
  if (!Object.keys(value).every((key) => key === "enabled" || key === "entries")) return undefined;
  const override: SessionFieldOverride = {};
  if (Object.hasOwn(value, "enabled")) {
    if (typeof value.enabled !== "boolean") return undefined;
    override.enabled = value.enabled;
  }
  if (Object.hasOwn(value, "entries")) {
    if (!Array.isArray(value.entries)) return undefined;
    const entries = parseRoleEntryList(value.entries);
    if (!entries) return undefined;
    override.entries = entries;
  }
  return override;
}

/** Strict parse of the independent visual-specialists branch entry. */
export function parseSessionVisualSpecialists(
  value: unknown,
): SessionVisualSpecialists | undefined {
  if (!isRecord(value) || value.schemaVersion !== VISUAL_SPECIALISTS_SESSION_SCHEMA_VERSION)
    return undefined;
  if (
    !Object.keys(value).every(
      (key) =>
        key === "schemaVersion" || (VISUAL_SPECIALIST_FAMILIES as readonly string[]).includes(key),
    )
  )
    return undefined;
  const overrides = emptySessionVisualSpecialists();
  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    if (!Object.hasOwn(value, family)) continue;
    const override = parseSpecialistSessionOverride(value[family]);
    if (!override) return undefined;
    if (Object.keys(override).length) overrides[family] = override;
  }
  return overrides;
}

/** Strict parse of the independent video branch entry. */
export function parseSessionVideoRole(value: unknown): SessionVideoRole | undefined {
  if (!isRecord(value) || value.schemaVersion !== VIDEO_SESSION_SCHEMA_VERSION) return undefined;
  if (!Object.keys(value).every((key) => key === "schemaVersion" || key === "video"))
    return undefined;
  const overrides = emptySessionVideoRole();
  if (!Object.hasOwn(value, "video")) return overrides;
  const override = parseSpecialistSessionOverride(value.video);
  if (!override) return undefined;
  if (Object.keys(override).length) overrides.video = override;
  return overrides;
}

function copySpecialistSessionOverride(override: SessionFieldOverride): SessionFieldOverride {
  const copy: SessionFieldOverride = {};
  if (Object.hasOwn(override, "enabled")) copy.enabled = override.enabled;
  if (Object.hasOwn(override, "entries")) copy.entries = override.entries!.map(copyEntry);
  return copy;
}

export function copySessionVisualSpecialists(
  overrides: SessionVisualSpecialists,
): SessionVisualSpecialists {
  const copy = emptySessionVisualSpecialists();
  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    const override = overrides[family];
    if (override) copy[family] = copySpecialistSessionOverride(override);
  }
  return copy;
}

export function copySessionVideoRole(overrides: SessionVideoRole): SessionVideoRole {
  const copy = emptySessionVideoRole();
  if (overrides.video) copy.video = copySpecialistSessionOverride(overrides.video);
  return copy;
}

/** Canonical text of one snapshot, so equality depends on the stated values, not on key order. */
export function sessionVisualSpecialistsKey(overrides: SessionVisualSpecialists): string {
  const copy = copySessionVisualSpecialists(overrides);
  return JSON.stringify({
    schemaVersion: copy.schemaVersion,
    ...(copy.imageAnalysis ? { imageAnalysis: copy.imageAnalysis } : {}),
    ...(copy.design3d ? { design3d: copy.design3d } : {}),
  });
}

export function sameSessionVisualSpecialists(
  left: SessionVisualSpecialists,
  right: SessionVisualSpecialists,
): boolean {
  return sessionVisualSpecialistsKey(left) === sessionVisualSpecialistsKey(right);
}

export function isEmptySessionVisualSpecialists(overrides: SessionVisualSpecialists): boolean {
  return (
    sessionVisualSpecialistsKey(overrides) ===
    sessionVisualSpecialistsKey(emptySessionVisualSpecialists())
  );
}

/**
 * The newest valid visual-specialists entry on the branch decides whole, like the other session
 * snapshot. Entries this reader cannot parse are skipped so another version's entry never breaks
 * the branch.
 */
export function sessionVisualSpecialists(branch: readonly unknown[]): SessionVisualSpecialists {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (
      !isRecord(entry) ||
      entry.type !== "custom" ||
      entry.customType !== VISUAL_SPECIALISTS_SESSION_ENTRY_TYPE
    )
      continue;
    const parsed = parseSessionVisualSpecialists(entry.data);
    if (parsed) return parsed;
  }
  return emptySessionVisualSpecialists();
}

/** The entry payload an Apply appends for the independent visual-specialists snapshot. */
export function sessionVisualSpecialistsEntry(overrides: SessionVisualSpecialists): unknown {
  return copySessionVisualSpecialists(overrides);
}

/** Canonical text of the video branch snapshot. */
export function sessionVideoRoleKey(overrides: SessionVideoRole): string {
  const copy = copySessionVideoRole(overrides);
  return JSON.stringify({
    schemaVersion: copy.schemaVersion,
    ...(copy.video ? { video: copy.video } : {}),
  });
}

export function sameSessionVideoRole(left: SessionVideoRole, right: SessionVideoRole): boolean {
  return sessionVideoRoleKey(left) === sessionVideoRoleKey(right);
}

export function isEmptySessionVideoRole(overrides: SessionVideoRole): boolean {
  return sessionVideoRoleKey(overrides) === sessionVideoRoleKey(emptySessionVideoRole());
}

/** The newest valid video entry on the branch decides whole; unknown entries are skipped. */
export function sessionVideoRole(branch: readonly unknown[]): SessionVideoRole {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (
      !isRecord(entry) ||
      entry.type !== "custom" ||
      entry.customType !== VIDEO_SESSION_ENTRY_TYPE
    )
      continue;
    const parsed = parseSessionVideoRole(entry.data);
    if (parsed) return parsed;
  }
  return emptySessionVideoRole();
}

export function sessionVideoRoleEntry(overrides: SessionVideoRole): unknown {
  return copySessionVideoRole(overrides);
}

/**
 * Resolve each visual-specialist field on its own: an absent field inherits the file, while an
 * explicit `false` switch or `[]` list replaces only that field.
 */
export function mergeVisualSpecialists(
  file: VisualSpecialists,
  overrides: SessionVisualSpecialists | undefined,
): VisualSpecialists {
  const merged = emptyVisualSpecialists();
  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    const local = overrides?.[family];
    const enabled =
      local && Object.hasOwn(local, "enabled") ? local.enabled === true : file[family].enabled;
    const entries =
      local && Object.hasOwn(local, "entries") ? local.entries! : file[family].entries;
    merged[family] = { enabled, entries: entries.map(copyEntry) };
  }
  return merged;
}

/** Resolve the Video switch and list: an absent field inherits the file, `false` and `[]` replace it. */
export function mergeVideoRole(
  file: VideoRoleSetting,
  overrides: SessionVideoRole | undefined,
): VideoRoleSetting {
  const local = overrides?.video;
  const enabled = local && Object.hasOwn(local, "enabled") ? local.enabled === true : file.enabled;
  const entries = local && Object.hasOwn(local, "entries") ? local.entries! : file.entries;
  return { enabled, entries: entries.map(copyEntry) };
}

/** The optional-role lists this conversation runs: a present family replaces the file's whole list. */
export function mergeRoleEntries(
  file: RoleEntries,
  overrides: SessionOverrides["roleEntries"],
): RoleEntries {
  const merged = emptyRoleEntries();
  for (const family of OPTIONAL_ROLE_FAMILIES) {
    const local = overrides?.[family];
    merged[family] = (local ?? file[family]).map(copyEntry);
  }
  return merged;
}

/** The guard settings this conversation runs, one field at a time. */
export function mergeGuardMode(
  file: GuardMode,
  overrides: SessionGuardOverrides | undefined,
): GuardMode {
  const consult = overrides?.consultBeforeFirstChange ?? file.consultBeforeFirstChange;
  const reviewer =
    overrides?.reviewer === undefined
      ? { ...file.reviewer }
      : overrides.reviewer === null
        ? { model: null, mode: "off" as const }
        : { ...overrides.reviewer };
  return { consultBeforeFirstChange: consult, reviewer };
}

export function mergeLaunchCorrection(
  file: LaunchCorrectionMode | undefined,
  overrides: SessionOverrides["launchCorrection"],
): LaunchCorrectionMode {
  return overrides ?? file ?? DEFAULT_LAUNCH_CORRECTION_MODE;
}

/** "provider/id" of a model reference, the key a session flag is stored under. */
export function advisorFlagKey(reference: ModelRef): string {
  return `${reference.provider}/${reference.model}`;
}

/**
 * One flag per slot: a stored key wins for the model it names, and a slot without one follows the
 * file at that position.
 */
export function mergeAdvisorFlags(
  file: readonly boolean[],
  overrides: Record<string, boolean> | undefined,
  advisors: readonly ModelRef[],
): boolean[] {
  return advisors.map((advisor, index) => {
    const key = advisorFlagKey(advisor);
    if (overrides && Object.hasOwn(overrides, key)) return overrides[key] === true;
    return file[index] === true;
  });
}

/** Whether this slot's flag comes from the branch instead of the file, for the row marker. */
export function advisorFlagFromSession(
  overrides: Record<string, boolean> | undefined,
  reference: ModelRef,
): boolean {
  return overrides !== undefined && Object.hasOwn(overrides, advisorFlagKey(reference));
}
