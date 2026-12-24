import { readFile, rm } from "node:fs/promises";
import {
  atomicWrite,
  getGlobalConfigPath,
  isAbsentPathError,
  type ConfigDiagnostic,
} from "./config.ts";
import { parseRoleEntryList } from "./role-entries.ts";
import type { RoleEntry } from "./types.ts";

/**
 * Video lives in its own versioned sidecar, with a switch and up to three ordered entries. The
 * delegation file keeps schema 7 on disk and the visual-specialists file keeps its two families, so
 * older readers keep every other role's settings and ignore this file.
 */
export const VIDEO_ROLE_SCHEMA_VERSION = 1;
export const VIDEO_ROLE_SCOPE = "video";
const INVALID_MESSAGE =
  "Video settings are invalid and were ignored; Video is off. Fix or remove delegation-policy.video.json.";
const UNREADABLE_MESSAGE =
  "Video settings could not be read and were ignored; Video is off. Check that delegation-policy.video.json is readable and is not a directory.";

/** The Video switch and its ordered list. Choosing entries never changes the switch. */
export type VideoRoleSetting = {
  enabled: boolean;
  entries: RoleEntry[];
};

export function emptyVideoRole(): VideoRoleSetting {
  return { enabled: false, entries: [] };
}

export function getVideoRolePath(configPath = getGlobalConfigPath()): string {
  return `${configPath.endsWith(".json") ? configPath.slice(0, -5) : configPath}.video.json`;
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

export function copyVideoRole(setting: VideoRoleSetting): VideoRoleSetting {
  return { enabled: setting.enabled, entries: setting.entries.map(copyEntry) };
}

function diagnostic(message: string): ConfigDiagnostic {
  return {
    message,
    scope: VIDEO_ROLE_SCOPE,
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

function parseSetting(value: unknown): VideoRoleSetting | undefined {
  if (!isRecord(value)) return undefined;
  if (!Object.keys(value).every((key) => key === "enabled" || key === "entries")) return undefined;
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.entries)) return undefined;
  const entries = parseRoleEntryList(value.entries);
  if (!entries) return undefined;
  return { enabled: value.enabled, entries };
}

/** Strict v1 parse: the `video` family, its boolean switch and its bounded list are required. */
export function parseVideoRoleFile(value: unknown): VideoRoleSetting | undefined {
  if (!isRecord(value) || value.schemaVersion !== VIDEO_ROLE_SCHEMA_VERSION) return undefined;
  if (!Object.keys(value).every((key) => key === "schemaVersion" || key === "video"))
    return undefined;
  if (!Object.hasOwn(value, "video")) return undefined;
  return parseSetting(value.video);
}

export type LoadedVideoRole = {
  setting: VideoRoleSetting;
  present: boolean;
  invalid: boolean;
  diagnostics: ConfigDiagnostic[];
};

/** A missing file is the clean default: Video off with an empty list. */
export async function readVideoRole(configPath = getGlobalConfigPath()): Promise<LoadedVideoRole> {
  let bytes: Buffer;
  try {
    bytes = await readFile(getVideoRolePath(configPath));
  } catch (error) {
    return isAbsentPathError(error)
      ? {
          setting: emptyVideoRole(),
          present: false,
          invalid: false,
          diagnostics: [],
        }
      : {
          setting: emptyVideoRole(),
          present: true,
          invalid: true,
          diagnostics: [diagnostic(UNREADABLE_MESSAGE)],
        };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return {
      setting: emptyVideoRole(),
      present: true,
      invalid: true,
      diagnostics: [diagnostic(INVALID_MESSAGE)],
    };
  }
  const parsed = parseVideoRoleFile(parseJson(text));
  return parsed
    ? { setting: parsed, present: true, invalid: false, diagnostics: [] }
    : {
        setting: emptyVideoRole(),
        present: true,
        invalid: true,
        diagnostics: [diagnostic(INVALID_MESSAGE)],
      };
}

export type VideoRoleSaveResult = "saved" | "unchanged" | "unknown-state" | "failed";

/**
 * Write the switch and list atomically. A state this reader cannot parse is preserved instead of
 * overwritten. Invalid settings are refused before writing the file. Turning the switch off keeps
 * its entries, and the empty default is represented by the absent file.
 */
export async function writeVideoRole(
  setting: VideoRoleSetting,
  configPath = getGlobalConfigPath(),
): Promise<VideoRoleSaveResult> {
  const path = getVideoRolePath(configPath);
  const previous = await readVideoRole(configPath);
  if (previous.invalid) return "unknown-state";
  const schemaVersion = VIDEO_ROLE_SCHEMA_VERSION;
  const accepted = parseVideoRoleFile({ schemaVersion, video: setting });
  if (!accepted) return "failed";
  const empty = !accepted.enabled && accepted.entries.length === 0;
  if (empty) {
    if (!previous.present) return "unchanged";
    try {
      await rm(path, { force: true });
      return "saved";
    } catch {
      return "failed";
    }
  }
  if (JSON.stringify(previous.setting) === JSON.stringify(accepted)) return "unchanged";
  try {
    await atomicWrite(path, `${JSON.stringify({ schemaVersion, video: accepted }, null, 2)}\n`);
    return "saved";
  } catch {
    return "failed";
  }
}
