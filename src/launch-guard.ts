import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import {
  ADVISOR_AGENT_NAME,
  ADVISOR_READ_AGENT_NAME,
  ADVISOR_TOOL_AGENT_NAME,
} from "./advisor-executor.ts";
import {
  ANTHROPIC_ADVISOR_AGENT,
  ANTHROPIC_ADVISOR_READ_AGENT,
  ANTHROPIC_PROVIDER_PACKAGE,
  isAnthropicAdvisorProfile,
  packagedProfileFor,
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
  REVIEWED_PACKAGE,
  reviewedPackageFor,
} from "./advisor-provider-extension.ts";
import { locateSiblingPackage } from "./provider-package.ts";
import { usesNeutralAdvisorWorkspace } from "./advisor-workspace.ts";
import { DEFAULT_LAUNCH_CORRECTION_MODE } from "./launch-correction-mode.ts";
import {
  enabledOrdinaryRoles,
  hasRuntimeError,
  isAdvertisedOptionalEntry,
  advisorAgentNameFor,
  isAdvisorEnabled,
  isOptionalEntryModelUsable,
  isRoleEnabled,
  thinkingSatisfiable,
  type RuntimeState,
  validAdvisors,
} from "./runtime.ts";
import {
  LAUNCH_ENTRY_KEYS,
  VIDEO_ENTRY_KEYS,
  VISUAL_SPECIALIST_ENTRY_KEYS,
  ROLE_LABELS,
  THINKING_LEVEL_NAMES,
  type AdvisorSetting,
  type ModelRef,
  type ModelRole,
  type LaunchEntryKey,
  type ThinkingLevelName,
  type ThinkingPolicy,
} from "./types.ts";

const ADVISOR_AGENTS: ReadonlySet<string> = new Set([
  ADVISOR_AGENT_NAME,
  ADVISOR_READ_AGENT_NAME,
  ADVISOR_TOOL_AGENT_NAME,
  ANTHROPIC_ADVISOR_AGENT,
  ANTHROPIC_ADVISOR_READ_AGENT,
  PROVIDER_EXTENSION_ADVISOR_AGENT,
  PROVIDER_EXTENSION_ADVISOR_READ_AGENT,
]);
/**
 * Keys that carry children. With `action` the host runs a control or management operation, where
 * `agent` and `task` only name a target and `validate` checks a workflow without running it.
 */
const LAUNCH_CARRIERS = ["tasks", "chain"] as const;
/**
 * Role names a launch may state in place of a model, lower-cased. The set is closed, so a typo stays
 * an unknown model instead of being read as something else.
 */
const ROLE_ALIASES: ReadonlyMap<string, { role: Role } | { advisor: number }> = new Map([
  ["small", { role: "small" }],
  ["medium", { role: "medium" }],
  ["large", { role: "large" }],
  ["visual-design", { role: "uiDesign" }],
  ["ui-design", { role: "uiDesign" }],
  ["uidesign", { role: "uiDesign" }],
  ["visual-design-2", { role: "uiDesign2" }],
  ["visual-design-3", { role: "uiDesign3" }],
  // `/delegate status` prints the family as `ui-design-2`, so that spelling launches too.
  ["ui-design-2", { role: "uiDesign2" }],
  ["ui-design-3", { role: "uiDesign3" }],
  ["vision", { role: "imageAnalysis" }],
  ["vision-2", { role: "imageAnalysis2" }],
  ["vision-3", { role: "imageAnalysis3" }],
  ["3d-design", { role: "design3d" }],
  ["3d-design-2", { role: "design3d2" }],
  ["3d-design-3", { role: "design3d3" }],
  ["video", { role: "video" }],
  ["video-2", { role: "video2" }],
  ["video-3", { role: "video3" }],
  ["writing", { role: "writing" }],
  ["writing-2", { role: "writing2" }],
  ["writing-3", { role: "writing3" }],
  ["advisor", { advisor: 0 }],
  ["advisor-1", { advisor: 0 }],
  ["advisor-2", { advisor: 1 }],
  ["advisor-3", { advisor: 2 }],
]);

type Role = ModelRole | LaunchEntryKey;

/**
 * A stated role name is matched case-insensitively and with spaces for dashes, because the block
 * prints labels such as "Vision 2" or "Visual Design 2" while the alias set is spelled in dashes.
 * Every dash spelling keeps working unchanged.
 */
function roleAlias(base: string): { role: Role } | { advisor: number } | undefined {
  return ROLE_ALIASES.get(base.trim().toLowerCase().replace(/\s+/g, "-"));
}

/** Closed causes a launch is refused for; the local log records the code, never the message. */
export type LaunchRefusalCode =
  | "control-with-children"
  | "invalid-config"
  | "workflow-script"
  | "missing-children"
  | "invalid-child"
  | "missing-model"
  | "wrong-model"
  | "missing-thinking"
  | "thinking-unsupported"
  | "thinking-outside-policy"
  | "advisor-mismatch"
  | "advisor-off"
  | "advisor-fork-context"
  | "advisor-neutral-cwd-unavailable"
  | "shared-model-conflict"
  | "provider-profile";
/** Closed kinds of correction the guard applies instead of refusing an unambiguous call. */
export type LaunchCorrectionCode =
  "level-added" | "advisor-profile" | "advisor-neutral-cwd" | "role-alias";
/** One applied correction: what the call stated, what the host now runs, and where. */
export type LaunchCorrection = {
  code: LaunchCorrectionCode;
  /** The role name the call stated, when the correction replaced one. */
  roleName?: string;
  /** The exact value the launch now uses. */
  applied: string;
  /** The 1-based child this covers; absent when the call's shared top-level model changed. */
  child?: number;
};
/** The role a child executes, or `unknown` when its model is not an enabled role's. */
export type LaunchChildRole = Role | "advisor" | "unknown";
type Refusal = { code: LaunchRefusalCode; message: string };
/** What one subagent call states: whether it launches, its refusal, and one role code per child. */
export type SubagentLaunchCheck = {
  /** False for a control or management action, which names a target and launches no child. */
  launch: boolean;
  refusal: Refusal | undefined;
  children: readonly LaunchChildRole[];
  /** Corrections already written into the call, in the order they were applied. */
  corrections: readonly LaunchCorrection[];
  /** What the agent must be told about them, or undefined when the call was left alone. */
  note: string | undefined;
};
/** One child of a call: the object the host runs, and the model it applies to that child. */
export type StatedChild = {
  /** The child object, or undefined when the call states something that is not an object. */
  entry: Record<string, unknown> | undefined;
  /** The model the host runs for this child: its own, or the call's shared top-level model. */
  model: string | undefined;
  /** True when the model comes from the call's top-level `model`, not from the child. */
  sharedModel: boolean;
};
/** The children a call states, each already carrying the model the host will run. */
type StatedChildren = { children: StatedChild[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reference(setting: ModelRef): string {
  return `${setting.provider}/${setting.model}`;
}

/** `provider/model:LEVEL` → base and level; a trailing segment that is not a level stays in the id. */
function splitModel(model: string): { base: string; level?: ThinkingLevelName } {
  const index = model.lastIndexOf(":");
  const level = index > 0 ? model.slice(index + 1) : "";
  return (THINKING_LEVEL_NAMES as readonly string[]).includes(level)
    ? { base: model.slice(0, index), level: level as ThinkingLevelName }
    : { base: model };
}

function inPolicy(level: ThinkingLevelName, policy: ThinkingPolicy | undefined): boolean {
  if (!policy) return true;
  if ("level" in policy) return level === policy.level;
  const order = THINKING_LEVEL_NAMES as readonly string[];
  return (
    order.indexOf(level) >= order.indexOf(policy.min) &&
    order.indexOf(level) <= order.indexOf(policy.max)
  );
}

function policyText(policy: ThinkingPolicy | undefined): string {
  if (!policy) return "LEVEL";
  return "level" in policy ? policy.level : `LEVEL in ${policy.min}..${policy.max}`;
}

/**
 * The roles a launch could name right now: the enabled ordinary ones plus every configured optional
 * entry, including one whose model the launch checks refuse. Exported so a report of what was
 * launched agrees with the guard instead of restating it.
 */
export function enabledRoles(state: RuntimeState): Role[] {
  return [
    ...enabledOrdinaryRoles(state.effective),
    ...LAUNCH_ENTRY_KEYS.filter((key) => state.effective[key] !== undefined),
  ];
}

function roleSetting(state: RuntimeState, role: Role): ModelRef {
  return state.effective[role] as ModelRef;
}

/**
 * Configured Advisors the runtime already rejected, with the reason it recorded. A slot that failed
 * validation is not an unconfigured one, and the refusal must not report it as such.
 */
function unavailableAdvisorLines(state: RuntimeState): string[] {
  return (state.advisorEntries ?? []).flatMap(({ index, errors }) =>
    errors.length ? [`- Advisor ${index + 1}: ${errors.join(" ")}`] : [],
  );
}

function isOptionalEntry(role: Role): role is LaunchEntryKey {
  return LAUNCH_ENTRY_KEYS.some((key) => key === role);
}

/**
 * Whether a role's own launch survives this guard: its thinking policy still fits the model it
 * resolved to. A role launch names no agent, so its provider is never a reason to refuse it. A
 * refusal that listed a launch it refuses is what invites the retry it answers, so the list is
 * checked, not restated.
 */
function roleLaunchable(state: RuntimeState, role: Role): boolean {
  const status = state.modelStatuses.get(role);
  // A model this session never resolved is reported as a configuration error of its own, and there
  // is no resolved model to measure the policy against, so the line stays. The rule itself is the
  // one the optional entries already use, kept in a single place in `runtime.ts`.
  if (status?.kind !== "available") return true;
  return thinkingSatisfiable(status.model, state.effective.thinking[role]);
}

/** How one execution role's launch is named while a Vision or 3D Design entry shares its model. */
export type ExecutionModelForm =
  | { kind: "model"; base: string }
  | { kind: "alias"; base: string }
  | { kind: "conflict"; message: string };

/** Roles a call could match for one model reference, exactly as `checkOrdinaryChild` compares them. */
function executionCandidates(state: RuntimeState, base: string): Role[] {
  return enabledRoles(state).filter(
    (role) =>
      reference(roleSetting(state, role)) === base &&
      (!isOptionalEntry(role) || isOptionalEntryModelUsable(state, role)),
  );
}

function isVisualSpecialistRole(role: Role): boolean {
  return VISUAL_SPECIALIST_ENTRY_KEYS.some((key) => key === role);
}

function isVideoRole(role: Role): boolean {
  return VIDEO_ENTRY_KEYS.some((key) => key === role);
}

function isSpecialistRole(role: Role): boolean {
  return isVisualSpecialistRole(role) || isVideoRole(role);
}

/**
 * Whether `role`'s exact model collides with a specialist entry at some level the role launches: the
 * level matches several enabled roles and one is a specialist, which is the condition
 * `checkOrdinaryChild` refuses as `shared-model-conflict`. Roles whose policies admit disjoint levels
 * keep their exact model, because each level already identifies one role.
 */
function visualCollision(state: RuntimeState, role: Role, level?: ThinkingLevelName): boolean {
  const base = reference(roleSetting(state, role));
  const candidates = executionCandidates(state, base);
  if (candidates.length < 2 || !candidates.includes(role) || !candidates.some(isSpecialistRole))
    return false;
  const levels = level ? [level] : THINKING_LEVEL_NAMES;
  return levels.some((candidateLevel) => {
    const matches = candidates.filter(
      (candidate) => !checkNamedRole(state, candidate, candidateLevel),
    );
    return matches.includes(role) && matches.length > 1 && matches.some(isSpecialistRole);
  });
}

/** Names the specialist entries a shared model collides with, keeping the old wording for visual ones. */
function specialistCollisionText(state: RuntimeState, base: string): string {
  const candidates = executionCandidates(state, base);
  const visual = candidates.some(isVisualSpecialistRole);
  const video = candidates.some(isVideoRole);
  if (visual && video) return "shared with a Vision, 3D Design or Video entry";
  if (video) return "shared with a Video entry";
  return "shared with a Vision or 3D Design entry";
}

/** Whether the role alias resolves to this role and level the way `correctModel` accepts it. */
function aliasAvailable(state: RuntimeState, role: Role, level?: ThinkingLevelName): boolean {
  const status = state.modelStatuses.get(role);
  if (status?.kind !== "available" || !isOptionalEntryModelUsable(state, role)) return false;
  if (!isRoleEnabled(state.effective[role])) return false;
  const chosen = level ?? addedLevel(status.model, state.effective.thinking[role]);
  if (!chosen || checkNamedRole(state, role, chosen)) return false;
  const resolved = correctModel(state, `${ROLE_LABELS[role]}:${chosen}`);
  return resolved.kind === "resolved" && resolved.role === role;
}

/**
 * The form an execution role's launch may name, shared by the policy block and the refusal list. A
 * role whose model also serves a Vision or 3D Design entry is offered by its alias only when correction
 * is on and the alias resolves; in block mode or when the model is unresolved the conflict is stated
 * instead of an ambiguous model id or an alias the guard would refuse.
 */
export function executionModelForm(
  state: RuntimeState,
  role: Role,
  level?: ThinkingLevelName,
): ExecutionModelForm {
  const base = reference(roleSetting(state, role));
  if (!visualCollision(state, role, level)) return { kind: "model", base };
  const collision = specialistCollisionText(state, base);
  if ((state.launchCorrection ?? DEFAULT_LAUNCH_CORRECTION_MODE) !== "correct")
    return {
      kind: "conflict",
      message: `${collision}. Role aliases require correct mode. Ask the user to select distinct models or enable correction in /delegate`,
    };
  if (!aliasAvailable(state, role, level))
    return {
      kind: "conflict",
      message: `${collision}, and this role has no available model for its alias. Check /delegate status`,
    };
  return { kind: "alias", base: ROLE_LABELS[role] };
}

/**
 * The exact launches this policy accepts, so a refusal tells the model how to retry. A role appears
 * only while it could launch: the same guard refuses an optional entry whose model resolved to a
 * non-available status, and any role whose thinking policy its model cannot honour, so listing one
 * would contradict the refusal.
 */
function allowedLines(state: RuntimeState, delegation: boolean): string {
  const lines = [
    ...(delegation
      ? enabledRoles(state)
          // An entry whose model this guard refuses is not an allowed launch; an ordinary role whose
          // configuration is invalid keeps its line, because the refusal already reports that.
          .filter((role) => !isOptionalEntry(role) || isAdvertisedOptionalEntry(state, role))
          .filter((role) => roleLaunchable(state, role))
          .map((role) => {
            const label = ROLE_LABELS[role];
            const form = executionModelForm(state, role);
            if (form.kind === "conflict") return `- ${label}: conflict (${form.message})`;
            return `- ${label}: model "${form.base}:${policyText(state.effective.thinking[role])}"`;
          })
      : []),
    ...validAdvisors(state).map(
      ({ index, setting }) =>
        `- Advisor ${index + 1}: agent "${advisorAgentNameFor(state, setting, index)}", model "${reference(setting)}:LEVEL"`,
    ),
  ];
  const unavailable = unavailableAdvisorLines(state);
  return [
    lines.length ? `Allowed launches:\n${lines.join("\n")}` : "No launch is allowed right now.",
    ...(unavailable.length ? [`Configured but unavailable:\n${unavailable.join("\n")}`] : []),
  ].join("\n");
}

/**
 * The levels a resolved model accepts, in the one phrasing every refusal that names them uses. A model
 * that accepts none says so instead of printing an empty list.
 */
function supportedLevelsText(supported: readonly string[]): string {
  return supported.length ? `supported levels: ${supported.join(", ")}` : "no level is supported";
}

function checkThinking(
  level: ThinkingLevelName | undefined,
  supported: readonly string[] | undefined,
  policy: ThinkingPolicy | undefined,
): Refusal | undefined {
  if (!level)
    return {
      code: "missing-thinking",
      message: "it has no thinking level; append :LEVEL to the model",
    };
  if (supported && !supported.includes(level))
    return {
      code: "thinking-unsupported",
      message: `the model does not support thinking "${level}" (${supportedLevelsText(supported)})`,
    };
  if (!inPolicy(level, policy))
    return {
      code: "thinking-outside-policy",
      message: `thinking "${level}" is outside the role policy`,
    };
  return undefined;
}

function checkAdvisorChild(
  state: RuntimeState,
  agent: string,
  base: string,
  level?: ThinkingLevelName,
): Refusal | undefined {
  const match = validAdvisors(state).find(
    ({ setting, index }) =>
      reference(setting) === base && advisorAgentNameFor(state, setting, index) === agent,
  );
  if (!isAdvisorEnabled(state.effective))
    return {
      code: "advisor-off",
      message: `the Advisor role is off, so agent "${agent}" cannot launch`,
    };
  if (!match)
    return {
      code: "advisor-mismatch",
      message: `agent "${agent}" with model "${base}" is not a configured Advisor; each Advisor uses its exact model with its own profile`,
    };
  return checkThinking(level, getSupportedThinkingLevels(match.model), undefined);
}

/**
 * The level a role the call named accepts. A role name binds its own policy even when another role
 * shares the model, so this never falls back to the any-role acceptance of an exact reference.
 */
function checkNamedRole(
  state: RuntimeState,
  role: Role,
  level?: ThinkingLevelName,
): Refusal | undefined {
  const status = state.modelStatuses.get(role);
  const supported =
    status?.kind === "available" ? getSupportedThinkingLevels(status.model) : undefined;
  const why = checkThinking(level, supported, state.effective.thinking[role]);
  return why ? { code: why.code, message: `${ROLE_LABELS[role]}: ${why.message}` } : undefined;
}

function checkOrdinaryChild(
  state: RuntimeState,
  base: string,
  level?: ThinkingLevelName,
): Refusal | undefined {
  // An optional entry with a known non-available status cannot launch, so its exact model must fall
  // through to the refusal below instead of passing as an ordinary role with nothing to check.
  const candidates = executionCandidates(state, base);
  if (!candidates.length) {
    const advisor = validAdvisors(state).some(({ setting }) => reference(setting) === base);
    // A configured entry this policy refuses is not an unknown model: say which, or the caller keeps
    // retrying the exact form it already used.
    const blocked = enabledRoles(state).find(
      (role) => isOptionalEntry(role) && reference(roleSetting(state, role)) === base,
    );
    return {
      code: "wrong-model",
      message: blocked
        ? `${ROLE_LABELS[blocked]} is configured with "${base}" but cannot launch: its model or thinking policy is unavailable, so check /delegate status`
        : advisor
          ? `model "${base}" belongs only to an Advisor; Advisors launch with their own profile and never execute work`
          : `model "${base}" is not the model of any enabled role (use the exact provider/model form)`,
    };
  }
  // A role passes when its model supports the level and its policy allows it, so the level is
  // refused only when every role sharing the model rejects it.
  const matches: Role[] = [];
  const failures: Refusal[] = [];
  for (const role of candidates) {
    const why = checkNamedRole(state, role, level);
    if (why) failures.push(why);
    else matches.push(role);
  }
  if (matches.length > 1 && matches.some(isSpecialistRole)) {
    const correct = (state.launchCorrection ?? DEFAULT_LAUNCH_CORRECTION_MODE) === "correct";
    const aliases = matches.flatMap((role) => {
      const form = executionModelForm(state, role, level);
      return form.kind === "alias" ? [`model: "${form.base}:${level}"`] : [];
    });
    const retry = aliases.length
      ? `Keep the real agent name in agent. Choose the model field for the intended role: ${aliases.join(" or ")}`
      : correct
        ? "No matching role alias is available. Check /delegate status"
        : "Launch correction is set to block. Role aliases require correct mode. Ask the user to select distinct models or enable correction in /delegate";
    return {
      code: "shared-model-conflict",
      message: `model "${base}:${level}" matches several enabled roles at this level. ${retry}`,
    };
  }
  if (matches.length) return undefined;
  // The code names the first failing role; the message lists every failure.
  return {
    code: failures[0].code,
    message: failures.map((failure) => failure.message).join("; "),
  };
}

/**
 * The children a call states, or undefined when a parallel workflow states none. The host applies a
 * top-level `model` to every child that states none, so the shared model is resolved here once and
 * every reader of the call sees the same models. Each child keeps the object the host runs, so a
 * correction can be written where the host will read it.
 */
export function statedChildren(input: Record<string, unknown>): StatedChildren | undefined {
  const shared = typeof input.model === "string" ? input.model : undefined;
  let entries: unknown[];
  if (input.workflow === "parallel") {
    const tasks = isRecord(input.args) ? input.args.tasks : undefined;
    if (!Array.isArray(tasks) || !tasks.length) return undefined;
    entries = tasks;
  } else if (Array.isArray(input.chain)) {
    // A chain step is one child or a parallel group; every model is stated in the call.
    entries = input.chain.flatMap((step) =>
      isRecord(step) && Array.isArray(step.parallel) ? step.parallel : [step],
    );
  } else entries = Array.isArray(input.tasks) ? input.tasks : [input];
  return {
    children: entries.map((value) => {
      const entry = isRecord(value) ? value : undefined;
      const stated = typeof entry?.model === "string" ? entry.model : undefined;
      const inherits = entry !== undefined && entry.model === undefined && shared !== undefined;
      return { entry, model: inherits ? shared : stated, sharedModel: inherits };
    }),
  };
}

/**
 * Whether this call asks the host to branch the session for this child. The host reads `context` on
 * the call's `options` for every workflow child and on the child itself, so both are checked: a
 * refusal that only read the child would be bypassed by the documented `options.context`.
 */
function forksThisChild(input: Record<string, unknown>, entry: Record<string, unknown>): boolean {
  const options = isRecord(input.options) ? input.options : undefined;
  // Three shapes reach the host: the child itself, the call's `options`, and a top-level `context`
  // that governs every child of a multi-child call. All three are read here, because a refusal that
  // missed one would be bypassed by moving the same value one level up.
  return entry.context === "fork" || options?.context === "fork" || input.context === "fork";
}

/** One role code per child, read from the model that child runs. */
function childRoles(state: RuntimeState, stated: StatedChildren): LaunchChildRole[] {
  return stated.children.map(({ entry, model }) => {
    if (!entry) return "unknown";
    if (ADVISOR_AGENTS.has(typeof entry.agent === "string" ? entry.agent : "")) return "advisor";
    if (typeof model !== "string" || !model.trim()) return "unknown";
    const { base, level } = splitModel(model.trim());
    const role = enabledRoles(state).find(
      (candidate) =>
        reference(roleSetting(state, candidate)) === base &&
        (!isOptionalEntry(candidate) || isOptionalEntryModelUsable(state, candidate)) &&
        !checkNamedRole(state, candidate, level),
    );
    return role ?? "unknown";
  });
}

/**
 * The level the guard adds to a role model that arrived without one. A fixed policy contributes its
 * own level, a range the lowest supported level inside it, and no policy `medium` clamped to what
 * the model supports. Undefined means the guard cannot choose, so the call is refused instead.
 */
function addedLevel(
  model: Model<Api>,
  policy: ThinkingPolicy | undefined,
): ThinkingLevelName | undefined {
  const supported = getSupportedThinkingLevels(model);
  if (!policy) return clampThinkingLevel(model, "medium");
  if ("level" in policy) return supported.includes(policy.level) ? policy.level : undefined;
  const order = THINKING_LEVEL_NAMES as readonly string[];
  return THINKING_LEVEL_NAMES.find(
    (level) =>
      order.indexOf(level) >= order.indexOf(policy.min) &&
      order.indexOf(level) <= order.indexOf(policy.max) &&
      supported.includes(level),
  );
}

/** The refusal for a role name that names an Advisor slot no valid Advisor occupies. */
function advisorSlotRefusal(state: RuntimeState, slot: number): Refusal {
  const name = slot === 0 ? "advisor" : `advisor-${slot + 1}`;
  return isAdvisorEnabled(state.effective)
    ? {
        code: "advisor-mismatch",
        message: `"${name}" is not a configured Advisor; each Advisor uses its exact model with its own profile`,
      }
    : { code: "advisor-off", message: `the Advisor role is off, so "${name}" cannot launch` };
}

type ModelCorrection =
  | { kind: "refused"; refusal: Refusal }
  | {
      kind: "resolved";
      model: string;
      /** The ordinary role the call named; its own policy binds the level, not a shared model's. */
      role?: Role;
      /** The Advisor the call named, which settles the profile without a further match. */
      advisor?: AdvisorSetting;
      /** That Advisor's slot, so two Advisors sharing a model keep their own reading flag. */
      advisorSlot?: number;
      corrections: LaunchCorrection[];
    };

/**
 * The model a child runs with. A role name becomes that role's exact model and level, and an exact
 * role model with no level gains one. Every other model is returned unchanged for the ordinary
 * checks to refuse, so the guard never invents a model.
 */
function correctModel(state: RuntimeState, stated: string): ModelCorrection {
  const { base, level } = splitModel(stated);
  const alias = roleAlias(base);

  if (alias && "role" in alias) {
    const role = alias.role;
    const setting = state.effective[role];
    if (!isRoleEnabled(setting)) {
      const family = role.startsWith("imageAnalysis")
        ? ("imageAnalysis" as const)
        : role.startsWith("design3d")
          ? ("design3d" as const)
          : undefined;
      const switchOn = family
        ? state.visualSpecialists?.[family].enabled === true
        : isVideoRole(role) && state.videoRole?.enabled === true;
      return {
        kind: "refused",
        refusal: {
          code: "wrong-model",
          message: switchOn
            ? `role "${base}" has no configured model`
            : `role "${base}" is disabled`,
        },
      };
    }
    const status = state.modelStatuses.get(role);
    if (status?.kind !== "available" || !isOptionalEntryModelUsable(state, role))
      return {
        kind: "refused",
        refusal: { code: "wrong-model", message: `role "${base}" has no available model` },
      };
    const chosen = level ?? addedLevel(status.model, state.effective.thinking[role]);
    if (!chosen)
      return {
        kind: "refused",
        refusal: {
          code: "thinking-unsupported",
          message: `role "${base}" has no thinking level its model supports (${supportedLevelsText(getSupportedThinkingLevels(status.model))})`,
        },
      };
    const model = `${reference(setting)}:${chosen}`;
    return {
      kind: "resolved",
      model,
      role,
      corrections: [{ code: "role-alias", roleName: base, applied: model }],
    };
  }

  if (alias) {
    // `validAdvisors` drops invalid slots and keeps their original index, so the requested slot is
    // matched by that index: never by position, which would silently pick another Advisor.
    const advisor = validAdvisors(state).find(({ index }) => index === alias.advisor);
    if (!advisor) return { kind: "refused", refusal: advisorSlotRefusal(state, alias.advisor) };
    const model = `${reference(advisor.setting)}:${level ?? clampThinkingLevel(advisor.model, "medium")}`;
    return {
      kind: "resolved",
      model,
      advisor: advisor.setting,
      advisorSlot: advisor.index,
      corrections: [{ code: "role-alias", roleName: base, applied: model }],
    };
  }

  if (level) return { kind: "resolved", model: stated, corrections: [] };

  const roles = enabledRoles(state).filter((role) => reference(roleSetting(state, role)) === base);
  if (roles.length) {
    const levels = new Set<ThinkingLevelName>();
    for (const role of roles) {
      const status = state.modelStatuses.get(role);
      if (status?.kind !== "available" || !isOptionalEntryModelUsable(state, role)) continue;
      const chosen = addedLevel(status.model, state.effective.thinking[role]);
      if (chosen) levels.add(chosen);
    }
    if (levels.size !== 1)
      return {
        kind: "refused",
        refusal: {
          code: "missing-thinking",
          message: `it has no thinking level, and ${
            levels.size
              ? "the roles sharing this model choose different ones"
              : "the role policy leaves none its model supports"
          }; append :LEVEL to the model`,
        },
      };
    const model = `${base}:${[...levels][0]}`;
    return { kind: "resolved", model, corrections: [{ code: "level-added", applied: model }] };
  }

  const advisor = validAdvisors(state).find(({ setting }) => reference(setting) === base);
  if (advisor) {
    const model = `${base}:${clampThinkingLevel(advisor.model, "medium")}`;
    return { kind: "resolved", model, corrections: [{ code: "level-added", applied: model }] };
  }
  return { kind: "resolved", model: stated, corrections: [] };
}

type AgentCorrection =
  | { kind: "refused"; refusal: Refusal }
  | { kind: "resolved"; agent: string; corrections: LaunchCorrection[] };

/**
 * The profile a child runs with. A model that belongs to exactly one valid Advisor runs with that
 * Advisor's profile; a model that is also an enabled role's keeps the ordinary reading, as before.
 * A profile that already matches one of several Advisors sharing the model is left alone, and an
 * unmatched one is refused as ambiguous instead of guessed.
 */
function correctAgent(
  state: RuntimeState,
  model: string,
  agent: string,
  named?: AdvisorSetting,
  namedSlot?: number,
): AgentCorrection {
  const { base } = splitModel(model);
  const matches = validAdvisors(state).filter(({ setting }) => reference(setting) === base);
  if (!matches.length) return { kind: "resolved", agent, corrections: [] };
  if (named) {
    const profile = advisorAgentNameFor(state, named, namedSlot);
    return agent === profile
      ? { kind: "resolved", agent, corrections: [] }
      : {
          kind: "resolved",
          agent: profile,
          corrections: [{ code: "advisor-profile", applied: profile }],
        };
  }
  if (enabledRoles(state).some((role) => reference(roleSetting(state, role)) === base))
    return { kind: "resolved", agent, corrections: [] };
  if (matches.some(({ setting, index }) => advisorAgentNameFor(state, setting, index) === agent))
    return { kind: "resolved", agent, corrections: [] };
  if (matches.length > 1)
    return {
      kind: "refused",
      refusal: {
        code: "advisor-mismatch",
        message: `model "${base}" belongs to more than one configured Advisor; launch each with its own profile`,
      },
    };
  const only = matches[0];
  if (!only) return { kind: "resolved", agent, corrections: [] };
  const profile = advisorAgentNameFor(state, only.setting, only.index);
  return {
    kind: "resolved",
    agent: profile,
    corrections: [{ code: "advisor-profile", applied: profile }],
  };
}

type ProviderProfilePlan = { kind: "refused"; refusal: Refusal } | { kind: "resolved" };

function refused(message: string): ProviderProfilePlan {
  return { kind: "refused", refusal: { code: "provider-profile", message } };
}

/**
 * The sibling check, repeated here at launch, with the directory the parent read it for. It reads
 * package metadata only: no import, no execution. Validation resolved it once for the whole session,
 * and a package removed, replaced or re-linked in between would otherwise be loaded unchecked, so the
 * launch is where the answer has to be current. It covers every packaged profile, the Advisor one
 * included, because all of them name their package in static frontmatter. What it still cannot cover
 * is the child's own load, which happens after this returns.
 */
function siblingFailure(
  state: RuntimeState,
  reviewed: { provider: string; package: string },
): string | undefined {
  const cwd = state.cwd;
  const pluginRoot = state.packageRoot;
  if (cwd === undefined || pluginRoot === undefined)
    return `the packaged profile for provider "${reviewed.provider}" was not resolved in this session, so the parent cannot check ${reviewed.package}; reload the session and retry`;
  const located = locateSiblingPackage(cwd, pluginRoot, reviewed.package, { configured: true });
  return located.ok
    ? undefined
    : `provider "${reviewed.provider}" needs ${reviewed.package} where the child loads it: ${located.message}`;
}

/**
 * The provider check of one child. Only a launch that names one of this package's profiles is
 * checked, because that profile loads a fixed package: it must match the model's provider and its
 * install must be where the child loads it. Every other launch runs as stated, on the extensions the
 * child inherits, and is never rewritten or refused for its provider.
 */
function providerProfilePlan(
  state: RuntimeState,
  base: string,
  agent: string,
): ProviderProfilePlan {
  // An Advisor child is a consultation, never execution, but the two profiles that serve an admitted
  // provider still load the sibling package, so their install is checked here too: a consultation
  // refused with this cause is an Advisor error, not a launch the host will fail later.
  if (
    agent === PROVIDER_EXTENSION_ADVISOR_AGENT ||
    agent === PROVIDER_EXTENSION_ADVISOR_READ_AGENT
  ) {
    const why = siblingFailure(state, REVIEWED_PACKAGE);
    return why
      ? refused(
          `the Advisor profile "${agent}" loads ${REVIEWED_PACKAGE.package}, and that cannot be confirmed: ${why}`,
        )
      : { kind: "resolved" };
  }
  // Anthropic's opt-in configures one extension, its guard, which loads the installed package in the
  // child and hands it the `anthropic` provider only when that package registered its own transport.
  // The launch therefore confirms two facts: the model comes from that provider, so the guard's one
  // package can serve it, and the install is the one the guard will find. No version is compared.
  if (isAnthropicAdvisorProfile(agent)) {
    const slash = base.indexOf("/");
    const modelProvider = slash > 0 ? base.slice(0, slash) : "";
    if (modelProvider !== "anthropic")
      return refused(
        `agent "${agent}" is the profile that serves provider "anthropic" through ${ANTHROPIC_PROVIDER_PACKAGE}, and model "${base}" is not from that provider; name an Advisor model of "anthropic" or use a profile that fits the model`,
      );
    const why = siblingFailure(state, {
      provider: "anthropic",
      package: ANTHROPIC_PROVIDER_PACKAGE,
    });
    return why
      ? refused(
          `the Advisor profile "${agent}" loads ${ANTHROPIC_PROVIDER_PACKAGE} through its guard, and that cannot be confirmed: ${why}`,
        )
      : { kind: "resolved" };
  }
  if (ADVISOR_AGENTS.has(agent)) return { kind: "resolved" };
  const separator = base.indexOf("/");
  if (separator <= 0) return { kind: "resolved" };
  const provider = base.slice(0, separator);
  const reviewed = reviewedPackageFor(provider);

  // The package a named profile loads is static frontmatter, so it loads whatever the model is: the
  // profile and the provider it serves have to agree, and the check has to run even when the call
  // already states the right name.
  const named = packagedProfileFor(agent);
  if (named) {
    if (!reviewed || reviewed.provider !== named.reviewed.provider)
      return refused(
        `agent "${agent}" loads ${named.reviewed.package} for provider "${named.reviewed.provider}", and model "${base}" is not from that provider; name a role model of "${named.reviewed.provider}" or use a profile that fits the model`,
      );
    const why = siblingFailure(state, named.reviewed);
    return why ? refused(why) : { kind: "resolved" };
  }
  // Every other launch runs as stated. A child inherits the operator's extensions, so a provider one
  // of them registers resolves there as it does here, and the host reports its own error when it
  // does not. Predicting that failure here refused launches that worked.
  return { kind: "resolved" };
}

/** What the guard must write for one child, and what it changed. */
type ChildPlan = {
  /** The corrected model, or undefined when the call's own value is used. */
  model?: string;
  /** The corrected profile, or undefined when the call's own value is used. */
  agent?: string;
  /** The directory this child must run in, or undefined when the call's own value is used. */
  cwd?: string;
  /** The ordinary role the call named, whose own policy binds the level. */
  role?: Role;
  corrections: LaunchCorrection[];
};

function planChild(
  state: RuntimeState,
  stated: string,
  agent: string,
): { kind: "refused"; refusal: Refusal } | { kind: "resolved"; plan: ChildPlan } {
  const model = correctModel(state, stated);
  if (model.kind === "refused") return model;
  // An ordinary role runs ordinary work: a shared model never turns it into a consultation.
  if (model.role && ADVISOR_AGENTS.has(agent))
    return {
      kind: "refused",
      refusal: {
        code: "advisor-mismatch",
        message: `${ROLE_LABELS[model.role]} runs with an ordinary agent profile, never an Advisor profile`,
      },
    };
  const profile = correctAgent(state, model.model, agent, model.advisor, model.advisorSlot);
  if (profile.kind === "refused") return profile;
  return {
    kind: "resolved",
    plan: {
      ...(model.model !== stated ? { model: model.model } : {}),
      ...(profile.agent !== agent ? { agent: profile.agent } : {}),
      ...(model.role ? { role: model.role } : {}),
      corrections: [...model.corrections, ...profile.corrections],
    },
  };
}

const CORRECTION_REASONS: Record<LaunchCorrectionCode, string> = {
  "role-alias": "role name replaced by its exact model",
  "level-added": "the role's thinking level was missing",
  "advisor-profile": "the model belongs to that Advisor",
  "advisor-neutral-cwd":
    "the runtime of this Advisor's provider reads the workspace rules of the directory the child runs in, so this Advisor runs in a neutral one; name absolute paths in its task",
};

/** The field each correction writes: one changes the profile, the rest the model or the directory. */
const CORRECTION_FIELDS: Record<LaunchCorrectionCode, string> = {
  "role-alias": "model",
  "level-added": "model",
  "advisor-profile": "agent",
  "advisor-neutral-cwd": "cwd",
};

/**
 * What the agent is told. It names the corrected field, the role name the call used and the exact
 * value applied, never a task, a path or another string the model sent.
 */
function correctionNote(corrections: readonly LaunchCorrection[]): string {
  const groups = new Map<string, { correction: LaunchCorrection; covered: number[] }>();
  for (const correction of corrections) {
    const key = `${correction.code}\u0000${correction.roleName ?? ""}\u0000${correction.applied}`;
    const group = groups.get(key) ?? { correction, covered: [] };
    if (correction.child !== undefined) group.covered.push(correction.child);
    groups.set(key, group);
  }
  const lines = [...groups.values()].map(({ correction, covered }) => {
    const listed =
      covered.length > 3
        ? `${covered.slice(0, 3).join(", ")} and ${covered.length - 3} more`
        : covered.join(", ");
    const where =
      covered.length === 0 ? "" : covered.length === 1 ? `child ${listed} ` : `children ${listed} `;
    const field = CORRECTION_FIELDS[correction.code];
    const stated = correction.roleName ? ` "${correction.roleName}"` : "";
    return `- ${where}${field}${stated} → "${correction.applied}": ${CORRECTION_REASONS[correction.code]}`;
  });
  return [
    "Delegation policy corrected this subagent call before it ran. The transcript keeps the values you sent.",
    ...lines,
  ].join("\n");
}

/**
 * Checks a `subagent` call against the active policy, before anything launches. It sees only what
 * the call states: the decision to delegate, and launches made inside a workflow script, stay with
 * the main agent. The refusal carries a closed code and the children carry role codes, so the
 * content-free log can record both without reading a task, a path or a message.
 */
export function inspectSubagentLaunch(
  input: unknown,
  state: RuntimeState | undefined,
): SubagentLaunchCheck {
  const allowed = (
    children: readonly LaunchChildRole[] = [],
    launch = true,
    corrections: readonly LaunchCorrection[] = [],
    note?: string,
  ): SubagentLaunchCheck => ({ launch, refusal: undefined, children, corrections, note });
  if (!state || !isRecord(input)) return allowed();
  const delegation = state.effective.intensity !== "off";
  const advisor = isAdvisorEnabled(state.effective);
  if (!delegation && !advisor) return allowed();
  const refuse = (
    code: LaunchRefusalCode,
    why: string,
    children: readonly LaunchChildRole[] = [],
  ): SubagentLaunchCheck => ({
    launch: true,
    refusal: {
      code,
      message: `Launch refused by the delegation policy: ${why}. Nothing was launched.${code === "shared-model-conflict" ? "" : `\n${allowedLines(state, delegation)}`}`,
    },
    children,
    corrections: [],
    note: undefined,
  });

  if (typeof input.action === "string") {
    if (!delegation || !LAUNCH_CARRIERS.some((key) => input[key] !== undefined))
      return allowed([], false);
    const stated = statedChildren(input);
    return refuse(
      "control-with-children",
      "a control action cannot also carry children",
      stated ? childRoles(state, stated) : [],
    );
  }
  // An invalid delegation configuration refuses ordinary children only: a valid Advisor keeps
  // working, as the consultation-only policy block still asks for it.
  const invalid = delegation && hasRuntimeError(state);

  // A script chooses its models in code this policy cannot read, inline or through options.script.
  const script =
    (input.workflow !== undefined && input.workflow !== "parallel") ||
    (isRecord(input.options) && input.options.script !== undefined);
  if (script)
    return delegation
      ? refuse(
          "workflow-script",
          'workflow scripts hide each child\'s model; launch one child, use tasks or chain, or workflow "parallel" with every model stated',
        )
      : allowed();

  const stated = statedChildren(input);
  if (!stated) return refuse("missing-children", "a parallel workflow needs args.tasks");
  const children = childRoles(state, stated);
  const correct = (state.launchCorrection ?? DEFAULT_LAUNCH_CORRECTION_MODE) === "correct";

  // The whole call is checked and corrected in memory first: nothing is written until every child
  // passes, so a refused call never leaves a half-corrected input behind.
  const plans: ChildPlan[] = [];
  for (const [index, child] of stated.children.entries()) {
    if (!child.entry)
      return refuse("invalid-child", `child ${index + 1} is not an object`, children);
    const label = stated.children.length > 1 ? `child ${index + 1}: ` : "";
    const agent = typeof child.entry.agent === "string" ? child.entry.agent : "";
    const isAdvisorAgent = ADVISOR_AGENTS.has(agent);
    if (!isAdvisorAgent && !delegation) {
      plans.push({ corrections: [] });
      continue;
    }
    if (!isAdvisorAgent && invalid)
      return refuse(
        "invalid-config",
        `${label}the delegation configuration is invalid; fix it in /delegate before launching`,
        children,
      );
    if (typeof child.model !== "string" || !child.model.trim())
      return refuse(
        "missing-model",
        `${label}no model was given; state the exact role model, never an inherited default`,
        children,
      );
    const plan = correct
      ? planChild(state, child.model.trim(), agent)
      : { kind: "resolved" as const, plan: { corrections: [] } };
    if (plan.kind === "refused")
      return refuse(plan.refusal.code, `${label}${plan.refusal.message}`, children);
    const model = plan.plan.model ?? child.model.trim();
    const corrected = plan.plan.agent ?? agent;
    const { base, level } = splitModel(model);
    const why = plan.plan.role
      ? checkNamedRole(state, plan.plan.role, level)
      : ADVISOR_AGENTS.has(corrected)
        ? checkAdvisorChild(state, corrected, base, level)
        : checkOrdinaryChild(state, base, level);
    if (why) return refuse(why.code, `${label}${why.message}`, children);
    // After the model and role checks, so a model no role uses still reports `wrong-model`. Only a
    // named packaged profile is checked against the model's provider; nothing is rewritten here.
    const providerPlan = providerProfilePlan(state, base, corrected);
    if (providerPlan.kind === "refused")
      return refuse(providerPlan.refusal.code, `${label}${providerPlan.refusal.message}`, children);
    const profile = plan.plan.agent ?? corrected;
    // An Advisor receives the brief the extension writes, never the conversation: a child that asks
    // the host to branch this session would send it to the Advisor's provider, which the policy and
    // the documentation say never happens. The check reads the profile this child will actually run
    // with — after correction, not the one the call stated — because a role alias or an Advisor model
    // turns an ordinary profile into an Advisor one. The configuration refusals above come first, so
    // an Advisor that is off or mismatched still reports its real cause.
    if (ADVISOR_AGENTS.has(profile) && forksThisChild(input, child.entry))
      return refuse(
        "advisor-fork-context",
        `${label}an Advisor runs in fresh context with its brief; remove context "fork" from this call`,
        children,
      );
    // The runtime behind an admitted provider reads the workspace rules of the directory the child
    // runs in, so those profiles run in the neutral directory this session created instead of the
    // project. It is written whatever the call stated and whatever the correction mode is, because it
    // corrects nothing the caller did wrong; and a profile that must run there is refused rather than
    // launched in the project when this session has no such directory. The causes above come first, so
    // a call with another defect still reports that one.
    if (usesNeutralAdvisorWorkspace(profile)) {
      const neutral = state.advisorCwd;
      if (neutral === undefined)
        return refuse(
          "advisor-neutral-cwd-unavailable",
          `${label}an Advisor of this provider runs outside the project, and this session has no neutral directory to run it in; reload the session and retry`,
          children,
        );
      if (child.entry.cwd !== neutral) {
        plan.plan.cwd = neutral;
        plan.plan.corrections.push({ code: "advisor-neutral-cwd", applied: neutral });
      }
    }
    plans.push(plan.plan);
  }

  // Apply. A repeated stated model must resolve to one value, and the call's shared top-level model
  // is written once for every child that inherits it.
  const corrections: LaunchCorrection[] = [];
  const written = new Map<string, string>();
  for (const [index, plan] of plans.entries()) {
    const child = stated.children[index]!;
    if (plan.model !== undefined) {
      const previous = written.get(child.model!);
      if (previous !== undefined && previous !== plan.model)
        return refuse(
          "shared-model-conflict",
          "children stating the same model resolve to different values; state each child's exact model",
          children,
        );
      written.set(child.model!, plan.model);
      if (child.sharedModel) input.model = plan.model;
      else child.entry!.model = plan.model;
      child.model = plan.model;
    }
    if (plan.agent !== undefined) child.entry!.agent = plan.agent;
    if (plan.cwd !== undefined) child.entry!.cwd = plan.cwd;
    // A single-child call needs no index, and a shared model belongs to the call, not to a child.
    corrections.push(
      ...plan.corrections.map((correction) =>
        child.sharedModel || stated.children.length === 1
          ? correction
          : { ...correction, child: index + 1 },
      ),
    );
  }
  if (!corrections.length) return allowed(children);
  const resolvedRoles = childRoles(state, stated).map((role, index) => plans[index]?.role ?? role);
  return allowed(resolvedRoles, true, corrections, correctionNote(corrections));
}

/**
 * Refuses a `subagent` call that does not follow the active policy, before anything launches.
 * Returns the refusal reason, or undefined to allow; `inspectSubagentLaunch` adds the code and the
 * role of each child.
 */
export function checkSubagentLaunch(
  input: unknown,
  state: RuntimeState | undefined,
): string | undefined {
  return inspectSubagentLaunch(input, state).refusal?.message;
}
