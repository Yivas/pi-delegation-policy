import { readFile, rm } from "node:fs/promises";
import {
  atomicWrite,
  getGlobalConfigPath,
  isAbsentPathError,
  type ConfigDiagnostic,
} from "./config.ts";
import { parseRoleEntryList } from "./role-entries.ts";
import {
  optionalRoleEntryKeys,
  VISUAL_SPECIALIST_FAMILIES,
  type RoleEntry,
  type VisualRoleEntryKey,
  type VisualRoleFamily,
  type VisualSpecialistEntryKey,
  type VisualSpecialistFamily,
} from "./types.ts";

/**
 * Vision and 3D Design live in their own versioned sidecar, with a switch and up to three ordered
 * entries each. The policy document keeps schema 10 and the roles sidecar keeps version 1, so a
 * 0.43.0 reader still parses its files and a save of theirs leaves this file untouched.
 */
export const VISUAL_SPECIALISTS_SCHEMA_VERSION = 1;
export const VISUAL_SPECIALISTS_SCOPE = "visual-specialists";
const INVALID_MESSAGE =
  "Visual specialists settings are invalid and were ignored; Vision and 3D Design are off. Fix or remove delegation-policy.visual-specialists.json.";
const UNREADABLE_MESSAGE =
  "Visual specialists settings could not be read and were ignored; Vision and 3D Design are off. Check that delegation-policy.visual-specialists.json is readable and is not a directory.";

/** One family's own switch and ordered list. Choosing entries never changes the switch. */
export type VisualSpecialistSetting = {
  enabled: boolean;
  entries: RoleEntry[];
};
export type VisualSpecialists = Record<VisualSpecialistFamily, VisualSpecialistSetting>;

export function emptyVisualSpecialists(): VisualSpecialists {
  return {
    imageAnalysis: { enabled: false, entries: [] },
    design3d: { enabled: false, entries: [] },
  };
}

export function getVisualSpecialistsPath(configPath = getGlobalConfigPath()): string {
  return `${configPath.endsWith(".json") ? configPath.slice(0, -5) : configPath}.visual-specialists.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function copyVisualSpecialists(specialists: VisualSpecialists): VisualSpecialists {
  return {
    imageAnalysis: {
      enabled: specialists.imageAnalysis.enabled,
      entries: specialists.imageAnalysis.entries.map(copyEntry),
    },
    design3d: {
      enabled: specialists.design3d.enabled,
      entries: specialists.design3d.entries.map(copyEntry),
    },
  };
}

function diagnostic(message: string): ConfigDiagnostic {
  return {
    message,
    scope: VISUAL_SPECIALISTS_SCOPE,
    reportWhenOff: true,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseSetting(value: unknown): VisualSpecialistSetting | undefined {
  if (!isRecord(value)) return undefined;
  if (!Object.keys(value).every((key) => key === "enabled" || key === "entries")) return undefined;
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.entries)) return undefined;
  const entries = parseRoleEntryList(value.entries);
  if (!entries) return undefined;
  return { enabled: value.enabled, entries };
}

/** Strict v1 parse: both families, their boolean switch and their bounded list are required. */
export function parseVisualSpecialistsFile(value: unknown): VisualSpecialists | undefined {
  if (!isRecord(value) || value.schemaVersion !== VISUAL_SPECIALISTS_SCHEMA_VERSION)
    return undefined;
  if (
    !Object.keys(value).every(
      (key) =>
        key === "schemaVersion" || (VISUAL_SPECIALIST_FAMILIES as readonly string[]).includes(key),
    )
  )
    return undefined;
  const specialists = emptyVisualSpecialists();
  for (const family of VISUAL_SPECIALIST_FAMILIES) {
    if (!Object.hasOwn(value, family)) return undefined;
    const setting = parseSetting(value[family]);
    if (!setting) return undefined;
    specialists[family] = setting;
  }
  return specialists;
}

export type LoadedVisualSpecialists = {
  specialists: VisualSpecialists;
  present: boolean;
  invalid: boolean;
  diagnostics: ConfigDiagnostic[];
};

/** A missing file is the clean default: both switches off, both lists empty. */
export async function readVisualSpecialists(
  configPath = getGlobalConfigPath(),
): Promise<LoadedVisualSpecialists> {
  let text: string;
  try {
    text = await readFile(getVisualSpecialistsPath(configPath), "utf8");
  } catch (error) {
    return isAbsentPathError(error)
      ? {
          specialists: emptyVisualSpecialists(),
          present: false,
          invalid: false,
          diagnostics: [],
        }
      : {
          specialists: emptyVisualSpecialists(),
          present: true,
          invalid: true,
          diagnostics: [diagnostic(UNREADABLE_MESSAGE)],
        };
  }
  const parsed = parseVisualSpecialistsFile(parseJson(text));
  return parsed
    ? { specialists: parsed, present: true, invalid: false, diagnostics: [] }
    : {
        specialists: emptyVisualSpecialists(),
        present: true,
        invalid: true,
        diagnostics: [diagnostic(INVALID_MESSAGE)],
      };
}

function isEmptyVisualSpecialists(specialists: VisualSpecialists): boolean {
  return VISUAL_SPECIALIST_FAMILIES.every(
    (family) => !specialists[family].enabled && specialists[family].entries.length === 0,
  );
}

export type VisualSpecialistsSaveResult = "saved" | "unchanged" | "unknown-state" | "failed";

/**
 * Write the switch and lists atomically. A state this reader cannot parse is preserved instead of
 * overwritten; a candidate it would reject is refused before touching the file. Turning a switch
 * off keeps its entries, and the empty default is represented by the absent file.
 */
export async function writeVisualSpecialists(
  specialists: VisualSpecialists,
  configPath = getGlobalConfigPath(),
): Promise<VisualSpecialistsSaveResult> {
  const path = getVisualSpecialistsPath(configPath);
  const previous = await readVisualSpecialists(configPath);
  if (previous.invalid) return "unknown-state";
  const schemaVersion = VISUAL_SPECIALISTS_SCHEMA_VERSION;
  const accepted = parseVisualSpecialistsFile({ schemaVersion, ...specialists });
  if (!accepted) return "failed";
  if (isEmptyVisualSpecialists(accepted)) {
    if (!previous.present) return "unchanged";
    try {
      await rm(path, { force: true });
      return "saved";
    } catch {
      return "failed";
    }
  }
  if (JSON.stringify(previous.specialists) === JSON.stringify(accepted)) return "unchanged";
  try {
    await atomicWrite(path, `${JSON.stringify({ schemaVersion, ...accepted }, null, 2)}\n`);
    return "saved";
  } catch {
    return "failed";
  }
}

export type SelectedVisualEntry = {
  family: VisualRoleFamily;
  key: VisualRoleEntryKey;
  entry: RoleEntry;
};

/**
 * Walk one family list in order and return its first entry the caller can launch. It never looks at
 * another family, so an empty list stays empty instead of borrowing another role's model.
 */
export function firstUsableVisualEntry(
  family: VisualRoleFamily,
  entries: readonly RoleEntry[],
  isUsable: (entry: RoleEntry) => boolean,
): SelectedVisualEntry | undefined {
  const index = entries.findIndex((entry) => isUsable(entry));
  if (index < 0) return undefined;
  const entry = entries[index];
  const key = optionalRoleEntryKeys(family)[index];
  return entry && key ? { family, key, entry } : undefined;
}

/** The same single-list selection over a sidecar family, which keeps Vision and 3D Design apart. */
export function firstUsableVisualSpecialistEntry(
  specialists: VisualSpecialists,
  family: VisualSpecialistFamily,
  isUsable: (entry: RoleEntry) => boolean,
): (SelectedVisualEntry & { key: VisualSpecialistEntryKey }) | undefined {
  if (!specialists[family].enabled) return undefined;
  const selected = firstUsableVisualEntry(family, specialists[family].entries, isUsable);
  return selected ? { ...selected, key: selected.key as VisualSpecialistEntryKey } : undefined;
}
