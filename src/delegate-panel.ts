import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { advisorProfile } from "./advisor-executor.ts";
import { isPackagedAdmission, REVIEWED_PACKAGE } from "./advisor-provider-extension.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  fuzzyFilter,
  Input,
  matchesKey,
  type TUI,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { configuredAdvisors, isThinkingLevelName, resolveDelegateState } from "./config.ts";
import {
  admissionFor,
  type ProviderAdmissions,
  RESERVED_PROVIDER,
  sameAdmissions,
} from "./provider-admissions.ts";
import type { ProviderPackage } from "./provider-package.ts";
import {
  DEFAULT_LAUNCH_CORRECTION_MODE,
  LAUNCH_CORRECTION_MODES,
  type LaunchCorrectionMode,
  type LaunchCorrectionSaveResult,
} from "./launch-correction-mode.ts";
import {
  type AdvisorLevel,
  type AdvisorLevelSaveResult,
  DEFAULT_ADVISOR_LEVEL,
} from "./advisor-level.ts";
import { formatModelRef, isAdvisorEnabled } from "./runtime.ts";
import { buildPolicyPreview } from "./prompt.ts";
import {
  ADVISOR_LAUNCH_MODES,
  type AdvisorLaunch,
  ADVISOR_MODES,
  type AdvisorMode,
  CONTEXT_SHUNT_MODES,
  type ContextShuntSettings,
  CURRENT_SCHEMA_VERSION,
  type EffectiveContextShunt,
  type EffectiveDelegateState,
  type GlobalDefaults,
  INTENSITIES,
  type AdvisorSetting,
  type Intensity,
  type ModelConfigKey,
  type ModelRef,
  type ModelRole,
  type OptionalRoleEntryKey,
  optionalRoleEntryKeys,
  type OptionalRoleFamily,
  OPTIONAL_ROLE_FAMILIES,
  PREFERENCES,
  emptyRoleEntries,
  type Preference,
  ROLE_LABELS,
  type RoleEntries,
  type SessionDelegateState,
  type SessionThinkingSettings,
  type ThinkingLevelName,
  type ThinkingPolicy,
} from "./types.ts";
import { copyRoleEntries, sameRoleEntries, type RoleEntriesSaveResult } from "./role-entries.ts";
import { trimAdvisorRead, type AdvisorReadSaveResult } from "./advisor-read-mode.ts";
import { trimAdvisorFilter, type AdvisorFilterSaveResult } from "./advisor-filter-mode.ts";
import {
  defaultGuardMode,
  type GuardMode,
  type GuardModeSaveResult,
  type GuardReviewerMode,
  sameGuardMode,
} from "./guard-mode.ts";

const USE_GLOBAL_DEFAULT = "Use global default";
const DISABLE_FOR_SESSION = "Disable for this session";
const REMOVE_ENTRY = "Remove entry (global)";
const UNSET_FOR_SESSION = "Unset for this session (no policy)";
const FIXED_LEVEL = "Fixed level…";
const RANGE_LEVELS = "Range (min–max)…";

const FIELD_IDS = [
  "intensity",
  "preference",
  "small",
  "medium",
  "large",
  "uiDesign",
  "uiDesign2",
  "uiDesign3",
  "vision",
  "vision2",
  "vision3",
  "writing",
  "writing2",
  "writing3",
  "contextShunt",
  "contextAdvanced",
  "thinkingSmall",
  "thinkingMedium",
  "thinkingLarge",
  "thinkingUiDesign",
  "advisorMode",
  "advisorLaunch",
  "advisor",
  "advisor2",
  "advisor3",
  "advisorLevel",
  "guardConsult",
  "guardReviewerModel",
  "guardReviewerMode",
  "launchCorrection",
] as const;
type DelegateField = (typeof FIELD_IDS)[number];
/** Guard settings that live in the same user-scope companion as the consult switch. */
const GUARD_FIELDS = ["guardConsult", "guardReviewerModel", "guardReviewerMode"] as const;
type GuardField = (typeof GUARD_FIELDS)[number];
function isGuardField(field: string): field is GuardField {
  return (GUARD_FIELDS as readonly string[]).includes(field);
}
const THINKING_FIELDS = [
  "thinkingSmall",
  "thinkingMedium",
  "thinkingLarge",
  "thinkingUiDesign",
] as const;
type ThinkingField = (typeof THINKING_FIELDS)[number];
/** Roles with a configurable thinking policy; Advisor thinking is chosen per launch. */
type ThinkingKey = ModelRole | "uiDesign";
/** Advisor rows follow list order; each row also carries that entry's provider profile. */
const ADVISOR_FIELDS = ["advisor", "advisor2", "advisor3"] as const;
type AdvisorField = (typeof ADVISOR_FIELDS)[number];
/**
 * Optional-role entries are rows of their own. They are global, like the other sidecar settings,
 * because the entry lists live in `delegation-policy.roles.json` rather than in the session.
 */
const ENTRY_FIELDS = [
  "uiDesign2",
  "uiDesign3",
  "vision",
  "vision2",
  "vision3",
  "writing",
  "writing2",
  "writing3",
] as const;
type EntryField = (typeof ENTRY_FIELDS)[number];
type ModelField = ThinkingKey | AdvisorField | EntryField;
/**
 * The reviewer's model reuses the role picker, but it stages no session value: it belongs to the
 * guard companion, in user scope, like the two rows around it.
 */
type PanelModelField = ModelField | "guardReviewerModel";
const ENTRY_FIELD_KEYS: Record<EntryField, OptionalRoleEntryKey> = {
  uiDesign2: "uiDesign2",
  uiDesign3: "uiDesign3",
  vision: "vision",
  vision2: "vision2",
  vision3: "vision3",
  writing: "writing",
  writing2: "writing2",
  writing3: "writing3",
};
function isEntryField(field: string): field is EntryField {
  return (ENTRY_FIELDS as readonly string[]).includes(field);
}
function entryKeyOf(field: EntryField): OptionalRoleEntryKey {
  return ENTRY_FIELD_KEYS[field];
}
function entryFamilyOf(key: OptionalRoleEntryKey): OptionalRoleFamily {
  return OPTIONAL_ROLE_FAMILIES.find((family) => key.startsWith(family)) ?? "vision";
}
/**
 * The row that must already be configured before this one can appear. `vision` has none: the family
 * has to be startable from the panel, and its first entry is not backed by a document key.
 */
const ENTRY_FIELD_PARENT: Record<EntryField, EntryField | "uiDesign" | "always"> = {
  uiDesign2: "uiDesign",
  uiDesign3: "uiDesign2",
  vision: "always",
  vision2: "vision",
  vision3: "vision2",
  writing: "always",
  writing2: "writing",
  writing3: "writing2",
};
const THINKING_FIELD_KEYS: Record<ThinkingField, ThinkingKey> = {
  thinkingSmall: "small",
  thinkingMedium: "medium",
  thinkingLarge: "large",
  thinkingUiDesign: "uiDesign",
};
function isAdvisorField(field: string): field is AdvisorField {
  return (ADVISOR_FIELDS as readonly string[]).includes(field);
}
function advisorIndex(field: AdvisorField): number {
  return ADVISOR_FIELDS.indexOf(field);
}
function isThinkingField(field: string): field is ThinkingField {
  return (THINKING_FIELDS as readonly string[]).includes(field);
}
function isDelegateField(item: string): item is DelegateField {
  return (FIELD_IDS as readonly string[]).includes(item);
}
type EnumField = "intensity" | "preference" | "contextShunt" | "advisorMode" | "advisorLaunch";
type PanelAction = "apply" | "save-defaults" | "reset" | "cancel";
type SettingsItem = DelegateField | PanelAction;
const ADVANCED_FIELDS = [
  "readerEnabled",
  "readerRole",
  "answerMaxBytes",
  "fullReadLines",
  "fullReadBytes",
  "targetedReadLines",
  "targetedReadBytes",
  "exceptionPatterns",
  "delegationHintPatterns",
  "resetContextShunt",
  "back",
] as const;
type AdvancedField = (typeof ADVANCED_FIELDS)[number];
const LIMIT_FIELDS = [
  "fullReadLines",
  "fullReadBytes",
  "targetedReadLines",
  "targetedReadBytes",
] as const;
type LimitField = (typeof LIMIT_FIELDS)[number];
type EditableAdvancedField = Exclude<
  AdvancedField,
  "readerEnabled" | "readerRole" | "resetContextShunt" | "back"
>;

function isLimitField(field: AdvancedField | EditableAdvancedField): field is LimitField {
  return (LIMIT_FIELDS as readonly string[]).includes(field);
}

type PanelMode =
  | { kind: "settings" }
  | { kind: "enum"; field: EnumField; selected: number }
  | { kind: "correction"; selected: number }
  | { kind: "nudge"; selected: number }
  | { kind: "provider"; index: number; selected: number }
  | { kind: "advisor-read"; index: number; selected: number }
  | { kind: "extension"; index: number; provider: string; selected: number }
  | { kind: "model"; field: PanelModelField; selected: number; query: string }
  | { kind: "advanced"; selected: number }
  | { kind: "advanced-reader-enabled"; selected: number }
  | { kind: "advanced-reader-role"; selected: number }
  | { kind: "advanced-input"; field: EditableAdvancedField }
  | { kind: "thinking"; field: ThinkingField; selected: number }
  | {
      kind: "thinking-level";
      field: ThinkingField;
      target: "fixed" | "min" | "max";
      selected: number;
      minimum?: ThinkingLevelName;
    }
  | { kind: "continuity"; selected: number }
  | { kind: "guard-consult"; selected: number }
  | { kind: "guard-reviewer-mode"; selected: number }
  | { kind: "guard-reviewer-notice"; text: string }
  | { kind: "guard-reviewer-confirm"; text: string; model: string; previous: GuardReviewerMode }
  | { kind: "global-write-confirm"; purpose: GlobalWritePurpose; text: string }
  | { kind: "discard-confirm"; selected: number };

/** Which staged action is waiting behind the confirmation that names the global files it writes. */
type GlobalWritePurpose = "apply" | "save-defaults";

type ThinkingAction = "inherit" | "unset" | "fixed" | "range";
type ThinkingChoice = { label: string; description: string; action: ThinkingAction };

type ModelChoice =
  | { kind: "global"; key: "global"; label: string; description?: string }
  | { kind: "disabled"; key: "disabled"; label: string; description?: string }
  /** A per-Advisor switch offered beside the models: it changes no model, so it is never a model. */
  | { kind: "advisor-filter"; key: "advisor-filter"; label: string; description?: string }
  | {
      kind: "model";
      key: string;
      label: string;
      description?: string;
      reference: ModelRef;
    };

export type DelegatePanelResult = "applied" | "cancelled";

/**
 * `unchanged` means this save left the previous global files in place; `partial` means it could not
 * complete or confirm the pair, so the delegation file and the Advisor companion may disagree.
 */
export type SaveDefaultsOutcome =
  | { kind: "saved"; defaults: GlobalDefaults }
  | { kind: "unchanged" }
  | { kind: "partial"; defaults?: GlobalDefaults; diagnostics?: string[] };

export interface DelegatePanelOptions {
  tui: TUI;
  theme: Theme;
  global: GlobalDefaults;
  session: SessionDelegateState;
  candidates: Model<Api>[];
  diagnostics: string[];
  hasRuntimeError: boolean;
  hasAdvisorError?: boolean;
  onApply: (draft: SessionDelegateState) => Promise<boolean>;
  onSaveDefaults: (draft: SessionDelegateState) => Promise<SaveDefaultsOutcome>;
  onDone: (result: DelegatePanelResult) => void;
  /**
   * The global files an Apply wrote, so the notification that follows the closed panel names them
   * instead of reporting only the session branch it also wrote.
   */
  onApplied?: (savedFiles: readonly string[]) => void;
  /** Global provider-extension admissions; Apply and Save both store a changed set. */
  admissions?: ProviderAdmissions;
  /** One flag per Advisor slot: whether that Advisor may open the files its brief names. */
  advisorRead?: boolean[];
  /** Stores the global reading flags; Apply and Save both write a changed set before their step. */
  onSaveAdvisorRead?: (read: boolean[]) => Promise<AdvisorReadSaveResult>;
  /** One flag per Advisor slot: whether the user flagged that Advisor's model with a content filter. */
  advisorFilter?: boolean[];
  /** Stores the global flags; Apply and Save both write a changed set before their step. */
  onSaveAdvisorFilter?: (filters: boolean[]) => Promise<AdvisorFilterSaveResult>;
  /** Optional-role entry lists; absent means none configured. Apply and Save write a change. */
  roleEntries?: RoleEntries;
  /** Stores the global entry lists; Apply and Save both write a changed set before their step. */
  onSaveRoleEntries?: (entries: RoleEntries) => Promise<RoleEntriesSaveResult>;
  /** Global launch correction mode; absent means `correct`. */
  launchCorrection?: LaunchCorrectionMode;
  /** Stores the global mode; Apply and Save both write a changed value before their own step. */
  onSaveLaunchCorrection?: (mode: LaunchCorrectionMode) => Promise<LaunchCorrectionSaveResult>;
  /** Global Advisor nudge level as the companion holds it; absent means the file sets none. */
  advisorLevel?: AdvisorLevel;
  /** The companion is unreadable or invalid, so the shown level is a suspension, not a choice. */
  advisorLevelInvalid?: boolean;
  /** Stores the global nudge level; Apply and Save both write a changed value first. */
  onSaveAdvisorLevel?: (level: AdvisorLevel) => Promise<AdvisorLevelSaveResult>;
  /** User scope only, as the guard companion holds it: the consult switch and the reviewer. */
  guardMode?: GuardMode;
  /** The guard companion is unreadable or invalid, so all three rows show the defaults. */
  guardModeInvalid?: boolean;
  /** Stores the guard settings; Apply and Save both write a changed value before their own step. */
  onSaveGuardMode?: (mode: GuardMode) => Promise<GuardModeSaveResult>;
  /** "provider/id" of the host's main model: it is never offered as the reviewer. */
  mainModel?: string;
  /** The level this session runs, so the guard rows can say they are idle outside `guard`. */
  effectiveLevel?: AdvisorLevel;
  /**
   * Why the reviewer's configured model cannot run here. The picker lists only the models this host
   * can already use, so this row speaks about a model the picker does not offer.
   */
  reviewerModelIssue?: (model: string) => ReviewerModelIssue | undefined;
  /** Installed user packages that pass the identity check, offered as provider extensions. */
  extensionCandidates?: readonly ProviderPackage[];
  /** Providers that an extension registered in this session; only these offer the step. */
  extensionProviders?: readonly string[];
  onSaveAdmissions?: (admissions: ProviderAdmissions) => Promise<boolean>;
  /** One bounded line describing this session's Advisor threads, read without a lock. */
  continuityStatus?: () => Promise<string>;
  /** Reconcile unresolved turns with public terminal proof; returns a message for the panel. */
  onRecoverContinuity?: () => Promise<{ message: string; type: "info" | "error" }>;
  /** Abandon threads, refused while any turn may still be live. */
  onResetContinuity?: () => Promise<{ message: string; type: "info" | "error" }>;
}

export const PANEL_ACTIONS: readonly PanelAction[] = ["apply", "save-defaults", "reset", "cancel"];
const CONTINUITY_ACTIONS = ["status", "recover", "reset"] as const;
type ContinuityAction = (typeof CONTINUITY_ACTIONS)[number];
const CONTINUITY_LABELS: Record<ContinuityAction, string> = {
  status: "Show Advisor continuity status",
  recover: "Reconcile a possibly live turn with the host",
  reset: "Reset Advisor threads (only the turns nothing can prove)",
};
const CONTINUITY_DESCRIPTION =
  "Advisor continuity is private to this extension: the journal, the lock and the per-turn answer files are never edited by hand. Recover asks the host for terminal proof of each unresolved turn, and a consultation does the same before it starts. Reset abandons only the turns that never returned a run id and that no evidence resolves, and refuses while a run may be live or a record holds a run id it cannot settle.";
const PROVIDER_CHOICES = [
  "Standard profile (no provider extension)",
  "Anthropic auth package (explicit opt-in)",
] as const;
const PROVIDER_DESCRIPTION =
  "Standard uses the ordinary Advisor profile. Anthropic auth uses a separate pair of profiles that load the installed managed-user pi-anthropic-auth package with its normal configuration, startup hook and account diagnostic command; its tool-free profile adds no model tools. The model is unchanged. No version is compared, and a missing or unconfirmed package disables only this Advisor.";

const EXTENSION_STANDARD = "Standard profile (no provider extension)";
/** What the reading step promises for the plain profile: one tool, and nothing else loaded. */
const ADVISOR_READ_DESCRIPTION =
  "The reading profile has one tool, read, and no shell, write, network or extensions.";
/**
 * The same question for a slot whose provider is served by an installed package, admitted or
 * Anthropic's opt-in. The package still loads, so the honest statement is the Pi tool list plus the
 * fixed rule, never "no extensions". The list is what the profile declares: the provider decides
 * whether the child gets it or its own tools instead, which is why the fixed rule, not the list, is
 * what forbids a write.
 */
const ADVISOR_READ_PACKAGE_DESCRIPTION =
  "This slot runs the profile that loads its provider's installed package and declares read as its only Pi tool. The provider's native tools stay outside that list and may be the ones it gets, so only the fixed rule stops it from changing a file.";
function extensionDescription(provider: string): string {
  return `An Advisor child loads no extension of its own, so a ${provider} model that an extension supplies only works once you admit that extension here. The admitted package runs as trusted code in every ${provider} Advisor, in every session, and only its installed identity is checked, in this session. One packaged profile loads one package, ${REVIEWED_PACKAGE.package}, and nothing compares its version: updating that package needs no release of this extension. Admitting a different one reports that Advisor as an error instead of serving it. Apply and Save both store this choice globally; Standard removes it.`;
}

const FIELD_LABELS: Record<DelegateField, string> = {
  intensity: "Intensity",
  preference: "Preference",
  small: "Small model",
  medium: "Medium model",
  large: "Large model",
  uiDesign: "Visual Design",
  // Entry rows and the four sidecar settings live in a user-scope file only, so the row says so
  // before it is focused: the hint line is not enough when the list itself mixes both scopes.
  uiDesign2: "Visual Design 2 · global",
  uiDesign3: "Visual Design 3 · global",
  vision: "Vision · global",
  vision2: "Vision 2 · global",
  vision3: "Vision 3 · global",
  writing: "Writing · global",
  writing2: "Writing 2 · global",
  writing3: "Writing 3 · global",
  contextShunt: "Context protection",
  contextAdvanced: "Context advanced",
  thinkingSmall: "Small thinking",
  thinkingMedium: "Medium thinking",
  thinkingLarge: "Large thinking",
  thinkingUiDesign: "Visual Design thinking",
  advisor: "Advisor 1",
  advisor2: "Advisor 2",
  advisor3: "Advisor 3",
  advisorLaunch: "Advisor launch",
  advisorMode: "Advisor mode",
  advisorLevel: "Advisor nudge · global",
  guardConsult: "Guard consult first · global",
  guardReviewerModel: "Guard reviewer model · global",
  guardReviewerMode: "Guard reviewer mode · global",
  launchCorrection: "Launch correction · global",
};

/**
 * The level is global here, so the hint and the picker say the same thing: how hard the policy
 * pushes, and where a session or per-model override is set instead of this file.
 */
const NUDGE_DESCRIPTION =
  "How hard the policy pushes the main agent to consult Advisors. Global for every session; /delegate advisor level sets a session or per-model override.";

/** One alignment column for every field value, wide enough for the longest label. */
const SETTINGS_LABEL_WIDTH = Math.max(
  16,
  ...FIELD_IDS.map((field) => visibleWidth(FIELD_LABELS[field]) + 1),
);

const FIELD_DESCRIPTIONS: Record<DelegateField, string> = {
  intensity: "When delegation is worth considering.",
  preference: "Tie-break only; task fit decides the role first.",
  small: "Bounded, planned, and verifiable execution.",
  medium: "Planning, ambiguity, synthesis, and coordination.",
  large: "Exceptional unblocker for persistent hard problems.",
  uiDesign: "Design, assets, and bounded presentation work; no app behavior.",
  uiDesign2:
    "Second model for the same work; global, and its thinking policy lives in delegation-policy.roles.json.",
  uiDesign3:
    "Third model for the same work; global, and its thinking policy lives in delegation-policy.roles.json.",
  vision:
    "Reads images the user chose a model for; global, and its thinking policy lives in the roles file.",
  vision2:
    "Second Vision entry; global, and its thinking policy lives in delegation-policy.roles.json.",
  vision3:
    "Third Vision entry; global, and its thinking policy lives in delegation-policy.roles.json.",
  writing: "Models the user chose for text other people read; public prose and microcopy only.",
  writing2:
    "Second Writing entry; global, and its thinking policy lives in delegation-policy.roles.json.",
  writing3:
    "Third Writing entry; global, and its thinking policy lives in delegation-policy.roles.json.",
  contextShunt: "Off, observe, or enforce bounded context protection.",
  contextAdvanced:
    "Reader role, limits, and path patterns; each value can inherit from global defaults.",
  thinkingSmall:
    "Unset, one fixed level, or an inclusive range; levels come from the role's model.",
  thinkingMedium:
    "Unset, one fixed level, or an inclusive range; levels come from the role's model.",
  thinkingLarge:
    "Unset, one fixed level, or an inclusive range; levels come from the role's model.",
  thinkingUiDesign:
    "Unset, one fixed level, or an inclusive range; levels come from the role's model.",
  advisorMode:
    "On works independently of delegation; off disables advice; with-delegation preserves legacy behavior. Consultations may incur cost.",
  advisor:
    "First advice model; executes no work. Anthropic models also ask for the profile. Thinking is automatic. Removing it removes every advisor.",
  advisor2:
    "Optional model consulted alongside Advisor 1. Disable removes it; any later advisor moves up.",
  advisor3:
    "Optional model consulted alongside the others; each advisor adds a consultation at every checkpoint.",
  advisorLaunch:
    "Role asks the main agent to launch; tool uses explicit consult_advisor. Neither launches from hooks.",
  advisorLevel: NUDGE_DESCRIPTION,
  guardConsult:
    "Holds the first change of every guard task until an Advisor consultation answers. Strict and the other levels are not affected.",
  guardReviewerModel:
    "A second opinion that may refuse one call. It runs no tool, lifts no rule and changes no permission.",
  guardReviewerMode:
    "Observing records what it would refuse. Enforcing refuses that call until an Advisor answer covers it.",
  launchCorrection:
    "Global for every session; Apply or Save stores it. Block refuses the launches the check would correct, to measure the original behavior.",
};

/**
 * What choosing a reviewer model tells the user, once, at the moment of choosing: what travels, what
 * never does, what it costs and what it is not. The same text is in the wiki.
 */
function guardReviewerDisclosure(model: string): string {
  // The caveat opens the text: on a short terminal the tail is the first thing the notice loses.
  return `The guard reviewer is a second opinion, not a sandbox. It checks each change before it runs. For every change it sends your messages in this branch, the pending call's path and the start of the new content or the command, and the heads of the last 12 calls to ${model}, using that provider's own credentials. It never sends tool output, the agent's own text or this project's instruction files. One review is one small model call, and a block pays for one more. Observing records what it would refuse and never delays or refuses the call.`;
}

/**
 * What switching to `enforce` means, stated where the switch is made. It names the model that stays
 * in `enforce` and says how to decline, because the mode is already staged behind this screen.
 */
function guardReviewerEnforceConfirm(model: string): string {
  return `Enforcing means a change the reviewer blocks is not run: the agent has to find another way that stays within what you asked, or consult you. An Advisor answer covers that tool and that target for 3 calls, and 3 refused changes in a row stop every change of the task until you write again. When the reviewer cannot answer, an edit inside the working directory runs unreviewed and everything else waits for an Advisor answer. Some blocks will be wrong. You can return to observe at any time. Enter or Space keeps ${model} in enforce, and Esc or Ctrl+C keeps the previous mode.`;
}
const GUARD_REVIEWER_MODE_DESCRIPTION =
  "Observing records what the reviewer would have refused and runs every call. Enforcing refuses the call until an Advisor answer covers it. It never lifts a rule only you can allow and it changes no permission of the host. Only a model that exists here with a configured credential can enforce.";
/** Offered in this order: Enter keeps the mode that blocks nothing, and enforce is the deliberate step. */
const GUARD_REVIEWER_MODE_CHOICES = [
  "observe: record what it would refuse, and run every call",
  "enforce: refuse that call until the agent consults the Advisor",
] as const;
/** What a confirmation says when its file list would be cut off: nothing it cannot state whole. */
const GLOBAL_CONFIRM_RESIZE =
  "The files this would write do not fit on this screen. Resize the terminal to read them, or press Esc to keep editing.";

const GUARD_REVIEWER_NONE = "None";
const GUARD_REVIEWER_NONE_DESCRIPTION = "rules only, no reviewer calls";

/** Why a configured reviewer cannot run, in the words the rows use. */
type ReviewerModelIssue = "no-credential" | "unavailable";

/** The reason a mode switch is refused, so the row never claims a reviewer that cannot act. */
function reviewerRefusalText(blocker: "no-model" | "main-model" | ReviewerModelIssue): string {
  switch (blocker) {
    case "no-model":
      return "No reviewer model is set, so there is nothing to switch on. Choose a model first.";
    case "main-model":
      return "The reviewer cannot be the main model. Choose another model.";
    case "no-credential":
      return "That model has no configured credential here, so the reviewer cannot run. Choose another model.";
    case "unavailable":
      return "That model is not available in this session, so the reviewer cannot run. Choose another model.";
  }
}

const GUARD_CONSULT_DESCRIPTION =
  "Global for every session, not a session setting: Apply or Save stores it in delegation-policy.guard.json. When it is on, a guard task starts held, so its first change waits for an Advisor consultation that answers, and the guard count applies after it. Strict is unchanged, and with no valid Advisor and launcher nothing is held.";
/** Offered in this order: Enter keeps the default, and the hold is the deliberate choice. */
const GUARD_CONSULT_CHOICES = [
  "off — hold nothing before the first change (default)",
  "on — hold the first change of every guard task until a consultation answers",
] as const;

const CORRECTION_DESCRIPTION =
  "Global for every session, not a session setting: Apply or Save stores it in delegation-policy.launch-correction.json. Correct is the default; block is a measurement mode that refuses the launches the check would correct, keeping the pre-correction behavior.";
const CORRECTION_CHOICES: Record<LaunchCorrectionMode, string> = {
  correct: "correct — fix the launch and tell the agent what was applied",
  block: "block — refuse those launches and measure the original behavior",
};
/** Offered in this order: the default first, so Enter keeps it, and the silent level last. */
const NUDGE_LEVELS: readonly AdvisorLevel[] = ["standard", "strict", "guard", "off"];
const NUDGE_CHOICES: Record<AdvisorLevel, string> = {
  standard:
    "standard: the written rules and a short note every few tool results. It holds nothing unless a prompt starts with ?? (default)",
  guard:
    "guard: its own rules first, then the same count as strict. With consult-before-first-change on, every guard task starts held",
  strict:
    "strict: warns after a few changes with no consultation, then holds every change until an Advisor answers. Reading always works",
  off: "off: only the written rules, with no note. It holds nothing unless a prompt starts with ??",
};

/**
 * The ContextShunt values a document carries, so two resolved states compare by what a save would
 * write and not by where each value came from.
 */
function shuntShape(context: EffectiveContextShunt): unknown {
  return {
    mode: context.configuredMode,
    readerEnabled: context.readerEnabled,
    readerRole: context.readerRole,
    answerMaxBytes: context.answerMaxBytes,
    limits: context.limits,
    exceptionPatterns: context.exceptionPatterns,
    delegationHintPatterns: context.delegationHintPatterns,
  };
}

/** A spoken list: "a", "a and b", "a, b and c". */
function joinNames(names: readonly string[]): string {
  const last = names[names.length - 1] ?? "";
  return names.length <= 1 ? last : `${names.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * The global steps this editor stored, named for a later message. A step is listed only after its
 * write was confirmed, so the clause describes what is on disk and never promises a rollback.
 */
export function savedClause(saved: readonly string[]): string {
  if (!saved.length) return "";
  const list = joinNames(saved);
  return ` ${list.charAt(0).toUpperCase()}${list.slice(1)} ${saved.length === 1 ? "was" : "were"} saved.`;
}

/**
 * The files each global step writes, in the order the steps run. A confirmation names the shared
 * files before anything is written, so the panel keeps their names in one place instead of
 * re-deriving them at each step.
 */
type GlobalStep =
  | "admissions"
  | "advisorRead"
  | "advisorFilter"
  | "roleEntries"
  | "advisorLevel"
  | "guardMode"
  | "launchCorrection";
const GLOBAL_STEP_FILES: Record<GlobalStep, string> = {
  admissions: "delegation-policy.provider-extensions.json",
  advisorRead: "delegation-policy.advisor-read.json",
  advisorFilter: "delegation-policy.advisor-filters.json",
  roleEntries: "delegation-policy.roles.json",
  advisorLevel: "delegation-policy.advisor-level.json",
  guardMode: "delegation-policy.guard.json",
  launchCorrection: "delegation-policy.launch-correction.json",
};

function correctionFailureText(result: LaunchCorrectionSaveResult): string {
  return result === "unknown-state"
    ? "Launch correction file is unreadable or invalid; fix or remove delegation-policy.launch-correction.json, then retry."
    : "Could not save the launch correction mode.";
}

function advisorReadFailureText(result: AdvisorReadSaveResult): string {
  return result === "unknown-state"
    ? "Advisor reading file is unreadable or invalid; fix or remove delegation-policy.advisor-read.json, then retry."
    : "Could not save the Advisor reading flags.";
}

function advisorFilterFailureText(result: AdvisorFilterSaveResult): string {
  return result === "unknown-state"
    ? "Advisor content-filter file is unreadable or invalid; fix or remove delegation-policy.advisor-filters.json, then retry."
    : "Could not save the Advisor content-filter flags.";
}

/** A sidecar this editor has no writer for: the edit is refused instead of being staged and lost. */
function noWriterText(file: string): string {
  return `No writer for ${file} is configured in this editor, so the change was not made.`;
}

function roleEntriesFailureText(result: RoleEntriesSaveResult): string {
  return result === "unknown-state"
    ? "Optional role entries file is unreadable or invalid; fix or remove delegation-policy.roles.json, then retry."
    : "Could not save the optional role entries.";
}

function guardModeFailureText(result: GuardModeSaveResult): string {
  return result === "unknown-state"
    ? "Guard settings file is unreadable or invalid; fix or remove delegation-policy.guard.json, then retry."
    : "Could not save the guard settings.";
}

/** What a saved guard companion holds, for the message that names it without denying the write. */
function guardModeSummary(mode: GuardMode): string {
  const reviewer =
    mode.reviewer.model === null ? "off" : `${mode.reviewer.model} ${mode.reviewer.mode}`;
  return `the guard settings (consult ${mode.consultBeforeFirstChange ? "on" : "off"}, reviewer ${reviewer})`;
}

function advisorLevelFailureText(result: AdvisorLevelSaveResult): string {
  return result === "unknown-state"
    ? "Advisor nudge level file is unreadable or invalid; fix or remove delegation-policy.advisor-level.json, then retry."
    : "Could not save the Advisor nudge level.";
}

const ACTION_LABELS: Record<PanelAction, string> = {
  apply: "Apply changes",
  "save-defaults": "Save effective configuration as defaults",
  reset: "Reset draft to off",
  cancel: "Cancel",
};

function cloneSession(value: SessionDelegateState): SessionDelegateState {
  return structuredClone(value);
}

/**
 * One Advisor entry by value. A stored entry is a plain object, so an order of keys that differs
 * between the branch and the file is not a difference in what the role launches.
 */
function sameAdvisorSetting(
  left: AdvisorSetting | undefined,
  right: AdvisorSetting | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    (left.providerExtension ?? "") === (right.providerExtension ?? "")
  );
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.provider === right.provider && left.model === right.model;
}

function sameThinkingPolicy(
  left: ThinkingPolicy | null | undefined,
  right: ThinkingPolicy | null | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if ("level" in left || "level" in right)
    return "level" in left && "level" in right && left.level === right.level;
  return left.min === right.min && left.max === right.max;
}

function sameThinking(
  left: SessionThinkingSettings | undefined,
  right: SessionThinkingSettings | undefined,
): boolean {
  const keys = new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})]);
  return [...keys].every((key) =>
    sameThinkingPolicy(left?.[key as ModelConfigKey], right?.[key as ModelConfigKey]),
  );
}

function thinkingSummary(policy: ThinkingPolicy): string {
  return "level" in policy ? policy.level : `${policy.min}..${policy.max}`;
}

export function sameSessionState(left: SessionDelegateState, right: SessionDelegateState): boolean {
  return (
    left.intensity === right.intensity &&
    left.advisorMode === right.advisorMode &&
    left.advisorLaunch === right.advisorLaunch &&
    JSON.stringify(left.advisors) === JSON.stringify(right.advisors) &&
    left.preference === right.preference &&
    sameModel(left.small, right.small) &&
    sameModel(left.medium, right.medium) &&
    sameModel(left.large, right.large) &&
    sameModel(left.uiDesign, right.uiDesign) &&
    sameModel(left.advisor, right.advisor) &&
    sameThinking(left.thinking, right.thinking) &&
    JSON.stringify(left.contextShunt ?? {}) === JSON.stringify(right.contextShunt ?? {})
  );
}

function modelText(reference: ModelRef | undefined): string {
  return reference ? `${reference.provider}/${reference.model}` : "not configured";
}

function rawModelText(reference: ModelRef | null | undefined, missing: string): string {
  if (reference === null) return "disabled";
  return reference ? modelText(reference) : missing;
}

function pad(text: string, width: number): string {
  const clipped = truncateToWidth(text, Math.max(1, width), "");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function selectedLine(theme: Theme, text: string, width: number, selected: boolean): string {
  const line = pad(`${selected ? ">" : " "} ${text}`, width);
  return selected ? theme.bg("selectedBg", theme.fg("accent", line)) : line;
}

function modelKey(reference: ModelRef): string {
  return `${reference.provider}\u0000${reference.model}`;
}

function sortedModels(models: readonly Model<Api>[]): Model<Api>[] {
  return [...models].sort((left, right) => {
    const provider = left.provider.localeCompare(right.provider);
    return provider === 0 ? left.id.localeCompare(right.id) : provider;
  });
}

function modelMetadata(model: Model<Api> | undefined): string[] {
  if (!model) return [];
  const details: string[] = [];
  if (model.name !== undefined) details.push(`Model Name: ${model.name}`);
  if (model.api !== undefined) details.push(`API: ${model.api}`);
  if (model.reasoning !== undefined) details.push(`Reasoning: ${model.reasoning ? "yes" : "no"}`);
  if (model.contextWindow !== undefined) details.push(`Context: ${model.contextWindow}`);
  if (model.maxTokens !== undefined) details.push(`Max output: ${model.maxTokens}`);
  return details;
}

function visibleBlockRange(blocks: string[][], selected: number, budget: number): [number, number] {
  if (blocks.length === 0) return [0, 0];
  const safeSelected = Math.max(0, Math.min(selected, blocks.length - 1));
  const selectedSize = Math.min(blocks[safeSelected]?.length ?? 1, Math.max(1, budget));
  let start = safeSelected;
  let end = safeSelected + 1;
  let used = selectedSize;

  while (used < budget && (start > 0 || end < blocks.length)) {
    const below = end < blocks.length ? (blocks[end]?.length ?? 1) : Number.POSITIVE_INFINITY;
    const above = start > 0 ? (blocks[start - 1]?.length ?? 1) : Number.POSITIVE_INFINITY;
    if (below <= above && used + below <= budget) {
      used += below;
      end += 1;
      continue;
    }
    if (used + above <= budget) {
      used += above;
      start -= 1;
      continue;
    }
    if (used + below <= budget) {
      used += below;
      end += 1;
      continue;
    }
    break;
  }

  return [start, end];
}

export class DelegatePanel implements Component, Focusable {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly candidates: Model<Api>[];
  private readonly diagnostics: string[];
  private readonly hasRuntimeError: boolean;
  private readonly hasAdvisorError: boolean;
  private readonly onApply: DelegatePanelOptions["onApply"];
  private readonly onSaveDefaults: DelegatePanelOptions["onSaveDefaults"];
  private readonly onDone: DelegatePanelOptions["onDone"];
  private readonly onApplied: DelegatePanelOptions["onApplied"];
  private readonly onSaveAdmissions: DelegatePanelOptions["onSaveAdmissions"];
  private readonly onSaveLaunchCorrection: DelegatePanelOptions["onSaveLaunchCorrection"];
  private readonly onSaveAdvisorLevel: DelegatePanelOptions["onSaveAdvisorLevel"];
  private readonly onSaveRoleEntries: DelegatePanelOptions["onSaveRoleEntries"];
  private readonly onSaveAdvisorRead: DelegatePanelOptions["onSaveAdvisorRead"];
  private advisorRead: boolean[];
  private draftAdvisorRead: boolean[];
  private readonly onSaveAdvisorFilter: DelegatePanelOptions["onSaveAdvisorFilter"];
  private advisorFilter: boolean[];
  private draftAdvisorFilter: boolean[];
  private readonly extensionCandidates: readonly ProviderPackage[];
  private readonly extensionProviders: readonly string[];
  private admissions: ProviderAdmissions;
  private draftAdmissions: ProviderAdmissions;
  private launchCorrection: LaunchCorrectionMode;
  private draftLaunchCorrection: LaunchCorrectionMode;
  /** As the companion holds it: absent means the file sets no global level. */
  private advisorLevel: AdvisorLevel | undefined;
  private draftAdvisorLevel: AdvisorLevel;
  private readonly advisorLevelInvalid: boolean;
  private readonly onSaveGuardMode: DelegatePanelOptions["onSaveGuardMode"];
  /** As the companion holds it: the guard settings are user scope only, so no session copy. */
  private guardMode: GuardMode;
  private draftGuardMode: GuardMode;
  private readonly guardModeInvalid: boolean;
  private readonly mainModel: string | undefined;
  /** The level this session runs, which the guard rows read to report that they are idle. */
  private readonly effectiveLevel: AdvisorLevel;
  private readonly reviewerModelIssue: DelegatePanelOptions["reviewerModelIssue"];
  /** Global steps already on disk from this editor, so a later failure never denies them. */
  private readonly savedGlobals = new Map<GlobalStep, string>();
  /** Optional-role entries as the sidecar holds them, and the set this editor is staging. */
  private roleEntries: RoleEntries;
  private draftRoleEntries: RoleEntries;
  /** The state the branch holds now: an appended Apply moves it, so only new edits stay dirty. */
  private original: SessionDelegateState;
  /** True while the branch holds this draft, so any later report about a partial write is honest. */
  private branchApplied = false;
  private readonly searchInput = new Input();
  private readonly advancedInput = new Input();
  private global: GlobalDefaults;
  private draft: SessionDelegateState;
  private mode: PanelMode = { kind: "settings" };
  private settingsIndex = 0;
  private working: string | undefined;
  private message: { kind: "info" | "error"; text: string } | undefined;
  private readonly continuityStatus?: () => Promise<string>;
  private readonly onRecoverContinuity?: () => Promise<{ message: string; type: "info" | "error" }>;
  private readonly onResetContinuity?: () => Promise<{ message: string; type: "info" | "error" }>;
  private continuityText: string | undefined;
  private continuityBusy = false;
  private renderWidth = 80;
  private _focused = false;

  constructor(options: DelegatePanelOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.global = structuredClone(options.global);
    this.original = cloneSession(options.session);
    this.draft = cloneSession(options.session);
    this.candidates = sortedModels(options.candidates);
    this.diagnostics = [...options.diagnostics];
    this.hasRuntimeError = options.hasRuntimeError;
    this.continuityStatus = options.continuityStatus;
    this.onRecoverContinuity = options.onRecoverContinuity;
    this.onResetContinuity = options.onResetContinuity;
    this.hasAdvisorError = options.hasAdvisorError ?? false;
    this.onApply = options.onApply;
    this.onSaveDefaults = options.onSaveDefaults;
    this.onDone = options.onDone;
    this.onApplied = options.onApplied;
    this.onSaveAdmissions = options.onSaveAdmissions;
    this.onSaveLaunchCorrection = options.onSaveLaunchCorrection;
    this.onSaveRoleEntries = options.onSaveRoleEntries;
    this.onSaveAdvisorRead = options.onSaveAdvisorRead;
    this.advisorRead = [...(options.advisorRead ?? [])];
    this.draftAdvisorRead = [...this.advisorRead];
    this.onSaveAdvisorFilter = options.onSaveAdvisorFilter;
    this.advisorFilter = [...(options.advisorFilter ?? [])];
    this.draftAdvisorFilter = [...this.advisorFilter];
    this.extensionCandidates = options.extensionCandidates ?? [];
    this.extensionProviders = options.extensionProviders ?? [];
    this.admissions = structuredClone(options.admissions ?? {});
    this.draftAdmissions = structuredClone(options.admissions ?? {});
    this.launchCorrection = options.launchCorrection ?? DEFAULT_LAUNCH_CORRECTION_MODE;
    this.draftLaunchCorrection = this.launchCorrection;
    this.onSaveAdvisorLevel = options.onSaveAdvisorLevel;
    this.roleEntries = copyRoleEntries(options.roleEntries ?? emptyRoleEntries());
    this.draftRoleEntries = copyRoleEntries(this.roleEntries);
    this.advisorLevel = options.advisorLevel;
    this.draftAdvisorLevel = options.advisorLevel ?? DEFAULT_ADVISOR_LEVEL;
    this.advisorLevelInvalid = options.advisorLevelInvalid ?? false;
    this.onSaveGuardMode = options.onSaveGuardMode;
    this.guardMode = structuredClone(options.guardMode ?? defaultGuardMode());
    this.draftGuardMode = structuredClone(this.guardMode);
    this.guardModeInvalid = options.guardModeInvalid ?? false;
    this.mainModel = options.mainModel;
    this.effectiveLevel = options.effectiveLevel ?? DEFAULT_ADVISOR_LEVEL;
    this.reviewerModelIssue = options.reviewerModelIssue;
  }

  get focused(): boolean {
    return this._focused;
  }

  /**
   * The fields this panel is currently showing, in order. A row can appear or disappear as the
   * configuration changes, so callers that move the focus resolve the target by name instead of
   * counting keystrokes that a new row would invalidate.
   */
  visibleFields(): DelegateField[] {
    return this.settingsItems().filter(isDelegateField);
  }

  set focused(value: boolean) {
    this._focused = value;
    this.syncInputFocus();
  }

  getDraft(): SessionDelegateState {
    return cloneSession(this.draft);
  }

  getDraftAdmissions(): ProviderAdmissions {
    return structuredClone(this.draftAdmissions);
  }

  isDirty(): boolean {
    return !sameSessionState(this.original, this.draft) || this.globalsDirty();
  }

  private admissionsDirty(): boolean {
    return !sameAdmissions(this.admissions, this.draftAdmissions);
  }

  private launchCorrectionDirty(): boolean {
    return this.launchCorrection !== this.draftLaunchCorrection;
  }

  private advisorLevelDirty(): boolean {
    return this.draftAdvisorLevel !== (this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL);
  }

  private guardModeDirty(): boolean {
    if (!this.onSaveGuardMode) return false;
    return !sameGuardMode(this.guardMode, this.draftGuardMode);
  }

  private roleEntriesDirty(): boolean {
    // Without a writer there is nothing to persist, and a step that always fails would block Apply
    // for an embedder that does not handle this file.
    if (!this.onSaveRoleEntries) return false;
    return !sameRoleEntries(this.roleEntries, this.draftRoleEntries);
  }

  private advisorReadDirty(): boolean {
    if (!this.onSaveAdvisorRead) return false;
    return (
      this.advisorRead.length !== this.draftAdvisorRead.length ||
      this.advisorRead.some((flag, index) => flag !== this.draftAdvisorRead[index])
    );
  }

  /**
   * Reading is global, so Apply and Save both write a changed set before their own step. A file this
   * writer cannot read is reported instead of overwritten.
   */
  private async saveAdvisorRead(): Promise<AdvisorReadSaveResult> {
    let result: AdvisorReadSaveResult;
    try {
      result = (await this.onSaveAdvisorRead?.([...this.draftAdvisorRead])) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.advisorRead = [...this.draftAdvisorRead];
      this.savedGlobals.set("advisorRead", "the Advisor reading flags");
    }
    return result;
  }

  private advisorFilterDirty(): boolean {
    if (!this.onSaveAdvisorFilter) return false;
    return (
      this.advisorFilter.length !== this.draftAdvisorFilter.length ||
      this.advisorFilter.some((flag, index) => flag !== this.draftAdvisorFilter[index])
    );
  }

  /**
   * The flags are global, so Apply and Save both write a changed set before their own step. A file
   * this writer cannot read is reported instead of overwritten.
   */
  private async saveAdvisorFilter(): Promise<AdvisorFilterSaveResult> {
    let result: AdvisorFilterSaveResult;
    try {
      result = (await this.onSaveAdvisorFilter?.([...this.draftAdvisorFilter])) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.advisorFilter = [...this.draftAdvisorFilter];
      this.savedGlobals.set("advisorFilter", "the Advisor content-filter flags");
    }
    return result;
  }

  private globalsDirty(): boolean {
    return (
      this.admissionsDirty() ||
      this.launchCorrectionDirty() ||
      this.advisorLevelDirty() ||
      this.guardModeDirty() ||
      this.roleEntriesDirty() ||
      this.advisorReadDirty() ||
      this.advisorFilterDirty()
    );
  }

  /**
   * Entry lists are global and live in their own file, so Apply and Save both write a changed set
   * before their own step. An unreadable file is reported instead of overwritten.
   */
  private async saveRoleEntries(): Promise<RoleEntriesSaveResult> {
    let result: RoleEntriesSaveResult;
    try {
      result = (await this.onSaveRoleEntries?.(copyRoleEntries(this.draftRoleEntries))) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.roleEntries = copyRoleEntries(this.draftRoleEntries);
      this.savedGlobals.set("roleEntries", "the optional role entries");
      const blind = this.blindVisionEntries();
      this.message = blind
        ? {
            kind: "info",
            text: `${blind} It will not be advertised or launchable until it points at a model that reads images.`,
          }
        : this.message;
    }
    return result;
  }

  /** A vision entry whose resolved model the registry says cannot read images, if any. */
  private blindVisionEntries(entries = this.draftRoleEntries.vision): string | undefined {
    const blind = entries.filter((entry) => {
      const model = this.candidates.find(
        (candidate) => candidate.provider === entry.provider && candidate.id === entry.model,
      );
      const input = model?.input as readonly string[] | undefined;
      return Array.isArray(input) && !input.includes("image");
    });
    if (!blind.length) return undefined;
    return `${blind.map((entry) => `${entry.provider}/${entry.model}`).join(", ")} ${blind.length === 1 ? "does" : "do"} not accept image input.`;
  }

  /**
   * Settings rows in order. Advisor N+1 appears only once Advisor N exists, so an unused slot costs
   * no row and the list never offers a gap.
   */
  private settingsItems(): SettingsItem[] {
    const effective = resolveDelegateState(this.global, this.draft, this.draftRoleEntries);
    const configured = effective.advisors.length;
    return [
      ...FIELD_IDS.filter(
        (field) =>
          (!isAdvisorField(field) || advisorIndex(field) <= configured) &&
          // An entry row appears only once the row that anchors it is configured, so the list never
          // offers a family with a hole in it.
          (!isEntryField(field) || this.entryRowVisible(field, effective)),
      ),
      ...PANEL_ACTIONS,
    ];
  }

  handleInput(data: string): void {
    if (this.working) return;
    this.message = undefined;
    // Keep the focus on the same row when an edit shows or hides Advisor rows. Navigation moves the
    // index within the previous list and edits change the list, never both, so the row is resolved
    // against the list that existed before this input.
    const previousItems = this.settingsItems();
    this.dispatchInput(data);
    const focusedItem = previousItems[this.settingsIndex];
    const items = this.settingsItems();
    const focusedIndex = focusedItem ? items.indexOf(focusedItem) : -1;
    this.settingsIndex =
      focusedIndex >= 0 ? focusedIndex : Math.min(this.settingsIndex, items.length - 1);
  }

  private dispatchInput(data: string): void {
    if (this.isCompact()) {
      this.handleCompactInput(data);
      this.tui.requestRender();
      return;
    }

    if (this.mode.kind === "settings") this.handleSettingsInput(data);
    else if (this.mode.kind === "enum") this.handleEnumInput(data);
    else if (this.mode.kind === "correction") this.handleCorrectionInput(data);
    else if (this.mode.kind === "nudge") this.handleNudgeInput(data);
    else if (this.mode.kind === "guard-consult") this.handleGuardConsultInput(data);
    else if (this.mode.kind === "guard-reviewer-mode") this.handleGuardReviewerModeInput(data);
    else if (this.mode.kind === "guard-reviewer-notice") this.handleGuardReviewerNoticeInput(data);
    else if (this.mode.kind === "guard-reviewer-confirm")
      this.handleGuardReviewerConfirmInput(data);
    else if (this.mode.kind === "global-write-confirm") this.handleGlobalWriteConfirmInput(data);
    else if (this.mode.kind === "provider") this.handleProviderInput(data);
    else if (this.mode.kind === "advisor-read") this.handleAdvisorReadInput(data);
    else if (this.mode.kind === "extension") this.handleExtensionInput(data);
    else if (this.mode.kind === "model") this.handleModelInput(data);
    else if (this.mode.kind === "advanced") this.handleAdvancedInput(data);
    else if (this.mode.kind === "advanced-reader-enabled")
      this.handleAdvancedReaderEnabledInput(data);
    else if (this.mode.kind === "advanced-reader-role") this.handleAdvancedReaderRoleInput(data);
    else if (this.mode.kind === "advanced-input") this.handleAdvancedValueInput(data);
    else if (this.mode.kind === "thinking") this.handleThinkingInput(data);
    else if (this.mode.kind === "thinking-level") this.handleThinkingLevelInput(data);
    else if (this.mode.kind === "continuity") this.handleContinuityInput(data);
    else this.handleDiscardInput(data);

    this.syncInputFocus();
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    this.renderWidth = safeWidth;
    const rows = Math.max(1, this.tui.terminal.rows);
    if (safeWidth < 26 || rows < 9) return this.renderCompact(safeWidth, rows);

    const title = this.renderTitle(safeWidth);
    const footer = this.renderFooter(safeWidth);
    const bodyBudget = Math.max(1, rows - title.length - footer.length);
    const body = this.renderBody(safeWidth, bodyBudget);
    return [...title, ...body, ...footer].slice(0, rows);
  }

  private renderBody(width: number, budget: number): string[] {
    const mode = this.mode;
    if (mode.kind === "settings") return this.renderSettings(width, budget);
    if (mode.kind === "enum") return this.renderEnum(width, budget, mode);
    if (mode.kind === "correction") return this.renderCorrection(width, budget, mode);
    if (mode.kind === "nudge") return this.renderNudge(width, budget, mode);
    if (mode.kind === "guard-consult") return this.renderGuardConsult(width, budget, mode);
    if (mode.kind === "guard-reviewer-mode")
      return this.renderGuardReviewerMode(width, budget, mode);
    if (mode.kind === "guard-reviewer-notice")
      return this.renderNotice(width, budget, mode.text, "Enter or Esc returns to the settings.");
    if (mode.kind === "guard-reviewer-confirm")
      return this.renderNotice(
        width,
        budget,
        mode.text,
        "Enter or Space confirms enforcing. Esc or Ctrl+C keeps the previous mode.",
      );
    if (mode.kind === "global-write-confirm")
      return this.renderGlobalWriteConfirm(width, budget, mode);
    if (mode.kind === "provider") return this.renderProvider(width, budget, mode);
    if (mode.kind === "advisor-read") return this.renderAdvisorRead(width, budget, mode);
    if (mode.kind === "extension") return this.renderExtension(width, budget, mode);
    if (mode.kind === "model") return this.renderModel(width, budget, mode);
    if (mode.kind === "advanced") return this.renderAdvanced(width, budget, mode);
    if (mode.kind === "advanced-reader-enabled")
      return this.renderAdvancedReaderEnabled(width, budget, mode);
    if (mode.kind === "advanced-reader-role")
      return this.renderAdvancedReaderRole(width, budget, mode);
    if (mode.kind === "advanced-input") return this.renderAdvancedInput(width, budget, mode);
    if (mode.kind === "thinking") return this.renderThinking(width, budget, mode);
    if (mode.kind === "thinking-level") return this.renderThinkingLevel(width, budget, mode);
    if (mode.kind === "continuity") return this.renderContinuity(width, budget, mode);
    return this.renderDiscard(width, budget);
  }

  invalidate(): void {
    this.searchInput.invalidate();
  }

  private isCompact(): boolean {
    return this.renderWidth < 26 || this.tui.terminal.rows < 9;
  }

  private handleCompactInput(data: string): void {
    if (this.mode.kind === "discard-confirm") {
      if (this.canRenderDiscardChoices(this.renderWidth, this.tui.terminal.rows)) {
        this.handleDiscardInput(data);
      } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        this.mode = { kind: "settings" };
      }
      return;
    }
    if (!matchesKey(data, "escape") && !matchesKey(data, "ctrl+c")) return;
    if (this.mode.kind === "settings") this.requestClose();
    // A terminal that shrank under the enforcing confirmation hides its text, not the decision it
    // staged: declining there puts the previous mode back through the same step the full view uses.
    else if (this.mode.kind === "guard-reviewer-confirm") this.declineGuardReviewerConfirm();
    else this.mode = { kind: "settings" };
  }

  /** The one way back from a staged `enforce`, shared by the full view and the compact one. */
  private declineGuardReviewerConfirm(): void {
    if (this.mode.kind !== "guard-reviewer-confirm") return;
    const { model, previous } = this.mode;
    this.draftGuardMode = { ...this.draftGuardMode, reviewer: { model, mode: previous } };
    this.mode = { kind: "settings" };
  }

  private canRenderDiscardChoices(width: number, rows: number): boolean {
    return width >= 17 && rows >= 2;
  }

  private renderCompact(width: number, rows: number): string[] {
    if (this.mode.kind === "discard-confirm") {
      if (!this.canRenderDiscardChoices(width, rows)) {
        return ["Resize to review changes.", "Esc keeps editing."]
          .map((line) => truncateToWidth(line, width, ""))
          .slice(0, rows);
      }
      const [keep, discard] = this.discardChoices();
      const prompt = this.discardPrompt();
      const choices = [
        selectedLine(this.theme, keep, width, this.mode.selected === 0),
        selectedLine(this.theme, discard, width, this.mode.selected === 1),
      ];
      const lines =
        rows === 2
          ? choices
          : rows === 3
            ? [prompt, ...choices]
            : [
                this.theme.fg("accent", "Delegation policy"),
                prompt,
                ...choices,
                this.theme.fg("dim", "↑↓ choose · Enter · Esc keep"),
              ];
      return lines.map((line) => truncateToWidth(line, width, "")).slice(0, rows);
    }

    // The confirmation of shared files cannot be answered from a screen that cannot list them, so
    // this view says why nothing was written instead of leaving the keys silent.
    if (this.mode.kind === "global-write-confirm")
      return [
        this.theme.fg("accent", "Delegation policy"),
        "Resize to review the files this writes.",
        "Nothing was written yet.",
        this.theme.fg("dim", "Esc keeps editing."),
      ]
        .map((line) => truncateToWidth(line, width, ""))
        .slice(0, rows);

    const action = this.mode.kind === "settings" ? "Esc reviews changes." : "Esc returns.";
    return [
      this.theme.fg("accent", "Delegation policy"),
      ...(this.isDirty() ? [this.theme.fg("warning", "Modified")] : []),
      "Terminal too small.",
      "Resize to continue editing.",
      action,
    ]
      .map((line) => truncateToWidth(line, width, ""))
      .slice(0, rows);
  }

  private renderTitle(width: number): string[] {
    const modeLabel =
      this.mode.kind === "settings" || this.mode.kind === "discard-confirm"
        ? "Delegation policy"
        : this.mode.kind === "global-write-confirm"
          ? this.mode.purpose === "apply"
            ? "Delegation policy / Confirm global writes"
            : "Delegation policy / Confirm what this save promotes"
          : this.mode.kind === "continuity"
            ? "Delegation policy / Advisor continuity"
            : this.mode.kind === "correction"
              ? "Delegation policy / Launch correction (global)"
              : this.mode.kind === "nudge"
                ? "Delegation policy / Advisor nudge (global)"
                : this.mode.kind === "guard-consult"
                  ? "Delegation policy / Guard consult first (global)"
                  : this.mode.kind === "guard-reviewer-mode"
                    ? "Delegation policy / Guard reviewer mode (global)"
                    : this.mode.kind === "guard-reviewer-notice" ||
                        this.mode.kind === "guard-reviewer-confirm"
                      ? "Delegation policy / Guard reviewer (global)"
                      : this.mode.kind === "advanced" ||
                          this.mode.kind === "advanced-reader-enabled" ||
                          this.mode.kind === "advanced-reader-role" ||
                          this.mode.kind === "advanced-input"
                        ? "Delegation policy / Context advanced"
                        : this.mode.kind === "advisor-read"
                          ? `Delegation policy / Advisor ${this.mode.index + 1} reading`
                          : this.mode.kind === "provider"
                            ? `Delegation policy / Advisor ${this.mode.index + 1} profile`
                            : this.mode.kind === "extension"
                              ? `Delegation policy / Advisor ${this.mode.index + 1} provider extension`
                              : `Delegation policy / ${FIELD_LABELS[this.mode.field]}`;
    const status = this.working ?? (this.isDirty() ? "Modified" : "");
    const gap = Math.max(1, width - visibleWidth(modeLabel) - visibleWidth(status));
    const statusText = this.theme.fg("warning", status);
    const lines = [
      truncateToWidth(
        this.theme.fg("accent", this.theme.bold(modeLabel)) + " ".repeat(gap) + statusText,
        width,
        "",
      ),
    ];
    const notice =
      this.message ??
      (this.diagnostics[0] ? { kind: "error" as const, text: this.diagnostics[0] } : undefined);
    if (notice) {
      lines.push(
        truncateToWidth(
          this.theme.fg(notice.kind === "error" ? "error" : "success", notice.text),
          width,
          "",
        ),
      );
    }
    lines.push(this.theme.fg("borderMuted", "─".repeat(width)));
    return lines;
  }

  private renderFooter(width: number): string[] {
    const hint =
      this.mode.kind === "settings"
        ? "↑↓ move · Enter edit · A apply · C continuity · Esc close"
        : this.mode.kind === "global-write-confirm"
          ? "Y confirms every write · Esc keeps editing"
          : this.mode.kind === "model"
            ? "Type search · ↑↓ move · PgUp/PgDn · Enter choose · Esc back"
            : this.mode.kind === "advanced"
              ? "↑↓ move · Enter edit · Esc back"
              : this.mode.kind === "advanced-input"
                ? "Type value · Enter save · Esc back"
                : this.mode.kind === "discard-confirm"
                  ? "↑↓ move · Enter choose · Esc keep editing"
                  : "↑↓ move · Enter choose · Esc back";
    return [
      this.theme.fg("borderMuted", "─".repeat(width)),
      truncateToWidth(this.theme.fg("dim", hint), width, ""),
    ];
  }

  private renderSettings(width: number, budget: number): string[] {
    const effective = resolveDelegateState(this.global, this.draft);
    const preview = this.renderPolicyPreview(width, budget, effective);
    const hintRows = this.settingsHintRows(width, budget - preview.length);
    const settingsBudget = Math.max(1, budget - preview.length - hintRows);
    const items = this.settingsItems();
    const blocks = items.map((item, index) => {
      const selected = index === this.settingsIndex;
      if (isDelegateField(item)) {
        const row = this.settingsRow(item, this.settingsValue(item, effective), width);
        return [selectedLine(this.theme, row, width, selected)];
      }
      const disabled = item === "apply" && !this.isDirty();
      const label = disabled ? `${ACTION_LABELS[item]} (no changes)` : ACTION_LABELS[item];
      const line = selectedLine(this.theme, label, width, selected);
      return [disabled ? this.theme.fg("dim", line) : line];
    });
    const focused = items[this.settingsIndex];
    const hint = focused && isDelegateField(focused) ? this.settingsHint(focused, width) : [];

    return [
      ...preview,
      ...this.renderBlockViewport(blocks, this.settingsIndex, width, settingsBudget),
      ...hint.slice(0, hintRows),
    ];
  }

  /** One line per field: padded label followed by the effective value. */
  private settingsRow(field: DelegateField, value: string, width: number): string {
    // Align every value on one column so the list scans vertically. The width cap only matters on
    // very narrow terminals, where a longer label would leave no room for the value at all.
    const labelWidth = Math.max(16, Math.min(SETTINGS_LABEL_WIDTH, Math.floor(width * 0.6)));
    return `${pad(FIELD_LABELS[field], labelWidth)}${value}`;
  }

  /**
   * The reviewer as the two rows report it: the model the companion holds, the reason it cannot run
   * here, and the mode it would run in. One resolution feeds both rows, so they never disagree
   * about a reviewer that is set and not running.
   */
  private reviewerState(): {
    model: string | null;
    blocker?: "main-model" | ReviewerModelIssue;
    mode: GuardReviewerMode;
  } {
    const reviewer = this.draftGuardMode.reviewer;
    if (reviewer.model === null) return { model: null, mode: "off" };
    const blocker = this.reviewerBlocker(reviewer.model);
    return blocker
      ? { model: reviewer.model, blocker, mode: "off" }
      : { model: reviewer.model, mode: reviewer.mode };
  }

  private reviewerBlocker(model: string): "main-model" | ReviewerModelIssue | undefined {
    if (model === this.mainModel) return "main-model";
    if (this.reviewerModelIssue) return this.reviewerModelIssue(model);
    // Without a host resolver the picker is the only evidence, and it lists models this host can
    // already use.
    const offered = this.candidates.some(
      (candidate) =>
        formatModelRef({ provider: candidate.provider, model: candidate.id }) === model,
    );
    return offered ? undefined : "unavailable";
  }

  private guardReviewerModelValue(): string {
    if (this.guardModeInvalid && !this.guardModeDirty()) return "Invalid · off";
    const reviewer = this.reviewerState();
    if (reviewer.model === null) return "not set · rules only";
    // A reviewer acts only in `guard`, so outside it the row says why nothing runs.
    if (this.effectiveLevel !== "guard")
      return `${reviewer.model} · idle (level is ${this.effectiveLevel})`;
    if (reviewer.blocker === "main-model")
      return `${reviewer.model} · same as the main model · reviewer off`;
    if (reviewer.blocker === "no-credential")
      return `${reviewer.model} · no credential · reviewer off`;
    if (reviewer.blocker === "unavailable")
      return `${reviewer.model} · not available · reviewer off`;
    return `${reviewer.model} · ${reviewer.mode === "observe" ? "observing" : reviewer.mode === "enforce" ? "enforcing" : "off"}`;
  }

  private guardReviewerModeValue(): string {
    if (this.guardModeInvalid && !this.guardModeDirty()) return "Invalid · off";
    const reviewer = this.reviewerState();
    if (reviewer.model === null) return "off";
    // A stored mode that cannot act says so instead of promising a call nothing will make.
    return reviewer.blocker ? `${this.draftGuardMode.reviewer.mode} · not running` : reviewer.mode;
  }

  private settingsValue(
    field: DelegateField,
    effective: ReturnType<typeof resolveDelegateState>,
  ): string {
    if (isThinkingField(field)) return this.thinkingValue(field);
    if (isEntryField(field)) {
      // The label already says the row is global, so the value states only the entry.
      const current = this.entryList(entryKeyOf(field));
      return current ? modelText(current) : "disabled";
    }
    if (isAdvisorField(field)) {
      const entry = effective.advisors[advisorIndex(field)];
      if (!entry) return field === "advisor" ? "disabled" : "not configured";
      const admitted = admissionFor(this.draftAdmissions, entry.provider);
      const roleLaunch = resolveDelegateState(this.global, this.draft).advisorLaunch === "role";
      const canReadHere = roleLaunch && this.draftAdvisorRead[advisorIndex(field)];
      const reading = canReadHere ? " · reads files" : "";
      const filtered = this.draftAdvisorFilter[advisorIndex(field)] ? " · cyber filter" : "";
      // Every profile a role launch can name has a reading variant, so the package a slot loads and
      // the flag are reported side by side rather than one replacing the other.
      const served = entry.providerExtension
        ? " · Anthropic auth"
        : admitted
          ? ` · ${admitted.package} ${admitted.version}`
          : "";
      return `${modelText(entry)}${served}${reading}${filtered}`;
    }
    if (
      field === "intensity" ||
      field === "preference" ||
      field === "advisorMode" ||
      field === "advisorLaunch"
    )
      return effective[field];
    if (field === "contextShunt")
      return effective.contextShunt.suspended
        ? `off (suspended; configured ${effective.contextShunt.configuredMode})`
        : effective.contextShunt.mode;
    if (field === "contextAdvanced")
      return `reader ${effective.contextShunt.readerEnabled ? "on" : "off"}; ${effective.contextShunt.readerRole}; ${effective.contextShunt.answerMaxBytes} bytes`;
    // An unreadable companion falls back to `standard` and keeps working, so the row names the level
    // in effect and says it is not a choice the user made, until a different value is staged for the
    // file that would replace it.
    // The label states the scope, so the value only adds the one fact the label cannot: whether the
    // file sets a level at all, or the row shows the built-in default.
    if (field === "advisorLevel")
      return this.advisorLevelInvalid && !this.advisorLevelDirty()
        ? "Invalid · standard"
        : this.advisorLevel === undefined
          ? `${this.draftAdvisorLevel} · default`
          : this.draftAdvisorLevel;
    // An unreadable companion changes nothing by itself: the level behaves as it does with the
    // switch off and no reviewer, and the row says that is not a choice the user made until a
    // different value is staged.
    if (field === "guardConsult")
      return this.guardModeInvalid && !this.guardModeDirty()
        ? "Invalid · off"
        : !this.draftGuardMode.consultBeforeFirstChange
          ? "off · default"
          : "on";
    if (field === "guardReviewerModel") return this.guardReviewerModelValue();
    if (field === "guardReviewerMode") return this.guardReviewerModeValue();
    if (field === "launchCorrection")
      return this.draftLaunchCorrection === "block" ? "block · measurement" : "correct";
    if (field === "uiDesign")
      return effective.uiDesign ? modelText(effective.uiDesign) : "disabled";
    return rawModelText(effective[field], "not configured");
  }

  /**
   * The focused field's description and provenance, wrapped to the width. It sits after the list so
   * every field keeps one row, and its height is reserved from the width alone, not from the
   * selection, so the list viewport stays where it is while the focus moves.
   */
  private settingsHint(field: DelegateField, width: number): string[] {
    const provenance = this.sourceDetails(field).join(" · ");
    const text = `${FIELD_DESCRIPTIONS[field]} · ${provenance}`;
    // Indent every wrapped line, not only the first, so the hint reads as one block.
    return wrapTextWithAnsi(text, Math.max(1, width - 2)).map((line) =>
      this.theme.fg("dim", `  ${line}`),
    );
  }

  /** Tallest field hint at this width, capped so the list keeps at least half of the body. */
  private settingsHintRows(width: number, budget: number): number {
    const tallest = FIELD_IDS.reduce(
      (rows, field) => Math.max(rows, this.settingsHint(field, width).length),
      1,
    );
    return Math.max(1, Math.min(tallest, Math.floor(budget / 2)));
  }

  private renderPolicyPreview(
    width: number,
    budget: number,
    effective: ReturnType<typeof resolveDelegateState>,
  ): string[] {
    const delegationError = this.hasRuntimeError && effective.intensity !== "off";
    const validAdvisorCount = effective.advisors.filter((setting) =>
      this.candidates.some(
        (candidate) => candidate.provider === setting.provider && candidate.id === setting.model,
      ),
    ).length;
    const lines = this.isDirty()
      ? buildPolicyPreview(effective, validAdvisorCount)
      : [
          ...(delegationError
            ? ["D:ERR · delegation unavailable; fix the reported role diagnostics"]
            : []),
          ...(this.hasAdvisorError
            ? ["A:ERR · consultation unavailable; delegation is unaffected"]
            : []),
          ...(delegationError
            ? isAdvisorEnabled(effective) && !this.hasAdvisorError
              ? ["Advisor on · consultation only"]
              : []
            : buildPolicyPreview(
                this.hasAdvisorError ? { ...effective, advisorMode: "off" } : effective,
                validAdvisorCount,
              )),
        ];
    const maximum =
      width >= 60 && budget >= 8 ? (effective.intensity === "orchestrator" ? 5 : 4) : 2;
    return ["Effective policy preview", ...lines]
      .slice(0, maximum)
      .map((line) => truncateToWidth(this.theme.fg("dim", line), width, "…"));
  }

  /** Document fields only; optional-role entries live in the sidecar, never in these objects. */
  private modelSetting(
    state: GlobalDefaults | SessionDelegateState,
    field: ThinkingKey | AdvisorField,
  ): ModelRef | null | undefined {
    if (!isAdvisorField(field)) return state[field];
    const advisors = configuredAdvisors(state);
    return advisors === null ? null : advisors?.[advisorIndex(field)];
  }

  /** The sidecar list this panel is editing, so an entry row never touches the session draft. */
  private entryList(key: OptionalRoleEntryKey): ModelRef | undefined {
    const family = entryFamilyOf(key);
    const entry = this.draftRoleEntries[family][optionalRoleEntryKeys(family).indexOf(key)];
    return entry ? { provider: entry.provider, model: entry.model } : undefined;
  }

  /**
   * Reading belongs to a role launch: `consult_advisor` always runs the packaged, tool-free profile,
   * so the step is not offered where the flag could not change what launches. Every profile a role
   * launch can name reads, Anthropic's opt-in and an admitted provider alike, because both load their
   * package from static frontmatter and only differ from their own reading variant in the Pi tool the
   * frontmatter allows.
   */
  private advisorReadOffered(): boolean {
    return resolveDelegateState(this.global, this.draft).advisorLaunch === "role";
  }

  /**
   * The step that follows one Advisor's model, once its provider-extension admission is settled: the
   * reading question, or the settings list when this launch happens in tool mode.
   */
  private stepAfterProvider(index: number): PanelMode {
    return this.advisorReadOffered()
      ? { kind: "advisor-read", index, selected: this.draftAdvisorRead[index] ? 1 : 0 }
      : { kind: "settings" };
  }

  /** True when the row that anchors this entry is already configured. */
  private entryRowVisible(field: EntryField, effective: EffectiveDelegateState): boolean {
    const parent = ENTRY_FIELD_PARENT[field];
    if (parent === "always") return true;
    if (parent === "uiDesign") return effective.uiDesign !== undefined;
    return effective[entryKeyOf(parent)] !== undefined;
  }

  private thinkingSetting(
    state: GlobalDefaults | SessionDelegateState,
    key: ThinkingKey,
  ): ThinkingPolicy | null | undefined {
    return state.thinking?.[key];
  }

  private thinkingValue(field: ThinkingField): string {
    const key = THINKING_FIELD_KEYS[field];
    const local = this.thinkingSetting(this.draft, key);
    const policy = local === undefined ? this.thinkingSetting(this.global, key) : local;
    return policy ? thinkingSummary(policy) : "unset";
  }

  /** The selectable thinking levels come from the role's resolved model only. */
  private thinkingAvailability(
    field: ThinkingField,
  ): { levels: ThinkingLevelName[] } | { reason: string } {
    const key = THINKING_FIELD_KEYS[field];
    const state = resolveDelegateState(this.global, this.draft);
    if (this.modelSetting(this.draft, key) === null)
      return {
        reason: `${ROLE_LABELS[key]} is disabled for this session; levels cannot be listed.`,
      };
    const reference = state[key];
    if (reference === null)
      return {
        reason: `${ROLE_LABELS[key]} is disabled; levels cannot be listed.`,
      };
    if (reference === undefined)
      return {
        reason: `${ROLE_LABELS[key]} is not configured; levels cannot be listed.`,
      };
    const model = this.candidates.find(
      (candidate) => candidate.provider === reference.provider && candidate.id === reference.model,
    );
    if (!model)
      return {
        reason: `${ROLE_LABELS[key]} model ${reference.provider}/${reference.model} is not available; levels cannot be listed.`,
      };
    return {
      levels: getSupportedThinkingLevels(model).filter(isThinkingLevelName),
    };
  }

  private thinkingChoices(field: ThinkingField): ThinkingChoice[] {
    const key = THINKING_FIELD_KEYS[field];
    const global = this.thinkingSetting(this.global, key);
    const availability = this.thinkingAvailability(field);
    return [
      {
        label: `${USE_GLOBAL_DEFAULT} (${global ? thinkingSummary(global) : "none"})`,
        description: "Drop this session override and keep the global policy, if any.",
        action: "inherit",
      },
      {
        label: UNSET_FOR_SESSION,
        description: "Keep no thinking policy for this role in this session.",
        action: "unset",
      },
      ...("levels" in availability
        ? [
            {
              label: FIXED_LEVEL,
              description: "Every launch of this role uses exactly one level.",
              action: "fixed" as const,
            },
            {
              label: RANGE_LEVELS,
              description: "The main agent chooses inside an inclusive minimum and maximum.",
              action: "range" as const,
            },
          ]
        : []),
    ];
  }

  private renderThinking(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "thinking" }>,
  ): string[] {
    const availability = this.thinkingAvailability(mode.field);
    const header =
      "levels" in availability
        ? []
        : wrapTextWithAnsi(this.theme.fg("warning", availability.reason), width);
    const blocks = this.thinkingChoices(mode.field).map((choice, index) => [
      selectedLine(this.theme, choice.label, width, index === mode.selected),
      ...wrapTextWithAnsi(this.theme.fg("dim", `  ${choice.description}`), width),
    ]);
    const viewport = this.renderBlockViewport(
      blocks,
      mode.selected,
      width,
      Math.max(1, budget - header.length),
    );
    return [...header, ...viewport].slice(0, budget);
  }

  private renderThinkingLevel(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "thinking-level" }>,
  ): string[] {
    const header = wrapTextWithAnsi(
      this.theme.fg(
        "dim",
        mode.target === "fixed"
          ? "Fixed level for every launch of this role."
          : mode.target === "min"
            ? "Inclusive minimum of the range."
            : "Inclusive maximum, never below the chosen minimum.",
      ),
      width,
    );
    const levels = this.availableThinkingLevels(mode);
    if (levels.length === 0)
      return [...header, truncateToWidth("No supported levels are available.", width, "")].slice(
        0,
        budget,
      );
    const blocks = levels.map((level, index) => [
      selectedLine(this.theme, level, width, index === mode.selected),
      ...wrapTextWithAnsi(
        this.theme.fg(
          "dim",
          `  ${mode.target === "fixed" ? "fixed level" : mode.target === "min" ? "range minimum" : "range maximum"}`,
        ),
        width,
      ),
    ]);
    const viewport = this.renderBlockViewport(
      blocks,
      mode.selected,
      width,
      Math.max(1, budget - header.length),
    );
    return [...header, ...viewport].slice(0, budget);
  }

  private availableThinkingLevels(
    mode: Extract<PanelMode, { kind: "thinking-level" }>,
  ): ThinkingLevelName[] {
    const availability = this.thinkingAvailability(mode.field);
    const levels = "levels" in availability ? availability.levels : [];
    if (mode.target !== "max" || !mode.minimum) return levels;
    const minimumIndex = levels.indexOf(mode.minimum);
    return minimumIndex < 0 ? levels : levels.slice(minimumIndex);
  }

  private readerStatusDetails(state: ReturnType<typeof resolveDelegateState>): string[] {
    const context = state.contextShunt;
    if (!context.readerEnabled) return ["Reader is disabled."];

    const role = context.readerRole;
    const label = role[0]!.toUpperCase() + role.slice(1);
    const setting = state[role];
    if (setting === null)
      return [`Reader role ${label} is disabled; choose an enabled ordinary role.`];
    if (setting === undefined)
      return [
        `Reader role ${label} is not configured; configure it or choose an enabled ordinary role.`,
      ];

    const runtimeDiagnostic = this.diagnostics.find((diagnostic) =>
      diagnostic.startsWith(`Reader role ${label} model `),
    );
    return runtimeDiagnostic
      ? [runtimeDiagnostic]
      : [`Reader role ${label} is selected; executor is checked only when invoked.`];
  }

  private sourceDetails(field: DelegateField): string[] {
    if (field === "intensity") {
      return [
        "built-in off",
        `global ${this.global.intensity ?? "—"}`,
        `session ${this.draft.intensity ?? "inherit"}`,
      ];
    }
    if (field === "contextShunt" || field === "contextAdvanced") {
      const state = resolveDelegateState(this.global, this.draft);
      const context = state.contextShunt;
      return [
        "built-in off",
        `global ${this.global.contextShunt?.mode ?? "—"}`,
        `session ${this.draft.contextShunt?.mode ?? "inherit"}`,
        `reader ${context.readerEnabled ? "on" : "off"}; role ${context.readerRole}; answer ${context.answerMaxBytes} bytes`,
        ...this.readerStatusDetails(state),
        `limits ${context.limits.fullReadLines}/${context.limits.fullReadBytes} full, ${context.limits.targetedReadLines}/${context.limits.targetedReadBytes} targeted`,
        `patterns ${context.exceptionPatterns.length} exempt, ${context.delegationHintPatterns.length} hint`,
      ];
    }
    if (field === "advisorLaunch")
      return [
        "built-in tool",
        `global ${this.global.advisorLaunch ?? "—"}`,
        `session ${this.draft.advisorLaunch ?? "inherit"}`,
      ];
    if (field === "advisorMode") {
      return [
        "built-in with-delegation",
        `global ${this.global.advisorMode ?? "—"}`,
        `session ${this.draft.advisorMode ?? "inherit"}`,
      ];
    }
    if (field === "preference") {
      return [
        "built-in standard",
        `global ${this.global.preference ?? "—"}`,
        `session ${this.draft.preference ?? "inherit"}`,
      ];
    }
    if (field === "advisorLevel")
      return [
        `built-in ${DEFAULT_ADVISOR_LEVEL}`,
        `global ${
          this.advisorLevelInvalid ? "unreadable or invalid" : (this.advisorLevel ?? "none")
        }`,
        "session or model override: /delegate advisor level",
      ];
    if (isGuardField(field)) {
      const reviewer = this.draftGuardMode.reviewer;
      const global = this.guardModeInvalid
        ? "unreadable or invalid"
        : field === "guardConsult"
          ? this.guardMode.consultBeforeFirstChange
            ? "on"
            : "off"
          : reviewer.model === null
            ? "no reviewer"
            : `${reviewer.model} ${reviewer.mode}`;
      return ["built-in off", `global ${global}`, "not a session setting"];
    }
    if (field === "launchCorrection")
      return [
        `built-in ${DEFAULT_LAUNCH_CORRECTION_MODE}`,
        `global ${this.launchCorrection}`,
        "not a session setting",
      ];
    if (field === "uiDesign" || isAdvisorField(field)) {
      return [
        "built-in disabled",
        `global ${rawModelText(this.modelSetting(this.global, field), "—")}`,
        `session ${rawModelText(this.modelSetting(this.draft, field), "inherit")}`,
      ];
    }
    if (isThinkingField(field)) {
      const key = THINKING_FIELD_KEYS[field];
      const global = this.thinkingSetting(this.global, key);
      const local = this.thinkingSetting(this.draft, key);
      return [
        "built-in unset",
        `global ${global ? thinkingSummary(global) : "—"}`,
        `session ${local !== undefined ? (local ? thinkingSummary(local) : "unset") : "inherit"}`,
      ];
    }
    if (isEntryField(field)) {
      const key = entryKeyOf(field);
      const current = this.entryList(key);
      return [
        "built-in disabled",
        `global ${current ? modelText(current) : "—"}`,
        "not a session setting",
      ];
    }
    return [
      "built-in not configured",
      `global ${rawModelText(this.modelSetting(this.global, field), "—")}`,
      `session ${rawModelText(this.modelSetting(this.draft, field), "inherit")}`,
    ];
  }

  private renderProvider(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "provider" }>,
  ): string[] {
    const blocks = PROVIDER_CHOICES.map((label, index) => [
      selectedLine(this.theme, label, width, index === mode.selected),
    ]);
    // Reserve the choices first. A wrapped explanation must never hide the selection
    // while Enter can still confirm it, including in a short, narrow terminal.
    const description = wrapTextWithAnsi(PROVIDER_DESCRIPTION, width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  /**
   * Standard first, then every candidate. A current admission that no longer passes the identity
   * check stays listed so it can be seen and replaced, never silently kept.
   */
  private extensionChoices(provider: string): Array<ProviderPackage | undefined> {
    const current = admissionFor(this.draftAdmissions, provider);
    const listed = (pkg: ProviderPackage) =>
      this.extensionCandidates.some(
        (candidate) => candidate.package === pkg.package && candidate.version === pkg.version,
      );
    return [
      undefined,
      ...this.extensionCandidates,
      ...(current && !listed(current) ? [current] : []),
    ];
  }

  private offersExtension(provider: string): boolean {
    return (
      provider !== RESERVED_PROVIDER &&
      (admissionFor(this.draftAdmissions, provider) !== undefined ||
        (this.extensionCandidates.length > 0 && this.extensionProviders.includes(provider)))
    );
  }

  private renderExtension(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "extension" }>,
  ): string[] {
    const blocks = this.extensionChoices(mode.provider).map((pkg, index) => [
      selectedLine(
        this.theme,
        !pkg
          ? EXTENSION_STANDARD
          : this.extensionCandidates.includes(pkg)
            ? isPackagedAdmission(pkg)
              ? `${pkg.package} ${pkg.version} · trusted extension, identity only`
              : `${pkg.package} ${pkg.version} · no packaged profile serves it`
            : `${pkg.package} ${pkg.version} · no longer installed as admitted`,
        width,
        index === mode.selected,
      ),
    ]);
    // Same reservation as the profile step: the choices stay visible before the explanation.
    const description = wrapTextWithAnsi(extensionDescription(mode.provider), width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private handleExtensionInput(data: string): void {
    if (this.mode.kind !== "extension") return;
    const { index, provider } = this.mode;
    const choices = this.extensionChoices(provider);
    const count = choices.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    // Escape keeps the model just chosen with the admission its provider already had. Either way the
    // reading question is still unanswered, so it comes next when this run can answer it.
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = this.stepAfterProvider(index);
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const pkg = choices[this.mode.selected];
      const admissions = { ...this.draftAdmissions };
      delete admissions[provider];
      if (pkg) admissions[provider] = { ...pkg };
      this.draftAdmissions = admissions;
      this.mode = this.stepAfterProvider(index);
    }
  }

  private handleCorrectionInput(data: string): void {
    if (this.mode.kind !== "correction") return;
    const count = LAUNCH_CORRECTION_MODES.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.draftLaunchCorrection =
        LAUNCH_CORRECTION_MODES[this.mode.selected] ?? this.draftLaunchCorrection;
      this.mode = { kind: "settings" };
    }
  }

  private handleNudgeInput(data: string): void {
    if (this.mode.kind !== "nudge") return;
    const count = NUDGE_LEVELS.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.draftAdvisorLevel = NUDGE_LEVELS[this.mode.selected] ?? this.draftAdvisorLevel;
      this.mode = { kind: "settings" };
    }
  }

  /**
   * Reading is a capability change on a profile whose input is untrusted, so it is offered as an
   * explicit step after the model and never implied by configuring an Advisor.
   */
  private handleGuardConsultInput(data: string): void {
    if (this.mode.kind !== "guard-consult") return;
    const count = GUARD_CONSULT_CHOICES.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      // Without a writer the switch would show in the row and never reach the file, so it is refused.
      if (!this.onSaveGuardMode) {
        this.message = { kind: "error", text: noWriterText("delegation-policy.guard.json") };
        this.mode = { kind: "settings" };
        return;
      }
      this.draftGuardMode = {
        ...this.draftGuardMode,
        consultBeforeFirstChange: this.mode.selected === 1,
      };
      this.mode = { kind: "settings" };
    }
  }

  /**
   * The mode needs a reviewer that can actually run: a mode is only reached from a model the user
   * chose, and enforcing on a model that is missing, unauthenticated or the main model would promise
   * a call that never happens. There is no third choice, and no way to switch off by hand, because
   * off is what having no model means.
   */
  private handleGuardReviewerModeInput(data: string): void {
    if (this.mode.kind !== "guard-reviewer-mode") return;
    const count = GUARD_REVIEWER_MODE_CHOICES.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      if (!this.onSaveGuardMode) {
        this.message = { kind: "error", text: noWriterText("delegation-policy.guard.json") };
        this.mode = { kind: "settings" };
        return;
      }
      const reviewer = this.reviewerState();
      if (reviewer.model === null) {
        this.message = { kind: "error", text: reviewerRefusalText("no-model") };
        this.mode = { kind: "settings" };
        return;
      }
      if (reviewer.blocker) {
        this.message = { kind: "error", text: reviewerRefusalText(reviewer.blocker) };
        this.mode = { kind: "settings" };
        return;
      }
      const mode: GuardReviewerMode = this.mode.selected === 1 ? "enforce" : "observe";
      const previous = this.draftGuardMode.reviewer.mode;
      this.draftGuardMode = { ...this.draftGuardMode, reviewer: { model: reviewer.model, mode } };
      // Enforcing is staged behind a confirmation that can be declined: Escape puts the previous
      // mode back, so applying another row later never ships a mode the user refused.
      this.mode =
        mode === "enforce"
          ? {
              kind: "guard-reviewer-confirm",
              text: guardReviewerEnforceConfirm(reviewer.model),
              model: reviewer.model,
              previous,
            }
          : { kind: "settings" };
    }
  }

  /** The disclosure is read and dismissed: it changes no setting by itself. */
  private handleGuardReviewerNoticeInput(data: string): void {
    if (this.mode.kind !== "guard-reviewer-notice") return;
    if (
      matchesKey(data, "enter") ||
      matchesKey(data, "space") ||
      matchesKey(data, "escape") ||
      matchesKey(data, "ctrl+c")
    )
      this.mode = { kind: "settings" };
  }

  /**
   * Enforcing only survives an explicit Enter or Space: Escape or Ctrl+C restores the mode it
   * replaced.
   */
  private handleGuardReviewerConfirmInput(data: string): void {
    if (this.mode.kind !== "guard-reviewer-confirm") return;
    if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.mode = { kind: "settings" };
      return;
    }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.declineGuardReviewerConfirm();
  }

  /**
   * A confirmation that names shared files takes one explicit key. It has no preselected button, so
   * an Enter left over from the row that opened this screen writes nothing, and Escape returns to the
   * draft with every file where it was.
   */
  private handleGlobalWriteConfirmInput(data: string): void {
    if (this.mode.kind !== "global-write-confirm") return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "settings" };
      return;
    }
    // A list this screen could not show whole is not a confirmation, so only Escape acts there.
    if (!this.globalWriteConfirmFits(this.mode.text)) return;
    if (data.length !== 1 || data.toLowerCase() !== "y") return;
    const purpose = this.mode.purpose;
    this.mode = { kind: "settings" };
    void (purpose === "apply" ? this.runApply() : this.runSaveDefaults());
  }

  /**
   * The files a confirmation names have to be readable for it to be a confirmation, so a screen that
   * cannot hold them takes no confirmation at all and says why.
   */
  private renderGlobalWriteConfirm(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "global-write-confirm" }>,
  ): string[] {
    const lines = wrapTextWithAnsi(mode.text, width);
    if (lines.length > Math.max(1, budget))
      return wrapTextWithAnsi(GLOBAL_CONFIRM_RESIZE, width).slice(0, budget);
    return lines.slice(0, budget);
  }

  /** The same fit the renderer decides, resolved from the size the panel last drew at. */
  private globalWriteConfirmFits(text: string): boolean {
    // The live terminal size, never the width of the last frame: a resize between the draw and the
    // keystroke must be able to refuse a list the screen no longer shows.
    const width = this.terminalWidth();
    const rows = Math.max(1, this.tui.terminal.rows);
    if (width < 26 || rows < 9) return false;
    const budget = rows - this.renderTitle(width).length - this.renderFooter(width).length;
    return wrapTextWithAnsi(text, width).length <= Math.max(1, budget);
  }

  /** The width the host reports now, falling back to the last frame when it reports none. */
  private terminalWidth(): number {
    const columns = (this.tui.terminal as { columns?: number }).columns;
    return Math.max(1, typeof columns === "number" && columns > 0 ? columns : this.renderWidth);
  }

  private handleAdvisorReadInput(data: string): void {
    if (this.mode.kind !== "advisor-read") return;
    if (matchesKey(data, "up") || matchesKey(data, "down"))
      this.mode.selected = this.mode.selected === 0 ? 1 : 0;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const index = this.mode.index;
      const wanted = this.mode.selected === 1;
      // Without a writer the flag would show in the row and never reach the file, so it is refused.
      if (!this.onSaveAdvisorRead) {
        this.message = { kind: "error", text: noWriterText("delegation-policy.advisor-read.json") };
        this.mode = { kind: "settings" };
        return;
      }
      while (this.draftAdvisorRead.length <= index) this.draftAdvisorRead.push(false);
      this.draftAdvisorRead[index] = wanted;
      this.mode = { kind: "settings" };
    }
  }

  private renderAdvisorRead(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "advisor-read" }>,
  ): string[] {
    const choices = [
      "Off: the Advisor reads nothing and works from the brief (default)",
      "On: it may open only the paths the brief names",
    ];
    const blocks = choices.map((choice, index) => [
      selectedLine(this.theme, choice, width, index === mode.selected),
    ]);
    // The step describes the profile this slot would actually run: a slot served by an admitted
    // package loads that package with the tool, so it cannot promise "no extensions". The entry is the
    // whole setting and the selection is the executor's own, so a profile branch that reads another
    // field cannot leave this copy describing something else.
    const entry = resolveDelegateState(this.global, this.draft).advisors[mode.index];
    const served = entry !== undefined && advisorProfile(entry, this.draftAdmissions) !== undefined;
    const description = wrapTextWithAnsi(
      `Advisor ${mode.index + 1} reading. ${served ? ADVISOR_READ_PACKAGE_DESCRIPTION : ADVISOR_READ_DESCRIPTION} A model that cannot accept images will say so instead of describing them, and the host decides which paths read may reach.`,
      width,
    ).slice(0, Math.max(0, budget - Math.min(blocks.length, budget)));
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private handleProviderInput(data: string): void {
    if (this.mode.kind !== "provider") return;
    const count = PROVIDER_CHOICES.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    // Escape keeps the model just chosen with the profile it already had.
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const index = this.mode.index;
      const entries = structuredClone(resolveDelegateState(this.global, this.draft).advisors);
      const entry = entries[index];
      if (!entry) {
        this.mode = { kind: "settings" };
        return;
      }
      if (this.mode.selected === 1) entry.providerExtension = "anthropic-auth";
      else delete entry.providerExtension;
      this.replaceAdvisors(entries);
      // The profile is settled and this slot may read, so the reading question comes next here too.
      this.mode = this.stepAfterProvider(index);
    }
  }

  private renderCorrection(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "correction" }>,
  ): string[] {
    const blocks = LAUNCH_CORRECTION_MODES.map((value, index) => [
      selectedLine(this.theme, CORRECTION_CHOICES[value], width, index === mode.selected),
    ]);
    // Reserve the choices first, so a wrapped explanation never hides the selection.
    const description = wrapTextWithAnsi(CORRECTION_DESCRIPTION, width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private renderGuardConsult(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "guard-consult" }>,
  ): string[] {
    const blocks = GUARD_CONSULT_CHOICES.map((choice, index) => [
      selectedLine(this.theme, choice, width, index === mode.selected),
    ]);
    // Reserve the choices first, so a wrapped explanation never hides the selection.
    const description = wrapTextWithAnsi(GUARD_CONSULT_DESCRIPTION, width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  /**
   * A whole paragraph, wrapped, with one line saying how to leave it. The hint line is reserved
   * first, and a paragraph that does not fit loses its tail behind an explicit ellipsis rather than
   * silently.
   */
  private renderNotice(width: number, budget: number, text: string, hint: string): string[] {
    const hintLine = truncateToWidth(this.theme.fg("dim", hint), width, "");
    const available = Math.max(1, budget - 2);
    const lines = wrapTextWithAnsi(text, width);
    if (lines.length <= available) return [...lines, "", hintLine].slice(0, budget);
    const shown = lines.slice(0, available);
    shown[shown.length - 1] = truncateToWidth(`${shown[shown.length - 1]} …`, width, "…");
    return [...shown, "", hintLine].slice(0, budget);
  }

  private renderGuardReviewerMode(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "guard-reviewer-mode" }>,
  ): string[] {
    const reviewer = this.reviewerState();
    const blocker = reviewer.model === null ? "no-model" : reviewer.blocker;
    const blocks = GUARD_REVIEWER_MODE_CHOICES.map((choice, index) => [
      selectedLine(this.theme, choice, width, index === mode.selected),
    ]);
    // Reserve the choices first, so a wrapped explanation never hides the selection.
    const description = wrapTextWithAnsi(
      blocker ? reviewerRefusalText(blocker) : GUARD_REVIEWER_MODE_DESCRIPTION,
      width,
    ).slice(0, Math.max(0, budget - Math.min(blocks.length, budget)));
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private renderNudge(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "nudge" }>,
  ): string[] {
    const blocks = NUDGE_LEVELS.map((value, index) => [
      selectedLine(this.theme, NUDGE_CHOICES[value], width, index === mode.selected),
    ]);
    // Reserve the choices first, so a wrapped explanation never hides the selection.
    const description = wrapTextWithAnsi(NUDGE_DESCRIPTION, width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private renderEnum(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "enum" }>,
  ): string[] {
    const values =
      mode.field === "intensity"
        ? INTENSITIES
        : mode.field === "preference"
          ? PREFERENCES
          : mode.field === "advisorLaunch"
            ? ADVISOR_LAUNCH_MODES
            : mode.field === "advisorMode"
              ? ADVISOR_MODES
              : CONTEXT_SHUNT_MODES;
    const descriptions =
      mode.field === "intensity"
        ? {
            off: "No execution-delegation policy. Advisor can remain on independently.",
            normal: "Delegate when the expected benefit clearly outweighs overhead.",
            aggressive: "Delegate suitable substantial work by default.",
            orchestrator: "Delegate transferable detail and keep ownership with the main agent.",
          }
        : mode.field === "preference"
          ? {
              efficient: "Tie-break comparable fits toward Small.",
              standard: "No extra Small or Medium bias.",
              intensive: "Tie-break comparable fits toward Medium.",
            }
          : mode.field === "advisorLaunch"
            ? {
                role: "Main agent launches all advisors in one background call.",
                tool: "Explicit consult_advisor launches through the host executor, never from hooks.",
              }
            : mode.field === "advisorMode"
              ? {
                  off: "No Advisor guidance; keep the saved model.",
                  on: "Consult even with delegation off. Sends briefs to another model and may incur cost.",
                  "with-delegation":
                    "Consult only while delegation is active; preserves existing behavior.",
                }
              : {
                  off: "No classification, metrics, archive, or interception.",
                  observe: "Record would-block decisions without changing calls or results.",
                  enforce: "Block only declared excess and protect known textual results.",
                };
    const globalValue =
      mode.field === "contextShunt"
        ? (this.global.contextShunt?.mode ?? "off")
        : (this.global[mode.field] ??
          (mode.field === "intensity"
            ? "off"
            : mode.field === "advisorLaunch"
              ? "tool"
              : mode.field === "advisorMode"
                ? "with-delegation"
                : "standard"));
    const options = [
      {
        label: `${USE_GLOBAL_DEFAULT} (${globalValue})`,
        description: "Use the current global value.",
      },
      ...values.map((value) => ({
        label: value,
        description: descriptions[value],
      })),
    ];
    const blocks = options.map((option, index) => [
      selectedLine(this.theme, option.label, width, index === mode.selected),
      ...wrapTextWithAnsi(this.theme.fg("dim", `  ${option.description}`), width),
    ]);
    return this.renderBlockViewport(blocks, mode.selected, width, budget);
  }

  private renderModel(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "model" }>,
  ): string[] {
    const inputWidth = Math.max(1, width - 8);
    const [input = ""] = this.searchInput.render(inputWidth);
    const inputText = input.startsWith("> ") ? input.slice(2) : input;
    const choices = this.modelChoices(mode.field, mode.query);
    // Every action before the first model is pinned; an Advisor's selector adds its own switch.
    const firstModel = choices.findIndex((choice) => choice.kind === "model");
    const pinnedCount = firstModel < 0 ? choices.length : firstModel;
    const pinned = choices.slice(0, pinnedCount);
    const models = choices.slice(pinnedCount);
    const pinnedLines = pinned.map((choice, index) =>
      selectedLine(
        this.theme,
        choice.description ? `${choice.label} (${choice.description})` : choice.label,
        width,
        mode.selected === index,
      ),
    );
    const dividerRows = budget > pinnedLines.length + 3 ? 1 : 0;
    const selectedChoice = choices[mode.selected];
    const metadata =
      selectedChoice?.kind === "model"
        ? modelMetadata(
            this.candidates.find(
              (model) =>
                modelKey({ provider: model.provider, model: model.id }) === selectedChoice.key,
            ),
          )
        : [];
    const fixedRows = 1 + pinnedLines.length + dividerRows;
    const reservedModelRows = models.length > 0 && budget > fixedRows ? 1 : 0;
    const availableDetailRows = Math.max(0, budget - fixedRows - reservedModelRows - 1);
    const details = metadata.slice(0, availableDetailRows);
    const detailRows = details.length > 0 ? details.length + 1 : 0;
    const availableListRows = Math.max(0, budget - fixedRows - detailRows);
    const listBudget = Math.min(11, availableListRows);
    const modelBlocks = models.map((choice, index) => {
      const combinedIndex = index + pinnedCount;
      const provider = choice.kind === "model" ? choice.reference.provider : "";
      const label = provider
        ? `${choice.label} ${this.theme.fg("muted", `[${provider}]`)}`
        : choice.label;
      return [selectedLine(this.theme, label, width, mode.selected === combinedIndex)];
    });
    const modelSelected = Math.max(0, mode.selected - pinnedCount);
    const modelLines =
      listBudget > 0 && modelBlocks.length > 0
        ? this.renderBlockViewport(modelBlocks, modelSelected, width, listBudget, 10)
        : [];
    if (models.length === 0 && modelLines.length < listBudget) {
      modelLines.push(
        truncateToWidth(
          this.theme.fg(
            "warning",
            mode.query ? `No models match “${mode.query}”.` : "No available models.",
          ),
          width,
          "",
        ),
      );
    }
    return [
      truncateToWidth(`Search: ${inputText}`, width, ""),
      ...pinnedLines,
      ...(dividerRows ? [this.theme.fg("borderMuted", "─".repeat(width))] : []),
      ...modelLines,
      ...(detailRows ? ["", ...details.map((line) => this.theme.fg("muted", `  ${line}`))] : []),
    ].slice(0, budget);
  }

  private renderAdvanced(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "advanced" }>,
  ): string[] {
    const delegateState = resolveDelegateState(this.global, this.draft);
    const effective = delegateState.contextShunt;
    const local = this.draft.contextShunt ?? {};
    const global = this.global.contextShunt ?? {};
    const limit = (key: keyof NonNullable<ContextShuntSettings["limits"]>) => effective.limits[key];
    const value = (field: AdvancedField): string => {
      switch (field) {
        case "readerEnabled":
          return effective.readerEnabled ? "on" : "off";
        case "readerRole":
          return effective.readerRole;
        case "answerMaxBytes":
          return String(effective.answerMaxBytes);
        case "fullReadLines":
        case "fullReadBytes":
        case "targetedReadLines":
        case "targetedReadBytes":
          return String(limit(field));
        case "exceptionPatterns":
          return effective.exceptionPatterns.length
            ? effective.exceptionPatterns.join(", ")
            : "none";
        case "delegationHintPatterns":
          return effective.delegationHintPatterns.length
            ? effective.delegationHintPatterns.join(", ")
            : "none";
        case "resetContextShunt":
          return "Return all ContextShunt fields to inheritance";
        case "back":
          return "Return to delegation settings";
      }
    };
    const source = (field: AdvancedField): string => {
      if (field === "resetContextShunt" || field === "back") return "";
      const key = field as keyof ContextShuntSettings;
      const localValue = isLimitField(field) ? local.limits?.[field] : local[key];
      const globalValue = isLimitField(field) ? global.limits?.[field] : global[key];
      const inheritance = `built-in ${field === "readerEnabled" ? "off" : field === "answerMaxBytes" ? "8192" : "inherit"} · global ${globalValue === undefined ? "—" : "set"} · session ${localValue === undefined ? "inherit" : "set"}`;
      return field === "readerRole"
        ? `${inheritance} · ${this.readerStatusDetails(delegateState).join(" ")}`
        : inheritance;
    };
    const labels: Record<AdvancedField, string> = {
      readerEnabled: "Reader enabled",
      readerRole: "Reader role",
      answerMaxBytes: "Reader answer max bytes",
      fullReadLines: "Full read lines",
      fullReadBytes: "Full read bytes",
      targetedReadLines: "Targeted read lines",
      targetedReadBytes: "Targeted read bytes",
      exceptionPatterns: "Exempt patterns",
      delegationHintPatterns: "Delegation hint patterns",
      resetContextShunt: "Reset ContextShunt draft",
      back: "Back",
    };
    const blocks = ADVANCED_FIELDS.map((field, index) => [
      selectedLine(this.theme, `${labels[field]}: ${value(field)}`, width, index === mode.selected),
      ...wrapTextWithAnsi(this.theme.fg("dim", `  ${source(field)}`), width),
    ]);
    return this.renderBlockViewport(blocks, mode.selected, width, budget);
  }

  private renderAdvancedReaderEnabled(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "advanced-reader-enabled" }>,
  ): string[] {
    const globalEnabled = this.global.contextShunt?.readerEnabled ?? false;
    const choices = [
      {
        label: `${USE_GLOBAL_DEFAULT} (${globalEnabled ? "on" : "off"})`,
        description: "Use the global reader-enabled setting.",
      },
      { label: "off", description: "Do not request inline reader delegation." },
      { label: "on", description: "Allow inline reader delegation when invoked." },
    ];
    return this.renderBlockViewport(
      choices.map((choice, index) => [
        selectedLine(this.theme, choice.label, width, index === mode.selected),
        ...wrapTextWithAnsi(this.theme.fg("dim", `  ${choice.description}`), width),
      ]),
      mode.selected,
      width,
      budget,
    );
  }

  private renderAdvancedReaderRole(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "advanced-reader-role" }>,
  ): string[] {
    const globalRole = this.global.contextShunt?.readerRole ?? "small";
    const roles: Array<{ label: string; description: string }> = [
      {
        label: `${USE_GLOBAL_DEFAULT} (${globalRole})`,
        description: "Use the global reader role.",
      },
      ...(["small", "medium", "large"] as const).map((role) => ({
        label: role,
        description: "Request this existing ordinary role; no separate reader model is stored.",
      })),
    ];
    return this.renderBlockViewport(
      roles.map((role, index) => [
        selectedLine(this.theme, role.label, width, index === mode.selected),
        ...wrapTextWithAnsi(this.theme.fg("dim", `  ${role.description}`), width),
      ]),
      mode.selected,
      width,
      budget,
    );
  }

  private renderAdvancedInput(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "advanced-input" }>,
  ): string[] {
    const labels: Record<EditableAdvancedField, string> = {
      answerMaxBytes: "Reader answer max bytes",
      fullReadLines: "Full read lines",
      fullReadBytes: "Full read bytes",
      targetedReadLines: "Targeted read lines",
      targetedReadBytes: "Targeted read bytes",
      exceptionPatterns: "Exempt patterns",
      delegationHintPatterns: "Delegation hint patterns",
    };
    const instruction = mode.field.endsWith("Patterns")
      ? "Comma-separated glob patterns; blank inherits global."
      : mode.field === "answerMaxBytes"
        ? "Integer from 1024 to 16384; blank inherits global."
        : "Positive integer; blank inherits global.";
    const [input = ""] = this.advancedInput.render(Math.max(1, width - 8));
    return [
      truncateToWidth(labels[mode.field], width, ""),
      ...wrapTextWithAnsi(this.theme.fg("dim", instruction), width),
      truncateToWidth(`Value: ${input.startsWith("> ") ? input.slice(2) : input}`, width, ""),
    ].slice(0, budget);
  }

  /**
   * Advisor continuity is observable and repairable from here, never by editing the private
   * journal. The status line is read without taking the journal lock, and both actions report the
   * outcome in the panel's own message row.
   */
  private async loadContinuity(): Promise<void> {
    if (!this.continuityStatus) return;
    this.continuityBusy = true;
    this.tui.requestRender();
    try {
      this.continuityText = await this.continuityStatus();
    } catch {
      this.continuityText = "Advisor continuity status is unavailable.";
    } finally {
      this.continuityBusy = false;
      this.tui.requestRender();
    }
  }

  private handleContinuityInput(data: string): void {
    if (this.mode.kind !== "continuity") return;
    const count = CONTINUITY_ACTIONS.length + 1;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = count - 1;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const action = CONTINUITY_ACTIONS[this.mode.selected];
      if (!action) {
        this.mode = { kind: "settings" };
        return;
      }
      if (action === "status") {
        void this.loadContinuity();
        return;
      }
      const run = action === "recover" ? this.onRecoverContinuity : this.onResetContinuity;
      if (!run) {
        this.message = {
          kind: "error",
          text: "Advisor continuity is not available in this session.",
        };
        return;
      }
      this.continuityBusy = true;
      void run().then(
        (outcome) => {
          this.message = { kind: outcome.type, text: outcome.message };
          this.continuityBusy = false;
          void this.loadContinuity();
        },
        () => {
          this.message = { kind: "error", text: "Advisor continuity action failed." };
          this.continuityBusy = false;
          this.tui.requestRender();
        },
      );
    }
  }

  private renderContinuity(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "continuity" }>,
  ): string[] {
    const blocks = [
      ...CONTINUITY_ACTIONS.map((action, index) => [
        selectedLine(this.theme, CONTINUITY_LABELS[action], width, index === mode.selected),
      ]),
      [selectedLine(this.theme, "Back", width, mode.selected === CONTINUITY_ACTIONS.length)],
    ];
    const description = wrapTextWithAnsi(CONTINUITY_DESCRIPTION, width).slice(
      0,
      Math.max(0, Math.floor(budget / 2)),
    );
    const status = this.continuityBusy
      ? ["Reading Advisor continuity…"]
      : wrapTextWithAnsi(this.continuityText ?? "No continuity state was read yet.", width);
    const statusRows = status.slice(
      0,
      Math.max(0, budget - description.length - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...statusRows.map((line) => this.theme.fg("dim", line)),
      ...this.renderBlockViewport(
        blocks,
        mode.selected,
        width,
        Math.max(1, budget - description.length - statusRows.length),
      ),
    ];
  }

  /** What this editor already put on disk, so the words never deny a write that happened. */
  private wroteSomething(): boolean {
    return this.branchApplied || this.savedGlobals.size > 0;
  }

  private discardPrompt(): string {
    return this.wroteSomething()
      ? "Leave the changes this attempt did not write?"
      : "Discard unapplied changes?";
  }

  private discardChoices(): [string, string] {
    return ["Keep editing", this.wroteSomething() ? "Leave them" : "Discard changes"];
  }

  private renderDiscard(width: number, budget: number): string[] {
    const options = this.discardChoices();
    const selected = this.mode.kind === "discard-confirm" ? this.mode.selected : 0;
    const lines = [truncateToWidth(this.discardPrompt(), width, ""), ""];
    for (const [index, option] of options.entries()) {
      lines.push(selectedLine(this.theme, option, width, index === selected));
    }
    return lines.slice(0, budget);
  }

  private renderBlockViewport(
    blocks: string[][],
    selected: number,
    width: number,
    budget: number,
    maxVisibleBlocks = Number.POSITIVE_INFINITY,
  ): string[] {
    const totalRows = blocks.reduce((sum, block) => sum + block.length, 0);
    const reserveIndicator = totalRows > budget || blocks.length > maxVisibleBlocks ? 1 : 0;
    const contentBudget = Math.max(1, Math.min(budget - reserveIndicator, maxVisibleBlocks));
    const [start, end] = visibleBlockRange(blocks, selected, contentBudget);
    const lines = blocks
      .slice(start, end)
      .flat()
      .map((line) => truncateToWidth(line, width, ""));
    if (reserveIndicator && lines.length < budget) {
      lines.push(
        truncateToWidth(
          this.theme.fg("dim", `  ${start + 1}–${end} of ${blocks.length}`),
          width,
          "",
        ),
      );
    }
    return lines.slice(0, budget);
  }

  private handleSettingsInput(data: string): void {
    if (matchesKey(data, "up")) this.moveSettings(-1);
    else if (matchesKey(data, "down")) this.moveSettings(1);
    else if (matchesKey(data, "home")) this.settingsIndex = 0;
    else if (matchesKey(data, "end")) this.settingsIndex = this.settingsItems().length - 1;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.requestClose();
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) this.activateSettingsItem();
    else if (data.toLowerCase() === "a") void this.applyDraft();
    // Advisor continuity is one extra row of the same panel, not a second interface.
    else if (data.toLowerCase() === "c") {
      this.mode = { kind: "continuity", selected: 0 };
      void this.loadContinuity();
    }
  }

  private moveSettings(delta: number): void {
    const count = this.settingsItems().length;
    this.settingsIndex = (this.settingsIndex + delta + count) % count;
  }

  private activateSettingsItem(): void {
    const item = this.settingsItems()[this.settingsIndex];
    if (!item) return;
    if (item === "contextAdvanced") {
      this.mode = { kind: "advanced", selected: 0 };
      return;
    }
    if (
      item === "intensity" ||
      item === "preference" ||
      item === "contextShunt" ||
      item === "advisorMode" ||
      item === "advisorLaunch"
    ) {
      const values =
        item === "intensity"
          ? INTENSITIES
          : item === "preference"
            ? PREFERENCES
            : item === "advisorLaunch"
              ? ADVISOR_LAUNCH_MODES
              : item === "advisorMode"
                ? ADVISOR_MODES
                : CONTEXT_SHUNT_MODES;
      const current = item === "contextShunt" ? this.draft.contextShunt?.mode : this.draft[item];
      this.mode = {
        kind: "enum",
        field: item,
        selected: current ? values.indexOf(current as never) + 1 : 0,
      };
      return;
    }
    if (
      item === "small" ||
      item === "medium" ||
      item === "large" ||
      item === "uiDesign" ||
      isAdvisorField(item) ||
      isEntryField(item)
    ) {
      this.openModelSelector(item);
      return;
    }
    if (isThinkingField(item)) {
      this.mode = { kind: "thinking", field: item, selected: this.thinkingSelection(item) };
      return;
    }
    if (item === "advisorLevel") {
      this.mode = {
        kind: "nudge",
        selected: NUDGE_LEVELS.indexOf(this.draftAdvisorLevel),
      };
      return;
    }
    if (item === "guardConsult") {
      this.mode = {
        kind: "guard-consult",
        selected: this.draftGuardMode.consultBeforeFirstChange ? 1 : 0,
      };
      return;
    }
    if (item === "guardReviewerModel") {
      this.openModelSelector(item);
      return;
    }
    if (item === "guardReviewerMode") {
      this.mode = {
        kind: "guard-reviewer-mode",
        selected: this.draftGuardMode.reviewer.mode === "enforce" ? 1 : 0,
      };
      return;
    }
    if (item === "launchCorrection") {
      this.mode = {
        kind: "correction",
        selected: LAUNCH_CORRECTION_MODES.indexOf(this.draftLaunchCorrection),
      };
      return;
    }
    if (item === "apply") void this.applyDraft();
    else if (item === "save-defaults") void this.saveDefaults();
    else if (item === "reset")
      this.draft = { schemaVersion: CURRENT_SCHEMA_VERSION, intensity: "off", advisorMode: "off" };
    else this.requestClose();
  }

  private handleEnumInput(data: string): void {
    if (this.mode.kind !== "enum") return;
    const values =
      this.mode.field === "intensity"
        ? INTENSITIES
        : this.mode.field === "preference"
          ? PREFERENCES
          : this.mode.field === "advisorLaunch"
            ? ADVISOR_LAUNCH_MODES
            : this.mode.field === "advisorMode"
              ? ADVISOR_MODES
              : CONTEXT_SHUNT_MODES;
    const count = values.length + 1;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = count - 1;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const selected = this.mode.selected;
      const field = this.mode.field;
      if (selected === 0) {
        if (field === "contextShunt") {
          const context = { ...(this.draft.contextShunt ?? {}) };
          delete context.mode;
          this.replaceContextDraft(context);
        } else delete this.draft[field];
      } else if (field === "intensity") this.draft.intensity = values[selected - 1] as Intensity;
      else if (field === "preference") this.draft.preference = values[selected - 1] as Preference;
      else if (field === "advisorLaunch")
        this.draft.advisorLaunch = values[selected - 1] as AdvisorLaunch;
      else if (field === "advisorMode")
        this.draft.advisorMode = values[selected - 1] as AdvisorMode;
      else
        this.draft.contextShunt = {
          ...(this.draft.contextShunt ?? {}),
          mode: values[selected - 1] as "off" | "observe" | "enforce",
        };
      this.mode = { kind: "settings" };
    }
  }

  private thinkingSelection(field: ThinkingField): number {
    const key = THINKING_FIELD_KEYS[field];
    const policy = this.thinkingSetting(this.draft, key);
    if (policy === undefined) return 0;
    if (!policy) return 1;
    const choices = this.thinkingChoices(field);
    const wanted: ThinkingAction = "level" in policy ? "fixed" : "range";
    const index = choices.findIndex((choice) => choice.action === wanted);
    return index < 0 ? 1 : index;
  }

  private handleThinkingInput(data: string): void {
    if (this.mode.kind !== "thinking") return;
    const count = this.thinkingChoices(this.mode.field).length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = count - 1;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) this.activateThinkingChoice();
  }

  private activateThinkingChoice(): void {
    if (this.mode.kind !== "thinking") return;
    const field = this.mode.field;
    const choice = this.thinkingChoices(field)[this.mode.selected];
    if (!choice) return;
    if (choice.action === "inherit") {
      this.setThinkingPolicy(field, undefined);
      this.mode = { kind: "settings" };
      return;
    }
    if (choice.action === "unset") {
      this.setThinkingPolicy(field, null);
      this.mode = { kind: "settings" };
      return;
    }
    this.mode = {
      kind: "thinking-level",
      field,
      target: choice.action === "fixed" ? "fixed" : "min",
      selected: this.thinkingLevelSelection(field, choice.action === "fixed" ? "fixed" : "min"),
    };
  }

  private thinkingLevelSelection(
    field: ThinkingField,
    target: "fixed" | "min" | "max",
    minimum?: ThinkingLevelName,
  ): number {
    const key = THINKING_FIELD_KEYS[field];
    const policy = this.thinkingSetting(this.draft, key) ?? this.thinkingSetting(this.global, key);
    const levels = this.availableThinkingLevels({
      kind: "thinking-level",
      field,
      target,
      selected: 0,
      ...(minimum ? { minimum } : {}),
    });
    const wanted = !policy
      ? undefined
      : target === "fixed"
        ? "level" in policy
          ? policy.level
          : policy.min
        : target === "min"
          ? "level" in policy
            ? policy.level
            : policy.min
          : "level" in policy
            ? undefined
            : policy.max;
    const index = wanted ? levels.indexOf(wanted) : -1;
    return index >= 0 ? index : 0;
  }

  private handleThinkingLevelInput(data: string): void {
    if (this.mode.kind !== "thinking-level") return;
    const field = this.mode.field;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "thinking", field, selected: this.thinkingSelection(field) };
      return;
    }
    const levels = this.availableThinkingLevels(this.mode);
    if (levels.length === 0) return;
    if (matchesKey(data, "up")) this.mode.selected = Math.max(0, this.mode.selected - 1);
    else if (matchesKey(data, "down"))
      this.mode.selected = Math.min(levels.length - 1, this.mode.selected + 1);
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = levels.length - 1;
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) this.commitThinkingLevel();
  }

  private commitThinkingLevel(): void {
    if (this.mode.kind !== "thinking-level") return;
    const { field, target } = this.mode;
    const level = this.availableThinkingLevels(this.mode)[this.mode.selected];
    if (!level) return;
    if (target === "fixed") {
      this.setThinkingPolicy(field, { level });
      this.mode = { kind: "settings" };
      return;
    }
    if (target === "min") {
      this.mode = {
        kind: "thinking-level",
        field,
        target: "max",
        selected: this.thinkingLevelSelection(field, "max", level),
        minimum: level,
      };
      return;
    }
    const minimum = this.mode.minimum ?? level;
    this.setThinkingPolicy(
      field,
      minimum === level ? { level: minimum } : { min: minimum, max: level },
    );
    this.mode = { kind: "settings" };
  }

  private setThinkingPolicy(field: ThinkingField, policy: ThinkingPolicy | null | undefined): void {
    const key = THINKING_FIELD_KEYS[field];
    const thinking: SessionThinkingSettings = { ...(this.draft.thinking ?? {}) };
    if (policy === undefined) delete thinking[key];
    else thinking[key] = policy;
    if (Object.keys(thinking).length) this.draft.thinking = thinking;
    else delete this.draft.thinking;
  }

  private handleAdvancedInput(data: string): void {
    if (this.mode.kind !== "advanced") return;
    if (matchesKey(data, "up"))
      this.mode.selected =
        (this.mode.selected - 1 + ADVANCED_FIELDS.length) % ADVANCED_FIELDS.length;
    else if (matchesKey(data, "down"))
      this.mode.selected = (this.mode.selected + 1) % ADVANCED_FIELDS.length;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = ADVANCED_FIELDS.length - 1;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) this.activateAdvancedField();
  }

  private activateAdvancedField(): void {
    if (this.mode.kind !== "advanced") return;
    const field = ADVANCED_FIELDS[this.mode.selected];
    if (!field) return;
    if (field === "back") {
      this.mode = { kind: "settings" };
      return;
    }
    if (field === "resetContextShunt") {
      delete this.draft.contextShunt;
      return;
    }
    if (field === "readerEnabled") {
      const selected = this.draft.contextShunt?.readerEnabled;
      this.mode = {
        kind: "advanced-reader-enabled",
        selected: selected === undefined ? 0 : selected ? 2 : 1,
      };
      return;
    }
    if (field === "readerRole") {
      const selected = this.draft.contextShunt?.readerRole;
      this.mode = {
        kind: "advanced-reader-role",
        selected: selected ? (["small", "medium", "large"] as const).indexOf(selected) + 1 : 0,
      };
      return;
    }
    this.advancedInput.setValue(this.advancedRawValue(field));
    this.mode = { kind: "advanced-input", field };
  }

  private handleAdvancedReaderEnabledInput(data: string): void {
    if (this.mode.kind !== "advanced-reader-enabled") return;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected + 2) % 3;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % 3;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = 2;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "advanced", selected: 0 };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const readerEnabled = this.mode.selected === 0 ? undefined : this.mode.selected === 2;
      this.setContextReaderEnabled(readerEnabled);
      this.mode = { kind: "advanced", selected: 0 };
    }
  }

  private handleAdvancedReaderRoleInput(data: string): void {
    if (this.mode.kind !== "advanced-reader-role") return;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected + 3) % 4;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % 4;
    else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = 3;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "advanced", selected: 0 };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      const role =
        this.mode.selected === 0
          ? undefined
          : (["small", "medium", "large"] as const)[this.mode.selected - 1];
      this.setContextValue("readerRole", role);
      this.mode = { kind: "advanced", selected: 0 };
    }
  }

  private handleAdvancedValueInput(data: string): void {
    if (this.mode.kind !== "advanced-input") return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "advanced", selected: 0 };
      return;
    }
    if (matchesKey(data, "enter")) {
      this.commitAdvancedValue(this.mode.field);
      return;
    }
    this.advancedInput.handleInput(data);
  }

  private advancedRawValue(field: EditableAdvancedField): string {
    const context = this.draft.contextShunt;
    if (field === "exceptionPatterns" || field === "delegationHintPatterns")
      return context?.[field]?.join(", ") ?? "";
    if (field === "answerMaxBytes") return String(context?.answerMaxBytes ?? "");
    return isLimitField(field) ? String(context?.limits?.[field] ?? "") : "";
  }

  private commitAdvancedValue(field: EditableAdvancedField): void {
    const raw = this.advancedInput.getValue().trim();
    if (!raw) {
      if (field === "exceptionPatterns" || field === "delegationHintPatterns")
        this.setContextValue(field, undefined);
      else if (field === "answerMaxBytes") this.setContextAnswerMaxBytes(undefined);
      else this.setContextLimit(field, undefined);
      this.mode = { kind: "advanced", selected: 0 };
      return;
    }
    if (field === "exceptionPatterns" || field === "delegationHintPatterns") {
      const patterns = raw
        .split(",")
        .map((pattern) => pattern.trim())
        .filter(Boolean);
      if (
        patterns.length > 32 ||
        patterns.some(
          (pattern) =>
            pattern.length > 256 ||
            pattern.includes("\0") ||
            pattern.includes("..") ||
            /^(?:[A-Za-z]:[\\/]|\\\\)/.test(pattern),
        )
      ) {
        this.message = {
          kind: "error",
          text: "Use up to 32 safe relative patterns.",
        };
        return;
      }
      this.setContextValue(field, patterns);
      this.mode = { kind: "advanced", selected: 0 };
      return;
    }
    const value = Number(raw);
    const [minimum, maximum] = field === "answerMaxBytes" ? [1024, 16384] : [1, 1024 * 1024];
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      this.message = {
        kind: "error",
        text:
          field === "answerMaxBytes"
            ? "Enter an integer from 1024 to 16384."
            : "Enter a positive integer no greater than 1048576.",
      };
      return;
    }
    if (field === "answerMaxBytes") this.setContextAnswerMaxBytes(value);
    else this.setContextLimit(field, value);
    this.mode = { kind: "advanced", selected: 0 };
  }

  private setContextReaderEnabled(value: boolean | undefined): void {
    const context: ContextShuntSettings = { ...(this.draft.contextShunt ?? {}) };
    if (value === undefined) delete context.readerEnabled;
    else context.readerEnabled = value;
    this.replaceContextDraft(context);
  }

  private setContextAnswerMaxBytes(value: number | undefined): void {
    const context: ContextShuntSettings = { ...(this.draft.contextShunt ?? {}) };
    if (value === undefined) delete context.answerMaxBytes;
    else context.answerMaxBytes = value;
    this.replaceContextDraft(context);
  }

  private setContextValue(
    key: "readerRole" | "exceptionPatterns" | "delegationHintPatterns",
    value: ModelRole | string[] | undefined,
  ): void {
    const context: ContextShuntSettings = {
      ...(this.draft.contextShunt ?? {}),
    };
    if (value === undefined) delete context[key];
    else if (key === "readerRole") context.readerRole = value as ModelRole;
    else context[key] = value as string[];
    this.replaceContextDraft(context);
  }

  private setContextLimit(field: LimitField, value: number | undefined): void {
    const context: ContextShuntSettings = {
      ...(this.draft.contextShunt ?? {}),
    };
    const limits = { ...(context.limits ?? {}) };
    if (value === undefined) delete limits[field];
    else limits[field] = value;
    if (Object.keys(limits).length) context.limits = limits;
    else delete context.limits;
    this.replaceContextDraft(context);
  }

  private replaceContextDraft(context: ContextShuntSettings): void {
    if (Object.keys(context).length) this.draft.contextShunt = context;
    else delete this.draft.contextShunt;
  }

  private openModelSelector(field: PanelModelField): void {
    this.searchInput.setValue("");
    const choices = this.modelChoices(field, "");
    const current =
      field === "guardReviewerModel"
        ? this.reviewerReference()
        : isEntryField(field)
          ? (this.entryList(entryKeyOf(field)) ?? null)
          : this.modelSetting(this.draft, field);
    let selected = 0;
    if (current === null) selected = choices.findIndex((choice) => choice.kind === "disabled");
    else if (current) selected = choices.findIndex((choice) => choice.key === modelKey(current));
    this.mode = {
      kind: "model",
      field,
      selected: Math.max(0, selected),
      query: "",
    };
  }

  private handleModelInput(data: string): void {
    if (this.mode.kind !== "model") return;
    const choices = this.modelChoices(this.mode.field, this.mode.query);
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "settings" };
      return;
    }
    if (matchesKey(data, "up")) this.moveModelSelection(-1, choices.length);
    else if (matchesKey(data, "down")) this.moveModelSelection(1, choices.length);
    else if (matchesKey(data, "pageUp"))
      this.moveModelSelection(-this.modelPageSize(), choices.length);
    else if (matchesKey(data, "pageDown"))
      this.moveModelSelection(this.modelPageSize(), choices.length);
    else if (matchesKey(data, "enter")) this.chooseModel(choices[this.mode.selected]);
    else {
      const previous = choices[this.mode.selected];
      this.searchInput.handleInput(data);
      this.mode.query = this.searchInput.getValue();
      const nextChoices = this.modelChoices(this.mode.field, this.mode.query);
      const preserved =
        previous?.kind === "model"
          ? nextChoices.findIndex((choice) => choice.key === previous.key)
          : -1;
      this.mode.selected = preserved >= 0 ? preserved : 0;
    }
  }

  private moveModelSelection(delta: number, count: number): void {
    if (this.mode.kind !== "model" || count === 0) return;
    this.mode.selected = Math.max(0, Math.min(count - 1, this.mode.selected + delta));
  }

  private modelPageSize(): number {
    return Math.max(1, Math.floor((this.tui.terminal.rows - 8) / 2));
  }

  private chooseModel(choice: ModelChoice | undefined): void {
    if (!choice || this.mode.kind !== "model") return;
    const field = this.mode.field;
    if (isAdvisorField(field)) {
      const index = advisorIndex(field);
      // The switch changes no model, so it keeps the selector open and the label shows the new state
      // on the next render, unless no writer exists for the file and the edit has to be refused.
      if (choice.kind === "advisor-filter") {
        if (!this.onSaveAdvisorFilter) {
          this.message = {
            kind: "error",
            text: noWriterText("delegation-policy.advisor-filters.json"),
          };
          this.mode = { kind: "settings" };
          return;
        }
        while (this.draftAdvisorFilter.length <= index) this.draftAdvisorFilter.push(false);
        this.draftAdvisorFilter[index] = !this.draftAdvisorFilter[index];
        return;
      }
      const entries = structuredClone(resolveDelegateState(this.global, this.draft).advisors);
      const previous = entries[index];
      const global =
        choice.kind === "global" ? configuredAdvisors(this.global)?.[index] : undefined;
      const reference = choice.kind === "model" ? choice.reference : global;
      if (index > entries.length && reference) {
        this.message = {
          kind: "error",
          text: `Configure Advisor ${index} before adding Advisor ${index + 1}.`,
        };
        return;
      }
      if (!reference) {
        // Advisor 1 anchors the list; removing a later entry moves the next one up.
        if (index === 0) entries.length = 0;
        else entries.splice(index, 1);
        // A removal renumbers the slots, so the flags move with their Advisor here: the one that moves
        // up keeps its own capability, and emptying the list empties the flags. This is the one edit
        // in this picker that restages a shared file, and the Apply confirmation names it.
        this.draftAdvisorRead = entries.length
          ? trimAdvisorRead(this.draftAdvisorRead.filter((_, slot) => slot !== index))
          : [];
        this.draftAdvisorFilter = entries.length
          ? trimAdvisorFilter(this.draftAdvisorFilter.filter((_, slot) => slot !== index))
          : [];
      } else if (choice.kind === "global") entries[index] = structuredClone(reference);
      else
        entries[index] = {
          ...reference,
          // The Anthropic profile only applies to Anthropic models; it follows a model change there.
          ...(previous?.providerExtension && reference.provider === "anthropic"
            ? { providerExtension: previous.providerExtension }
            : {}),
        };
      if (choice.kind === "global" && index === 0) {
        delete this.draft.advisors;
        delete this.draft.advisor;
        if (this.draft.thinking) delete this.draft.thinking.advisor;
      } else this.replaceAdvisors(entries);
      if (!entries.length && choice.kind === "disabled") this.draft.advisorMode = "off";
      // A flag belongs to its slot in the shared file, and choosing a model for this conversation does
      // not rewrite that file: shortening or padding the list here would stage a global write behind
      // a session edit, and a flag past the list reads as absent. The switch in this picker is where
      // the flag is turned on or off, and the row shows the result. Only a removal, above, moves the
      // flags, because it is the one edit that changes what each slot means.
      if (choice.kind === "model" && choice.reference.provider === RESERVED_PROVIDER) {
        // Anthropic's own opt-in, then the reading question: the same chain as any other provider,
        // with its two profiles instead of a provider admission.
        this.mode = {
          kind: "provider",
          index,
          selected: entries[index]?.providerExtension ? 1 : 0,
        };
      } else if (reference && this.offersExtension(reference.provider)) {
        // A model goes through the same chain whether it was picked by hand or inherited from the
        // global default: its provider's package first, then the reading question.
        const provider = reference.provider;
        const current = admissionFor(this.draftAdmissions, provider);
        const selected = current
          ? this.extensionChoices(provider).findIndex(
              (pkg) => pkg?.package === current.package && pkg.version === current.version,
            )
          : 0;
        this.mode = { kind: "extension", index, provider, selected: Math.max(0, selected) };
      } else if (reference) this.mode = this.stepAfterProvider(index);
      else this.mode = { kind: "settings" };
      return;
    }
    if (field === "guardReviewerModel") {
      // Without a writer the choice would show in the row and never reach the file, so it is refused.
      if (!this.onSaveGuardMode) {
        this.message = { kind: "error", text: noWriterText("delegation-policy.guard.json") };
        this.mode = { kind: "settings" };
        return;
      }
      const model = choice.kind === "model" ? formatModelRef(choice.reference) : null;
      // Choosing a model, the same one or another, always starts in observe: nothing enforces on a
      // model the user has not seen it run in this session.
      const mode: GuardReviewerMode = model === null ? "off" : "observe";
      this.draftGuardMode = { ...this.draftGuardMode, reviewer: { model, mode } };
      // What travels and what it costs is said once, here, where the model is chosen.
      this.mode =
        model === null
          ? { kind: "settings" }
          : { kind: "guard-reviewer-notice", text: guardReviewerDisclosure(model) };
      return;
    }
    if (isEntryField(field)) {
      const key = entryKeyOf(field);
      const family = entryFamilyOf(key);
      if (!this.onSaveRoleEntries) {
        this.message = { kind: "error", text: noWriterText("delegation-policy.roles.json") };
        this.mode = { kind: "settings" };
        return;
      }
      // A branch value applies to this session only and cannot be written to the global sidecar, so
      // an entry edit refuses instead of persisting it as "the global default".
      const firstKey = optionalRoleEntryKeys(family)[0]!;
      if (Object.hasOwn(this.draft, firstKey)) {
        this.message = {
          kind: "error",
          text: `Clear the session override of ${ROLE_LABELS[firstKey]} (session.${firstKey}) before configuring the global entries.`,
        };
        this.mode = { kind: "settings" };
        return;
      }
      const index = optionalRoleEntryKeys(family).indexOf(key);
      // Seed from what this editor has staged, so two edits in one session build on each other, and
      // mirror the document's Visual Design entry 1 in because the sidecar may not hold it yet. The
      // branch case is refused above, so nothing from this session can reach the shared file.
      const entries = copyRoleEntries(this.draftRoleEntries)[family];
      const documentEntry = family === "uiDesign" ? this.global.uiDesign : undefined;
      if (documentEntry) {
        const first = entries[0];
        if (
          !first ||
          first.provider !== documentEntry.provider ||
          first.model !== documentEntry.model
        )
          entries[0] = { ...documentEntry };
      }
      if (choice.kind === "model") {
        if (index > entries.length) {
          this.message = {
            kind: "error",
            text: `Configure ${ROLE_LABELS[key]} first; entries keep their order.`,
          };
          this.mode = { kind: "settings" };
          return;
        }
        // Thinking lives in the same file and this row does not edit it, so a model change keeps it.
        const previous = entries[index];
        const entry = {
          provider: choice.reference.provider,
          model: choice.reference.model,
          ...(previous?.thinking ? { thinking: previous.thinking } : {}),
        };
        if (entries[index]) entries[index] = entry;
        else entries.push(entry);
        // A family never holds one `provider/model` twice, so a repeated model is refused here with
        // the value that was chosen instead of being staged for a writer that would reject the list.
        const value = `${entry.provider}/${entry.model}`;
        const occurrences = entries.filter(
          (candidate) => `${candidate.provider}/${candidate.model}` === value,
        ).length;
        if (occurrences > 1) {
          this.message = {
            kind: "error",
            text: `${ROLE_LABELS[key]} refused: ${value} is already configured in this family, and one family cannot hold the same model twice; the previous entries were left in place.`,
          };
          this.mode = { kind: "settings" };
          return;
        }
      } else if (index < entries.length) entries.splice(index, 1);
      this.draftRoleEntries[family] = entries;
      // Say it as soon as the model is chosen, not only after a save: the panel is the moment the
      // user can still pick a model that reads images.
      const blind = family === "vision" ? this.blindVisionEntries(entries) : undefined;
      if (blind)
        this.message = {
          kind: "info",
          text: `${blind} It will not be advertised or launchable until it points at a model that reads images.`,
        };
      this.mode = { kind: "settings" };
      return;
    }
    if (choice.kind === "global") delete this.draft[field];
    else if (choice.kind === "disabled") {
      this.draft[field] = null;
    } else if (choice.kind === "model") this.draft[field] = { ...choice.reference };
    this.mode = { kind: "settings" };
  }

  private replaceAdvisors(entries: NonNullable<GlobalDefaults["advisors"]>): void {
    delete this.draft.advisor;
    if (this.draft.thinking) delete this.draft.thinking.advisor;
    this.draft.advisors = entries.length ? entries : null;
  }

  /** The companion's "provider/id" as a reference, so the picker can preselect it. */
  private reviewerReference(): ModelRef | null {
    const model = this.draftGuardMode.reviewer.model;
    if (model === null) return null;
    const separator = model.indexOf("/");
    return { provider: model.slice(0, separator), model: model.slice(separator + 1) };
  }

  private modelChoices(field: PanelModelField, query: string): ModelChoice[] {
    if (field === "guardReviewerModel") return this.reviewerChoices(query);
    // An entry has no session state and no inherited default: it is either a model or nothing, so the
    // only pinned choice is the removal that closes the family's gap.
    const entry = isEntryField(field) ? this.entryList(entryKeyOf(field)) : undefined;
    const global = isEntryField(field) ? entry : this.modelSetting(this.global, field);
    const globalDescription =
      field === "uiDesign" || isAdvisorField(field) || isEntryField(field)
        ? global
          ? modelText(global)
          : "disabled"
        : rawModelText(global, "not configured");
    const pinned: ModelChoice[] = isEntryField(field)
      ? [{ kind: "disabled", key: "disabled", label: REMOVE_ENTRY, description: globalDescription }]
      : [
          {
            kind: "global",
            key: "global",
            label: USE_GLOBAL_DEFAULT,
            description: globalDescription,
          },
          { kind: "disabled", key: "disabled", label: DISABLE_FOR_SESSION },
        ];
    const filtered = query
      ? fuzzyFilter(this.candidates, query, (model) =>
          `${model.provider} ${model.provider}/${model.id} ${model.provider} ${model.id} ${model.name ?? ""}`.trim(),
        )
      : this.candidates;
    // The switch joins the pinned actions instead of the model list: it changes no model, it must be
    // reachable without scrolling past every model, and it is offered for any configured Advisor,
    // session-only included, because the flag is global and the row has no other way to reach it.
    const advisorSwitch: ModelChoice[] =
      isAdvisorField(field) &&
      resolveDelegateState(this.global, this.draft).advisors[advisorIndex(field)]
        ? [
            {
              kind: "advisor-filter",
              key: "advisor-filter",
              label: `Content filter: ${this.draftAdvisorFilter[advisorIndex(field)] ? "cyber, on" : "none"}`,
              // Only the on state claims an effect, so the off row does not describe one.
              ...(this.draftAdvisorFilter[advisorIndex(field)]
                ? { description: "softens security briefs" }
                : {}),
            },
          ]
        : [];
    return [
      ...pinned,
      ...advisorSwitch,
      ...filtered.map<ModelChoice>((model) => ({
        kind: "model",
        key: modelKey({ provider: model.provider, model: model.id }),
        label: model.id,
        ...(model.name && model.name !== model.id ? { description: model.name } : {}),
        reference: { provider: model.provider, model: model.id },
      })),
    ];
  }

  /**
   * The role picker for the reviewer: one pinned `None`, then the models this host can already use.
   * The main model is not offered, because a reviewer that is the agent judging itself would answer
   * with the same model and the same prompt, and its own calls are the ones under review.
   */
  private reviewerChoices(query: string): ModelChoice[] {
    const filtered = query
      ? fuzzyFilter(this.candidates, query, (model) =>
          `${model.provider} ${model.provider}/${model.id} ${model.provider} ${model.id} ${model.name ?? ""}`.trim(),
        )
      : this.candidates;
    return [
      {
        kind: "disabled",
        key: "disabled",
        label: GUARD_REVIEWER_NONE,
        description: GUARD_REVIEWER_NONE_DESCRIPTION,
      },
      ...filtered
        .filter((model) => !this.isMainModel(model))
        .map<ModelChoice>((model) => ({
          kind: "model",
          key: modelKey({ provider: model.provider, model: model.id }),
          label: model.id,
          ...(model.name && model.name !== model.id ? { description: model.name } : {}),
          reference: { provider: model.provider, model: model.id },
        })),
    ];
  }

  private isMainModel(model: Model<Api>): boolean {
    return formatModelRef({ provider: model.provider, model: model.id }) === this.mainModel;
  }

  private handleDiscardInput(data: string): void {
    if (this.mode.kind !== "discard-confirm") return;
    if (matchesKey(data, "up") || matchesKey(data, "down"))
      this.mode.selected = this.mode.selected === 0 ? 1 : 0;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      if (this.mode.selected === 0) this.mode = { kind: "settings" };
      else this.onDone("cancelled");
    }
  }

  private requestClose(): void {
    if (this.isDirty()) this.mode = { kind: "discard-confirm", selected: 0 };
    else this.onDone("cancelled");
  }

  private async applyDraft(): Promise<void> {
    if (!this.isDirty()) {
      this.message = { kind: "info", text: "No changes to apply." };
      this.tui.requestRender();
      return;
    }
    // A draft that also changes a user-scope file states which files those are before it starts,
    // and writes nothing until the user confirms them.
    if (this.globalsDirty()) {
      this.mode = { kind: "global-write-confirm", purpose: "apply", text: this.applyConfirmText() };
      return;
    }
    await this.runApply();
  }

  /**
   * Write the branch first and the shared files second: a failed append then leaves every global file
   * untouched, and a failed global write is reported with the session part already on disk.
   */
  private async runApply(): Promise<void> {
    this.working = "Applying changes…";
    this.tui.requestRender();
    try {
      // Only a changed session draft has an entry to append: a draft that stages sidecar settings
      // alone leaves the branch as it is.
      const appends = !sameSessionState(this.original, this.draft);
      // The branch only holds the draft once this attempt appended it; a stale flag would let a later
      // failure claim a part that a newer edit has not reached yet.
      if (appends) this.branchApplied = false;
      if (appends && !(await this.onApply(cloneSession(this.draft)))) {
        this.message = {
          kind: "error",
          text: "Could not apply session settings. No global file was written; try again.",
        };
        return;
      }
      if (appends) this.branchApplied = true;
      // The branch holds this state now, so a retry after a failed global write skips the append, and
      // the retry still reports the branch as written instead of denying the previous attempt.
      this.original = cloneSession(this.draft);
      if (this.globalsDirty() && !(await this.saveGlobalSteps(this.branchApplied))) return;
      const savedFiles = this.savedGlobalFiles();
      if (savedFiles.length) this.onApplied?.(savedFiles);
      this.onDone("applied");
    } catch {
      this.message = {
        kind: "error",
        text: `Could not apply session settings. Try again.${savedClause(this.savedGlobalsList())}`,
      };
    } finally {
      this.working = undefined;
      this.tui.requestRender();
    }
  }

  /**
   * This save replaces the shared defaults with what this conversation runs, so it states the values
   * it would promote and the files it would write, and writes nothing until the user confirms them.
   */
  private async saveDefaults(): Promise<void> {
    this.mode = {
      kind: "global-write-confirm",
      purpose: "save-defaults",
      text: this.saveDefaultsConfirmText(),
    };
  }

  private async runSaveDefaults(): Promise<void> {
    this.working = "Saving defaults…";
    this.tui.requestRender();
    try {
      if (this.globalsDirty() && !(await this.saveGlobalSteps(false))) return;
      const kept = savedClause(this.savedGlobalsList());
      const outcome = await this.onSaveDefaults(cloneSession(this.draft));
      if (outcome.kind === "saved") {
        this.global = structuredClone(outcome.defaults);
        this.diagnostics.length = 0;
        this.message = {
          kind: "info",
          text: `Saved effective delegation settings as global defaults.${kept}`,
        };
      } else if (outcome.kind === "partial") {
        if (outcome.defaults) this.global = structuredClone(outcome.defaults);
        if (outcome.diagnostics)
          this.diagnostics.splice(0, this.diagnostics.length, ...outcome.diagnostics);
        this.message = {
          kind: "error",
          text: `Partially saved: the delegation file and the Advisor companion may disagree.${kept}`,
        };
      } else {
        // The defaults step did not commit. A global step that did is named instead of denied.
        this.message = {
          kind: "error",
          text: kept
            ? `Could not save global defaults.${kept}`
            : "Could not save global defaults. Nothing was changed on disk.",
        };
      }
    } catch {
      this.message = {
        kind: "error",
        text: `Could not save global defaults. Check /delegate status before retrying.${savedClause(this.savedGlobalsList())}`,
      };
    } finally {
      this.working = undefined;
      this.tui.requestRender();
    }
  }

  /**
   * Admissions are global, so Apply and Save both store a changed set before their own step. A
   * failure stops that step, and it reports the branch as written whenever this attempt already
   * appended the draft.
   */
  private async saveAdmissions(sessionApplied: boolean): Promise<boolean> {
    let saved: boolean;
    try {
      saved = (await this.onSaveAdmissions?.(structuredClone(this.draftAdmissions))) ?? false;
    } catch {
      saved = false;
    }
    if (saved) {
      this.admissions = structuredClone(this.draftAdmissions);
      this.savedGlobals.set("admissions", "the provider extension admission");
    } else
      this.message = {
        kind: "error",
        text: `Could not save provider extensions.${this.globalFailureTail(sessionApplied)}`,
      };
    return saved;
  }

  /**
   * The correction mode is global, so Apply and Save both write a changed value before their own
   * step. A failure stops that step: an unreadable file is reported instead of overwritten, and no
   * later write can report success for it.
   */
  private async saveLaunchCorrection(): Promise<LaunchCorrectionSaveResult> {
    let result: LaunchCorrectionSaveResult;
    try {
      result = (await this.onSaveLaunchCorrection?.(this.draftLaunchCorrection)) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.launchCorrection = this.draftLaunchCorrection;
      this.savedGlobals.set(
        "launchCorrection",
        `the launch correction mode (${this.draftLaunchCorrection})`,
      );
    }
    return result;
  }

  /**
   * The guard settings are user scope only, so Apply and Save both write a changed value before
   * their own step. One step writes the whole companion, because both rows and the switch share it.
   * A failure stops that step: an unreadable file is reported instead of overwritten.
   */
  private async saveGuardMode(): Promise<GuardModeSaveResult> {
    let result: GuardModeSaveResult;
    try {
      result = (await this.onSaveGuardMode?.(structuredClone(this.draftGuardMode))) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.guardMode = structuredClone(this.draftGuardMode);
      this.savedGlobals.set("guardMode", guardModeSummary(this.draftGuardMode));
    }
    return result;
  }

  /**
   * The nudge level is global, so Apply and Save both write a changed value before their own
   * step. A failure stops that step: an unreadable file is reported instead of overwritten.
   */
  private async saveAdvisorLevel(): Promise<AdvisorLevelSaveResult> {
    let result: AdvisorLevelSaveResult;
    try {
      result = (await this.onSaveAdvisorLevel?.(this.draftAdvisorLevel)) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.advisorLevel = this.draftAdvisorLevel;
      this.savedGlobals.set("advisorLevel", `the Advisor nudge level (${this.draftAdvisorLevel})`);
    }
    return result;
  }

  /**
   * Store the global steps this attempt needs, in order, and stop at the first failure. A step that
   * already committed stays on disk and is named by the failure message; nothing is rolled back.
   */
  private async saveGlobalSteps(sessionApplied: boolean): Promise<boolean> {
    if (this.admissionsDirty() && !(await this.saveAdmissions(sessionApplied))) return false;
    if (this.advisorReadDirty()) {
      const result = await this.saveAdvisorRead();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorReadFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
        };
        return false;
      }
    }
    if (this.advisorFilterDirty()) {
      const result = await this.saveAdvisorFilter();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorFilterFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
        };
        return false;
      }
    }
    if (this.roleEntriesDirty()) {
      const result = await this.saveRoleEntries();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${roleEntriesFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
        };
        return false;
      }
    }
    if (this.advisorLevelDirty()) {
      const result = await this.saveAdvisorLevel();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorLevelFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
        };
        return false;
      }
    }
    if (this.guardModeDirty()) {
      const result = await this.saveGuardMode();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${guardModeFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
        };
        return false;
      }
    }
    if (!this.launchCorrectionDirty()) return true;
    const result = await this.saveLaunchCorrection();
    if (result === "saved" || result === "unchanged") return true;
    this.message = {
      kind: "error",
      text: `${correctionFailureText(result)}${this.globalFailureTail(sessionApplied)}`,
    };
    return false;
  }

  /**
   * What a failed global step leaves behind. After an Apply the branch already holds the draft, so the
   * tail names what is on disk instead of reading as if nothing had changed.
   */
  private globalFailureTail(sessionApplied: boolean): string {
    const saved = savedClause(this.savedGlobalsList());
    if (!sessionApplied) return saved || " Nothing else was changed.";
    return ` The session part was applied to this branch.${saved} No later global file was written.`;
  }

  private savedGlobalsList(): string[] {
    return [...this.savedGlobals.values()];
  }

  /** The files the global steps of this Apply or Save would write, in the order they run. */
  private dirtyGlobalFiles(): string[] {
    const files: string[] = [];
    if (this.admissionsDirty()) files.push(GLOBAL_STEP_FILES.admissions);
    if (this.advisorReadDirty()) files.push(GLOBAL_STEP_FILES.advisorRead);
    if (this.advisorFilterDirty()) files.push(GLOBAL_STEP_FILES.advisorFilter);
    if (this.roleEntriesDirty()) files.push(GLOBAL_STEP_FILES.roleEntries);
    if (this.advisorLevelDirty()) files.push(GLOBAL_STEP_FILES.advisorLevel);
    if (this.guardModeDirty()) files.push(GLOBAL_STEP_FILES.guardMode);
    if (this.launchCorrectionDirty()) files.push(GLOBAL_STEP_FILES.launchCorrection);
    return files;
  }

  /** The files this editor already wrote, in the order their writes were confirmed. */
  private savedGlobalFiles(): string[] {
    return [...this.savedGlobals.keys()].map((step) => GLOBAL_STEP_FILES[step]);
  }

  /** What Apply states before it writes a single shared file, including the order it writes them. */
  private applyConfirmText(): string {
    return `Apply changes also writes ${joinNames(this.dirtyGlobalFiles())}, which every session and every branch reads. The session entries of this branch are appended first, and only then those files, so a failed append leaves them all untouched. Y confirms; Esc keeps editing.`;
  }

  /**
   * What Save states before it writes: the merge prefers the session for every key, so a value this
   * conversation set becomes the shared default the moment the document is written.
   */
  private saveDefaultsConfirmText(): string {
    const promoted = this.promotedSessionKeys();
    const files = this.dirtyGlobalFiles();
    const promotes = promoted.length
      ? ` It promotes ${joinNames(promoted)} from this conversation into the global default.`
      : " No value of this conversation differs from the global default, so nothing is promoted from it.";
    const writes = files.length ? ` It also writes ${joinNames(files)}.` : "";
    return `Save effective configuration as defaults replaces the global defaults with what this conversation runs.${promotes}${writes} Y confirms; Esc keeps editing.`;
  }

  /**
   * The values this Save would turn into the global default, named as the rows name them. Comparing
   * the same global files against an empty session isolates what this conversation changes.
   */
  private promotedSessionKeys(): string[] {
    const effective = resolveDelegateState(this.global, this.draft, this.draftRoleEntries);
    const globalOnly = resolveDelegateState(
      this.global,
      { schemaVersion: CURRENT_SCHEMA_VERSION },
      this.draftRoleEntries,
    );
    const keys: string[] = [];
    if (effective.intensity !== globalOnly.intensity) keys.push(FIELD_LABELS.intensity);
    if (effective.preference !== globalOnly.preference) keys.push(FIELD_LABELS.preference);
    for (const field of ["small", "medium", "large"] as const)
      if (!sameModel(effective[field], globalOnly[field])) keys.push(FIELD_LABELS[field]);
    if (!sameModel(effective.uiDesign, globalOnly.uiDesign)) keys.push(FIELD_LABELS.uiDesign);
    const slots = Math.max(effective.advisors.length, globalOnly.advisors.length);
    for (let index = 0; index < slots; index += 1) {
      const field = ADVISOR_FIELDS[index];
      if (!field) break;
      if (!sameAdvisorSetting(effective.advisors[index], globalOnly.advisors[index]))
        keys.push(FIELD_LABELS[field]);
    }
    if (effective.advisorMode !== globalOnly.advisorMode) keys.push(FIELD_LABELS.advisorMode);
    if (effective.advisorLaunch !== globalOnly.advisorLaunch) keys.push(FIELD_LABELS.advisorLaunch);
    for (const field of THINKING_FIELDS) {
      const key = THINKING_FIELD_KEYS[field];
      if (!sameThinkingPolicy(effective.thinking[key], globalOnly.thinking[key]))
        keys.push(FIELD_LABELS[field]);
    }
    if (
      JSON.stringify(shuntShape(effective.contextShunt)) !==
      JSON.stringify(shuntShape(globalOnly.contextShunt))
    )
      keys.push(FIELD_LABELS.contextShunt);
    return keys;
  }

  private syncInputFocus(): void {
    this.searchInput.focused = this._focused && this.mode.kind === "model";
    this.advancedInput.focused = this._focused && this.mode.kind === "advanced-input";
  }
}
