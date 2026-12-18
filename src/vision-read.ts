/**
 * One answer to one question: does the main agent opening this image itself need to be retained once
 * so the Vision role sees it?
 *
 * Vision is a role the user configured on a model that reads images, so an image read by the main
 * agent is exactly the work that role exists for. The decision here is a nudge, not a barrier: only
 * the `read` tool, only a path whose extension names an image this reader knows, only while
 * delegation is active, and only once per path. Every other way an image reaches the model — a tool
 * this extension does not classify, an image pasted into the conversation, a child that opens it —
 * is outside it.
 *
 * It is one pure function with no file system access, so the host, the tests and a machine whose
 * paths are spelled differently all decide the same input the same way.
 */
import { posix } from "node:path";
import type { ImageReadRoutingMode } from "./image-read-routing-mode.ts";

/** Extensions this reader treats as an image. `.svg` is markup that a text model can read. */
export const IMAGE_EXTENSIONS: readonly string[] = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
];

/**
 * How many retained paths one session remembers. A session that reads more images than this starts
 * over rather than growing without a bound, so the first paths are retained twice.
 */
export const VISION_READ_KEY_LIMIT = 256;

/** Why a read was left alone, in closed terms: the caller never has to parse prose. */
export type VisionReadPassCode =
  | "child-session"
  | "delegation-off"
  | "image-read-routing-off"
  | "not-a-read"
  | "no-path"
  | "not-an-image"
  | "no-usable-vision"
  | "main-model-sees"
  | "already-retained";

/**
 * The thinking policy an entry's own launch states: one fixed level, or a range. It is the two shapes
 * a configuration holds, kept here so this module stays free of the runtime that resolves them.
 */
export type VisionThinkingPolicy =
  Readonly<{ level: string }> | Readonly<{ min: string; max: string }>;

/** One configured Vision entry, as the caller resolved it, with what can launch it. */
export type VisionEntryRef = Readonly<{
  roleLabel?: string;
  provider: string;
  model: string;
  /** The entry's own thinking policy; absent leaves the launch form at the `LEVEL` placeholder. */
  policy?: VisionThinkingPolicy;
  /**
   * This entry could launch right now: the host reported its model as available and the model
   * honours the entry's own thinking policy, which is the same pair the launch check asks for.
   */
  usable: boolean;
}>;

export type VisionReadRequest = Readonly<{
  /** The tool the call names; anything but `read` is left alone. */
  toolName: string;
  /** The path the call names, when it names one. */
  path: string | undefined;
  /** The workspace a relative path is resolved against. */
  cwd: string;
  /** `process.platform` of the host: only Windows compares paths without case. */
  platform: string;
  /** Delegation is on and its axis is valid: `off` or any `D:ERR` leaves the read alone. */
  delegationActive: boolean;
  /** The resolved image-read routing setting: `off` leaves every read alone. */
  mode: ImageReadRoutingMode;
  /** A subagent child received no policy, so nothing here holds its calls. */
  child: boolean;
  /** "provider/id" of the host's main model, or absent when it cannot be named. */
  mainModel: string | undefined;
  /** Every configured Vision entry in preference order, usable or not. */
  entries: readonly VisionEntryRef[];
  /** The keys this session already retained; the decision adds one when it retains. */
  retained: Set<string>;
}>;

export type VisionReadDecision =
  | Readonly<{ action: "pass"; code: VisionReadPassCode }>
  | Readonly<{ action: "block"; key: string; reason: string }>;

function pass(code: VisionReadPassCode): VisionReadDecision {
  return { action: "pass", code };
}

/** True when the path's extension, whatever its case, names an image this reader knows. */
export function isImagePath(path: string): boolean {
  const lower = path.toLowerCase();
  return IMAGE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:\//.test(path);
}

/**
 * The key two spellings of the same image share: a relative path resolved against the workspace, one
 * separator, no `.` or `..` segment left, and no case on Windows. Nothing is resolved on disk, so a
 * path that only the filesystem can interpret keeps a key of its own, in the spelling it was given.
 */
export function imageReadKey(path: string, cwd: string, platform: string): string {
  const unified = path.replaceAll("\\", "/");
  const resolved = isAbsolutePath(unified)
    ? unified
    : `${cwd.replaceAll("\\", "/").replace(/\/+$/, "")}/${unified}`;
  // The segments a reader writes differently are the ones a pure resolution removes: `./shots/a.png`
  // and `../project/shots/a.png` from `/project` name the same file as `shots/a.png`.
  const normalized = posix.normalize(resolved);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** `provider/id` of an entry: the string the runtime names the main model with. */
function entryReference(entry: VisionEntryRef): string {
  return `${entry.provider}/${entry.model}`;
}

/**
 * The thinking policy of an entry, in the one phrasing every refusal that names a launch uses: the
 * fixed level, the range with the `LEVEL` it ranges over, or the bare placeholder.
 */
function entryPolicyText(policy: VisionThinkingPolicy | undefined): string {
  if (!policy) return "LEVEL";
  return "level" in policy ? policy.level : `LEVEL in ${policy.min}..${policy.max}`;
}

/** The form a launch names: the entry's own policy, or the placeholder when it states none. */
function entryLaunchName(entry: VisionEntryRef): string {
  return `${entryReference(entry)}:${entryPolicyText(entry.policy)}`;
}

/**
 * The refusal: what happened, the exact entry to delegate to and where, and the one way to read this
 * image with the main agent. It never states a count and never mentions a second path.
 */
function visionReadReason(path: string, entry: VisionEntryRef): string {
  const role = entry.roleLabel ?? "Visual Design";
  return [
    `Not an error: this call was not run. ${role} role: this image read is retained once.`,
    `Delegate it with the subagent tool to ${entryLaunchName(entry)}, giving it this exact path (${JSON.stringify(path)}) and what to extract from the image.`,
    `Repeat this same read only if the user asked the main agent to read it or the ${role} launch failed. In either case, the repeat passes.`,
  ].join("\n");
}

/**
 * Decide one classified call. A retained key is added to the request's set, so the caller keeps the
 * consequence in its own memory and nothing here lives longer than that set does.
 */
export function decideVisionRead(request: VisionReadRequest): VisionReadDecision {
  if (request.child) return pass("child-session");
  if (!request.delegationActive) return pass("delegation-off");
  if (request.mode === "off") return pass("image-read-routing-off");
  if (request.toolName.toLowerCase() !== "read") return pass("not-a-read");
  const path = request.path;
  if (path === undefined || path === "") return pass("no-path");
  if (!isImagePath(path)) return pass("not-an-image");
  // The main model already reading the configured entry needs no nudge: this is the model the user
  // chose for images. An unusable entry counts the same way, because the model is still that model.
  if (request.entries.some((entry) => entryReference(entry) === request.mainModel))
    return pass("main-model-sees");
  const usable = request.entries.find((entry) => entry.usable);
  if (!usable) return pass("no-usable-vision");
  const key = imageReadKey(path, request.cwd, request.platform);
  if (request.retained.has(key)) return pass("already-retained");
  if (request.retained.size >= VISION_READ_KEY_LIMIT) request.retained.clear();
  request.retained.add(key);
  return { action: "block", key, reason: visionReadReason(path, usable) };
}
