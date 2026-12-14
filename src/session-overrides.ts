import { isModelKey } from "./advisor-level.ts";
import {
  DEFAULT_LAUNCH_CORRECTION_MODE,
  LAUNCH_CORRECTION_MODES,
  type LaunchCorrectionMode,
} from "./launch-correction-mode.ts";
import { type GuardMode, type GuardReviewer, parseGuardReviewer } from "./guard-mode.ts";
import { LEGACY_VISION_FAMILY, parseRoleEntryList } from "./role-entries.ts";
import {
  emptyRoleEntries,
  OPTIONAL_ROLE_FAMILIES,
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
