---
title: Installation and first use
description: Install pi-delegation-policy and reach a valid delegation status safely.
---

# Installation and first use

## Requirements

- Version `0.47.0` requires Pi `0.87.1` or later (`>=0.87.1`) and re-applies its marked policy block in the final provider payload.
- Version `0.14.1` supports Pi `0.84.3` or later (`>=0.84.3`).
- An authenticated Pi model in the current scope for every ordinary role you enable. Visual Design, Vision, 3D Design, Video, Writing and Advisor are optional.

## 1. Install and reload

```bash
pi install npm:pi-delegation-policy@0.47.0
```

Restart Pi or run `/reload`. Installing or upgrading changes no configuration: a session with no saved
intensity starts at `off`.

## 2. Configure or disable the ordinary roles

Open `/delegate` in Pi's TUI, or press `Alt+G`. Small, Medium, and Large each need an explicit
decision: an exact provider/model that Pi offers, or **Disable for this session**. A disabled role is
a decision, not a missing model, and it is not validated. At least one ordinary role must stay
enabled. **Visual Design** and **Advisor** are optional and do not count toward that minimum.

Every model selector pins **Use global default** and **Disable for this session** above a flat
searchable list of `model [provider]` rows. It shows at most ten rows at a time with a position
indicator, both before and while searching, and searches provider, model ID, and display name. When
Pi supplies public model metadata, the focused row can show name, API, reasoning support, context
window, and maximum output. That metadata is transient and is never stored. The panel uses text, not
only colour, to distinguish `disabled`, `not configured`, and an exact reference.

Thinking is optional for each ordinary role and optional entry, and Advisor thinking is not a
setting. Leave a row's policy auto to let the main agent choose a level for each launch, or configure
one fixed level or an inclusive range. The **Thinking** section sits between **Extras** and
**Context** and lists Small, Medium, Large, Visual Design, and the first Writing, Vision, 3D Design
and Video entries, plus slots 2 and 3 once they have a model (a row without a model shows `no model`
and `Enter` edits it). Each role and optional entry row also keeps its inline `model · policy` text
(`· auto` with no policy), and `T` opens the same picker on any row that has one. The picker offers
**Auto (the agent chooses at launch)**, **Fixed level…** and **Range (min–max)…** and lists all seven
level names. Levels the row's model cannot run stay visible, dimmed, and cannot be chosen.
`/delegate thinking` sets the same session policy from the command line for `small`, `medium`,
`large`, and `visual-design`, `writing`, `vision`, `3d-design` or `video` (each with an optional slot
`2` or `3`), followed by a level, a `min..max` range, or `default` for auto.

Open **Visual** in `/delegate`. Choose a model with image input for **Vision** or a model for **3D Design** or **Video**. Fill the slots in order, up to three per role. **Extras** keeps the three Visual Design slots. Press `T` on a configured entry or on the Visual Design row to set its thinking policy.

Toggle **Enable Vision**, **Enable 3D Design** or **Enable Video** with Enter. All start off and keep their lists when off. Apply to this conversation or save as defaults. Run `/delegate status` to check the selected models.

**Image read routing** is independent and starts `off`. With `off`, the main agent can open images directly. To get a prompt on the first `read` of each image, choose `on` under **Guard** and save as defaults. This suggests Vision if enabled and Visual Design otherwise. The setting lives in `delegation-policy.image-read-routing.json`.

Changes stay in a draft until **Apply to this conversation** (`A`); closing a modified draft asks whether to keep editing
or discard. For `pi-subagents`, a delegated launch carries the selected base and level as
`model: "provider/model:LEVEL"`, where `LEVEL` is the fixed level, a level inside the range, or the
level chosen for that run.

## 3. Activate and inspect

Choose `normal` when the expected delegation benefit clearly outweighs briefing, supervision, review,
and integration. Choose `aggressive` for suitable substantial, separable, independently checkable
work. Choose `orchestrator` to delegate all transferable execution before it begins whenever an
enabled capable role and an authorized launcher exist, regardless of size; direct work then needs a
briefly stated exception, and final acceptance stays with the main agent. `off` injects no
execution-delegation guidance.

Apply the draft, then run `/delegate status`. `D:NORM`, `D:AGG`, and `D:ORCH` mean every ordinary
role is enabled with a valid exact reference or explicitly disabled, and at least one is enabled.
`D:ERR` means a role is not configured, an enabled reference is unavailable, out of scope, or
unauthenticated, no ordinary role is enabled, or a configured thinking level is unsupported; it
removes delegation guidance. See [commands and status](/commands-and-status/) to
diagnose it.

## 4. Enable the Advisor when you want it

Configure **Advisor 1** in `/delegate`, add up to three more Advisors if needed, then select
**Advisor mode**. The default mode is `with-delegation`, so a configured Advisor is consulted while
delegation is active. Selecting `on` keeps consultation with delegation `off`, which shows as
`D:OFF A:ON`.

**Advisor launch** defaults to `tool`, where the explicit `consult_advisor()` tool asks every valid
entry through the authorized external executor, never from a hook. It requires stable `pi-subagents`
SemVer `>=0.76.1`, with no upper bound, and the strict launch contract, and it rejects prereleases and
invalid versions. It needs no arguments: the host composes the context from the task, and
`/delegate advisor context manual` goes back to a question and a brief you write. Optional **role**
mode asks the main agent to consult every valid entry in one background call instead. Every
consultation runs in fresh context: the extension never sends the conversation, and it refuses a call
that asks to fork the session for an Advisor. A fork default configured in `pi-subagents` itself is
outside what the extension can read, so check that setting if your Advisors must never see it.
Consultation sends a composed context, or the question and brief in `manual` mode, to another model
and can add latency and cost, including with delegation off.

Validation is reported per axis: an enabled Advisor that is unusable produces `A:ERR` and removes
only consultation, while `A:PART` means only some entries are valid and usable. Invalid delegation
settings do not suppress a valid enabled Advisor. [Configuration](/configuration/#errors-by-axis)
lists the per-axis cases, and [limits and privacy](/limits-and-privacy/#advisor-role) states what
each turn sends and retains. To target an Advisor by subject, list tags such as `video` or `vision`
with `/delegate advisor specialty N TAG[,TAG]` (or `none` to clear them) in
`delegation-policy.advisor-specialties.json`. The policy names the tags and directs a covered
question to the valid Advisors that list it; a general or uncovered question still consults all
valid Advisors. `consult_advisor` accepts optional `specialty` for the same selection, and `/delegate status`
adds `specialties=` only when a slot has tags. Without tags, policy, status and consultations stay
unchanged, and returning to `0.44.2` ignores the sidecar while preserving every other setting. The
tool launch profile has no tools, so a tool-launched specialist cannot inspect frames or files.

## 5. Turn on ContextShunt only when needed

Choose **Context protection** in `/delegate`: start with `observe`, then choose `enforce` explicitly
if the reported decisions help. `off` is the default and does no classification, metrics, archive
I/O, or interception. `observe` changes neither a call nor its result. `enforce` covers recognized
native reads, one conservative bounded `Get-Content`/`gc` form, and known successful text results. It
never launches a worker, re-runs a command, or bypasses tool permissions. When it preserves a large known
text result, `context_shunt_recover` returns one bounded line or byte range.

[Limits and privacy](/limits-and-privacy/#contextshunt-limits) states the caps,
the reader contract, and what one request sends.

## 6. Know what is saved

- Delegation defaults go to `~/.pi/agent/delegation-policy.json` in schema 7, which also holds the
  ContextShunt configuration.
- Advisor settings go to the `delegation-policy.advisor.json` companion next to it, and the main file
  never carries an Advisor mode.
- Advisor specialties go to `delegation-policy.advisor-specialties.json` (version 1), one list of up
  to eight tags per slot; older versions ignore the file and keep their settings when returning to
  `0.44.2`.
- Advisors 2 through 4 and launch mode live in `delegation-policy.advisor-extension.json`.
- Image read routing lives in `delegation-policy.image-read-routing.json` together with its schema
  version and mode.
- A branch saves a schema 2 off guard, extension entry, schema-8 companion, then schema-7 commit. A
  failure leaves the guard authoritative, so both features stay off for that branch.

Loading never rewrites a file: schemas 2 through 9 are normalized in memory only. **Save as
defaults** (`S`) updates the global files, and the branch then inherits them.
[Persistence](/configuration/#persistence-and-compatibility) lists every file and the downgrade
steps for older packages.

## 7. When a change takes effect

The policy is refreshed before each LLM request, so a change made during a turn affects that turn's
next request. A request already in progress keeps its starting state, and host-owned role subagents
keep their original one. Tool groups cancel on detected authorization changes. Turning everything off
removes the injected block on the next application. Version `0.14.1` applies changes on the next
agent run.

## Local checkout (secondary)

For development, from the checkout's parent directory:

```bash
pi install ./pi-delegation-policy
```

## Next steps

- [Configuration](/configuration/) defines the policy values, inheritance, and
  compatible saves.
- [Commands and status](/commands-and-status/) covers keyboard operation and
  status tokens.
