<h1 align="center">pi-delegation-policy</h1>

<p align="center">Delegation guidance for Pi: when delegation is worth it, which exact model does the work, and an optional Advisor that answers with advice only.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pi-delegation-policy"><img src="https://img.shields.io/npm/v/pi-delegation-policy" alt="Version on npm"></a>
  <a href="https://www.npmjs.com/package/pi-delegation-policy"><img src="https://img.shields.io/npm/dm/pi-delegation-policy" alt="Monthly downloads on npm"></a>
  <a href="https://www.npmjs.com/package/pi-delegation-policy"><img src="https://img.shields.io/npm/l/pi-delegation-policy" alt="License on npm"></a>
</p>

[Documentation](https://yivas.github.io/pi-delegation-policy/) · Version **0.46.1**

Requires Pi `0.87.1` or later (`>=0.87.1`). Version `0.14.1` supports Pi `0.84.3` or later.

## What it does

It adds one policy to the request in two places — the marked system block, and one message carrying the same block with a revision, rebuilt on every request and never stored, so a change reaches the model even when the host keeps the system prompt it built at session start — one ephemeral notice after an effective configuration change, and an optional Advisor reminder. It never changes Pi's main model, thinking level, or tool permissions, and no hook launches a child.

It is not a subagent runner. It does not start, route, supervise, or collect delegated work. Only explicit tools reach the authorized host executor: `context_shunt_delegate`, and `consult_advisor` when Advisor launch is `tool`.

While delegation is active or an Advisor is enabled, a launch check runs before any child starts. By default it corrects three unambiguous cases, writes the exact values into the call, and refuses what it cannot settle. It never rewrites or refuses a launch for the model's provider: a child inherits your extensions, so a model any of them serves works there, and the extensions that shape prompts work there too. Inside a subagent child this policy adds nothing and checks none of the child's calls. See [launch check](https://yivas.github.io/pi-delegation-policy/limits-and-privacy/#launch-check) and [execution profiles](https://yivas.github.io/pi-delegation-policy/configuration/#execution-profiles).

The block also asks for a brief on every child: the bounded outcome and its owner, the context already decided, the scope, the permissions and the exclusions, how it is verified, what it returns, and when it should stop and ask.

## Install

```bash
pi install npm:pi-delegation-policy@0.46.1
# restart Pi, or run /reload
```

1. Open `/delegate`, or press `Alt+G`.
2. Give each role an explicit decision: an exact authenticated `provider/model`, or **Disable for this session**. At least one ordinary role stays enabled.
3. Choose an intensity and **Apply to this conversation** (`A`), then confirm `/delegate status`.

Global defaults live in `~/.pi/agent/delegation-policy.json`, and any branch can override them. Installing or upgrading changes no configuration: a session with no saved intensity starts at `off`.

## Intensities

| Intensity      | What the guidance asks                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `off`          | No execution-delegation guidance. An independently enabled Advisor still injects its own section. With both off, no policy block is injected.                                              |
| `normal`       | Delegate substantial, separable work only when the expected benefit clearly outweighs briefing, supervision, review, and integration. Borderline work stays with you.                      |
| `aggressive`   | Delegate suitable substantial, independently checkable work by default when the objective and the acceptance criteria are clear.                                                           |
| `orchestrator` | Delegate all transferable execution before it begins when an enabled capable role and an authorized launcher exist, regardless of size. Direct work then needs a briefly stated exception. |

The [configuration reference](https://yivas.github.io/pi-delegation-policy/configuration/#intensities) states the full orchestrator rule and its exceptions.

## Roles and thinking

While delegation is active, every ordinary role needs an explicit decision: an exact `provider/model`, or disabled. A disabled role is a decision, not a missing model. An absent, unavailable, out-of-scope, or unauthenticated reference, zero enabled ordinary roles, or an unsupported thinking level on an ordinary role produces `D:ERR` and removes execution-delegation guidance, while a valid enabled Advisor keeps its own section. There is no fallback of any kind.

The policy weighs task fit and then picks the least costly enabled role that can meet the acceptance criteria. When none can, the work stays with the main agent. Preference (`efficient`, `standard`, `intensive`) only breaks ties between Small and Medium, and does nothing when either is disabled.

Visual Design, Writing and Video each take up to three models. In `/delegate`, the **Visual** section has three slots each for Vision, 3D Design and Video. Enable **Vision** to analyze images without editing them, **3D Design** to model objects and edit scenes, or **Video** to edit video in an editor or with code, review frames and export. All three start off. Turning one off keeps its models and thinking levels. 3D Design owns a 3D scene and its animation and render, and Video edits and exports the rendered clips without changing the scene. Visual Design still handles presentation edits and checks its own results.

**Image read routing** is a separate global setting, `off` by default. Turn it on and save as defaults for a one-time `read` prompt per image path. It suggests Vision when enabled, otherwise Visual Design. If Vision has no usable image reader, the read passes without a substitute. See [image reads and settings](https://yivas.github.io/pi-delegation-policy/configuration/#image-reads-by-the-main-agent).

Thinking is auto by default, or a fixed level, or an inclusive range. In `/delegate`, the **Thinking** section sits between **Extras** and **Context** and lists Small, Medium, Large, Visual Design, and the first Writing, Vision, 3D Design and Video entries, plus slots 2 and 3 once they have a model (a row without a model shows `no model` and `Enter` edits it). Each role and optional entry row also keeps its inline `model · policy` text, and `t` opens the same policy picker from any row that has one. The picker lists all seven level names and dims the levels the model cannot run so they cannot be chosen. `/delegate thinking` sets the same session policy from the command line for `small`, `medium`, `large`, and `visual-design`, `writing`, `vision`, `3d-design` or `video` with an optional slot `2` or `3`. Changing the level on Visual Design 2 or 3, Writing, Vision, 3D Design or Video stores that family's whole list in the session, and in the panel a list that ends up equal to the shared file goes back to inheriting it. The first Visual Design entry keeps its level on its own. Advisor thinking is not a setting, and the level chosen for one run is never stored. The [configuration reference](https://yivas.github.io/pi-delegation-policy/configuration/#roles-and-validation) covers entries, sidecars, and validation.

## Advisor

Advisor is optional and has no model until you configure one. Its mode defaults to `with-delegation`, `on` keeps consultation with delegation off, and `off` silences it while keeping the saved models. Each of the four slots takes an exact model, and every valid entry gets the same context.

- **`tool` launch** (the default): `consult_advisor()` needs no arguments, because the host writes the context from what it observed, and launches one child per advisor in parallel. It needs a stable `pi-subagents` SemVer `>=0.76.1`.
- **`role` launch**: the main agent launches every valid advisor in one background subagent call,
  and a background launch is the only form this policy asks for, held task or not: it returns a run
  id, and the host reports the answer when the run ends, which is what opens a hold.

Every consultation runs in fresh context and never carries your conversation, unless `pi-subagents` itself defaults a launch to fork, which the extension cannot read. Each Advisor slot can also list **specialties** in `delegation-policy.advisor-specialties.json` (version 1, up to eight unique tags matching `^[a-z0-9][a-z0-9-]{0,23}$` per slot). Set them with `/delegate advisor specialty N TAG[,TAG]` or clear them with `none`, and `/delegate status` adds `specialties=` to that `advisor-N=` line when it has tags. When a valid Advisor lists a specialty, the policy names the tags and asks to consult only the valid Advisors that cover a question falling entirely within one listed specialty; a general question or an uncovered specialty consults all valid Advisors as before, and no new trigger is added. `consult_advisor` accepts optional `specialty` to launch only the valid Advisors that list it. An uncovered specialty launches nobody and returns a not-run notice asking for a call without `specialty`. With no tags, every policy block, status line and consultation is unchanged. Older versions ignore this sidecar, so saved Advisors and their settings survive returning to `0.44.2`. The tool profile declares no Pi tools, so a tool-launched Advisor specialist cannot inspect frames or files itself. The default `composed` context sends your request, the agent's last two messages, the paths and commands it touched and the change it held back, within 12 KiB, and never command output, file contents, the system prompt or earlier conversation. The one exception to file contents is that held change: its path, its line count and up to 3 KiB of the new text travel with the context, which for a `write` can be file content, and a sensitive path is withheld; the agent's messages are only the ones from this task. `/delegate advisor context manual` goes back to a brief the agent writes. The nudge level, `standard` by default, adds a short note every few tool results. `strict` and `guard` also hold every change after several made with no consultation, until an Advisor answers, and `guard` applies its own deterministic rules first, described under [guard rules](https://yivas.github.io/pi-delegation-policy/configuration/#guard-rules): a force push, a hard reset, a forced clean, a recursive delete of an absolute path, the home directory, a parent or `.git`, a download piped to a shell, a publish or a pull-request merge, a skipped hook, and a write to credentials or to this extension's own files are refused until you allow it. Those rules only judge lines the reader can read with certainty: a wrapper such as `bash -c`, an escape, a substitution or a variable hides a command from them, and that line waits for one answered consultation instead. Reading always passes and no model is called by those steps. With a reviewer chosen in `/delegate`, `guard` adds one more step after them and it is the extension's own model call, at the provider of the model you picked: one small call per change and a second one when it blocks, carrying your messages in the branch, the pending call and the heads of the recent calls, never tool output or the agent's own text ([SECURITY.md](https://github.com/Yivas/pi-delegation-policy/blob/main/SECURITY.md)). It can refuse a call only once you set its mode to `enforce`, it never lifts a rule or a hold of the count, and it is a tripwire for accidents rather than a sandbox: the host's permissions still decide what runs, and some blocks will be wrong. Asking the user, the task list and the supervisor channel are never held, and neither is the wait tool, recognised by its default name `bg_wait`, so a held task keeps its way to a person; a wait tool the host renamed counts as a change like any other unknown tool. Nothing releases the hold automatically: a consultation that did start and failed twice in a row gives you one notice, with the level, the launcher and the closed statuses it saw, and gives the model a refusal that says to ask you and stop, while every change stays refused, and each later pair of failures gives you one more. The hold ends with an answered consultation or with you, by fixing the Advisor, changing the level with `/delegate` and sending a new prompt, because a task keeps the level it started with, or cancelling the task, and these levels are not meant for unattended runs. A slot can also be given the `read` tool for role launches, off by default, which opens a file the brief names, though the host's own permission rules decide what `read` may reach ([SECURITY.md](https://github.com/Yivas/pi-delegation-policy/blob/main/SECURITY.md)). That includes a slot whose provider is served by an installed package, Anthropic's opt-in among them. The parent checks that install for its managed root, exact name, absence of a link, single internal entry and presence in your settings, and reports the installed version without enforcing it; the Anthropic profiles then configure one guard that loads the package and keeps Pi's builtin `anthropic` transport closed until the package registered its own, so a failed load is an error rather than a quiet fallback. Reading there declares `read` as the profile's only Pi tool, and a provider-served runtime may bridge no Pi tool at all, in which case the fixed rule in the profile, not the list, is what forbids writing. Consulting another model costs latency and money. `A:PART` means some entries are usable and `A:ERR` means none is.

[Advisor reference](https://yivas.github.io/pi-delegation-policy/configuration/#advisor) covers modes, threads, provider extensions, and the reading flag; [execution profiles](https://yivas.github.io/pi-delegation-policy/configuration/#execution-profiles) covers the profile an ordinary role runs when an extension serves its model, whose Pi tools only work while that provider's permission mode does not ask, whose provider keeps native tools Pi cannot gate, and whose read-only profiles open with a rule that forbids writing or running anything with any tool, an instruction the model follows and not a block, so it is trusted host code, not a sandbox ([limits](https://yivas.github.io/pi-delegation-policy/limits-and-privacy/#execution-child)).

## ContextShunt

ContextShunt is a separate opt-in layer, off by default. `observe` records what enforcement would block without changing a call or its result. `enforce` blocks recognized declared excess and compacts a known textual result it has already preserved, so `context_shunt_recover` returns one bounded range. Errors, valid JSON text, images, binaries, mixed blocks, and unknown tool contracts stay untouched, nothing is launched from a hook, and delegation `off` suspends the layer. The [limits reference](https://yivas.github.io/pi-delegation-policy/limits-and-privacy/) states the caps and the answer contract.

## Commands

```text
/delegate                                      Open the editor
/delegate off|normal|aggressive|orchestrator   Set the branch intensity
/delegate status                               Show effective session state
/delegate reset                                Turn both axes off for the branch
/delegate advisor off|on|with-delegation       Set the Advisor mode
/delegate advisor launch role|tool             Select the launch surface
/delegate advisor level off|standard|strict|guard|default  Set the branch nudge level
/delegate advisor level global off|standard|strict|guard|default  Set the global nudge level
/delegate advisor level model off|standard|strict|guard|default  Set the level for this main model
/delegate advisor context composed|manual|default  Set the context mode for this branch
/delegate advisor context global composed|manual|default  Set it for every session
/delegate advisor 1|2|3|4 model PROVIDER/MODEL   Configure an entry
/delegate advisor 1|2|3|4 model inherit          Return every entry to inheritance
/delegate advisor 1|2|3|4 model remove           Remove an entry
/delegate advisor specialty 1|2|3|4 TAG[,TAG]|none  Set or clear an Advisor's specialties
/delegate advisor threads status|recover|reset  Inspect, recover or reset threads
/delegate thinking small|medium|large LEVEL|MIN..MAX|default                 Set a role's session thinking policy
/delegate thinking visual-design|writing|vision|3d-design|video [2|3] LEVEL|MIN..MAX|default  Set an optional entry's session thinking policy
/delegate visual-design 2|3 PROVIDER/MODEL    Add a Visual Design entry
/delegate vision [2|3] PROVIDER/MODEL        Set an image reader
/delegate 3d-design [2|3] PROVIDER/MODEL     Set a 3D modeler
/delegate video [2|3] PROVIDER/MODEL         Set a video editor
/delegate writing [2|3] PROVIDER/MODEL        Add a Writing entry
/delegate context off|observe|enforce|status   Set or inspect ContextShunt
/delegate context allow TOKEN LINES BYTES     Approve the next blocked read once
```

Panel changes stay in a draft until **Apply to this conversation** (`A`), which changes this conversation only. **Save as defaults** (`S`) is the one panel action that writes the shared files. The commands above write when they run. In the panel, the model selector is a flat list of `model [provider]` rows, showing at most ten at a time with a position indicator, both before and while searching. In the settings list, `/` opens a palette that filters every visible setting by section, label and description, and `Enter` jumps to the chosen row. At 110 columns or wider, a left sidebar appears in every section instead of the tab strip, showing every section when the terminal is tall enough and a window around the active section framed by the row viewport when height is tight. Below 110 columns the tab strip returns, and below 26 columns or 9 rows the compact view draws neither the settings list nor the sidebar. Status tokens carry their source, for example `advisor-mode=with-delegation (global)` and `A:OFF`. `D:OFF`, `D:NORM`, `D:AGG`, and `D:ORCH` describe delegation, while `launches=` counts launches by role, so a configured role that never ran stays visible at zero. [Commands and status](https://yivas.github.io/pi-delegation-policy/commands-and-status/) covers the panel keys and the status fields.

## Where state lives

State lives under `~/.pi/agent`. The extension stores no credentials and no prompts.

`delegation-policy.json` (schema 7 on disk) holds the intensity, the preference, the three ordinary roles, `uiDesign`, the thinking policies, and the ContextShunt configuration. Companions sit beside it: the Advisor pair, optional entries, Vision and 3D Design in `delegation-policy.visual-specialists.json`, Video in `delegation-policy.video.json`, Advisor specialties in `delegation-policy.advisor-specialties.json`, provider admissions, launch correction, image read routing in `delegation-policy.image-read-routing.json`, and the private threads journal. Content-free events go to `delegation-policy.events.jsonl`.

Loading never rewrites a file. [Persistence](https://yivas.github.io/pi-delegation-policy/configuration/#persistence-and-compatibility) lists the schemas each version reads and the downgrade steps.

## Development and license

```bash
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
```

Tests use local mocks, with no paid model calls and no network. [CONTRIBUTING.md](https://github.com/Yivas/pi-delegation-policy/blob/main/CONTRIBUTING.md) covers working in this repository and [SECURITY.md](https://github.com/Yivas/pi-delegation-policy/blob/main/SECURITY.md) how to report a problem.

ContextShunt adapts the large-read routing pattern of [Spotify Engineering's Portal and `shunt`](https://engineering.atspotify.com/2026/9/portal-by-spotify-cut-my-claude-code-token-usage-by-90/) and its [`shunt` plugin](https://github.com/spotify/portal-ai-plugins/tree/main/plugins/shunt), independently for Pi, with no affiliation or endorsement.

MIT. See [LICENSE](https://github.com/Yivas/pi-delegation-policy/blob/main/LICENSE).
