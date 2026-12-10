import { readFile } from "node:fs/promises";
import { getGlobalConfigPath, isAbsentPathError, type ConfigDiagnostic } from "./config.ts";
import { isExactVersion, isPackageName, locateManagedPackage } from "./provider-package.ts";

/**
 * Extensions the operator adds to every Advisor child, on top of the packaged profile's own set.
 *
 * The profile's frontmatter is static, so an operator who wants a personal extension inside the
 * Advisor child cannot express it there. This file names those packages, the host loads them for the
 * session, and the launch contract accepts exactly the ids registered here. Admission is the one the
 * packaged provider profiles use: the package is installed by Pi as a user package, listed in the
 * user's own settings and declares one extension entry inside itself. The version is not compared, so
 * updating the package does not silently drop it. A `version` in the file is accepted for files written
 * by earlier releases and ignored. Anything else is ignored with a diagnostic.
 *
 * The extra extension runs as trusted host code in the child and can shape its prompt. That is the
 * point of the setting and also its risk.
 */
export type AdvisorExtension = { id: string; path: string };
/** One entry of the file: the package name, with the version earlier releases required. */
export type AdvisorExtensionPackage = { package: string; version?: string };

export type LoadedAdvisorExtensions = {
  extensions: AdvisorExtension[];
  diagnostic?: ConfigDiagnostic;
};

const SCHEMA_VERSION = 1;
/** Two is enough for a prompt layer and a provider shim, and keeps the child surface small. */
const MAX_EXTENSIONS = 2;
const INVALID_MESSAGE =
  "Advisor child extensions are invalid and were ignored. Fix delegation-policy.advisor-extensions.json or remove it.";

export function getAdvisorExtensionsPath(configPath = getGlobalConfigPath()): string {
  return `${configPath.endsWith(".json") ? configPath.slice(0, -5) : configPath}.advisor-extensions.json`;
}

/** Strict shape: a short list of distinct package names, nothing else. */
export function parseAdvisorExtensions(value: unknown): AdvisorExtensionPackage[] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== SCHEMA_VERSION ||
    !Object.keys(record).every((key) => key === "schemaVersion" || key === "extensions") ||
    !Array.isArray(record.extensions) ||
    record.extensions.length > MAX_EXTENSIONS
  )
    return undefined;
  const packages: AdvisorExtensionPackage[] = [];
  for (const entry of record.extensions) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
    const fields = entry as Record<string, unknown>;
    if (
      !Object.keys(fields).every((key) => key === "package" || key === "version") ||
      !isPackageName(fields.package) ||
      ("version" in fields && !isExactVersion(fields.version))
    )
      return undefined;
    const name = fields.package;
    if (packages.some((other) => other.package === name)) return undefined;
    packages.push(
      isExactVersion(fields.version)
        ? { package: name, version: fields.version }
        : { package: name },
    );
  }
  return packages;
}

/**
 * A missing file means no extra extensions. An invalid one, or a package that is not installed and
 * admitted by the user, is ignored and reported: the Advisor still launches, without the layer.
 */
export async function readAdvisorExtensions(
  cwd: string,
  path = getAdvisorExtensionsPath(),
): Promise<LoadedAdvisorExtensions> {
  let packages: AdvisorExtensionPackage[] | undefined;
  try {
    packages = parseAdvisorExtensions(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (isAbsentPathError(error)) return { extensions: [] };
    return {
      extensions: [],
      diagnostic: { scope: "advisor-extension", reportWhenOff: true, message: INVALID_MESSAGE },
    };
  }
  if (!packages)
    return {
      extensions: [],
      diagnostic: { scope: "advisor-extension", reportWhenOff: true, message: INVALID_MESSAGE },
    };
  const extensions: AdvisorExtension[] = [];
  for (const pkg of packages) {
    const location = locateManagedPackage(cwd, pkg.package, { configured: true });
    if (!location.ok)
      return {
        extensions: [],
        diagnostic: {
          scope: "advisor-extension",
          reportWhenOff: true,
          message: `Advisor child extension "${pkg.package}" was ignored: ${location.message}.`,
        },
      };
    extensions.push({ id: childExtensionId(extensions.length + 1), path: location.entry });
  }
  return { extensions };
}

/**
 * The host accepts a short opaque id: letters, digits, dot, dash and underscore, at most 128
 * characters. The package name is not a valid id, so position is the only stable label left.
 */
export function childExtensionId(position: number): string {
  return `child-ext-${position}`;
}

/**
 * The session's registered list, read by the launch contract. It stays empty until the host accepts
 * the registration, so a launch never expects an id the child will not load.
 */
let required: readonly AdvisorExtension[] = [];

export function setAdvisorChildExtensions(extensions: readonly AdvisorExtension[]): void {
  required = extensions;
}

export function sessionChildExtensions(): readonly AdvisorExtension[] {
  return required;
}
