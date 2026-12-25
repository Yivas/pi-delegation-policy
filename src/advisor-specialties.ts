import { readFile, rm } from "node:fs/promises";
import { atomicWrite, getGlobalConfigPath, isAbsentPathError } from "./config.ts";
import { MAX_ADVISORS } from "./types.ts";

/**
 * Per-Advisor specialties. The tags live in their own global versioned sidecar because the policy
 * document rejects unknown keys and an older release ignores the whole file. A missing file means
 * no specialty is configured, which leaves every policy block, status line and consultation as it
 * was.
 */
export const ADVISOR_SPECIALTIES_SCHEMA_VERSION = 1;
export const ADVISOR_SPECIALTIES_SCOPE = "advisor-specialties";
export const MAX_SPECIALTIES_PER_ADVISOR = 8;
export const ADVISOR_SPECIALTY_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;
const INVALID_MESSAGE =
  "Advisor specialty settings are invalid or unreadable and were ignored; no specialty is active. Fix or remove delegation-policy.advisor-specialties.json.";

/** One tag list per Advisor slot, in slot order. Empty slots between others are allowed. */
export type AdvisorSpecialties = string[][];

export function emptyAdvisorSpecialties(): AdvisorSpecialties {
  return [];
}

export function getAdvisorSpecialtiesPath(configPath = getGlobalConfigPath()): string {
  return `${configPath.endsWith(".json") ? configPath.slice(0, -5) : configPath}.advisor-specialties.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One valid tag, or undefined when the value does not match the closed identifier shape or is the
 * reserved `none`.
 */
export function parseAdvisorSpecialtyTag(value: unknown): string | undefined {
  return typeof value === "string" && value !== "none" && ADVISOR_SPECIALTY_PATTERN.test(value)
    ? value
    : undefined;
}

/** One slot's list: at most eight unique tags, in any order. */
export function parseAdvisorSpecialtyList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SPECIALTIES_PER_ADVISOR) return undefined;
  const tags: string[] = [];
  for (const item of value) {
    const tag = parseAdvisorSpecialtyTag(item);
    if (tag === undefined || tags.includes(tag)) return undefined;
    tags.push(tag);
  }
  return tags;
}

/** Strict: `{schemaVersion: 1, specialties: [[tag, ...], ...]}` with at most one list per slot. */
export function parseAdvisorSpecialties(value: unknown): AdvisorSpecialties | undefined {
  if (!isRecord(value) || value.schemaVersion !== ADVISOR_SPECIALTIES_SCHEMA_VERSION)
    return undefined;
  if (!Object.keys(value).every((key) => key === "schemaVersion" || key === "specialties"))
    return undefined;
  if (value.specialties === undefined) return emptyAdvisorSpecialties();
  if (!Array.isArray(value.specialties) || value.specialties.length > MAX_ADVISORS)
    return undefined;
  const specialties: AdvisorSpecialties = [];
  for (const list of value.specialties) {
    const tags = parseAdvisorSpecialtyList(list);
    if (tags === undefined) return undefined;
    specialties.push(tags);
  }
  return specialties;
}

export type LoadedAdvisorSpecialties = { specialties: AdvisorSpecialties; invalid: boolean };

export async function readAdvisorSpecialties(
  configPath = getGlobalConfigPath(),
): Promise<LoadedAdvisorSpecialties> {
  let text: string;
  try {
    text = await readFile(getAdvisorSpecialtiesPath(configPath), "utf8");
  } catch (error) {
    return isAbsentPathError(error)
      ? { specialties: emptyAdvisorSpecialties(), invalid: false }
      : { specialties: emptyAdvisorSpecialties(), invalid: true };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { specialties: emptyAdvisorSpecialties(), invalid: true };
  }
  const specialties = parseAdvisorSpecialties(value);
  return specialties
    ? { specialties, invalid: false }
    : { specialties: emptyAdvisorSpecialties(), invalid: true };
}

export type AdvisorSpecialtiesSaveResult = "saved" | "unchanged" | "unknown-state" | "failed";

async function previous(path: string): Promise<"absent" | "invalid" | AdvisorSpecialties> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return isAbsentPathError(error) ? "absent" : "invalid";
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "invalid";
  }
  return parseAdvisorSpecialties(value) ?? "invalid";
}

/**
 * The lists as they are stored: trailing empty lists are dropped so "no specialty" has one
 * representation on disk, and no more lists than there are Advisor slots are kept.
 */
export function trimAdvisorSpecialties(
  specialties: readonly (readonly string[])[],
): AdvisorSpecialties {
  const trimmed = specialties
    .slice(0, MAX_ADVISORS)
    .map((tags) => tags.slice(0, MAX_SPECIALTIES_PER_ADVISOR));
  while (trimmed.length > 0 && trimmed[trimmed.length - 1]?.length === 0) trimmed.pop();
  return trimmed;
}

/** Store the lists. A file this writer cannot read is reported instead of replaced. */
export async function writeAdvisorSpecialties(
  specialties: readonly (readonly string[])[],
  configPath = getGlobalConfigPath(),
): Promise<AdvisorSpecialtiesSaveResult> {
  const path = getAdvisorSpecialtiesPath(configPath);
  const current = await previous(path);
  if (current === "invalid") return "unknown-state";
  const wanted = trimAdvisorSpecialties(specialties);
  const accepted = parseAdvisorSpecialties({
    schemaVersion: ADVISOR_SPECIALTIES_SCHEMA_VERSION,
    specialties: wanted,
  });
  if (!accepted) return "failed";
  if (
    current !== "absent" &&
    current.length === accepted.length &&
    current.every((tags, index) => {
      const wantedTags = accepted[index];
      return (
        wantedTags !== undefined &&
        tags.length === wantedTags.length &&
        tags.every((tag, position) => tag === wantedTags[position])
      );
    })
  )
    return "unchanged";
  if (!accepted.length) {
    if (current === "absent") return "unchanged";
    try {
      await rm(path, { force: true });
      return "saved";
    } catch {
      return "failed";
    }
  }
  try {
    await atomicWrite(
      path,
      `${JSON.stringify({ schemaVersion: ADVISOR_SPECIALTIES_SCHEMA_VERSION, specialties: accepted }, null, 2)}\n`,
    );
    return "saved";
  } catch {
    return "failed";
  }
}

/** The tags configured for one slot, or an empty list when none are. */
export function advisorSpecialtiesAt(
  specialties: AdvisorSpecialties | undefined,
  slot: number,
): readonly string[] {
  return specialties?.[slot] ?? [];
}

export function advisorSpecialtiesDiagnostic(invalid: boolean) {
  return invalid
    ? {
        scope: "advisor-specialties" as const,
        reportWhenOff: true,
        message: INVALID_MESSAGE,
      }
    : undefined;
}
