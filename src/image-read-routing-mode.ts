import { readFile } from "node:fs/promises";
import {
  atomicWrite,
  getGlobalConfigPath,
  isAbsentPathError,
  type ConfigDiagnostic,
} from "./config.ts";

/**
 * Whether the policy and the image-read nudge route image analysis to Visual Design. `off` is the
 * default: the main agent may open an image itself and no read is retained. `on` restores the
 * routing the extension shipped in 0.41.1.
 *
 * The setting lives in its own versioned file because the schema-10 policy document rejects unknown
 * keys, so a new key there would need a schema bump for a global switch the panel edits. The
 * default stays off so configuring Visual Design is not enough to turn automatic routing on.
 */
export const IMAGE_READ_ROUTING_MODES = ["off", "on"] as const;
export type ImageReadRoutingMode = (typeof IMAGE_READ_ROUTING_MODES)[number];
export const DEFAULT_IMAGE_READ_ROUTING_MODE: ImageReadRoutingMode = "off";
const SCHEMA_VERSION = 1;
const INVALID_MESSAGE =
  "Image read routing mode is invalid and was ignored; image reads are not routed. Fix or remove delegation-policy.image-read-routing.json.";

export function getImageReadRoutingPath(configPath = getGlobalConfigPath()): string {
  return `${configPath.endsWith(".json") ? configPath.slice(0, -5) : configPath}.image-read-routing.json`;
}

export function parseImageReadRoutingMode(value: unknown): ImageReadRoutingMode | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== SCHEMA_VERSION) return undefined;
  if (!Object.keys(record).every((key) => key === "schemaVersion" || key === "mode"))
    return undefined;
  return IMAGE_READ_ROUTING_MODES.includes(record.mode as ImageReadRoutingMode)
    ? (record.mode as ImageReadRoutingMode)
    : undefined;
}

export type LoadedImageReadRouting = {
  mode: ImageReadRoutingMode;
  diagnostic?: ConfigDiagnostic;
};
/**
 * `unknown-state` means the file holds something this reader cannot parse, so it was left alone:
 * an unknown state is never silently replaced. `failed` means the replacement did not commit.
 */
export type ImageReadRoutingSaveResult = "saved" | "unchanged" | "unknown-state" | "failed";
type PreviousMode =
  { kind: "absent" } | { kind: "invalid" } | { kind: "valid"; mode: ImageReadRoutingMode };

async function readPreviousMode(path: string): Promise<PreviousMode> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return isAbsentPathError(error) ? { kind: "absent" } : { kind: "invalid" };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  const mode = parseImageReadRoutingMode(value);
  return mode ? { kind: "valid", mode } : { kind: "invalid" };
}

/**
 * Store the mode in its own file. The previous state is read first, so an unreadable or malformed
 * file is reported instead of overwritten. The replacement is the same temporary-file write the
 * global defaults use, so a failure leaves the previous file in place.
 */
export async function writeImageReadRoutingMode(
  mode: ImageReadRoutingMode,
  path = getImageReadRoutingPath(),
): Promise<ImageReadRoutingSaveResult> {
  const previous = await readPreviousMode(path);
  if (previous.kind === "invalid") return "unknown-state";
  if (previous.kind === "valid" && previous.mode === mode) return "unchanged";
  try {
    await atomicWrite(
      path,
      `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, mode }, null, 2)}\n`,
    );
  } catch {
    return "failed";
  }
  return "saved";
}

/** A missing file is the default; an unreadable or invalid one is reported and ignored. */
export async function readImageReadRoutingMode(
  path = getImageReadRoutingPath(),
): Promise<LoadedImageReadRouting> {
  const invalid: LoadedImageReadRouting = {
    mode: DEFAULT_IMAGE_READ_ROUTING_MODE,
    diagnostic: { scope: "image-read-routing", reportWhenOff: false, message: INVALID_MESSAGE },
  };
  try {
    const mode = parseImageReadRoutingMode(JSON.parse(await readFile(path, "utf8")));
    return mode ? { mode } : invalid;
  } catch (error) {
    return isAbsentPathError(error) ? { mode: DEFAULT_IMAGE_READ_ROUTING_MODE } : invalid;
  }
}
