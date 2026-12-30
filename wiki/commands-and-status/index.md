---
title: Commands and status
description: Operate the /delegate panel and interpret its status in Pi.
---

# Commands and status

## 1. Commands

Use `/delegate` in Pi's TUI to open the keyboard-first editor; `Alt+G` opens the same editor when
available. The editor requires TUI mode, while these arguments also work in other modes:

| Command                                                                                               | Effect                                                                                                                      |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `/delegate`                                                                                           | Open the keyboard-first selector.                                                                                           |
| `/delegate off`                                                                                       | Disable execution-delegation guidance; an enabled Advisor stays active.                                                     |
| `/delegate normal`                                                                                    | Enable balanced delegation guidance.                                                                                        |
| `/delegate aggressive`                                                                                | Enable delegation-first guidance.                                                                                           |
| `/delegate orchestrator`                                                                              | Delegate all transferable execution while the main agent keeps ownership.                                                   |
| `/delegate status`                                                                                    | Show the effective session state.                                                                                           |
| `/delegate reset`                                                                                     | Turn delegation and Advisor off for the branch and clear session overrides, including Writing, Visual Design 2-3 and Video. |
| `/delegate advisor off`                                                                               | Silence consultation and keep its model.                                                                                    |
| `/delegate advisor on`                                                                                | Enable consultation even with delegation off.                                                                               |
| `/delegate advisor with-delegation`                                                                   | Keep the default coupling to active delegation.                                                                             |
| `/delegate advisor level off\|standard\|strict\|guard\|default`                                       | Set the branch Advisor nudge level; `default` clears it.                                                                    |
| `/delegate advisor level global off\|standard\|strict\|guard\|default`                                | Set the global Advisor nudge level; `default` clears it.                                                                    |
| `/delegate advisor level model off\|standard\|strict\|guard\|default`                                 | Set the level for the current main model; `default` clears it.                                                              |
| `/delegate advisor context composed\|manual\|default`                                                 | Set who writes the consultation context for this branch.                                                                    |
| `/delegate advisor context global composed\|manual\|default`                                          | Set it in the shared file every session reads.                                                                              |
| `/delegate context off`                                                                               | Stop ContextShunt work for this branch.                                                                                     |
| `/delegate context observe`                                                                           | Record what enforcement would block without changing calls.                                                                 |
| `/delegate context enforce`                                                                           | Enforce recognized budgets and bounded recovery.                                                                            |
| `/delegate context status`                                                                            | Show the effective ContextShunt state.                                                                                      |
| `/delegate context allow TOKEN MAX_LINES MAX_BYTES`                                                   | Approve the next matching blocked read once.                                                                                |
| `/delegate visual-design 2\|3 PROVIDER/MODEL`                                                         | Set Visual Design entry 2 or 3; `remove` clears it.                                                                         |
| `/delegate writing [2\|3] PROVIDER/MODEL`                                                             | Set a Writing entry; `remove` clears it.                                                                                    |
| `/delegate video [2\|3] PROVIDER/MODEL`                                                               | Set a Video entry; `remove` clears it.                                                                                      |
| `/delegate advisor specialty 1\|2\|3\|4 TAG[,TAG]\|none`                                              | Set or clear one Advisor's specialties.                                                                                     |
| `/delegate thinking small\|medium\|large LEVEL\|MIN..MAX\|default`                                    | Set a role's session thinking policy. `default` means auto, not inherit.                                                    |
| `/delegate thinking visual-design\|writing\|vision\|3d-design\|video [2\|3] LEVEL\|MIN..MAX\|default` | Set an optional entry's session thinking policy (for example `3d-design 2 high`).                                           |

**Vision, 3D Design and Video.** Each command below changes global defaults except a bare role name, which shows its effective settings. Replace the example references with models in your registry.

```text
/delegate vision example/reader low
/delegate vision 2 example/second low..high
/delegate vision 3 example/third
/delegate vision on
/delegate vision
/delegate 3d-design example/modeler
/delegate 3d-design on
/delegate 3d-design off
/delegate video example/editor low
/delegate video on
/delegate video off
```

All three commands accept the same forms. Omit the number for slot 1. Fill slots 2 and 3 in order. A model takes an optional fixed level or inclusive range. Omitting the level on replacement clears the old policy. Use `remove` instead of a model to close a gap. For example, `/delegate vision 2 remove` moves the third model and its level to slot 2. Turning a family off preserves the list. A session override takes precedence over a global command.

In the panel, configure Visual Design and Writing under **Extras** and Vision, 3D Design and Video under **Visual**. Edit a row's thinking policy in the **Thinking** section or by pressing `T` on the model row. **Apply** sets a list on this branch, **Use global default** restores the inherited list and **Save as defaults** promotes it. Visual Design slot 1 uses `uiDesign` in the main document. `/delegate writing` and `/delegate visual-design` never copy this session's entry overrides into the shared file, and entry commands refuse to promote a session-only first model to global defaults. When this session has its own list for that family, `/delegate writing` and `/delegate visual-design 2|3` add that a session override takes precedence.

Advisor configuration also works without the panel:

```text
/delegate advisor launch role|tool
/delegate advisor level off|standard|strict|guard|default
/delegate advisor level global off|standard|strict|guard|default
/delegate advisor level model off|standard|strict|guard|default
/delegate advisor context composed|manual|default
/delegate advisor context global composed|manual|default
/delegate advisor 1|2|3|4 model PROVIDER/MODEL
/delegate advisor 1|2|3|4 model remove
/delegate advisor 1|2|3|4 model inherit
/delegate advisor specialty 1|2|3|4 TAG[,TAG]|none
```

Configure entries in order from 1 to 4, without gaps. Removing entry 1
removes all; removing a later entry moves the next one up with its profile. `model inherit` returns
the whole list to global inheritance; an explicit list replaces every entry. Advisor thinking has no
command: `/delegate advisor N thinking` only reports that it is automatic.

`/delegate advisor level` without a scope sets the branch, `global` writes
`delegation-policy.advisor-level.json` for every session, and `model` writes that file's entry for the
current main model, refused when the main model cannot be named. `default` clears the value at the
scope. `/delegate advisor context` chooses `composed`, where the extension writes the consultation
context, or `manual`, where the main agent writes the question and the brief; see
[what a consultation sends](/configuration/#advisor-consultation).

The context mode has the same two scopes as the level: the bare form appends an entry to this branch,
and `global` writes `delegation-policy.advisor-level.json` for every session. `default` clears the
value at that scope. `global` is not a mode value, so the two forms cannot be confused. A branch that
records its own mode keeps it, and a file write the branch overrides says so when it is reported.

`/delegate thinking` sets a session-only thinking policy and never writes a global file. It accepts `small`, `medium`, `large`, and `visual-design` (or `uiDesign`), `writing`, `vision`, `3d-design` or `video` with an optional slot `2` or `3`, followed by one of the seven level names, an inclusive `min..max` range whose minimum is not above its maximum, or `default`. For example, `/delegate thinking 3d-design 2 high`. `default` means auto, not inherit. Any level or range needs an available model that supports it, or nothing is written. Small, Medium, Large and Visual Design 1 accept `default` without a model, while the other entries need a model for `default` too. Changing the level on Visual Design 2 or 3, Writing, Vision, 3D Design or Video stores that family's whole list in the session, and a list that ends up equal to the shared file goes back to inheriting it. Visual Design 1 keeps its level on its own. See [thinking configuration](/configuration/#thinking) for the full rules.

There is no separate off shortcut: run `/delegate off` or choose `off` in the editor. Quick commands
write the session branch directly. **Reset to off** only changes the draft until Apply.

## 2. Edit the panel

The panel shows seven sections one at a time: **Delegation**
(intensity, preference and the three ordinary roles), **Extras** (Visual Design and Writing),
**Thinking**, **Context**, **Advisors**, **Visual** and **Guard**. At 110 columns or wider, a left sidebar appears
in every section with the active one bracketed (`[Delegation]`) and the rest dimmed. When the
terminal has enough height, shorter sections pad to the sidebar height so every section stays
visible with the rows to its right. When height is tight, the sidebar fits the row viewport and
shows a window around the active section instead. Below 110 columns, the tab strip sits under the
title with the active section bracketed, and narrow terminals show just that section name. Below 26
columns or 9 rows, the compact view takes over and draws neither the settings list nor the sidebar.
In the full view, one line under the title summarizes the effective intensity, the preference
behavior and which ordinary roles are enabled. Each setting occupies one row with its effective value,
the four actions sit on one bar under the list, and a single hint block explains the focused row or
action and reports its built-in, global, and session sources. At 80 columns the hint still shows every
key, including `/ palette` and `Esc`.

Move with `Up` and `Down`, which cross from one section into the next; `Left` and `Right` jump to the
previous or next section, and move along the action bar when the focus is on it. Press `Enter` or
`Space` to edit. Press `/` in the list to open the settings palette. It lists every visible setting as
`<Section> › <Label>` with its value, filters by label, section and description, and `Enter` jumps to
that row with the focus there. `Escape` returns without changing anything, and typing in the palette
(including `a`, `s` and `c`) edits the query instead of triggering the list shortcuts. The palette is
not available in the compact view below 26 columns or 9 rows. Every model field (Small, Medium,
Large, Visual Design, Advisor) starts with two pinned keyboard-selectable rows: **Use global
default**, described as an exact reference, `disabled`, or `not configured`, and **Disable for this
session**. A configured Advisor's selector adds a third pinned row, **Content filter: none** or
**cyber, on (softens security briefs)**, which toggles that slot's filter flag and leaves the selector
open. The model list is a flat list of `model [provider]` rows, both before and while searching. It shows
at most ten rows at a time with a position indicator when there are more. The selector shows the
model ID first, fuzzy-searches provider, model ID, and display name, and `Page Up` and `Page Down`
move through longer results.
When Pi supplies public model metadata, the selected row can show name, API, reasoning support,
context window, and maximum output; that metadata is transient and never saved.

The **Thinking** section sits between **Extras** and **Context**. It has a row for Small, Medium,
Large, Visual Design, and the first Writing, Vision, 3D Design and Video entries, plus slots 2 and 3
once they have a model. A row without a model shows `no model`, and `Enter` edits the policy. Each role row and optional entry row also keeps its inline `model · policy` text, with `· auto` when no
policy applies, and pressing `T` on a model row opens the same policy picker. Changing the level on
Visual Design 2 or 3, Writing, Vision, 3D Design or Video stores that family's whole list in the
session, and a list that ends up equal to the shared file goes back to inheriting it. Visual Design
1 keeps its level on its own. The picker offers **Auto (the agent
chooses at launch)**, **Fixed level…**, and **Range (min–max)…**. A range asks for the minimum and
then for the maximum, and the maximum never goes below the chosen minimum. The level picker always
lists all seven names. Levels the row's model cannot run appear dimmed with the reason and cannot be
chosen with the arrows, `Home`, `End` or `Enter`. When the row is disabled, has no configured model,
or its model is not selectable, all seven levels stay locked and the picker states the reason. Fixed
and range are distinguishable from their text, not only from colour. Choosing a model in a row with
thinking opens its thinking picker next, and a policy the new model cannot honour is reset to auto
with a message.

The Advisor rows are **Advisor mode** (inheritance, `off`, `on`, `with-delegation`), **Advisor
launch** (`role` or `tool`), **Advisor nudge** (`standard`, `strict`, `guard` or `off`) and **Advisor 1**.
**Advisor nudge** reads for example `Advisor nudge  standard`, `Advisor nudge  strict · session` when
this conversation set it, or `Invalid · standard` when its file cannot be read, because the level then
falls back to `standard` and stays active. **Advisor 2** appears once Advisor 1 exists and
each subsequent row appears after you configure the preceding one, up to **Advisor 4**. Choosing an `anthropic` model in one of them asks for its
profile, **Standard** or **Anthropic auth**, and the row shows `· Anthropic auth` when the opt-in
is set. A model whose provider an extension supplies asks for its provider extension instead, and
the row shows `· <package> <version>` once admitted. Advisor thinking has no row: role launch lets the main agent choose it per run, and tool
launch picks it automatically.

Three `guard` rows follow them: **Guard consult first** (`on` or `off`, user scope only), **Guard
reviewer model** (the optional second opinion, `None` until you choose one) and **Guard reviewer
mode** (`observe` or `enforce`, and it refuses to leave `observe` before a model is chosen). The
[Advisor nudge configuration](/configuration/#advisor-nudge-level) lists what each row says and when
a mode can act.

**Image read routing** sits in the same group, after the guard rows and before **Launch correction**.
It starts `off`, accepts `off (Default)` or `on`, is global only and is written by Save as defaults to
`delegation-policy.image-read-routing.json`. With `off`, configuring Visual Design does not route image
analysis to it and the first `read` of an image is not retained. With `on`, both the policy text and
the `read` prompt select Vision if enabled and Visual Design otherwise. With Vision enabled but unavailable, the read passes and `/delegate status` explains why.

The panel keeps one explicit draft:

- **Apply to this conversation** or `A` changes this conversation only: it appends entries to the current branch
  and never writes a shared file, whatever row changed. A row this conversation sets ends in
  `· session`. An Apply with nothing to write says **No changes to apply.**
- **Save as defaults** or `S` is the only action that writes the shared files. It
  states what it would promote from this conversation and which files it would write, and writes
  nothing until `Y`; any other key answers that nothing was written yet, and `Escape` keeps editing.
  After it saves, this branch inherits the new defaults.
- Admitting a provider extension is stored for every session where you choose it, after its own
  confirmation, and is never part of Apply.
- **Reset to off** makes an off draft with ordinary roles inherited until Apply.
- `Escape` returns from a field editor. Closing a modified draft asks whether to **Keep editing** or
  **Discard changes**.

If a global save cannot be completed, the panel says so and never claims that nothing changed when a
file did change: **Could not save global defaults. Nothing was changed on disk.**, **Partially saved:
the delegation file and the Advisor companion may disagree.**, or, when the outcome could not be
confirmed at all, a prompt to check `/delegate status` before retrying. See
[compatible saves](/configuration/#compatible-saves-and-interruption-recovery).

## 3. Keep the terminal large enough

The editor blocks editing below **26 columns or 9 rows** and displays:

```text
Terminal too small.
Resize to continue editing.
```

In this compact view, neither the settings list nor the section sidebar is drawn. At or above that
size, the action bar and at least one row remain visible. The panel never falls back silently to an
unbounded or alternate editor.

## 4. Apply changes

The policy block is rebuilt before each LLM request, so a change made during a turn applies to that
turn's next request. A request already in progress keeps the state it started with, and subagents
already launched in role mode remain host-owned; tool groups cancel on detected authorization changes; turning everything off removes the
block when the extension next applies its policy.

The next user turn also carries a request-only notice of changed role assignments and
settings. Changes made before that turn are grouped; cancelling, saving identical values or reverting
to the previous configuration produces no notice. A change during a running turn waits for the next
user turn's notice, while the policy itself still updates before the next request. Turning both axes
off reports that shutdown once and then injects nothing. The notice is not saved in the conversation,
does not start a turn, and does not prove that the model followed it. See the
[configuration notice](/configuration/#configuration-change-notice) and its
[consumption limits](/limits-and-privacy/#configuration-change-notice).

Before every delegated launch, use the selected exact `provider/model` base and that role's thinking
policy. With no policy, choose the level for that task from demand, difficulty, quantity, risk,
review cost, and the selected model's capabilities. With a fixed policy, use exactly that level. With
a range policy, use a level inside its inclusive bounds. A bound policy is never inherited by another
role or by the main agent.

## 5. Read the footer and status output

The footer revalidates after all session-start handlers finish, using Pi's public
post-start discovery event. This clears an earlier `D:ERR` when another extension makes the
configured model available later in startup, without waiting for a message or menu action. A model
that is still missing or unusable keeps `D:ERR`. The event order was checked in Pi `0.87.1` and
`1.1.0`; later availability changes still refresh on the next request or menu action.

| Label    | Meaning                                                                | What to do                                                                                       |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `D:OFF`  | Delegation is disabled. Incomplete defaults remain inactive.           | Choose an active intensity only when the roles are ready.                                        |
| `D:NORM` | A valid `normal` configuration is active.                              | Delegate only with a clear expected benefit.                                                     |
| `D:AGG`  | A valid `aggressive` configuration is active.                          | Delegate suitable substantial work unless coupling or overhead dominates.                        |
| `D:ORCH` | A valid `orchestrator` configuration is active.                        | Delegate all transferable execution first and retain final acceptance.                           |
| `D:ERR`  | Execution-delegation settings are invalid; a valid Advisor can remain. | Inspect `/delegate status` and correct the role or thinking policy.                              |
| `A:OFF`  | No Advisor guidance is injected.                                       | Enable the mode or configure a model if consultation is wanted.                                  |
| `A:ON`   | All configured advisors are valid.                                     | Consultation sends a host-composed context or your own brief, never the conversation, with cost. |
| `A:PART` | Some advisors are valid; consult only those entries.                   | Correct or remove the other entries.                                                             |
| `A:ERR`  | Advisor is enabled but unusable, so only consultation is unavailable.  | Read the diagnostic and correct the Advisor model.                                               |

`/delegate status` keeps stable tokens and reports exact effective references and sources, for
example:

```text
D:AGG intensity=aggressive (session) | preference=standard (default) | small=provider/example-small (global)
medium=provider/example-medium (global) | large=provider/example-large (global) | ui-design=provider/example-visual (global)
image-read-routing=off (visual-design=configured-not-routed)
advisor-mode=with-delegation (global); A:ON | advisor=provider/example-advisor (global) | advisor-launch=tool (default)
advisor-level=standard (default) | advisor-context=composed | guard-consult=off (default) | guard-reviewer=off (none) | main-model=provider/example-main
advisor-1=provider/example-advisor; profile=pi-delegation-policy.advisor; reading=off; filter=off (global)
thinking-small=fixed:high (global) | thinking-medium=range:low..high (session) | thinking-large=unset (default) | thinking-ui-design=unset (default)
context=off (default) | context-reader-enabled=false (default) | context-reader-role=small (default)
context-reader-answer-max-bytes=8192 (default); executor checked only on invocation
launches=41 (Small 12, Medium 0, Large 4, Visual Design 0, Advisor 25)
```

The source is `default`, `global`, or `session`. `image-read-routing=` reports the effective mode and
the selected family. `vision-mode=`, `3d-design-mode=` and `video-mode=` show whether each specialist is off, on or missing a usable model. Video prints `video=`, `video-2=` and `video-3=` for its configured slots. With Vision off, Visual Design is `routed`, `configured-not-routed` or `not-configured`, so a configured role
is not confused with one in use for image reading. The optional role tokens `ui-design=` and `advisor=`
keep their order. `advisor=` repeats the first configured entry while `advisor-N=` reports each entry
once with its profile and whether that profile reads, so a stored reading flag the slot cannot use is
reported as `reading=off` instead of claiming a read that never happens, and `thinking-ui-design=`
closes the thinking group.
`advisor-level=` carries its own source, and it can be `session`, `model`, `global`, `reminder` or
`default`. `advisor-context=` reports `composed` or `manual`. `guard-consult=` reports the user's own
guard switch as `on (global)`, `off (default)` or `off (invalid)`. `guard-reviewer=` reports the
reviewer's stored mode and model as `off (none)`, `observe (<provider/id>)`, `enforce (<provider/id>)`
or `off (invalid)` when the same companion cannot be read. The token says nothing about whether the
model can act here: the guard rows in `/delegate` report that. `main-model=` names the exact
`provider/id` key the per-model level is looked up by, or `unknown` when the host cannot name it.
Each thinking policy is reported
as `unset`, `fixed:<level>`, or `range:<min>..<max>`: the token says what the policy allows, not which
level a launch used, and that per-run choice is never stored. `unset (session)` means the branch keeps
no policy even when global defaults set one.

`A:ERR` means an enabled Advisor cannot be used; it does not affect valid delegation or an authorized
ContextShunt reader, and `D:ERR` does not suppress a valid enabled Advisor. With Advisor off, an
unusable companion is reported as a diagnostic in `details=` and the footer keeps `A:OFF`. Read
[errors by axis](/configuration/#errors-by-axis) for the exact cases.

`launches=` closes the line with the one field that does report launches: the guard's own records,
counted by role, for the current log and its rotated predecessor. It prints
`launches=<allowed calls> (<role> <count>, …)` with every configured role, so a role that never ran
stays visible at zero next to the ones that did; a refusal is counted apart as `; refused=<n>`, and a
log without any launch event reads `launches=none recorded`. Two naming rules keep the line
readable: an Advisor row **at zero** needs an entry configured _and_ its mode active, so
`advisor-mode=with-delegation` with delegation off leaves it out unless the log already records an
Advisor launch, and `unattributed` counts a child the guard could not match to an enabled role: no
child object, no model, or a model no enabled role uses.

The count is best-effort evidence: it says which role a launch was attributed to, not which model
ran, whether the child finished, or how well it followed the brief. The `D:` and `A:` labels are
configuration only and prove nothing about a launch.

A sanitized restoration warning can accompany `D:OFF` when the latest stored session state is invalid
or from a future schema, including a malformed `thinking` entry; it neither enables injection nor
reveals session content.

### Consult Advisor tool

`consult_advisor({ question?, brief?, evidence? })` is always registered but unavailable outside tool
launch mode or without an enabled valid advisor. It needs no arguments: `question`, `brief` and
`evidence` are all optional. In the default `composed` context the extension assembles what the
Advisors receive, and in `manual` context the main agent writes the question, plus the brief for a
first consultation. It never receives the conversation. A later call in the same task continues each
thread and carries only what changed. [What a consultation sends](/configuration/#advisor-consultation)
lists the sections, the caps and the exclusions, and
[limits and privacy](/limits-and-privacy/#advisor-role) states the concurrency limit, the cancellation
rules, and the retention.

Status adds `advisor-launch=`, `advisor-level=`, `advisor-context=`, `main-model=` and one
`advisor-N=` token per entry, with its profile, whether that profile reads, its `filter=cyber|off`
flag and its source. When a slot has tags, its `advisor-N=` line also carries
`specialties=tag1,tag2`; slots without tags add nothing, and `/delegate advisor specialty N TAG|none`
sets or clears one slot directly. `consult_advisor` accepts optional `specialty` to launch only the
valid Advisors that list it; a specialty no valid Advisor lists launches nobody and returns a
not-run result asking for a call without `specialty`. In `role` launch the policy lists the tags,
directs a covered question to the valid Advisors that list it, and leaves general or uncovered
questions on all valid Advisors. A tool-launched Advisor runs a tool-free profile, so a tool
specialist cannot inspect frames or files itself. With no tags, policy and status stay identical to
`0.44.2`, and an older version ignores `delegation-policy.advisor-specialties.json`. In tool mode policy text asks for this tool, not the generic subagent launcher,
whatever the session uses. See [privacy](/limits-and-privacy/#local-content-free-log) for the local metadata log.

## 6. Use ContextShunt safely

Choose **Context protection** in the panel or use `/delegate context observe` before
`/delegate context enforce`. `off` performs no ContextShunt work, `observe` changes neither the tool
call nor its result, and `enforce` blocks only a recognized declared excess. When a known successful
text result is too large, enforcement preserves the original in a private temporary artifact and
returns a short recovery instruction; if preservation fails, the original result stays unchanged.

`/delegate status` reports the reader settings as `context-reader-enabled=`,
`context-reader-role=`, and `context-reader-answer-max-bytes=`, each with its source, and notes that
the executor is checked only on invocation. `/delegate context status` reports the same settings as
`context-reader=enabled:<on|off>`, `role:<small|medium|large>`, and `answer-max-bytes:<bytes>`, then
adds `context-limits=`, `context-coverage=`, and `context-events=`, without paths or preserved text.
Nothing starts the reader from a hook.

ContextShunt registers two normal tools. `context_shunt_delegate` takes an artifact ID, one question
of at most 2048 UTF-8 bytes, and the thinking level for that call. `context_shunt_recover` reads a
receipt back as one bounded line or byte range. The
[reader contract](/limits-and-privacy/#contextshunt-reader) states the answer shape, the citation
limit, the caps, and the failure codes. Both tools are always registered, and each call decides its
own availability: with the reader disabled, with delegation `off`, with an effective mode other than
`enforce`, with an invalid configuration, or with the reader role's model unavailable,
`context_shunt_delegate` returns `output-unavailable` and no answer. The executor needs stable `pi-subagents` SemVer `>=0.76.1`,
with no upper bound, and the strict launch contract; prereleases and invalid versions are rejected.
An absent or incompatible executor fails closed with `reader-unavailable`.

A blocked call can be narrowed, or a real user can approve its matching next call once through the
token shown in the block message. The exception is tied to that tool call and input snapshot,
requested line range, real-result byte maximum, and a one-minute expiry; model text cannot grant it.

## 7. Diagnose `D:ERR`

1. Run `/delegate status` and read the reported role and detail.
2. Check that every ordinary role has an exact current-scope model or is explicitly disabled, and
   check Visual Design if it is configured. Diagnose Advisor separately under `A:ERR`.
3. Confirm each enabled model is authenticated, available, and in scope; the extension has no model
   fallback.
4. Read the `thinking-<role>` token of the role in the detail. A policy that names a level the role's
   model does not support produces this error; change the policy or the model.
5. Apply the corrected draft, then check `/delegate status` again after the next LLM request.

A malformed `thinking` entry is not part of that list: it invalidates its document, so a main
delegation document fails closed while an Advisor companion disables consultation only, and the
sanitized warning in section 5 applies instead.

See [configuration](/configuration/) for inheritance and policy meanings, and
[limits and privacy](/limits-and-privacy/) for the fail-closed boundary.
