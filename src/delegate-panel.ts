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
  advisorFlagFromSession,
  copySessionOverrides,
  emptySessionOverrides,
  mergeAdvisorFlags,
  mergeGuardMode,
  mergeLaunchCorrection,
  mergeRoleEntries,
  type SessionGuardOverrides,
  type SessionOverrides,
  sameSessionOverrides,
  copySessionVideoRole,
  copySessionVisualSpecialists,
  emptySessionVideoRole,
  emptySessionVisualSpecialists,
  isEmptySessionVideoRole,
  isEmptySessionVisualSpecialists,
  mergeVideoRole,
  mergeVisualSpecialists,
  sameSessionVideoRole,
  sameSessionVisualSpecialists,
  type SessionVideoRole,
  type SessionVisualSpecialists,
} from "./session-overrides.ts";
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
  DEFAULT_IMAGE_READ_ROUTING_MODE,
  IMAGE_READ_ROUTING_MODES,
  type ImageReadRoutingMode,
  type ImageReadRoutingSaveResult,
} from "./image-read-routing-mode.ts";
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
  ADVISOR_SLOT_KEYS,
  type EffectiveDelegateState,
  type GlobalDefaults,
  INTENSITIES,
  type AdvisorSetting,
  type Intensity,
  type ModelConfigKey,
  type ModelRef,
  type ModelRole,
  type RoleFamily,
  type VideoFamily,
  type VisualSpecialistFamily,
  VIDEO_ENTRY_KEYS,
  VISUAL_SPECIALIST_FAMILIES,
  VISUAL_SPECIALIST_ENTRY_KEYS,
  optionalRoleEntryKeys,
  type OptionalRoleFamily,
  OPTIONAL_ROLE_FAMILIES,
  PREFERENCES,
  emptyRoleEntries,
  type Preference,
  ROLE_LABELS,
  type RoleEntries,
  type RoleEntry,
  type SessionDelegateState,
  type SessionThinkingSettings,
  THINKING_LEVEL_NAMES,
  type ThinkingLevelName,
  type ThinkingPolicy,
} from "./types.ts";
import { thinkingSatisfiable } from "./runtime.ts";
import {
  copyVisualSpecialists,
  emptyVisualSpecialists,
  type VisualSpecialists,
  type VisualSpecialistsSaveResult,
} from "./visual-specialists.ts";
import {
  copyVideoRole,
  emptyVideoRole,
  type VideoRoleSaveResult,
  type VideoRoleSetting,
} from "./video-role.ts";
import { copyRoleEntries, type RoleEntriesSaveResult } from "./role-entries.ts";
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
/** Says what the first choice of a session-overridable picker does, wherever it is offered. */
const INHERIT_DESCRIPTION = "Drop this session's value and use the global one.";
const DISABLE_FOR_SESSION = "Disable for this session";
const REMOVE_ENTRY = "Remove entry";
/** A suffix on a row value that this conversation set instead of inheriting. */
const SESSION_MARK = " · session";
const AUTO_FOR_SESSION = "Auto (the agent chooses at launch)";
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
  "writing",
  "writing2",
  "writing3",
  "contextShunt",
  "contextAdvanced",
  "advisorMode",
  "advisorLaunch",
  ...ADVISOR_SLOT_KEYS,
  "advisorLevel",
  "visionEnabled",
  "imageAnalysis",
  "imageAnalysis2",
  "imageAnalysis3",
  "design3dEnabled",
  "design3d",
  "design3d2",
  "design3d3",
  "videoEnabled",
  "video",
  "video2",
  "video3",
  "guardConsult",
  "guardReviewerModel",
  "guardReviewerMode",
  "imageReadRouting",
  "launchCorrection",
] as const;
type DelegateField = (typeof FIELD_IDS)[number];
/** Guard settings that live in the same user-scope companion as the consult switch. */
const GUARD_FIELDS = ["guardConsult", "guardReviewerModel", "guardReviewerMode"] as const;
type GuardField = (typeof GUARD_FIELDS)[number];
function isGuardField(field: string): field is GuardField {
  return (GUARD_FIELDS as readonly string[]).includes(field);
}
/** Roles with a configurable thinking policy; Advisor thinking is chosen per launch. */
type ThinkingKey = ModelRole | "uiDesign";
/** Advisor rows follow list order; each row also carries that entry's provider profile. */
const ADVISOR_FIELDS = ADVISOR_SLOT_KEYS;
type AdvisorField = (typeof ADVISOR_FIELDS)[number];
/**
 * Apply keeps a family's list on this branch. Save promotes the list to its file.
 */
const ENTRY_FIELDS = [
  "uiDesign2",
  "uiDesign3",
  "writing",
  "writing2",
  "writing3",
  ...VISUAL_SPECIALIST_ENTRY_KEYS,
  ...VIDEO_ENTRY_KEYS,
] as const;
type EntryField = (typeof ENTRY_FIELDS)[number];
type ModelField = ThinkingKey | AdvisorField | EntryField;
/**
 * The reviewer's model reuses the role picker, but it stages no session value: it belongs to the
 * guard companion, in user scope, like the two rows around it.
 */
type PanelModelField = ModelField | "guardReviewerModel";
/** A row whose thinking policy the panel edits: the four roles and the optional entries. */
type ThinkingOwner = ThinkingKey | EntryField;
function specialistSwitch(
  field: "visionEnabled" | "design3dEnabled" | "videoEnabled",
): VisualSpecialistFamily | VideoFamily {
  return field === "visionEnabled"
    ? "imageAnalysis"
    : field === "design3dEnabled"
      ? "design3d"
      : "video";
}
function isEntryField(field: string): field is EntryField {
  return (ENTRY_FIELDS as readonly string[]).includes(field);
}
function entryFamilyOf(key: EntryField): RoleFamily | VideoFamily {
  return (
    VISUAL_SPECIALIST_FAMILIES.find((family) => key.startsWith(family)) ??
    (key.startsWith("video") ? "video" : key.startsWith("writing") ? "writing" : "uiDesign")
  );
}
function isSpecialist(
  family: RoleFamily | VideoFamily,
): family is VisualSpecialistFamily | VideoFamily {
  return family === "imageAnalysis" || family === "design3d" || family === "video";
}
/**
 * The row that must already be configured before this one can appear. `writing` has none: the family
 * has to be startable from the panel, and its first entry is not backed by a document key.
 */
const ENTRY_FIELD_PARENT: Record<EntryField, EntryField | "uiDesign" | "always"> = {
  uiDesign2: "uiDesign",
  uiDesign3: "uiDesign2",
  imageAnalysis: "always",
  imageAnalysis2: "imageAnalysis",
  imageAnalysis3: "imageAnalysis2",
  design3d: "always",
  design3d2: "design3d",
  design3d3: "design3d2",
  video: "always",
  video2: "video",
  video3: "video2",
  writing: "always",
  writing2: "writing",
  writing3: "writing2",
};
function isAdvisorField(field: string): field is AdvisorField {
  return (ADVISOR_FIELDS as readonly string[]).includes(field);
}
function advisorIndex(field: AdvisorField): number {
  return ADVISOR_FIELDS.indexOf(field);
}
function isThinkingKey(field: string): field is ThinkingKey {
  return field === "small" || field === "medium" || field === "large" || field === "uiDesign";
}
function isThinkingOwner(field: string): field is ThinkingOwner {
  return isThinkingKey(field) || isEntryField(field);
}
/** What a promoted thinking policy is called on the save confirmation. */
const THINKING_LABELS: Record<ThinkingKey, string> = {
  small: "Small thinking",
  medium: "Medium thinking",
  large: "Large thinking",
  uiDesign: "Visual Design thinking",
};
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
  | { kind: "palette"; selected: number; query: string }
  | { kind: "enum"; field: EnumField; selected: number }
  | { kind: "correction"; selected: number }
  | { kind: "image-read-routing"; selected: number }
  | { kind: "nudge"; selected: number }
  | { kind: "provider"; index: number; selected: number }
  | { kind: "advisor-read"; index: number; selected: number }
  | { kind: "extension"; index: number; provider: string; selected: number }
  | { kind: "model"; field: PanelModelField; selected: number; query: string }
  | { kind: "advanced"; selected: number }
  | { kind: "advanced-reader-enabled"; selected: number }
  | { kind: "advanced-reader-role"; selected: number }
  | { kind: "advanced-input"; field: EditableAdvancedField }
  | { kind: "thinking"; field: ThinkingOwner; selected: number }
  | {
      kind: "thinking-level";
      field: ThinkingOwner;
      target: "fixed" | "min" | "max";
      selected: number;
      minimum?: ThinkingLevelName;
    }
  | { kind: "continuity"; selected: number }
  | { kind: "guard-consult"; selected: number }
  | { kind: "guard-reviewer-mode"; selected: number }
  | { kind: "guard-reviewer-notice"; text: string }
  | { kind: "guard-reviewer-confirm"; text: string; model: string; previous: GuardReviewerMode }
  | {
      kind: "admission-confirm";
      index: number;
      provider: string;
      text: string;
      next: ProviderAdmissions;
    }
  | { kind: "global-write-confirm"; text: string }
  | { kind: "discard-confirm"; selected: number };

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
 * The branch entries one Apply appends. A group that is absent is already on the branch, so a retry
 * that follows a committed write never appends the same state twice.
 */
export type BranchWrite = {
  /** The schema-7 session state, appended as the guarded four-entry sequence. */
  session?: SessionDelegateState;
  /** The nudge level for this branch, or `null` to inherit the file again. */
  advisorLevel?: AdvisorLevel | null;
  /** The full session-overrides snapshot; an empty snapshot is how every override is cleared. */
  overrides?: SessionOverrides;
  specialists?: SessionVisualSpecialists;
  video?: SessionVideoRole;
};

/**
 * What an Apply reached on the branch. `committed` names the groups an append returned for, so the
 * panel can keep the state it reported instead of appending the same entries a second time.
 */
export type ApplyOutcome =
  { kind: "applied" } | { kind: "failed"; message: string; committed: BranchWrite };

/**
 * `unchanged` means this save left the previous global files in place; `partial` means it could not
 * complete or confirm the pair, so the delegation file and the Advisor companion may disagree. A
 * `message` states a failure the generic Advisor warning would hide.
 */
export type SaveDefaultsOutcome =
  | { kind: "saved"; defaults: GlobalDefaults }
  | { kind: "unchanged" }
  | { kind: "partial"; defaults?: GlobalDefaults; diagnostics?: string[]; message?: string };

export interface DelegatePanelOptions {
  tui: TUI;
  theme: Theme;
  global: GlobalDefaults;
  session: SessionDelegateState;
  candidates: Model<Api>[];
  diagnostics: string[];
  hasRuntimeError: boolean;
  hasAdvisorError?: boolean;
  /**
   * Append what the branch is missing. Only branch entries travel here: an Apply never writes a
   * shared file, so a value staged for this conversation cannot reach another one.
   */
  onApply: (write: BranchWrite) => Promise<ApplyOutcome>;
  /** Promote this conversation's values into the shared files. The only shared write of the panel. */
  onSaveDefaults: (draft: SessionDelegateState) => Promise<SaveDefaultsOutcome>;
  onDone: (result: DelegatePanelResult) => void;
  /** The branch's session-overrides snapshot; absent means this branch overrides nothing. */
  overrides?: SessionOverrides;
  /** Provider-extension admissions. Global by nature, so each change is stored at the edit. */
  admissions?: ProviderAdmissions;
  /** One flag per Advisor slot as the file holds it: what a slot inherits. */
  advisorRead?: boolean[];
  /**
   * Stores the reading flags this save changes, one entry per slot: `undefined` keeps the value the
   * file holds, so a slot this save did not touch survives another session's edit of it.
   */
  onSaveAdvisorRead?: (read: readonly (boolean | undefined)[]) => Promise<AdvisorReadSaveResult>;
  /** One flag per Advisor slot as the file holds it: what a slot inherits. */
  advisorFilter?: boolean[];
  /** Stores the content-filter flags this save changes, one entry per slot, as above. */
  onSaveAdvisorFilter?: (
    filters: readonly (boolean | undefined)[],
  ) => Promise<AdvisorFilterSaveResult>;
  /** Optional-role entry lists as the file holds them; absent means none configured. */
  roleEntries?: RoleEntries;
  specialists?: VisualSpecialists;
  specialistOverrides?: SessionVisualSpecialists;
  onSaveSpecialists?: (patch: SessionVisualSpecialists) => Promise<VisualSpecialistsSaveResult>;
  /** Video switch and list as the file holds them; absent means none configured. */
  videoRole?: VideoRoleSetting;
  videoOverrides?: SessionVideoRole;
  onSaveVideo?: (patch: SessionVideoRole) => Promise<VideoRoleSaveResult>;
  /** Stores the families this save changes; a family left out keeps the list the file holds. */
  onSaveRoleEntries?: (
    entries: Partial<Record<OptionalRoleFamily, RoleEntry[]>>,
  ) => Promise<RoleEntriesSaveResult>;
  /** Launch correction mode as the file holds it; absent means `correct`. */
  launchCorrection?: LaunchCorrectionMode;
  /** Stores the file's mode; only Save writes it. */
  onSaveLaunchCorrection?: (mode: LaunchCorrectionMode) => Promise<LaunchCorrectionSaveResult>;
  /** Image read routing mode as the file holds it; absent means `off`. */
  imageReadRouting?: ImageReadRoutingMode;
  /** Stores the file's mode; only Save writes it. */
  onSaveImageReadRouting?: (mode: ImageReadRoutingMode) => Promise<ImageReadRoutingSaveResult>;
  /** The nudge level this conversation runs: the file, the per-model override, or the default. */
  advisorLevel?: AdvisorLevel;
  /** The level entry this branch wrote; absent means it inherits the level above. */
  advisorLevelEntry?: AdvisorLevel;
  /** The companion is unreadable or invalid, so the shown level is a suspension, not a choice. */
  advisorLevelInvalid?: boolean;
  /** Stores the file's nudge level; only Save writes it. */
  onSaveAdvisorLevel?: (level: AdvisorLevel) => Promise<AdvisorLevelSaveResult>;
  /** The guard settings the file holds: what a row inherits when the branch says nothing. */
  guardMode?: GuardMode;
  /** The guard companion is unreadable or invalid, so all three rows show the defaults. */
  guardModeInvalid?: boolean;
  /** Stores the guard fields this save changes; a field left out keeps the file's value. */
  onSaveGuardMode?: (patch: SessionGuardOverrides) => Promise<GuardModeSaveResult>;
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
/** What the reading step promises for the plain profile: one Pi tool, with trusted extensions. */
const ADVISOR_READ_DESCRIPTION =
  "The reading profile has one Pi tool, read, and no shell, write or network. In a role launch it inherits your extensions as trusted host code; the fixed rule forbids changing state with any tool.";
/**
 * The same question for a slot whose provider is served by an installed package, admitted or
 * Anthropic's opt-in. The package still loads, so the honest statement is the Pi tool list plus the
 * fixed rule, never "no extensions". The list is what the profile declares: the provider decides
 * whether the child gets it or its own tools instead, which is why the fixed rule, not the list, is
 * what forbids a write.
 */
const ADVISOR_READ_PACKAGE_DESCRIPTION =
  "This slot runs the profile that loads its provider's installed package and declares read as its only Pi tool. The provider's native tools stay outside that list and may be the ones it gets, so only the fixed rule stops it from changing a file.";
/**
 * What an admission means before it is stored: the package runs as trusted code in every session of
 * that provider, so the screen names it and says that Esc keeps the admission there was.
 */
function admissionConfirmText(provider: string, pkg: ProviderPackage | undefined): string {
  if (!pkg)
    return `Remove the ${provider} extension admission for every session? ${provider} Advisors stop working here and in every other session until it is admitted again. Enter or Space removes it, and Esc keeps it.`;
  return `Admit ${pkg.package} ${pkg.version} for ${provider} in every session? The package runs as trusted code in every ${provider} Advisor, here and in every other session, and only its installed identity is checked. Enter or Space admits it, and Esc keeps the admission there was.`;
}

function extensionDescription(provider: string): string {
  return `In a role launch the Advisor child inherits your extensions, so a ${provider} model served by one works with the standard profile. The tool launch loads no ambient extension: only ${REVIEWED_PACKAGE.package} has a packaged profile that brings its package itself, checked by installed identity and not by version. An admission stores the package for every ${provider} Advisor in every session; another package leaves the tool launch on the standard profile. An extension is trusted host code, not a sandbox. Admitting stores this choice as soon as you confirm it; Standard removes it.`;
}

const FIELD_LABELS: Record<DelegateField, string> = {
  intensity: "Intensity",
  preference: "Preference",
  small: "Small model",
  medium: "Medium model",
  large: "Large model",
  visionEnabled: "Enable Vision",
  design3dEnabled: "Enable 3D Design",
  videoEnabled: "Enable Video",
  imageAnalysis: ROLE_LABELS.imageAnalysis,
  imageAnalysis2: ROLE_LABELS.imageAnalysis2,
  imageAnalysis3: ROLE_LABELS.imageAnalysis3,
  design3d: ROLE_LABELS.design3d,
  design3d2: ROLE_LABELS.design3d2,
  design3d3: ROLE_LABELS.design3d3,
  video: ROLE_LABELS.video,
  video2: ROLE_LABELS.video2,
  video3: ROLE_LABELS.video3,
  uiDesign: "Visual Design",
  // Every row above the actions is a value of this conversation: it is applied to the branch, and
  // Save is what turns it into a shared default. The row value marks the ones already written to
  // the branch, so the list never mixes two scopes without saying which is which.
  uiDesign2: "Visual Design 2",
  uiDesign3: "Visual Design 3",
  writing: "Writing",
  writing2: "Writing 2",
  writing3: "Writing 3",
  contextShunt: "Context protection",
  contextAdvanced: "Context advanced",
  advisor: "Advisor 1",
  advisor2: "Advisor 2",
  advisor3: "Advisor 3",
  advisor4: "Advisor 4",
  advisorLaunch: "Advisor launch",
  advisorMode: "Advisor mode",
  advisorLevel: "Advisor nudge",
  guardConsult: "Guard consult first",
  guardReviewerModel: "Guard reviewer model",
  guardReviewerMode: "Guard reviewer mode",
  imageReadRouting: "Image read routing",
  launchCorrection: "Launch correction",
};

/**
 * The level is global here, so the hint and the picker say the same thing: how hard the policy
 * pushes, and where a session or per-model override is set instead of this file.
 */
const NUDGE_DESCRIPTION =
  "How hard the policy pushes the main agent to consult Advisors. This conversation only until you save it as a default; /delegate advisor level writes the same branch entry.";

/**
 * The list is shown one section at a time, so the panel stays short and ←/→ jump between groups.
 * The sections follow the list order, so ↑/↓ still walk every row and cross from one section into
 * the next.
 */
const SETTINGS_SECTIONS: readonly { label: string; fields: readonly DelegateField[] }[] = [
  { label: "Delegation", fields: ["intensity", "preference", "small", "medium", "large"] },
  {
    label: "Extras",
    fields: ["uiDesign", "uiDesign2", "uiDesign3", "writing", "writing2", "writing3"],
  },
  { label: "Context", fields: ["contextShunt", "contextAdvanced"] },
  {
    label: "Advisors",
    fields: ["advisorMode", "advisorLaunch", ...ADVISOR_FIELDS, "advisorLevel"],
  },
  {
    label: "Visual",
    fields: [
      "visionEnabled",
      "imageAnalysis",
      "imageAnalysis2",
      "imageAnalysis3",
      "design3dEnabled",
      "design3d",
      "design3d2",
      "design3d3",
      "videoEnabled",
      "video",
      "video2",
      "video3",
    ],
  },
  {
    label: "Guard",
    fields: [
      "guardConsult",
      "guardReviewerModel",
      "guardReviewerMode",
      "imageReadRouting",
      "launchCorrection",
    ],
  },
];

function sectionOf(field: DelegateField): number {
  return Math.max(
    0,
    SETTINGS_SECTIONS.findIndex((section) => section.fields.includes(field)),
  );
}

/** One alignment column per section, wide enough for that section's longest label. */
const SECTION_LABEL_WIDTHS = SETTINGS_SECTIONS.map((section) =>
  Math.max(14, ...section.fields.map((field) => visibleWidth(FIELD_LABELS[field]) + 2)),
);

const FIELD_DESCRIPTIONS: Record<DelegateField, string> = {
  intensity: "When delegation is worth considering.",
  preference: "Tie-break only; task fit decides the role first.",
  small: "Bounded, planned, and verifiable execution. T edits thinking.",
  medium: "Planning, ambiguity, synthesis, and coordination. T edits thinking.",
  large: "Exceptional unblocker for persistent hard problems. T edits thinking.",
  visionEnabled:
    "Enter toggles standalone image analysis. Off keeps the list and lets Visual Design handle analysis.",
  design3dEnabled: "Enter toggles 3D work without removing the models.",
  imageAnalysis:
    "Analyze images without editing. Choose a model with image input. T edits thinking.",
  imageAnalysis2: "Second image reader. T edits thinking.",
  imageAnalysis3: "Third image reader. T edits thinking.",
  design3d:
    "Model objects, materials and scenes. Image references need image input. T edits thinking.",
  design3d2: "Second model for 3D work. T edits thinking.",
  design3d3: "Third model for 3D work. T edits thinking.",
  videoEnabled: "Enter toggles video work without removing the models.",
  video: "Edit video in an editor or with code, check frames and export. T edits thinking.",
  video2: "Second model for video work. T edits thinking.",
  video3: "Third model for video work. T edits thinking.",
  uiDesign:
    "Presentation edits and visual checks. Handles standalone analysis when Vision is off. T edits thinking.",
  uiDesign2: "Second presentation model. T edits thinking.",
  uiDesign3: "Third presentation model. T edits thinking.",
  writing: "Models the user chose for text other people read; public prose and microcopy only.",
  writing2: "Second Writing entry; this conversation until you save it as a default.",
  writing3: "Third Writing entry; this conversation until you save it as a default.",
  contextShunt: "Off, observe, or enforce bounded context protection.",
  contextAdvanced:
    "Reader role, limits, and path patterns; each value can inherit from global defaults.",
  advisorMode:
    "On works independently of delegation; off disables advice; with-delegation preserves legacy behavior. Consultations may incur cost.",
  advisor:
    "First advice model; executes no work. Anthropic models also ask for the profile. Thinking is automatic. Removing it removes every advisor.",
  advisor2:
    "Optional model consulted alongside Advisor 1. Disable removes it; any later advisor moves up.",
  advisor3: "Optional model consulted alongside the others. Removing it moves Advisor 4 up.",
  advisor4: "Optional fourth model. Each consultation sends it the same context as the others.",
  advisorLaunch:
    "Role asks the main agent to launch; tool uses explicit consult_advisor. Neither launches from hooks.",
  advisorLevel: NUDGE_DESCRIPTION,
  guardConsult:
    "Holds the first change of every guard task until an Advisor consultation answers. Strict and the other levels are not affected.",
  guardReviewerModel:
    "A second opinion that may refuse one call. It runs no tool, lifts no rule and changes no permission. Choosing a model here starts it observing in this conversation.",
  guardReviewerMode:
    "Observing records what it would refuse. Enforcing refuses that call until an Advisor answer covers it.",
  imageReadRouting:
    "On suggests Vision, or Visual Design when Vision is off, on the first image read. Save changes this global setting.",
  launchCorrection:
    "Block refuses the launches the check would correct, to measure the original behavior. This conversation only, until you save it as a default.",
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
/**
 * The one-key confirmation of a shared write. Nothing but `y` writes, so every other key answers
 * with the sentence below instead of being swallowed: a key that writes nothing must say so.
 */
const GLOBAL_CONFIRM_HINT = "Y saves, Esc keeps editing.";
const GLOBAL_CONFIRM_WAITING = `Nothing written yet. ${GLOBAL_CONFIRM_HINT}`;
/**
 * A write this editor stopped waiting for may still commit, so it refuses to append anything else: a
 * second Apply could duplicate branch entries it cannot see.
 */
const PENDING_WRITE_TEXT =
  "A previous write is still in flight. Reopen /delegate once it finishes; nothing more is appended from here.";
/** The delegation defaults and the two companions one save replaces. */
const DEFAULTS_FILES = [
  "delegation-policy.json",
  "delegation-policy.advisor.json",
  "delegation-policy.advisor-extension.json",
] as const;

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
  "When it is on, a guard task starts held, so its first change waits for an Advisor consultation that answers, and the guard count applies after it. Strict is unchanged, and with no valid Advisor and launcher nothing is held. This conversation only, until you save it as a default.";
/** Offered in this order: Enter keeps the default, and the hold is the deliberate choice. */
const GUARD_CONSULT_CHOICES = [
  "off — hold nothing before the first change (default)",
  "on — hold the first change of every guard task until a consultation answers",
] as const;

const CORRECTION_DESCRIPTION =
  "Correct is the default; block is a measurement mode that refuses the launches the check would correct, keeping the pre-correction behavior. This conversation only, until you save it as a default.";
const CORRECTION_CHOICES: Record<LaunchCorrectionMode, string> = {
  correct: "correct — fix the launch and tell the agent what was applied",
  block: "block — refuse those launches and measure the original behavior",
};
const IMAGE_READ_ROUTING_DESCRIPTION =
  "Off lets the main agent open images directly. On retains the first read of each path for Vision or, when off, Visual Design. Save changes this global setting.";
const IMAGE_READ_ROUTING_CHOICES: Record<ImageReadRoutingMode, string> = {
  off: "off (Default) — no automatic routing and no retained image read",
  on: "on (suggest Vision when enabled, otherwise Visual Design)",
};
/** Offered in this order: the default first, so Enter keeps it, and the silent level last. */
const NUDGE_LEVELS: readonly AdvisorLevel[] = ["standard", "strict", "guard", "off"];
/** The nudge picker adds inheriting the file above the levels, so this is its first choice. */
const NUDGE_CHOICE_COUNT = NUDGE_LEVELS.length + 1;
const CORRECTION_CHOICE_COUNT = LAUNCH_CORRECTION_MODES.length + 1;
const GUARD_CONSULT_CHOICE_COUNT = GUARD_CONSULT_CHOICES.length + 1;
const GUARD_REVIEWER_MODE_CHOICE_COUNT = GUARD_REVIEWER_MODE_CHOICES.length + 1;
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
  | "specialists"
  | "video"
  | "advisorLevel"
  | "guardMode"
  | "imageReadRouting"
  | "launchCorrection";
const GLOBAL_STEP_FILES: Record<GlobalStep, string> = {
  admissions: "delegation-policy.provider-extensions.json",
  advisorRead: "delegation-policy.advisor-read.json",
  advisorFilter: "delegation-policy.advisor-filters.json",
  roleEntries: "delegation-policy.roles.json",
  specialists: "delegation-policy.visual-specialists.json",
  video: "delegation-policy.video.json",
  advisorLevel: "delegation-policy.advisor-level.json",
  guardMode: "delegation-policy.guard.json",
  imageReadRouting: "delegation-policy.image-read-routing.json",
  launchCorrection: "delegation-policy.launch-correction.json",
};

function correctionFailureText(result: LaunchCorrectionSaveResult): string {
  return result === "unknown-state"
    ? "Launch correction file is unreadable or invalid; fix or remove delegation-policy.launch-correction.json, then retry."
    : "Could not save the launch correction mode.";
}

function imageReadRoutingFailureText(result: ImageReadRoutingSaveResult): string {
  return result === "unknown-state"
    ? "Image read routing file is unreadable or invalid; fix or remove delegation-policy.image-read-routing.json, then retry."
    : "Could not save the image read routing mode.";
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

/** The action bar's words: one short label each, so all four fit on one line under the list. */
const ACTION_BAR_LABELS: Record<PanelAction, string> = {
  apply: "Apply to this conversation",
  "save-defaults": "Save as defaults",
  reset: "Reset to off",
  cancel: "Cancel",
};
const ACTION_DESCRIPTIONS: Record<PanelAction, string> = {
  apply: "Applies the draft to this conversation only. Nothing shared is written. Key: A.",
  "save-defaults":
    "Writes what this conversation runs as the default for every session, after a Y confirmation. Key: S.",
  reset: "Turns the draft off; nothing changes until you apply it.",
  cancel: "Closes the editor; a modified draft asks first.",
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

/** The reviewer as one value: a model and the mode it runs in, so inheriting restores both. */
function sameReviewer(left: GuardMode, right: GuardMode): boolean {
  return left.reviewer.model === right.reviewer.model && left.reviewer.mode === right.reviewer.mode;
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
/** A row's short text for its policy: the summary, or `auto` when the agent chooses at launch. */
function thinkingText(policy: ThinkingPolicy | null | undefined): string {
  return policy ? thinkingSummary(policy) : "auto";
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
  private readonly onSaveAdmissions: DelegatePanelOptions["onSaveAdmissions"];
  private readonly onSaveLaunchCorrection: DelegatePanelOptions["onSaveLaunchCorrection"];
  private readonly onSaveImageReadRouting: DelegatePanelOptions["onSaveImageReadRouting"];
  /** The image read routing mode the file holds, and the mode this editor stages for Save. */
  private imageReadRouting: ImageReadRoutingMode;
  private draftImageReadRouting: ImageReadRoutingMode;
  private readonly onSaveAdvisorLevel: DelegatePanelOptions["onSaveAdvisorLevel"];
  private readonly onSaveRoleEntries: DelegatePanelOptions["onSaveRoleEntries"];
  private readonly onSaveAdvisorRead: DelegatePanelOptions["onSaveAdvisorRead"];
  /** The reading flags the file holds: what each slot inherits. */
  private advisorRead: boolean[];
  /** The reading flags in effect and staged here, one per Advisor slot. */
  private draftAdvisorRead: boolean[];
  private readonly onSaveAdvisorFilter: DelegatePanelOptions["onSaveAdvisorFilter"];
  private advisorFilter: boolean[];
  private draftAdvisorFilter: boolean[];
  private readonly extensionCandidates: readonly ProviderPackage[];
  private readonly extensionProviders: readonly string[];
  /** Admissions are stored at the edit, so what the panel holds is what the file holds. */
  private admissions: ProviderAdmissions;
  /** The set this editor is staging until a store confirms it. */
  private draftAdmissions: ProviderAdmissions;
  /** The mode the file holds, and the mode this conversation runs and stages. */
  private launchCorrection: LaunchCorrectionMode;
  private draftLaunchCorrection: LaunchCorrectionMode;
  /** The level this branch inherits; absent means the companion sets no global level. */
  private advisorLevel: AdvisorLevel | undefined;
  private draftAdvisorLevel: AdvisorLevel;
  /** The level this branch wrote, or undefined when it inherits the file. */
  private originalAdvisorLevel: AdvisorLevel | undefined;
  private readonly advisorLevelInvalid: boolean;
  private readonly onSaveGuardMode: DelegatePanelOptions["onSaveGuardMode"];
  /** The guard settings the file holds, and the settings this conversation runs and stages. */
  private guardMode: GuardMode;
  private draftGuardMode: GuardMode;
  private readonly guardModeInvalid: boolean;
  private readonly mainModel: string | undefined;
  /** The level this session runs, which the guard rows read to report that they are idle. */
  private readonly effectiveLevel: AdvisorLevel;
  private readonly reviewerModelIssue: DelegatePanelOptions["reviewerModelIssue"];
  /** Global steps already on disk from this editor, so a later failure never denies them. */
  private readonly savedGlobals = new Map<GlobalStep, string>();
  /** Optional-role entries as the file holds them, and the lists this conversation runs. */
  private roleEntries: RoleEntries;
  private draftRoleEntries: RoleEntries;
  private specialists: VisualSpecialists;
  private originalSpecialists: SessionVisualSpecialists;
  private stagedSpecialists: SessionVisualSpecialists;
  private readonly onSaveSpecialists: DelegatePanelOptions["onSaveSpecialists"];
  private videoRole: VideoRoleSetting;
  private originalVideoRole: SessionVideoRole;
  private stagedVideoRole: SessionVideoRole;
  private readonly onSaveVideo: DelegatePanelOptions["onSaveVideo"];
  /** The state the branch holds now: an appended Apply moves it, so only new edits stay dirty. */
  private original: SessionDelegateState;
  /** The overrides snapshot the branch holds, so Apply writes only what changed. */
  private originalOverrides: SessionOverrides;
  /** True while the branch holds this draft, so any later report about a partial write is honest. */
  private branchApplied = false;
  private readonly searchInput = new Input();
  private readonly advancedInput = new Input();
  private global: GlobalDefaults;
  private draft: SessionDelegateState;
  private mode: PanelMode = { kind: "settings" };
  private settingsIndex = 0;
  /** The section on screen; it stays put while the focus is on the action bar. */
  private currentSection = 0;
  private working: string | undefined;
  /** The attempt in flight, so one the operator stopped waiting for can be ignored when it returns. */
  private workEpoch = 0;
  /** The attempt this editor stopped waiting for, so its result never overwrites a later state. */
  private abandonedEpoch = -1;
  /** True once a write was abandoned: its outcome is unknown here, so nothing else is appended. */
  private pendingWrite = false;
  /** The attempt whose wait one Escape already offered to stop. */
  private escapeArmedEpoch = -1;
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
    this.onSaveAdmissions = options.onSaveAdmissions;
    this.onSaveLaunchCorrection = options.onSaveLaunchCorrection;
    this.onSaveImageReadRouting = options.onSaveImageReadRouting;
    this.onSaveRoleEntries = options.onSaveRoleEntries;
    this.onSaveSpecialists = options.onSaveSpecialists;
    this.specialists = copyVisualSpecialists(options.specialists ?? emptyVisualSpecialists());
    this.originalSpecialists = copySessionVisualSpecialists(
      options.specialistOverrides ?? emptySessionVisualSpecialists(),
    );
    this.stagedSpecialists = copySessionVisualSpecialists(this.originalSpecialists);
    this.onSaveVideo = options.onSaveVideo;
    this.videoRole = copyVideoRole(options.videoRole ?? emptyVideoRole());
    this.originalVideoRole = copySessionVideoRole(
      options.videoOverrides ?? emptySessionVideoRole(),
    );
    this.stagedVideoRole = copySessionVideoRole(this.originalVideoRole);
    this.onSaveAdvisorRead = options.onSaveAdvisorRead;
    this.onSaveAdvisorFilter = options.onSaveAdvisorFilter;
    this.extensionCandidates = options.extensionCandidates ?? [];
    this.extensionProviders = options.extensionProviders ?? [];
    this.admissions = structuredClone(options.admissions ?? {});
    this.draftAdmissions = structuredClone(this.admissions);
    // Every sidecar value starts as the merge of the file and the branch snapshot, so the row shows
    // what this conversation runs and an edit only has to state the difference.
    this.originalOverrides = copySessionOverrides(options.overrides ?? emptySessionOverrides());
    this.roleEntries = copyRoleEntries(options.roleEntries ?? emptyRoleEntries());
    this.draftRoleEntries = mergeRoleEntries(this.roleEntries, this.originalOverrides.roleEntries);
    this.advisorRead = [...(options.advisorRead ?? [])];
    this.draftAdvisorRead = [...this.advisorRead];
    this.advisorFilter = [...(options.advisorFilter ?? [])];
    this.draftAdvisorFilter = [...this.advisorFilter];
    this.imageReadRouting = options.imageReadRouting ?? DEFAULT_IMAGE_READ_ROUTING_MODE;
    this.draftImageReadRouting = this.imageReadRouting;
    this.launchCorrection = options.launchCorrection ?? DEFAULT_LAUNCH_CORRECTION_MODE;
    this.draftLaunchCorrection = mergeLaunchCorrection(
      this.launchCorrection,
      this.originalOverrides.launchCorrection,
    );
    this.onSaveAdvisorLevel = options.onSaveAdvisorLevel;
    this.advisorLevel = options.advisorLevel;
    this.originalAdvisorLevel = options.advisorLevelEntry;
    this.draftAdvisorLevel =
      this.originalAdvisorLevel ?? this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL;
    this.advisorLevelInvalid = options.advisorLevelInvalid ?? false;
    this.onSaveGuardMode = options.onSaveGuardMode;
    this.guardMode = structuredClone(options.guardMode ?? defaultGuardMode());
    this.draftGuardMode = mergeGuardMode(this.guardMode, this.originalOverrides.guard);
    this.guardModeInvalid = options.guardModeInvalid ?? false;
    this.mainModel = options.mainModel;
    this.effectiveLevel = options.effectiveLevel ?? DEFAULT_ADVISOR_LEVEL;
    this.reviewerModelIssue = options.reviewerModelIssue;
    this.draftAdvisorRead = this.effectiveAdvisorFlags(
      this.advisorRead,
      this.originalOverrides.advisorRead,
    );
    this.draftAdvisorFilter = this.effectiveAdvisorFlags(
      this.advisorFilter,
      this.originalOverrides.advisorFilters,
    );
  }

  get focused(): boolean {
    return this._focused;
  }

  /** Start one write attempt and return its epoch. */
  private beginWork(): number {
    this.workEpoch += 1;
    return this.workEpoch;
  }

  /** Whether the operator stopped waiting for this attempt. */
  private abandoned(epoch: number): boolean {
    return this.abandonedEpoch >= epoch;
  }

  /**
   * Leave a hung wait without pretending the write stopped. The writer keeps running and is no longer
   * awaited, so its result is not reported and nothing else is appended from this editor.
   */
  private abandonWait(): void {
    if (this.working === undefined) return;
    this.abandonedEpoch = this.workEpoch;
    this.pendingWrite = true;
    this.working = undefined;
    this.message = { kind: "info", text: PENDING_WRITE_TEXT };
    this.tui.requestRender();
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
    return (
      !sameSessionState(this.original, this.draft) ||
      !sameSessionOverrides(this.stagedOverrides(), this.originalOverrides) ||
      !sameSessionVisualSpecialists(this.stagedSpecialists, this.originalSpecialists) ||
      !sameSessionVideoRole(this.stagedVideoRole, this.originalVideoRole) ||
      this.stagedAdvisorLevel() !== this.originalAdvisorLevel
    );
  }

  /** Any staged value, including a global one that only Save writes. */
  private hasStagedChange(): boolean {
    return this.isDirty() || this.imageReadRoutingDirty();
  }

  /** The Advisor list this draft resolves, so a flag is keyed by the model the slot runs. */
  private effectiveAdvisorFlags(
    file: readonly boolean[],
    overrides: Record<string, boolean> | undefined,
  ): boolean[] {
    return mergeAdvisorFlags(file, overrides, this.effectiveAdvisors());
  }

  private effectiveAdvisors(): AdvisorSetting[] {
    return resolveDelegateState(this.global, this.draft, this.draftRoleEntries).advisors;
  }

  /** Whether the row now shows a level this conversation chose instead of the one it inherits. */
  private advisorLevelDirty(): boolean {
    return this.draftAdvisorLevel !== (this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL);
  }

  /** Whether a guard row now differs from the file, so an unreadable file is no longer what shows. */
  private guardModeDirty(): boolean {
    return !sameGuardMode(this.guardMode, this.draftGuardMode);
  }

  /** Whether the branch already holds this guard field, for the row that shows it. */
  private guardFromSession(field: keyof SessionGuardOverrides): boolean {
    return this.stagedOverrides().guard?.[field] !== undefined;
  }

  /** The level an Apply has to append, or undefined when the branch already inherits. */
  private stagedAdvisorLevel(): AdvisorLevel | undefined {
    const inherit = this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL;
    return this.draftAdvisorLevel === inherit ? undefined : this.draftAdvisorLevel;
  }

  /** The session values this draft states, each present only where it differs from the file. */
  private stagedOverrides(): SessionOverrides {
    const overrides = emptySessionOverrides();
    const roleEntries: Partial<Record<OptionalRoleFamily, RoleEntry[]>> = {};
    for (const family of OPTIONAL_ROLE_FAMILIES) {
      // Slot 1 of Visual Design keeps its own schema-7 carrier, so only the slots this panel owns are
      // compared here and the two cannot disagree about the same model.
      const from = family === "uiDesign" ? 1 : 0;
      const staged = this.draftRoleEntries[family].slice(from);
      const file = this.roleEntries[family].slice(from);
      if (JSON.stringify(staged) === JSON.stringify(file)) continue;
      roleEntries[family] = this.draftRoleEntries[family].map((entry) => ({ ...entry }));
    }
    if (Object.keys(roleEntries).length) overrides.roleEntries = roleEntries;
    const guard: SessionGuardOverrides = {};
    if (this.draftGuardMode.consultBeforeFirstChange !== this.guardMode.consultBeforeFirstChange)
      guard.consultBeforeFirstChange = this.draftGuardMode.consultBeforeFirstChange;
    const reviewer = this.draftGuardMode.reviewer;
    if (
      reviewer.model !== this.guardMode.reviewer.model ||
      reviewer.mode !== this.guardMode.reviewer.mode
    )
      guard.reviewer = reviewer.model === null ? null : { ...reviewer };
    if (guard.consultBeforeFirstChange !== undefined || guard.reviewer !== undefined)
      overrides.guard = guard;
    if (this.draftLaunchCorrection !== this.launchCorrection)
      overrides.launchCorrection = this.draftLaunchCorrection;
    // A flag is stored under the model it belongs to and only when the answer differs from the file,
    // so choosing a model here never rewrites a shared file and never moves a flag to another model.
    const advisors = this.effectiveAdvisors();
    const read: Record<string, boolean> = {};
    const filters: Record<string, boolean> = {};
    for (const [index, advisor] of advisors.entries()) {
      const key = `${advisor.provider}/${advisor.model}`;
      const reads = this.draftAdvisorRead[index] === true;
      if (reads !== (this.advisorRead[index] === true)) read[key] = reads;
      const filtered = this.draftAdvisorFilter[index] === true;
      if (filtered !== (this.advisorFilter[index] === true)) filters[key] = filtered;
    }
    if (Object.keys(read).length) overrides.advisorRead = read;
    if (Object.keys(filters).length) overrides.advisorFilters = filters;
    return overrides;
  }

  /**
   * Reading is a shared file, so only Save writes a changed set, and a file this writer cannot read
   * is reported instead of overwritten.
   */
  private async saveAdvisorRead(): Promise<AdvisorReadSaveResult> {
    let result: AdvisorReadSaveResult;
    try {
      result =
        (await this.onSaveAdvisorRead?.(
          this.advisorFlagPatch(this.advisorRead, this.draftAdvisorRead),
        )) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.advisorRead = [...this.draftAdvisorRead];
      this.savedGlobals.set("advisorRead", "the Advisor reading flags");
    }
    return result;
  }

  /** The flags are a shared file, so only Save writes a changed set. */
  private async saveAdvisorFilter(): Promise<AdvisorFilterSaveResult> {
    let result: AdvisorFilterSaveResult;
    try {
      result =
        (await this.onSaveAdvisorFilter?.(
          this.advisorFlagPatch(this.advisorFilter, this.draftAdvisorFilter),
        )) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.advisorFilter = [...this.draftAdvisorFilter];
      this.savedGlobals.set("advisorFilter", "the Advisor content-filter flags");
    }
    return result;
  }

  /**
   * The slots this save changes: a slot the file already answers the same way is left out, so the
   * writer merges into a fresh read instead of replacing what another session wrote meanwhile.
   */
  private advisorFlagPatch(
    file: readonly boolean[],
    draft: readonly boolean[],
  ): (boolean | undefined)[] {
    const length = Math.max(file.length, draft.length);
    return Array.from({ length }, (_, index) => {
      const staged = draft[index] === true;
      return staged === (file[index] === true) ? undefined : staged;
    });
  }

  /** True while an admission this editor could not store is still staged. */
  private admissionsDirty(): boolean {
    return !sameAdmissions(this.admissions, this.draftAdmissions);
  }

  /** True while the panel stages an image read routing mode the file does not hold. */
  private imageReadRoutingDirty(): boolean {
    return this.draftImageReadRouting !== this.imageReadRouting;
  }

  /** The files a Save would write besides the delegation defaults, in the order it writes them. */
  private promotionSteps(): GlobalStep[] {
    const overrides = this.stagedOverrides();
    const steps: GlobalStep[] = [];
    if (this.admissionsDirty()) steps.push("admissions");
    if (overrides.advisorRead) steps.push("advisorRead");
    if (overrides.advisorFilters) steps.push("advisorFilter");
    if (overrides.roleEntries) steps.push("roleEntries");
    if (!isEmptySessionVisualSpecialists(this.stagedSpecialists)) steps.push("specialists");
    if (!isEmptySessionVideoRole(this.stagedVideoRole)) steps.push("video");
    if (this.stagedAdvisorLevel() !== undefined) steps.push("advisorLevel");
    if (overrides.guard) steps.push("guardMode");
    if (this.imageReadRoutingDirty()) steps.push("imageReadRouting");
    if (overrides.launchCorrection) steps.push("launchCorrection");
    return steps;
  }

  /**
   * A Save promotes the families this conversation changed, and only those: a family the file
   * already holds keeps whatever another session wrote into it meanwhile.
   */
  private async saveRoleEntries(): Promise<RoleEntriesSaveResult> {
    let result: RoleEntriesSaveResult;
    try {
      result =
        (await this.onSaveRoleEntries?.(this.stagedOverrides().roleEntries ?? {})) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.roleEntries = copyRoleEntries(this.draftRoleEntries);
      this.savedGlobals.set("roleEntries", "the optional role entries");
      const blind = this.entriesWithoutImageInput();
      this.message = blind
        ? {
            kind: "info",
            text: `${blind} Analysis of images will not use ${blind.includes(",") ? "them" : "it"}, only presentation edits.`,
          }
        : this.message;
    }
    return result;
  }

  /** A Visual Design entry whose resolved model the registry says cannot read images, if any. */
  private entriesWithoutImageInput(entries = this.draftRoleEntries.uiDesign): string | undefined {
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
    if (this.working) {
      // A writer that never settles must not freeze the editor, but a stray Escape must not drop a
      // result either: the first one asks, a second stops waiting, and every other key is answered.
      const escape = matchesKey(data, "escape") || matchesKey(data, "ctrl+c");
      if (escape && this.escapeArmedEpoch === this.workEpoch) this.abandonWait();
      else {
        if (escape) this.escapeArmedEpoch = this.workEpoch;
        this.message = {
          kind: "info",
          text: escape
            ? `${this.working} Press Esc again to stop waiting; the write keeps running.`
            : `${this.working} Esc twice stops waiting for it.`,
        };
        this.tui.requestRender();
      }
      return;
    }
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
    else if (this.mode.kind === "palette") this.handlePaletteInput(data);
    else if (this.mode.kind === "enum") this.handleEnumInput(data);
    else if (this.mode.kind === "image-read-routing") this.handleImageReadRoutingInput(data);
    else if (this.mode.kind === "correction") this.handleCorrectionInput(data);
    else if (this.mode.kind === "nudge") this.handleNudgeInput(data);
    else if (this.mode.kind === "guard-consult") this.handleGuardConsultInput(data);
    else if (this.mode.kind === "guard-reviewer-mode") this.handleGuardReviewerModeInput(data);
    else if (this.mode.kind === "guard-reviewer-notice") this.handleGuardReviewerNoticeInput(data);
    else if (this.mode.kind === "guard-reviewer-confirm")
      this.handleGuardReviewerConfirmInput(data);
    else if (this.mode.kind === "admission-confirm") this.handleAdmissionConfirmInput(data);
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
    if (mode.kind === "palette") return this.renderPalette(width, budget, mode);
    if (mode.kind === "enum") return this.renderEnum(width, budget, mode);
    if (mode.kind === "image-read-routing") return this.renderImageReadRouting(width, budget, mode);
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
    if (mode.kind === "admission-confirm")
      return this.renderNotice(
        width,
        budget,
        mode.text,
        "Enter or Space admits it for every session. Esc keeps the current admission.",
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
    // The confirmation cannot be drawn whole here, but it is still answerable: a save promised by the
    // footer is a save this key performs, and Esc is the way back to the draft.
    if (this.mode.kind === "global-write-confirm") {
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        this.mode = { kind: "settings" };
        return;
      }
      if (data.length === 1 && data.toLowerCase() === "y") {
        this.mode = { kind: "settings" };
        void this.runSaveDefaults();
        return;
      }
      this.message = { kind: "info", text: GLOBAL_CONFIRM_WAITING };
      return;
    }
    if (this.mode.kind === "admission-confirm") {
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        this.mode = this.stepAfterProvider(this.mode.index);
        return;
      }
      if (matchesKey(data, "enter") || matchesKey(data, "space"))
        this.handleAdmissionConfirmInput(data);
      return;
    }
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

    // The confirmation cannot be shown whole here, so this view names the one key that saves and the
    // one that returns: it never promises a key the screen rejects, and never leaves none.
    if (this.mode.kind === "global-write-confirm")
      return [
        this.theme.fg("accent", "Delegation policy"),
        "Save replaces the shared defaults.",
        this.theme.fg("dim", "Y saves · Esc keeps editing"),
      ]
        .map((line) => truncateToWidth(line, width, ""))
        .slice(0, rows);

    if (this.mode.kind === "admission-confirm")
      return [
        this.theme.fg("accent", "Delegation policy"),
        "Admit this provider extension?",
        this.theme.fg("dim", "Enter admits · Esc keeps"),
      ]
        .map((line) => truncateToWidth(line, width, ""))
        .slice(0, rows);

    const action = this.mode.kind === "settings" ? "Esc reviews changes." : "Esc returns.";
    return [
      this.theme.fg("accent", "Delegation policy"),
      ...(this.hasStagedChange() ? [this.theme.fg("warning", "Modified")] : []),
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
        : this.mode.kind === "palette"
          ? "Delegation policy / Settings palette"
          : this.mode.kind === "global-write-confirm"
            ? "Delegation policy / Save these values as defaults"
            : this.mode.kind === "admission-confirm"
              ? `Delegation policy / Admit ${this.mode.provider} extension (global)`
              : this.mode.kind === "continuity"
                ? "Delegation policy / Advisor continuity"
                : this.mode.kind === "correction"
                  ? "Delegation policy / Launch correction"
                  : this.mode.kind === "nudge"
                    ? "Delegation policy / Advisor nudge"
                    : this.mode.kind === "guard-consult"
                      ? "Delegation policy / Guard consult first"
                      : this.mode.kind === "guard-reviewer-mode"
                        ? "Delegation policy / Guard reviewer mode"
                        : this.mode.kind === "guard-reviewer-notice" ||
                            this.mode.kind === "guard-reviewer-confirm"
                          ? "Delegation policy / Guard reviewer"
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
                                  : this.mode.kind === "image-read-routing"
                                    ? "Delegation policy / Image read routing"
                                    : `Delegation policy / ${FIELD_LABELS[this.mode.field]}`;
    const status = this.working ?? (this.hasStagedChange() ? "Modified" : "");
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
        ? "↑↓ · ←→ · Enter · t thinking · / palette · A apply · S save · C continuity · Esc"
        : this.mode.kind === "palette"
          ? "Type to filter · ↑↓ move · Enter jump · Esc back"
          : this.mode.kind === "global-write-confirm"
            ? "Y saves · Esc keeps editing"
            : this.mode.kind === "admission-confirm"
              ? "Enter or Space admits · Esc keeps"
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

  /**
   * The section that holds the focus, with its tab strip above and the action bar below. Only one
   * section is drawn, so the panel is as tall as its largest group and not as the whole list.
   */
  private renderSettings(width: number, budget: number): string[] {
    const effective = resolveDelegateState(this.global, this.draft);
    const items = this.settingsItems();
    const focused = items[this.settingsIndex];
    this.syncSection();
    const section = this.currentSection;
    const rows = items.flatMap((item, index) =>
      isDelegateField(item) && sectionOf(item) === section ? [{ item, index }] : [],
    );
    const sectionEntries = SETTINGS_SECTIONS.flatMap((entry, index) =>
      this.sectionHasRows(index) ? [{ index, label: entry.label }] : [],
    );
    // The column replaces the tab strip from 110 columns for every section. Short sections pad to
    // the column height so all sections stay visible.
    const sidebar = width >= 110 && sectionEntries.length > 0;
    const sidebarWidth = sidebar
      ? Math.max(...sectionEntries.map((entry) => visibleWidth(entry.label))) + 4
      : 0;
    const contentWidth = Math.max(1, width - sidebarWidth);
    const tabs = sidebar ? [] : [this.renderSectionTabs(width, section)];
    const preview = this.renderPolicyPreview(width, budget, effective);
    const actions = ["", this.renderActionBar(width, items, focused)];
    const fixed = tabs.length + preview.length + actions.length;
    const hintRows = this.settingsHintRows(width, budget - fixed);
    const settingsBudget = Math.max(1, budget - fixed - hintRows);
    const labelWidth = Math.max(
      10,
      Math.min(SECTION_LABEL_WIDTHS[section] ?? 16, Math.floor(contentWidth * 0.5)),
    );
    const blocks = rows.map(({ item, index }) => [
      selectedLine(
        this.theme,
        `${pad(FIELD_LABELS[item], labelWidth)}${this.settingsValue(item, effective)}`,
        contentWidth,
        index === this.settingsIndex,
      ),
    ]);
    const selected = Math.max(
      0,
      rows.findIndex(({ index }) => index === this.settingsIndex),
    );
    const hint =
      focused === undefined
        ? []
        : isDelegateField(focused)
          ? this.settingsHint(focused, width)
          : wrapTextWithAnsi(ACTION_DESCRIPTIONS[focused], Math.max(1, width - 2)).map((line) =>
              this.theme.fg("dim", `  ${line}`),
            );
    const viewport = this.renderBlockViewport(blocks, selected, contentWidth, settingsBudget);
    const body = sidebar
      ? this.withSectionSidebar(
          viewport.length < sectionEntries.length && settingsBudget >= sectionEntries.length
            ? [
                ...viewport,
                ...Array.from({ length: sectionEntries.length - viewport.length }, () => ""),
              ]
            : viewport,
          sectionEntries,
          section,
          sidebarWidth,
          width,
        )
      : viewport;

    return [...tabs, ...preview, ...body, ...actions, ...hint.slice(0, hintRows)];
  }

  private withSectionSidebar(
    viewport: string[],
    entries: { index: number; label: string }[],
    current: number,
    columnWidth: number,
    width: number,
  ): string[] {
    if (viewport.length === 0) return viewport;
    const active = Math.max(
      0,
      entries.findIndex((entry) => entry.index === current),
    );
    const start =
      entries.length <= viewport.length
        ? 0
        : Math.max(
            0,
            Math.min(active - Math.floor(viewport.length / 2), entries.length - viewport.length),
          );
    const columns = entries.slice(start, start + viewport.length);
    return viewport.map((line, rowIndex) => {
      const entry = columns[rowIndex];
      const column =
        entry === undefined
          ? ""
          : entry.index === current
            ? this.theme.fg("accent", this.theme.bold(`[${entry.label}]`))
            : this.theme.fg("dim", entry.label);
      return truncateToWidth(`${pad(column, columnWidth)}${line}`, width, "");
    });
  }

  /** Every section name on one line; the current one is bracketed, so it reads without colour. */
  private renderSectionTabs(width: number, current: number): string {
    const entries = SETTINGS_SECTIONS.flatMap((section, index) =>
      this.sectionHasRows(index) ? [{ index, label: section.label }] : [],
    );
    const tabs = entries.map((entry) =>
      entry.index === current
        ? this.theme.fg("accent", this.theme.bold(`[${entry.label}]`))
        : this.theme.fg("dim", entry.label),
    );
    const full = tabs.join("  ");
    if (visibleWidth(full) <= width) return full;
    const compact = tabs.join(" ");
    if (visibleWidth(compact) <= width) return compact;
    const active = entries.findIndex((entry) => entry.index === current);
    return truncateToWidth(tabs[active] ?? compact, width, "…");
  }

  /** The four actions on one line; the focused one is marked with `>` as well as by colour. */
  private renderActionBar(
    width: number,
    items: SettingsItem[],
    focused: SettingsItem | undefined,
  ): string {
    const parts = items.flatMap((item) => {
      if (isDelegateField(item)) return [];
      const nothing = item === "apply" && !this.isDirty();
      const label = ACTION_BAR_LABELS[item];
      if (item === focused)
        return [this.theme.bg("selectedBg", this.theme.fg("accent", `> ${label}`))];
      return [nothing ? this.theme.fg("dim", `  ${label}`) : `  ${label}`];
    });
    return truncateToWidth(parts.join("  "), width, "…");
  }

  private sectionHasRows(section: number): boolean {
    return this.visibleFields().some((field) => sectionOf(field) === section);
  }

  /** ←/→ jump to the first row of the previous or next section that has rows, wrapping around. */
  private moveSection(delta: number): void {
    const items = this.settingsItems();
    const focused = items[this.settingsIndex];
    // On the action bar the arrows move along it, which is the direction it is drawn in.
    if (focused !== undefined && !isDelegateField(focused)) {
      const next = Math.min(items.length - 1, Math.max(0, this.settingsIndex + delta));
      if (!isDelegateField(items[next]!)) this.settingsIndex = next;
      return;
    }
    const count = SETTINGS_SECTIONS.length;
    for (let step = 1; step <= count; step += 1) {
      const target = (this.currentSection + delta * step + count * step) % count;
      const index = items.findIndex((item) => isDelegateField(item) && sectionOf(item) === target);
      if (index >= 0) {
        this.settingsIndex = index;
        this.currentSection = target;
        return;
      }
    }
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
    if (isEntryField(field)) {
      const current = this.entryList(field);
      const family = entryFamilyOf(field);
      const fromSession = isSpecialist(family)
        ? this.stagedSpecialistEntries(family)
        : this.stagedOverrides().roleEntries?.[family];
      const level = current ? ` · ${thinkingText(current.thinking)}` : "";
      return `${current ? modelText(current) : "disabled"}${level}${fromSession ? SESSION_MARK : ""}`;
    }
    if (field === "visionEnabled" || field === "design3dEnabled" || field === "videoEnabled") {
      const family = specialistSwitch(field);
      const staged = this.stagedSpecialistEnabled(family);
      const enabled = this.specialistEnabled(family);
      const usable = this.entriesFor(family).some((entry) =>
        this.candidates.some(
          (model) =>
            model.id === entry.model &&
            model.provider === entry.provider &&
            (family !== "imageAnalysis" || model.input?.includes("image")) &&
            thinkingSatisfiable(model, entry.thinking),
        ),
      );
      return `${enabled ? (usable ? "on" : "on · no usable model") : "off"}${staged !== undefined ? SESSION_MARK : ""}`;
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
      // A flag that came from this branch outlives a swap of the model it was written for nowhere, so
      // the row says which of its two capabilities this conversation set.
      const flagged =
        advisorFlagFromSession(this.stagedOverrides().advisorRead, entry) ||
        advisorFlagFromSession(this.stagedOverrides().advisorFilters, entry);
      return `${modelText(entry)}${served}${reading}${filtered}${flagged ? SESSION_MARK : ""}`;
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
    if (field === "advisorLevel")
      return this.advisorLevelInvalid && !this.advisorLevelDirty()
        ? "Invalid · standard"
        : `${this.draftAdvisorLevel}${this.stagedAdvisorLevel() === undefined ? "" : SESSION_MARK}`;
    // An unreadable companion changes nothing by itself: the level behaves as it does with the
    // switch off and no reviewer, and the row says that is not a choice the user made until a
    // different value is staged.
    if (field === "guardConsult")
      return this.guardModeInvalid && !this.guardModeDirty()
        ? "Invalid · off"
        : `${this.draftGuardMode.consultBeforeFirstChange ? "on" : "off"}${this.guardFromSession("consultBeforeFirstChange") ? SESSION_MARK : ""}`;
    if (field === "guardReviewerModel")
      return `${this.guardReviewerModelValue()}${this.guardFromSession("reviewer") ? SESSION_MARK : ""}`;
    if (field === "guardReviewerMode")
      return `${this.guardReviewerModeValue()}${this.guardFromSession("reviewer") ? SESSION_MARK : ""}`;
    if (field === "imageReadRouting") return this.draftImageReadRouting;
    if (field === "launchCorrection")
      return `${this.draftLaunchCorrection === "block" ? "block · measurement" : "correct"}${this.stagedOverrides().launchCorrection === undefined ? "" : SESSION_MARK}`;
    if (field === "uiDesign")
      return effective.uiDesign
        ? `${modelText(effective.uiDesign)} · ${this.thinkingLabel("uiDesign")}`
        : "disabled";
    const roleModel = effective[field];
    return roleModel
      ? `${modelText(roleModel)} · ${this.thinkingLabel(field)}`
      : rawModelText(roleModel, "not configured");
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
    // One line: the summary and the role states side by side. The exact role bases are already on
    // the rows, so they are left out here. Errors and the orchestrator rule keep their own line.
    const summary = lines.filter((line) => !line.includes("exact model plus per-task thinking"));
    const errors = summary.filter((line) => /^[DA]:ERR/.test(line));
    const rest = summary.filter((line) => !/^[DA]:ERR/.test(line));
    const rule = rest.filter((line) => line.startsWith("Delegate all transferable work"));
    const head = rest.filter((line) => !rule.includes(line)).join(" · ");
    const maximum = width >= 60 && budget >= 8 ? 3 : 1;
    return [...errors, ...(head ? [head] : []), ...rule]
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

  /** The list the roles file holds for this row's family, as the picker states it. */
  private fileEntryList(field: EntryField): string {
    const list = this.entriesFor(entryFamilyOf(field), true);
    return list.length ? list.map((entry) => modelText(entry)).join(", ") : "none";
  }

  private specialistEnabled(family: VisualSpecialistFamily | VideoFamily): boolean {
    return this.stagedSpecialistEnabled(family) ?? this.globalSpecialistEnabled(family);
  }
  private stagedSpecialistEnabled(
    family: VisualSpecialistFamily | VideoFamily,
  ): boolean | undefined {
    return family === "video"
      ? this.stagedVideoRole.video?.enabled
      : this.stagedSpecialists[family]?.enabled;
  }
  private globalSpecialistEnabled(family: VisualSpecialistFamily | VideoFamily): boolean {
    return family === "video" ? this.videoRole.enabled : this.specialists[family].enabled;
  }
  private stagedSpecialistEntries(
    family: VisualSpecialistFamily | VideoFamily,
  ): RoleEntry[] | undefined {
    return family === "video"
      ? this.stagedVideoRole.video?.entries
      : this.stagedSpecialists[family]?.entries;
  }
  private specialistEntries(
    family: VisualSpecialistFamily | VideoFamily,
    global = false,
  ): RoleEntry[] {
    if (family === "video") {
      const local = this.stagedVideoRole.video;
      const entries = local?.entries;
      if (!global && local && Object.hasOwn(local, "entries") && entries) return entries;
      return this.videoRole.entries;
    }
    return (
      (!global ? this.stagedSpecialists[family]?.entries : undefined) ??
      this.specialists[family].entries
    );
  }
  private stageSpecialistEnabled(
    family: VisualSpecialistFamily | VideoFamily,
    enabled: boolean | undefined,
  ): void {
    if (family === "video") {
      const patch = { ...this.stagedVideoRole.video };
      if (enabled === undefined) delete patch.enabled;
      else patch.enabled = enabled;
      if (Object.keys(patch).length) this.stagedVideoRole.video = patch;
      else delete this.stagedVideoRole.video;
      return;
    }
    const patch = { ...this.stagedSpecialists[family] };
    if (enabled === undefined) delete patch.enabled;
    else patch.enabled = enabled;
    if (Object.keys(patch).length) this.stagedSpecialists[family] = patch;
    else delete this.stagedSpecialists[family];
  }
  private stageSpecialistEntries(
    family: VisualSpecialistFamily | VideoFamily,
    entries?: RoleEntry[],
  ): void {
    if (family === "video") {
      const patch = { ...this.stagedVideoRole.video };
      if (entries) patch.entries = entries;
      else delete patch.entries;
      if (Object.keys(patch).length) this.stagedVideoRole.video = patch;
      else delete this.stagedVideoRole.video;
      return;
    }
    const patch = { ...this.stagedSpecialists[family] };
    if (entries) patch.entries = entries;
    else delete patch.entries;
    if (Object.keys(patch).length) this.stagedSpecialists[family] = patch;
    else delete this.stagedSpecialists[family];
  }
  /** The sidecar list this panel is editing, so an entry row never touches the session draft. */
  private entriesFor(family: RoleFamily | VideoFamily, global = false): RoleEntry[] {
    if (!isSpecialist(family)) return (global ? this.roleEntries : this.draftRoleEntries)[family];
    return this.specialistEntries(family, global);
  }
  private stageEntries(family: RoleFamily | VideoFamily, entries?: RoleEntry[]): void {
    if (!isSpecialist(family)) {
      this.draftRoleEntries[family] = entries ?? copyRoleEntries(this.roleEntries)[family];
      return;
    }
    this.stageSpecialistEntries(family, entries);
  }
  private entryList(key: EntryField, global = false): RoleEntry | undefined {
    const family = entryFamilyOf(key);
    return this.entriesFor(family, global)[optionalRoleEntryKeys(family).indexOf(key)];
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
   * Whether choosing an Advisor model asks for a provider package. A role launch inherits the
   * operator's extensions, so its package needs no admission and no opt-in; only the tool launch,
   * whose profile loads no ambient extension, still has to name one.
   */
  private admissionOffered(): boolean {
    return resolveDelegateState(this.global, this.draft).advisorLaunch === "tool";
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
    return this.entryList(parent) !== undefined;
  }

  private thinkingSetting(
    state: GlobalDefaults | SessionDelegateState,
    key: ThinkingKey,
  ): ThinkingPolicy | null | undefined {
    return state.thinking?.[key];
  }

  /** The policy an owner runs now: the entry's own, or the session/inherited pair for a role. */
  private thinkingPolicy(owner: ThinkingOwner): ThinkingPolicy | null | undefined {
    if (isEntryField(owner)) return this.entryList(owner)?.thinking;
    const local = this.thinkingSetting(this.draft, owner);
    return local === undefined ? this.thinkingSetting(this.global, owner) : local;
  }

  /** The row text for an owner's thinking: the policy summary, or `auto` when there is none. */
  private thinkingLabel(owner: ThinkingOwner): string {
    return thinkingText(this.thinkingPolicy(owner));
  }

  /**
   * Drops a policy the new model cannot honour. The reset lands in this session as `null`, so an
   * incompatible global policy does not come back through inheritance.
   */
  private reconcileThinking(owner: ThinkingOwner): void {
    const policy = this.thinkingPolicy(owner);
    if (!policy) return;
    const availability = this.thinkingAvailability(owner);
    if (!("levels" in availability)) return;
    const wanted = "level" in policy ? [policy.level] : [policy.min, policy.max];
    const missing = wanted.filter((level) => !availability.levels.includes(level));
    if (missing.length === 0) return;
    this.setThinkingPolicy(owner, null);
    this.message = {
      kind: "info",
      text: `${ROLE_LABELS[owner]} thinking reset to Auto: ${availability.model} does not support ${missing.join(", ")}.`,
    };
  }

  /**
   * Restoring a family from the file can bring back any slot's policy, so every entry row of the
   * family is revalidated instead of only the row that triggered the restore.
   */
  private reconcileEntryFamily(family: RoleFamily | VideoFamily): void {
    for (const key of optionalRoleEntryKeys(family)) {
      if (isEntryField(key)) this.reconcileThinking(key);
    }
  }

  /** After a model choice the same row's thinking opens next, with any stale policy already gone. */
  private thinkingAfterModel(owner: ThinkingOwner): PanelMode {
    this.reconcileThinking(owner);
    return { kind: "thinking", field: owner, selected: this.thinkingSelection(owner) };
  }

  /** The selectable thinking levels come from the role's resolved model only. */
  private thinkingAvailability(
    field: ThinkingOwner,
  ): { levels: ThinkingLevelName[]; model: string } | { reason: string } {
    const key = field;
    const state = resolveDelegateState(this.global, this.draft);
    if (!isEntryField(key) && this.modelSetting(this.draft, key) === null)
      return {
        reason: `${ROLE_LABELS[key]} is disabled for this session; levels cannot be selected.`,
      };
    const reference = isEntryField(key) ? this.entryList(key) : state[key];
    if (reference === null)
      return {
        reason: `${ROLE_LABELS[key]} is disabled; levels cannot be selected.`,
      };
    if (reference === undefined)
      return {
        reason: `${ROLE_LABELS[key]} is not configured; levels cannot be selected.`,
      };
    const model = this.candidates.find(
      (candidate) => candidate.provider === reference.provider && candidate.id === reference.model,
    );
    if (!model)
      return {
        reason: `${ROLE_LABELS[key]} model ${reference.provider}/${reference.model} is not available; levels cannot be selected.`,
      };
    return {
      levels: getSupportedThinkingLevels(model).filter(isThinkingLevelName),
      model: `${reference.provider}/${reference.model}`,
    };
  }

  private thinkingChoices(field: ThinkingOwner): ThinkingChoice[] {
    const global = isEntryField(field)
      ? this.entryList(field, true)?.thinking
      : this.thinkingSetting(this.global, field);
    return [
      {
        label: `${USE_GLOBAL_DEFAULT} (${global ? thinkingSummary(global) : "none"})`,
        description: isEntryField(field)
          ? "Copy the global level for this slot, if any."
          : "Drop this session override and keep the global policy, if any.",
        action: "inherit",
      },
      {
        label: AUTO_FOR_SESSION,
        description: "Keep no thinking policy for this role in this session.",
        action: "unset",
      },
      {
        label: FIXED_LEVEL,
        description: "Every launch of this role uses exactly one level.",
        action: "fixed",
      },
      {
        label: RANGE_LEVELS,
        description: "The main agent chooses inside an inclusive minimum and maximum.",
        action: "range",
      },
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
    const prompt = wrapTextWithAnsi(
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
    const availability = this.thinkingAvailability(mode.field);
    const selectable = this.availableThinkingLevels(mode);
    const selectedLevel = selectable[mode.selected];
    const reason =
      "reason" in availability
        ? wrapTextWithAnsi(this.theme.fg("warning", availability.reason), width)
        : [];
    const blocks = THINKING_LEVEL_NAMES.map((level) => {
      if (selectable.includes(level))
        return [selectedLine(this.theme, level, width, level === selectedLevel)];
      const note =
        "levels" in availability
          ? availability.levels.includes(level)
            ? "below the minimum"
            : `not supported by ${availability.model}`
          : "blocked";
      return [this.theme.fg("dim", `  ${level}  ${note}`)];
    });
    const header = [...prompt, ...reason];
    const viewport = this.renderBlockViewport(
      blocks,
      selectedLevel ? THINKING_LEVEL_NAMES.indexOf(selectedLevel) : 0,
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
        `session ${this.originalAdvisorLevel ?? "inherit"}`,
      ];
    if (isGuardField(field)) {
      const reviewer = this.guardMode.reviewer;
      const global = this.guardModeInvalid
        ? "unreadable or invalid"
        : field === "guardConsult"
          ? this.guardMode.consultBeforeFirstChange
            ? "on"
            : "off"
          : reviewer.model === null
            ? "no reviewer"
            : `${reviewer.model} ${reviewer.mode}`;
      const session =
        field === "guardConsult"
          ? this.originalOverrides.guard?.consultBeforeFirstChange === undefined
            ? "inherit"
            : this.originalOverrides.guard.consultBeforeFirstChange
              ? "on"
              : "off"
          : this.originalOverrides.guard?.reviewer === undefined
            ? "inherit"
            : this.originalOverrides.guard.reviewer === null
              ? "no reviewer"
              : `${this.originalOverrides.guard.reviewer.model} ${this.originalOverrides.guard.reviewer.mode}`;
      return ["built-in off", `global ${global}`, `session ${session}`];
    }
    if (field === "imageReadRouting")
      return [`built-in ${DEFAULT_IMAGE_READ_ROUTING_MODE}`, `global ${this.imageReadRouting}`];
    if (field === "launchCorrection")
      return [
        `built-in ${DEFAULT_LAUNCH_CORRECTION_MODE}`,
        `global ${this.launchCorrection}`,
        `session ${this.originalOverrides.launchCorrection ?? "inherit"}`,
      ];
    if (isThinkingKey(field)) {
      const globalPolicy = this.thinkingSetting(this.global, field);
      const localPolicy = this.thinkingSetting(this.draft, field);
      return [
        `built-in ${field === "uiDesign" ? "disabled" : "not configured"}`,
        `global ${rawModelText(this.modelSetting(this.global, field), "—")}`,
        `session ${rawModelText(this.modelSetting(this.draft, field), "inherit")}`,
        `thinking global ${globalPolicy ? thinkingSummary(globalPolicy) : "—"}`,
        `thinking session ${localPolicy !== undefined ? (localPolicy ? thinkingSummary(localPolicy) : "unset") : "inherit"}`,
      ];
    }
    if (isAdvisorField(field)) {
      return [
        "built-in disabled",
        `global ${rawModelText(this.modelSetting(this.global, field), "—")}`,
        `session ${rawModelText(this.modelSetting(this.draft, field), "inherit")}`,
      ];
    }
    if (isEntryField(field)) {
      const family = entryFamilyOf(field);
      const local = isSpecialist(family)
        ? this.stagedSpecialistEntries(family)
        : this.stagedOverrides().roleEntries?.[family];
      return [
        "built-in disabled",
        `global ${this.fileEntryList(field)}`,
        `session ${local ? "set" : "inherit"}`,
      ];
    }
    if (field === "visionEnabled" || field === "design3dEnabled" || field === "videoEnabled") {
      const family = specialistSwitch(field);
      const local = this.stagedSpecialistEnabled(family);
      return [
        "built-in off",
        `global ${this.globalSpecialistEnabled(family) ? "on" : "off"}`,
        `session ${local === undefined ? "inherit" : local ? "on" : "off"}`,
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
              : `${pkg.package} ${pkg.version} · inherited in role launch; no tool profile`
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
      // An admission is shared by every session, so it is stated here and stored at this edit rather
      // than carried in the draft an Apply writes.
      if (sameAdmissions(admissions, this.draftAdmissions)) {
        this.mode = this.stepAfterProvider(index);
        return;
      }
      this.mode = {
        kind: "admission-confirm",
        index,
        provider,
        text: admissionConfirmText(provider, pkg),
        next: admissions,
      };
    }
  }

  private handleImageReadRoutingInput(data: string): void {
    if (this.mode.kind !== "image-read-routing") return;
    const count = IMAGE_READ_ROUTING_MODES.length;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.draftImageReadRouting =
        IMAGE_READ_ROUTING_MODES[this.mode.selected] ?? this.draftImageReadRouting;
      this.mode = { kind: "settings" };
    }
  }

  private handleCorrectionInput(data: string): void {
    if (this.mode.kind !== "correction") return;
    const count = CORRECTION_CHOICE_COUNT;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      // The first choice drops the session's mode instead of stating another one.
      this.draftLaunchCorrection =
        this.mode.selected === 0
          ? this.launchCorrection
          : (LAUNCH_CORRECTION_MODES[this.mode.selected - 1] ?? this.draftLaunchCorrection);
      this.mode = { kind: "settings" };
    }
  }

  private handleNudgeInput(data: string): void {
    if (this.mode.kind !== "nudge") return;
    const count = NUDGE_CHOICE_COUNT;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.draftAdvisorLevel =
        this.mode.selected === 0
          ? (this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL)
          : (NUDGE_LEVELS[this.mode.selected - 1] ?? this.draftAdvisorLevel);
      this.mode = { kind: "settings" };
    }
  }

  /**
   * Reading is a capability change on a profile whose input is untrusted, so it is offered as an
   * explicit step after the model and never implied by configuring an Advisor.
   */
  private handleGuardConsultInput(data: string): void {
    if (this.mode.kind !== "guard-consult") return;
    const count = GUARD_CONSULT_CHOICE_COUNT;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      this.draftGuardMode = {
        ...this.draftGuardMode,
        consultBeforeFirstChange:
          this.mode.selected === 0
            ? this.guardMode.consultBeforeFirstChange
            : this.mode.selected === 2,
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
    const count = GUARD_REVIEWER_MODE_CHOICE_COUNT;
    if (matchesKey(data, "up")) this.mode.selected = (this.mode.selected - 1 + count) % count;
    else if (matchesKey(data, "down")) this.mode.selected = (this.mode.selected + 1) % count;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.mode = { kind: "settings" };
    else if (matchesKey(data, "enter") || matchesKey(data, "space")) {
      if (this.mode.selected === 0) {
        // Inheriting restores the file's reviewer whole: the mode and the model it runs on.
        this.draftGuardMode = { ...this.draftGuardMode, reviewer: { ...this.guardMode.reviewer } };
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
      const mode: GuardReviewerMode = this.mode.selected === 2 ? "enforce" : "observe";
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
   * The one shared write takes one explicit key, so an Enter left over from the row that opened this
   * screen saves nothing. Every other key states that nothing was written instead of doing nothing
   * silently, and the screen is always answerable: a text it cannot show whole is cut, never gated.
   */
  private handleGlobalWriteConfirmInput(data: string): void {
    if (this.mode.kind !== "global-write-confirm") return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "settings" };
      return;
    }
    if (data.length === 1 && data.toLowerCase() === "y") {
      this.mode = { kind: "settings" };
      void this.runSaveDefaults();
      return;
    }
    this.message = { kind: "info", text: GLOBAL_CONFIRM_WAITING };
  }

  /** The confirmation text as far as the screen holds it; the keys work either way. */
  private renderGlobalWriteConfirm(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "global-write-confirm" }>,
  ): string[] {
    return wrapTextWithAnsi(mode.text, width).slice(0, budget);
  }

  /**
   * An admission belongs to the provider and every session, so it is stored where it is chosen and
   * only after this statement of what that means. Esc keeps the admission the provider had.
   */
  private handleAdmissionConfirmInput(data: string): void {
    if (this.mode.kind !== "admission-confirm") return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = this.stepAfterProvider(this.mode.index);
      return;
    }
    if (!matchesKey(data, "enter") && !matchesKey(data, "space")) return;
    const { provider, next, index } = this.mode;
    this.draftAdmissions = next;
    this.mode = this.stepAfterProvider(index);
    void this.commitAdmissions(provider);
  }

  /** Store the admission the operator confirmed, and say what a failure leaves behind. */
  private async commitAdmissions(provider: string): Promise<void> {
    let saved: boolean;
    try {
      saved = (await this.onSaveAdmissions?.(structuredClone(this.draftAdmissions))) ?? false;
    } catch {
      saved = false;
    }
    if (saved) {
      this.admissions = structuredClone(this.draftAdmissions);
      return;
    }
    this.message = {
      kind: "error",
      text: `Could not store the admission for ${provider}; the previous admission is still in place.`,
    };
    this.tui.requestRender();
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

  private renderImageReadRouting(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "image-read-routing" }>,
  ): string[] {
    const blocks = IMAGE_READ_ROUTING_MODES.map((value, index) => [
      selectedLine(this.theme, IMAGE_READ_ROUTING_CHOICES[value], width, index === mode.selected),
    ]);
    // Reserve the choices first, so a wrapped explanation never hides the selection.
    const description = wrapTextWithAnsi(IMAGE_READ_ROUTING_DESCRIPTION, width).slice(
      0,
      Math.max(0, budget - Math.min(blocks.length, budget)),
    );
    return [
      ...description,
      ...this.renderBlockViewport(blocks, mode.selected, width, budget - description.length),
    ];
  }

  private renderCorrection(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "correction" }>,
  ): string[] {
    const blocks = [
      `${USE_GLOBAL_DEFAULT} (${this.launchCorrection})`,
      ...LAUNCH_CORRECTION_MODES.map((value) => CORRECTION_CHOICES[value]),
    ].map((label, index) => [selectedLine(this.theme, label, width, index === mode.selected)]);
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
    const blocks = [
      `${USE_GLOBAL_DEFAULT} (${this.guardMode.consultBeforeFirstChange ? "on" : "off"})`,
      ...GUARD_CONSULT_CHOICES,
    ].map((label, index) => [selectedLine(this.theme, label, width, index === mode.selected)]);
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
    const inherited = this.guardMode.reviewer;
    const blocks = [
      `${USE_GLOBAL_DEFAULT} (${inherited.model === null ? "no reviewer" : `${inherited.model} ${inherited.mode}`})`,
      ...GUARD_REVIEWER_MODE_CHOICES,
    ].map((label, index) => [selectedLine(this.theme, label, width, index === mode.selected)]);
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
    const blocks = [
      `${USE_GLOBAL_DEFAULT} (${this.advisorLevelInvalid ? "unreadable or invalid" : (this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL)})`,
      ...NUDGE_LEVELS.map((value) => NUDGE_CHOICES[value]),
    ].map((label, index) => [selectedLine(this.theme, label, width, index === mode.selected)]);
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
    // The current line stays fixed above the list while it scrolls, but it yields before hiding the
    // last row: a field inheriting the global default or disabled already reads on the pinned rows.
    const current = this.currentModelFor(mode.field);
    const baseFixedRows = 1 + pinnedLines.length;
    const currentRows = current && budget - (baseFixedRows + 1) >= 1 ? 1 : 0;
    const currentLine = current
      ? truncateToWidth(this.theme.fg("muted", `▸ current: ${modelText(current)}`), width, "")
      : undefined;
    const fixedRows = baseFixedRows + currentRows;
    const dividerRows = budget > fixedRows + 2 ? 1 : 0;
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
    const reservedModelRows = models.length > 0 && budget > fixedRows + dividerRows ? 1 : 0;
    const availableDetailRows = Math.max(
      0,
      budget - fixedRows - dividerRows - reservedModelRows - 1,
    );
    const details = metadata.slice(0, availableDetailRows);
    const detailRows = details.length > 0 ? details.length + 1 : 0;
    const availableListRows = Math.max(0, budget - fixedRows - dividerRows - detailRows);
    const modelLines = this.renderModelList(mode, models, pinnedCount, width, availableListRows);
    if (models.length === 0 && modelLines.length < availableListRows) {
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
      ...(currentLine && currentRows ? [currentLine] : []),
      ...(dividerRows ? [this.theme.fg("borderMuted", "─".repeat(width))] : []),
      ...modelLines,
      ...(detailRows ? ["", ...details.map((line) => this.theme.fg("muted", `  ${line}`))] : []),
    ].slice(0, budget);
  }

  /**
   * Renders the model rows, grouped under provider headings until the user searches. The list takes
   * whatever height the viewport leaves instead of a fixed cap, keeping the selected row visible.
   */
  private renderModelList(
    mode: Extract<PanelMode, { kind: "model" }>,
    models: ModelChoice[],
    pinnedCount: number,
    width: number,
    budget: number,
  ): string[] {
    if (budget <= 0 || models.length === 0) return [];
    const capabilities = new Map(
      this.candidates.map((candidate) => {
        const badges = [
          ...(candidate.reasoning === true ? ["reasoning"] : []),
          ...(candidate.input?.includes("image") ? ["images"] : []),
        ];
        return [
          modelKey({ provider: candidate.provider, model: candidate.id }),
          badges.length > 0 ? ` · ${badges.join(" · ")}` : "",
        ] as const;
      }),
    );
    const grouped = mode.query === "";
    const selectedModel = Math.max(0, Math.min(mode.selected - pinnedCount, models.length - 1));
    const lines: string[] = [];
    const owners: number[] = [];
    let provider: string | undefined;
    for (const [index, choice] of models.entries()) {
      if (choice.kind !== "model") continue;
      const badges = capabilities.get(choice.key) ?? "";
      if (grouped && choice.reference.provider !== provider) {
        provider = choice.reference.provider;
        lines.push(truncateToWidth(this.theme.fg("muted", `── ${provider} ──`), width, ""));
        owners.push(-1);
      }
      const label = grouped
        ? `${choice.label}${badges}`
        : `${choice.label} ${this.theme.fg("muted", `[${choice.reference.provider}]`)}${badges}`;
      lines.push(
        truncateToWidth(
          selectedLine(this.theme, label, width, mode.selected === index + pinnedCount),
          width,
          "",
        ),
      );
      owners.push(index);
    }
    if (lines.length <= budget) return lines;
    const contentBudget = Math.max(1, budget - 1);
    const selectedIndex = Math.max(0, owners.indexOf(selectedModel));
    const start = Math.max(
      0,
      Math.min(selectedIndex - Math.floor(contentBudget / 2), lines.length - contentBudget),
    );
    let end = Math.min(lines.length, start + contentBudget);
    // Never leave a provider heading alone at the foot of the window.
    if (end - 1 > start && owners[end - 1] === -1) end -= 1;
    if (grouped && mode.selected === selectedModel + pinnedCount) {
      let header = selectedIndex;
      while (header > 0 && owners[header] >= 0) header -= 1;
      if (header < start || header >= end) {
        // The heading scrolled away, so the selected row names its provider instead.
        const choice = models[selectedModel];
        if (choice.kind === "model") {
          const label = `${choice.label} ${this.theme.fg("muted", `[${choice.reference.provider}]`)}${capabilities.get(choice.key) ?? ""}`;
          if (visibleWidth(label) <= width - 2)
            lines[selectedIndex] = truncateToWidth(
              selectedLine(this.theme, label, width, true),
              width,
              "",
            );
        }
      }
    }
    const visible = owners.slice(start, end).filter((owner) => owner >= 0);
    const first = (visible[0] ?? selectedModel) + 1;
    const last = (visible[visible.length - 1] ?? selectedModel) + 1;
    return [
      ...lines.slice(start, end),
      truncateToWidth(this.theme.fg("dim", `  ${first}–${last} of ${models.length}`), width, ""),
    ].slice(0, budget);
  }

  /**
   * The model a field sets for this session or branch. A field on the inherited default has no
   * current line of its own because the pinned rows already name that model.
   */
  private currentModelFor(field: PanelModelField): ModelRef | null | undefined {
    if (field === "guardReviewerModel")
      return this.draftGuardMode.reviewer.model === this.guardMode.reviewer.model
        ? undefined
        : this.reviewerReference();
    if (isEntryField(field)) {
      const current = this.entryList(field);
      return JSON.stringify(current) === JSON.stringify(this.entryList(field, true))
        ? undefined
        : current;
    }
    return this.modelSetting(this.draft, field);
  }

  private paletteFields(query: string): DelegateField[] {
    const fields = this.visibleFields();
    if (!query) return fields;
    return fuzzyFilter(
      fields,
      query,
      (field) =>
        `${SETTINGS_SECTIONS[sectionOf(field)].label} ${FIELD_LABELS[field]} ${FIELD_DESCRIPTIONS[field]}`,
    );
  }

  private renderPalette(
    width: number,
    budget: number,
    mode: Extract<PanelMode, { kind: "palette" }>,
  ): string[] {
    const inputWidth = Math.max(1, width - 8);
    const [input = ""] = this.searchInput.render(inputWidth);
    const inputText = input.startsWith("> ") ? input.slice(2) : input;
    const effective = resolveDelegateState(this.global, this.draft);
    const matches = this.paletteFields(mode.query);
    const selected = Math.max(0, Math.min(mode.selected, matches.length - 1));
    const blocks = matches.map((field, index) => [
      selectedLine(
        this.theme,
        `${SETTINGS_SECTIONS[sectionOf(field)].label} › ${FIELD_LABELS[field]}  ${this.settingsValue(field, effective)}`,
        width,
        index === selected,
      ),
    ]);
    const list =
      blocks.length > 0
        ? this.renderBlockViewport(blocks, selected, width, Math.max(0, budget - 1))
        : [truncateToWidth(this.theme.fg("warning", "No matching settings"), width, "")];
    return [truncateToWidth(`Search: ${inputText}`, width, ""), ...list].slice(0, budget);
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
    else if (matchesKey(data, "left")) this.moveSection(-1);
    else if (matchesKey(data, "right")) this.moveSection(1);
    else if (data === "/") {
      this.searchInput.setValue("");
      this.mode = { kind: "palette", selected: 0, query: "" };
    } else if (data.toLowerCase() === "t") {
      const field = this.settingsItems()[this.settingsIndex];
      if (field && isThinkingOwner(field))
        this.mode = { kind: "thinking", field, selected: this.thinkingSelection(field) };
    } else if (data.toLowerCase() === "a") void this.applyDraft();
    // Save still asks for its own Y, so this key only opens the question.
    else if (data.toLowerCase() === "s") void this.saveDefaults();
    // Advisor continuity is one extra row of the same panel, not a second interface.
    else if (data.toLowerCase() === "c") {
      this.mode = { kind: "continuity", selected: 0 };
      void this.loadContinuity();
    }
    this.syncSection();
  }

  /** The section follows a focused row at once, so it does not wait for the next render. */
  private syncSection(): void {
    const focused = this.settingsItems()[this.settingsIndex];
    if (focused !== undefined && isDelegateField(focused)) this.currentSection = sectionOf(focused);
  }

  private moveSettings(delta: number): void {
    const count = this.settingsItems().length;
    this.settingsIndex = (this.settingsIndex + delta + count) % count;
  }

  private activateSettingsItem(): void {
    const item = this.settingsItems()[this.settingsIndex];
    if (!item) return;
    if (item === "visionEnabled" || item === "design3dEnabled" || item === "videoEnabled") {
      const family = specialistSwitch(item);
      const inherited = this.globalSpecialistEnabled(family);
      const next = !(this.stagedSpecialistEnabled(family) ?? inherited);
      this.stageSpecialistEnabled(family, next === inherited ? undefined : next);
      return;
    }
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
    if (item === "advisorLevel") {
      this.mode = {
        kind: "nudge",
        selected:
          this.stagedAdvisorLevel() === undefined
            ? 0
            : NUDGE_LEVELS.indexOf(this.draftAdvisorLevel) + 1,
      };
      return;
    }
    if (item === "guardConsult") {
      this.mode = {
        kind: "guard-consult",
        selected:
          this.draftGuardMode.consultBeforeFirstChange === this.guardMode.consultBeforeFirstChange
            ? 0
            : this.draftGuardMode.consultBeforeFirstChange
              ? 2
              : 1,
      };
      return;
    }
    if (item === "guardReviewerModel") {
      this.openModelSelector(item);
      return;
    }
    if (item === "guardReviewerMode") {
      const inherited = sameReviewer(this.draftGuardMode, this.guardMode);
      this.mode = {
        kind: "guard-reviewer-mode",
        selected: inherited ? 0 : this.draftGuardMode.reviewer.mode === "enforce" ? 2 : 1,
      };
      return;
    }
    if (item === "imageReadRouting") {
      this.mode = {
        kind: "image-read-routing",
        selected: Math.max(0, IMAGE_READ_ROUTING_MODES.indexOf(this.draftImageReadRouting)),
      };
      return;
    }
    if (item === "launchCorrection") {
      this.mode = {
        kind: "correction",
        selected:
          this.draftLaunchCorrection === this.launchCorrection
            ? 0
            : LAUNCH_CORRECTION_MODES.indexOf(this.draftLaunchCorrection) + 1,
      };
      return;
    }
    if (item === "apply") void this.applyDraft();
    else if (item === "save-defaults") void this.saveDefaults();
    else if (item === "reset") this.resetDraft();
    else this.requestClose();
  }

  /**
   * Back to an off draft. The document draft starts empty, and every value this panel also stages as
   * a session override goes back to inheriting its file, so Apply clears the branch snapshot too.
   */
  private resetDraft(): void {
    this.draft = { schemaVersion: CURRENT_SCHEMA_VERSION, intensity: "off", advisorMode: "off" };
    this.draftAdvisorLevel = this.advisorLevel ?? DEFAULT_ADVISOR_LEVEL;
    this.draftGuardMode = structuredClone(this.guardMode);
    this.draftImageReadRouting = this.imageReadRouting;
    this.draftLaunchCorrection = this.launchCorrection;
    this.draftRoleEntries = copyRoleEntries(this.roleEntries);
    this.stagedSpecialists = emptySessionVisualSpecialists();
    this.stagedVideoRole = emptySessionVideoRole();
    this.draftAdvisorRead = [...this.advisorRead];
    this.draftAdvisorFilter = [...this.advisorFilter];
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

  private thinkingSelection(field: ThinkingOwner): number {
    const policy = isEntryField(field)
      ? this.entryList(field)?.thinking
      : this.thinkingSetting(this.draft, field);
    if (policy === undefined) {
      if (!isEntryField(field)) return 0;
      const family = entryFamilyOf(field);
      const fromSession = isSpecialist(family)
        ? this.stagedSpecialistEntries(family)
        : this.stagedOverrides().roleEntries?.[family];
      return fromSession ? 1 : 0;
    }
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
      this.reconcileThinking(field);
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
    field: ThinkingOwner,
    target: "fixed" | "min" | "max",
    minimum?: ThinkingLevelName,
  ): number {
    const policy = this.thinkingPolicy(field);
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

  private setThinkingPolicy(field: ThinkingOwner, policy: ThinkingPolicy | null | undefined): void {
    if (isEntryField(field)) {
      const family = entryFamilyOf(field);
      const entries = structuredClone(this.entriesFor(family));
      const entry = entries[optionalRoleEntryKeys(family).indexOf(field)];
      if (!entry) return;
      const next = policy === undefined ? this.entryList(field, true)?.thinking : policy;
      if (next) entry.thinking = next;
      else delete entry.thinking;
      this.stageEntries(family, entries);
      return;
    }
    const key = field;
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
          ? (this.entryList(field) ?? null)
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

  private handlePaletteInput(data: string): void {
    if (this.mode.kind !== "palette") return;
    const matches = this.paletteFields(this.mode.query);
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.mode = { kind: "settings" };
      return;
    }
    if (matchesKey(data, "up")) {
      if (matches.length > 0)
        this.mode.selected = (this.mode.selected - 1 + matches.length) % matches.length;
    } else if (matchesKey(data, "down")) {
      if (matches.length > 0) this.mode.selected = (this.mode.selected + 1) % matches.length;
    } else if (matchesKey(data, "home")) this.mode.selected = 0;
    else if (matchesKey(data, "end")) this.mode.selected = Math.max(0, matches.length - 1);
    else if (matchesKey(data, "enter")) {
      const field = matches[this.mode.selected];
      if (!field) return;
      const index = this.settingsItems().indexOf(field);
      if (index >= 0) this.settingsIndex = index;
      this.mode = { kind: "settings" };
      this.syncSection();
    } else {
      this.searchInput.handleInput(data);
      this.mode.query = this.searchInput.getValue();
      // A new query opens on its first match: keeping an old row can jump to a worse match.
      this.mode.selected = 0;
    }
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
      // A role launch inherits the operator's extensions, so the model is the whole answer there:
      // no package to admit and no opt-in to state. Only the tool launch, whose profile loads no
      // ambient extension, asks about the package that serves the provider.
      const wantsPackage = this.admissionOffered();
      if (
        wantsPackage &&
        choice.kind === "model" &&
        choice.reference.provider === RESERVED_PROVIDER
      ) {
        // Anthropic's own opt-in, then the reading question: the same chain as any other provider,
        // with its two profiles instead of a provider admission.
        this.mode = {
          kind: "provider",
          index,
          selected: entries[index]?.providerExtension ? 1 : 0,
        };
      } else if (wantsPackage && reference && this.offersExtension(reference.provider)) {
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
      if (choice.kind === "global") {
        // Inheriting restores the file's reviewer whole: the model and the mode it runs in.
        this.draftGuardMode = { ...this.draftGuardMode, reviewer: { ...this.guardMode.reviewer } };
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
      const key = field;
      const family = entryFamilyOf(key);
      // The snapshot replaces a family's list whole, so dropping the override is the same answer for
      // every slot of it and the rows show the file again.
      if (choice.kind === "global") {
        this.stageEntries(family);
        this.reconcileEntryFamily(family);
        this.mode = { kind: "settings" };
        return;
      }
      const index = optionalRoleEntryKeys(family).indexOf(key);
      // Seed from what this editor has staged, so two edits in one session build on each other, and
      // mirror the document's Visual Design entry 1 in because the sidecar may not hold it yet. An
      // entry row is a value of this conversation now, so nothing is written here.
      const entries = structuredClone(this.entriesFor(family));
      const documentEntry =
        family === "uiDesign"
          ? resolveDelegateState(this.global, this.draft, this.draftRoleEntries).uiDesign
          : undefined;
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
      this.stageEntries(family, entries);
      if (family === "imageAnalysis" && this.entriesWithoutImageInput(entries))
        this.message = { kind: "info", text: "Vision skips models without image input." };
      // Say it as soon as the model is chosen, not only after a save: the panel is the moment the
      // user can still pick a model that reads images.
      const blind = family === "uiDesign" ? this.entriesWithoutImageInput(entries) : undefined;
      if (blind)
        this.message = {
          kind: "info",
          text: `${blind} Analysis of images will not use ${blind.includes(",") ? "them" : "it"}, only presentation edits.`,
        };
      if (choice.kind === "model") this.mode = this.thinkingAfterModel(field);
      else {
        this.reconcileEntryFamily(family);
        this.mode = { kind: "settings" };
      }
      return;
    }
    if (choice.kind === "global") delete this.draft[field];
    else if (choice.kind === "disabled") {
      this.draft[field] = null;
    } else if (choice.kind === "model") {
      this.draft[field] = { ...choice.reference };
      this.mode = this.thinkingAfterModel(field);
      return;
    }
    this.reconcileThinking(field);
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
    const entry = isEntryField(field) ? this.entryList(field) : undefined;
    const global = isEntryField(field) ? entry : this.modelSetting(this.global, field);
    const globalDescription =
      field === "uiDesign" || isAdvisorField(field) || isEntryField(field)
        ? global
          ? modelText(global)
          : "disabled"
        : rawModelText(global, "not configured");
    const pinned: ModelChoice[] = isEntryField(field)
      ? [
          {
            kind: "global",
            key: "global",
            label: USE_GLOBAL_DEFAULT,
            description: `${INHERIT_DESCRIPTION} (${this.fileEntryList(field)})`,
          },
          {
            kind: "disabled",
            key: "disabled",
            label: REMOVE_ENTRY,
            description: globalDescription,
          },
        ]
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
    const file = this.guardMode.reviewer;
    return [
      {
        kind: "global",
        key: "global",
        label: USE_GLOBAL_DEFAULT,
        description: `${INHERIT_DESCRIPTION} (${file.model === null ? GUARD_REVIEWER_NONE_DESCRIPTION : `${file.model} ${file.mode}`})`,
      },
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
    if (this.hasStagedChange()) this.mode = { kind: "discard-confirm", selected: 0 };
    else this.onDone("cancelled");
  }

  private async applyDraft(): Promise<void> {
    if (this.pendingWrite) {
      this.message = { kind: "error", text: PENDING_WRITE_TEXT };
      this.tui.requestRender();
      return;
    }
    // An Apply appends branch entries and nothing else, so it has nothing shared to confirm: no file
    // another session reads is touched, whatever the draft holds.
    if (!this.isDirty()) {
      // An admission is stored where it is chosen, so one that failed there is not part of an Apply
      // and is named instead of leaving the operator with a silent "no changes".
      this.message = {
        kind: "info",
        text: this.imageReadRoutingDirty()
          ? "No changes to apply to this branch. Save writes the image read routing mode."
          : this.admissionsDirty()
            ? "No changes to apply to this branch. The provider admission was not stored; Save retries it."
            : "No changes to apply.",
      };
      this.tui.requestRender();
      return;
    }
    await this.runApply();
  }

  /** What the branch is still missing, so a committed group is never appended twice. */
  private branchWrite(): BranchWrite {
    const write: BranchWrite = {};
    if (!sameSessionState(this.original, this.draft)) write.session = cloneSession(this.draft);
    const overrides = this.stagedOverrides();
    if (!sameSessionOverrides(overrides, this.originalOverrides)) write.overrides = overrides;
    if (!sameSessionVisualSpecialists(this.stagedSpecialists, this.originalSpecialists))
      write.specialists = copySessionVisualSpecialists(this.stagedSpecialists);
    if (!sameSessionVideoRole(this.stagedVideoRole, this.originalVideoRole))
      write.video = copySessionVideoRole(this.stagedVideoRole);
    const level = this.stagedAdvisorLevel();
    if (level !== this.originalAdvisorLevel) write.advisorLevel = level ?? null;
    return write;
  }

  /**
   * Append what the branch is missing. Nothing here writes a shared file, so a value staged for this
   * conversation cannot reach another one.
   */
  private async runApply(): Promise<void> {
    this.working = "Applying changes…";
    const epoch = this.beginWork();
    this.tui.requestRender();
    const write = this.branchWrite();
    try {
      const outcome = await this.onApply(write);
      if (this.abandoned(epoch)) return;
      if (outcome.kind === "applied") {
        this.rememberBranch(write);
        this.onDone("applied");
        return;
      }
      // A committed group is this branch's state even when the editor could not re-read it, so the
      // retry the message invites never appends the same entries a second time.
      this.rememberBranch(outcome.committed);
      this.message = { kind: "error", text: outcome.message };
    } catch {
      this.message = { kind: "error", text: "Could not apply session settings. Try again." };
    } finally {
      if (!this.abandoned(epoch)) {
        this.working = undefined;
        this.tui.requestRender();
      }
    }
  }

  /** The branch holds this draft now, so only edits made after it stay dirty. */
  private rememberBranch(write: BranchWrite): void {
    if (write.session) this.original = cloneSession(this.draft);
    if (write.overrides) this.originalOverrides = copySessionOverrides(write.overrides);
    if (write.specialists)
      this.originalSpecialists = copySessionVisualSpecialists(write.specialists);
    if (write.video) this.originalVideoRole = copySessionVideoRole(write.video);
    if (write.advisorLevel !== undefined)
      this.originalAdvisorLevel = write.advisorLevel ?? undefined;
    this.branchApplied = true;
  }

  /**
   * This save replaces the shared defaults with what this conversation runs, so it states what it
   * promotes and which files it writes, and writes nothing until the user confirms with `y`.
   */
  private async saveDefaults(): Promise<void> {
    if (this.pendingWrite) {
      this.message = { kind: "error", text: PENDING_WRITE_TEXT };
      this.tui.requestRender();
      return;
    }
    this.mode = { kind: "global-write-confirm", text: this.saveDefaultsConfirmText() };
  }

  private async runSaveDefaults(): Promise<void> {
    this.working = "Saving defaults…";
    const epoch = this.beginWork();
    this.tui.requestRender();
    try {
      if (!(await this.saveGlobalSteps())) return;
      const kept = savedClause(this.savedGlobalsList());
      const outcome = await this.onSaveDefaults(cloneSession(this.draft));
      if (this.abandoned(epoch)) return;
      if (outcome.kind === "saved") {
        this.global = structuredClone(outcome.defaults);
        this.diagnostics.length = 0;
        this.branchInheritsNow();
        this.message = {
          kind: "info",
          text: `Saved effective delegation settings as global defaults. This branch now inherits them.${kept}`,
        };
      } else if (outcome.kind === "partial") {
        if (outcome.defaults) this.global = structuredClone(outcome.defaults);
        if (outcome.diagnostics)
          this.diagnostics.splice(0, this.diagnostics.length, ...outcome.diagnostics);
        this.message = {
          kind: "error",
          text:
            outcome.message ??
            `Partially saved: the delegation file and the Advisor companion may disagree.${kept}`,
        };
      } else {
        // `unchanged` means the writer could not read the previous state and wrote nothing, so the
        // branch keeps its own values and the failure names any shared step that did commit.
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
      if (!this.abandoned(epoch)) {
        this.working = undefined;
        this.tui.requestRender();
      }
    }
  }

  /**
   * The files hold what this conversation ran, so the branch's copies of those values are redundant
   * and it returns to inheriting them. The host appends the cleared snapshot with the save.
   */
  private branchInheritsNow(): void {
    this.draft = { schemaVersion: CURRENT_SCHEMA_VERSION };
    this.original = cloneSession(this.draft);
    this.originalOverrides = emptySessionOverrides();
    this.originalSpecialists = emptySessionVisualSpecialists();
    this.stagedSpecialists = emptySessionVisualSpecialists();
    this.originalVideoRole = emptySessionVideoRole();
    this.stagedVideoRole = emptySessionVideoRole();
    this.originalAdvisorLevel = undefined;
  }

  /** Admission rows are stored at the edit, so this step only retries one that failed there. */
  private async saveAdmissions(): Promise<boolean> {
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
        text: `Could not save provider extensions.${this.globalFailureTail()}`,
      };
    return saved;
  }

  /**
   * The correction mode is a shared file, so only Save writes a changed value. A failure stops that
   * save: an unreadable file is reported instead of overwritten.
   */
  /**
   * The image read routing mode is a shared file, so only Save writes a changed value. A failure
   * stops that save: an unreadable file is reported instead of overwritten.
   */
  private async saveImageReadRouting(): Promise<ImageReadRoutingSaveResult> {
    let result: ImageReadRoutingSaveResult;
    try {
      result = (await this.onSaveImageReadRouting?.(this.draftImageReadRouting)) ?? "failed";
    } catch {
      result = "failed";
    }
    if (result === "saved" || result === "unchanged") {
      this.imageReadRouting = this.draftImageReadRouting;
      this.savedGlobals.set(
        "imageReadRouting",
        `the image read routing mode (${this.draftImageReadRouting})`,
      );
    }
    return result;
  }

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
   * One step writes the guard fields this conversation changed, because the two rows and the switch
   * share the companion. A field left out keeps the file's value; an unreadable file is reported
   * instead of overwritten.
   */
  private async saveGuardMode(): Promise<GuardModeSaveResult> {
    let result: GuardModeSaveResult;
    try {
      result = (await this.onSaveGuardMode?.(this.stagedOverrides().guard ?? {})) ?? "failed";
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
   * The nudge level file also holds per-model overrides and the context mode, and Save writes only
   * the global level: the host merges it into a fresh read of the file. A failure stops that step.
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
   * Store the shared values this conversation changes, in order, and stop at the first failure. A step
   * that already committed stays on disk and is named by the failure message; nothing is rolled back.
   */
  private async saveGlobalSteps(): Promise<boolean> {
    const steps = this.promotionSteps();
    if (steps.includes("admissions") && !(await this.saveAdmissions())) return false;
    if (steps.includes("advisorRead")) {
      const result = await this.saveAdvisorRead();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorReadFailureText(result)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (steps.includes("advisorFilter")) {
      const result = await this.saveAdvisorFilter();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorFilterFailureText(result)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (steps.includes("roleEntries")) {
      const result = await this.saveRoleEntries();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${roleEntriesFailureText(result)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (steps.includes("specialists")) {
      const result = await this.onSaveSpecialists?.(
        copySessionVisualSpecialists(this.stagedSpecialists),
      );
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `Could not save delegation-policy.visual-specialists.json. Check the file before retrying.${this.globalFailureTail()}`,
        };
        return false;
      }
      this.specialists = mergeVisualSpecialists(this.specialists, this.stagedSpecialists);
      this.savedGlobals.set("specialists", "the Vision and 3D Design settings");
    }
    if (steps.includes("video")) {
      const result = await this.onSaveVideo?.(copySessionVideoRole(this.stagedVideoRole));
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `Could not save delegation-policy.video.json. Check the file before retrying.${this.globalFailureTail()}`,
        };
        return false;
      }
      this.videoRole = mergeVideoRole(this.videoRole, this.stagedVideoRole);
      this.savedGlobals.set("video", "the Video settings");
    }
    if (steps.includes("advisorLevel")) {
      const result = await this.saveAdvisorLevel();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${advisorLevelFailureText(result)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (steps.includes("guardMode")) {
      const result = await this.saveGuardMode();
      if (result !== "saved" && result !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${guardModeFailureText(result)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (steps.includes("imageReadRouting")) {
      const routing = await this.saveImageReadRouting();
      if (routing !== "saved" && routing !== "unchanged") {
        this.message = {
          kind: "error",
          text: `${imageReadRoutingFailureText(routing)}${this.globalFailureTail()}`,
        };
        return false;
      }
    }
    if (!steps.includes("launchCorrection")) return true;
    const result = await this.saveLaunchCorrection();
    if (result === "saved" || result === "unchanged") return true;
    this.message = {
      kind: "error",
      text: `${correctionFailureText(result)}${this.globalFailureTail()}`,
    };
    return false;
  }

  /** What a failed step leaves behind: the steps that did commit are named instead of denied. */
  private globalFailureTail(): string {
    return savedClause(this.savedGlobalsList()) || " Nothing else was changed.";
  }

  private savedGlobalsList(): string[] {
    return [...this.savedGlobals.values()];
  }

  /** The files a Save writes, in the order it writes them: the defaults first, then the sidecars. */
  private saveFiles(): string[] {
    return [...DEFAULTS_FILES, ...this.promotionSteps().map((step) => GLOBAL_STEP_FILES[step])];
  }

  /**
   * What Save states before it writes: every row of this conversation becomes the shared answer, so
   * the confirmation names the values it promotes and the files it writes.
   */
  private saveDefaultsConfirmText(): string {
    const promoted = this.promotedSessionKeys();
    const promotes = promoted.length
      ? ` Promotes ${joinNames(promoted)}.`
      : " Nothing here differs from the shared defaults.";
    return `Save replaces the shared defaults with what this conversation runs.${promotes} Writes ${joinNames(this.saveFiles())}. ${GLOBAL_CONFIRM_HINT}`;
  }

  /**
   * The values this Save would turn into the global default, named as the rows name them. Comparing
   * the same global files against an empty session isolates what this conversation changes.
   */
  private promotedSessionKeys(): string[] {
    const effective = resolveDelegateState(this.global, this.draft, this.draftRoleEntries);
    // The comparison isolates this conversation's values, so the shared side is the file's own lists
    // and not the ones this draft resolves.
    const globalOnly = resolveDelegateState(
      this.global,
      { schemaVersion: CURRENT_SCHEMA_VERSION },
      this.roleEntries,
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
    for (const key of ["small", "medium", "large", "uiDesign"] as const)
      if (!sameThinkingPolicy(effective.thinking[key], globalOnly.thinking[key]))
        keys.push(THINKING_LABELS[key]);
    if (
      JSON.stringify(shuntShape(effective.contextShunt)) !==
      JSON.stringify(shuntShape(globalOnly.contextShunt))
    )
      keys.push(FIELD_LABELS.contextShunt);
    const overrides = this.stagedOverrides();
    if (overrides.advisorRead) keys.push("the Advisor reading flags");
    if (overrides.advisorFilters) keys.push("the Advisor content-filter flags");
    if (overrides.roleEntries) keys.push("the optional role entries");
    for (const family of VISUAL_SPECIALIST_FAMILIES)
      if (this.stagedSpecialists[family]) keys.push(ROLE_LABELS[family]);
    if (this.stagedVideoRole.video) keys.push(ROLE_LABELS.video);
    if (overrides.guard) keys.push("the guard settings");
    if (this.imageReadRoutingDirty()) keys.push(FIELD_LABELS.imageReadRouting);
    if (overrides.launchCorrection) keys.push(FIELD_LABELS.launchCorrection);
    if (this.stagedAdvisorLevel() !== undefined) keys.push(FIELD_LABELS.advisorLevel);
    return keys;
  }

  private syncInputFocus(): void {
    this.searchInput.focused =
      this._focused && (this.mode.kind === "model" || this.mode.kind === "palette");
    this.advancedInput.focused = this._focused && this.mode.kind === "advanced-input";
  }
}
