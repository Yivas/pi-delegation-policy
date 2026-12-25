/**
 * The packaged profiles that load a provider extension the review admitted, and the one table that
 * maps a provider to them. Anthropic's opt-in is one more such pair, selected per Advisor slot
 * instead of per provider admission, and it takes a different route into the child.
 *
 * The child resolves its model before any extension `session_start` runs, so a package that only
 * registers there cannot be the one Pi resolves. The admitted pair therefore names its package in
 * `subagentOnlyExtensions`, and the host loads it in the child by the relative path that resolves
 * to the installed sibling; its provider is not a builtin, so a package that fails to load leaves a
 * model nothing can serve rather than another transport that answers.
 *
 * The Anthropic pair cannot rely on that: `anthropic` is a builtin, so a package that failed to load
 * would still be answered by Pi's own transport, on a different billing path and invisibly to this
 * package. Each of its profiles configures `../src/advisor-anthropic-guard.ts` instead, which takes
 * the provider at factory time with a throwing transport and opens it only once the package
 * registered its own.
 *
 * What both routes keep in the parent: the admission is validated when it is written and when an
 * Advisor is routed to its profile, and the install is checked for every launch that needs it. That
 * check reads metadata from outside the child; what happens inside it is the guard's business, and
 * only for a child whose profile names the guard.
 */
export const PROVIDER_EXTENSION_ADVISOR_AGENT = "pi-delegation-policy.advisor-provider-extension";
/**
 * The same profile with one tool, `read`, so an Advisor served by an admitted provider can open the
 * paths its brief names. Reading is a profile, not a launch option, and one profile carries one tool
 * allowlist, so the reading Advisor that loads the package needs a profile of its own.
 */
export const PROVIDER_EXTENSION_ADVISOR_READ_AGENT =
  "pi-delegation-policy.advisor-provider-extension-read";

/**
 * The package the Anthropic opt-in loads. The pair's profiles do not name it themselves: they
 * configure the guard, which loads this installed package inside the child and hands it the
 * `anthropic` provider once that package registered its own transport. The parent checks the
 * installed identity, and the guard repeats it from inside; neither compares a version.
 */
export const ANTHROPIC_PROVIDER_PACKAGE = "@gotgenes/pi-anthropic-auth";
export const ANTHROPIC_ADVISOR_AGENT = "pi-delegation-policy.advisor-anthropic-auth";
/** The same Anthropic profile with one tool, `read`, so it can open the path its brief names. */
export const ANTHROPIC_ADVISOR_READ_AGENT = "pi-delegation-policy.advisor-anthropic-auth-read";

/** Whether a profile name is one of the two that load the Anthropic package. */
export function isAnthropicAdvisorProfile(agent: string): boolean {
  return agent === ANTHROPIC_ADVISOR_AGENT || agent === ANTHROPIC_ADVISOR_READ_AGENT;
}

/**
 * The packages the review covered, one profile each, and the single tool of each one that could
 * reach a model. The review covered what the package registers as a whole — tool, commands, events
 * and provider — and `tool` names the one capability that could reach a model. No runtime check
 * reads `tool`, because the child cannot inspect the loaded package. What keeps it away from the
 * model is each profile's explicit tool allowlist. A static frontmatter can name only one package,
 * so a second package needs its own profile and its own review.
 *
 * There is no version here on purpose: the profiles load whatever is installed, and the parent
 * checks the installed identity instead. That is what keeps a provider update from requiring a
 * release of this package.
 */
export const KNOWN_TOOL_SURFACE = [
  {
    provider: "antigravity-acp",
    providers: ["antigravity-acp", "antigravity-acp-cli"] as readonly string[],
    package: "pi-antigravity-acp-provider",
    tool: "antigravity_acp_permission",
    executionAgent: "pi-delegation-policy.execution-antigravity-acp",
    readerAgent: "pi-delegation-policy.reader-antigravity-acp",
  },
] as const;

export type ReviewedPackage = (typeof KNOWN_TOOL_SURFACE)[number];

/** Which packaged profile a launch runs: the writing one or the read-only one. */
export type PackagedProfileKind = "execution" | "reader";

/** One packaged profile, the reviewed package it loads, and the kind of work it allows. */
export type PackagedProfile = {
  agent: string;
  kind: PackagedProfileKind;
  reviewed: ReviewedPackage;
};

/**
 * Every packaged profile this release ships, whichever provider serves the model. A launch that names
 * one of these is checked against the provider it serves, because `subagentOnlyExtensions` is static
 * frontmatter: the package loads whether or not the model needed it.
 */
export const PACKAGED_PROFILES: readonly PackagedProfile[] = KNOWN_TOOL_SURFACE.flatMap(
  (reviewed) => [
    { agent: reviewed.executionAgent, kind: "execution" as const, reviewed },
    { agent: reviewed.readerAgent, kind: "reader" as const, reviewed },
  ],
);

/** The packaged profile a call names, or undefined when the name is not one of ours. */
export function packagedProfileFor(agent: string): PackagedProfile | undefined {
  return PACKAGED_PROFILES.find((profile) => profile.agent === agent);
}

/** The reviewed package the Advisor profile that loads a provider extension serves. */
export const REVIEWED_PACKAGE = KNOWN_TOOL_SURFACE[0];

/** The reviewed package that serves a provider id, or undefined when this release has none. */
export function reviewedPackageFor(provider: string): ReviewedPackage | undefined {
  return KNOWN_TOOL_SURFACE.find((entry) => entry.providers.includes(provider));
}

/**
 * True when an admission names a reviewed package. The version is not compared: the profile loads
 * the installed package, so an update no longer needs a release of this one. What the admission
 * still selects is the package, which is what the review covered.
 */
export function isPackagedAdmission(admitted: { package: string; version: string }): boolean {
  return admitted.package === REVIEWED_PACKAGE.package;
}
