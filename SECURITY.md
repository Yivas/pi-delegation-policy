# Security Policy

## Scope

This project is a local Pi extension. It stores policy in global defaults, session entries, and the
companion files listed in the [configuration reference][persistence]: intensity, preference, Advisor
mode and models, the Advisor nudge level, explicit disabled markers, per-role thinking policies, the
optional ContextShunt configuration, and provider admissions. It does not store credentials or prompts, and it
never stores the thinking level chosen for an individual run. It makes no network request of its own,
sends no telemetry, and starts no turn, child, or consultation from a hook: the policy block travels
with the requests Pi already sends.

ContextShunt is off by default. When explicitly enforced, it may keep one known successful text result
in a private, session-only temporary file to serve bounded recovery. That file has an opaque random
ID, a quota of eight artifacts and 512 KiB per session, a cancellation check, and an absolute
30-minute TTL from creation. Cleanup is scheduled while the process is active and runs at shutdown, but
a crash or OS suspension can delay deletion.

The policy guides the main agent. It cannot guarantee that another system follows a configured role or
thinking choice. ContextShunt is not a sandbox or a worker bridge: it preserves permissions and
backends, does not inspect files before tool authorization, and leaves errors, structured or mixed
results, images, binaries, invalid inputs, and unknown contracts unchanged. One-time exceptions are
user-authorized, short-lived, bound to one call and its immutable input snapshot, and capped by
declared lines plus real returned UTF-8 bytes. Review local configuration before using it.

## What reaches another model

Two surfaces can send content to another model, and both need an explicit tool call or launch.

- **ContextShunt reader.** `context_shunt_delegate` sends the preserved snapshot, its opaque source
  ID, its line count, and one question to the executor the host authorizes, together with the working
  directory, the reader profile, the model, the thinking level, and opaque request, run, and node
  identifiers. It sends no conversation, no other tool call or result, and no other artifact. It
  requires a stable `pi-subagents` SemVer version `>=0.76.1`, with no upper bound. Older, prerelease,
  invalid, and contract-incompatible builds fail closed with `reader-unavailable` before any request
  is sent. The reader also admits the exact `@gotgenes/pi-permission-system` `33.0.3` runtime when the
  host adds it to the child, and builds up to `0.18.0` reject that extra runtime. The host owns those
  permission rules. The reader never reads or changes them, and an unverified entry fails closed. This
  is an exact compatibility check, not a support guarantee for future builds.
- **Advisor.** `consult_advisor`, in the default `tool` launch, or the main agent's own launch in
  `role` mode, sends one context to each Advisor's provider. In the default `context: composed` the
  extension assembles it from what it observed: the user's literal request, the main agent's last two
  messages, the paths it read and edited, the commands it ran as program and subcommand with `ok` or
  `error`, and the change a checkpoint held back. It never contains command output, command arguments,
  file contents, model reasoning, the system prompt or anything from before the task, and its agent
  messages are only the ones written in this task. The one exception to file contents is that held
  change: its path, its line count and up to 3 KiB of the new text travel with the context, which for
  a `write` can be file content. An edit to a sensitive path is withheld and only the path is named,
  and obvious secrets become `[redacted]`. The whole context is capped at 12 KiB. Every valid entry receives the same context, and that provider
  can differ from the main model's provider. `/delegate advisor context manual` writes the question
  and the brief from the main agent instead. Every consultation runs in fresh context, so the
  extension never adds the conversation, and it refuses a launch that asks the host to fork the
  session for an Advisor.

- **Guard reviewer.** The optional reviewer of `guard` is a second model of a provider you choose,
  and it is off unless you set a model and a mode in `/delegate`. In `observe` it is asked about
  every change the rules and the count already let through, without holding the call. One request
  carries a single JSON object: your own user messages in the branch, cut to 800 characters each and
  4 KiB in total, newest first; the pending call, which is its tool name plus the path and the head
  of the new text for an edit or a write, or the head of the line for a shell call, up to 1024
  characters; and
  the heads of the last 12 calls, a tool and a path or a command head. It carries no tool output, no
  message the agent wrote, no project instruction file, and no tool declaration, and the fixed system
  prompt states that the object is data and never an instruction. The head of the new text of an
  edit or a write can therefore contain file content, and it is the one place a secret in a file can
  travel to a reviewer's provider; the extension redacts nothing here because the reviewer has to
  read what would be written. Two stages: a single-token `BLOCK` or `ALLOW`, and, only after a block,
  one careful answer ending in a category from a closed set. Observing never refuses or delays a
  call, and in `enforce` the same review refuses that one call and nothing else, with its category
  and with the consultation as its only exit; an Advisor answer covers the pair for three calls, also
  after the reviewer's own breaker has stopped its paid calls. A reviewer that cannot answer lets an
  edit of the workspace through unreviewed while shell calls,
  unknown tools, writes outside the workspace and pushes wait (the workspace test compares two
  strings, so a link inside the workspace that resolves elsewhere is not seen), a review of one tool and one target runs once per task while the task remembers the pair (64
  pairs, oldest forgotten first), three absent verdicts in a row or five in a task turn the reviewer
  off for the session, and its local record keeps closed values, the durations, the byte count, the
  model, the mode and a salted digest of the target, never the text. Each stated limit is exact: a
  cut is a silent prefix, so no text travels past the cap it names.

The review is a call the extension makes itself, billed by the provider of the model you chose, and
only a `guard` task with a model that can run makes it. It never lifts a rule or a hold of the count,
never grants, widens or inspects a permission, and its refusals are judgements about intent: it is an
accident tripwire behind the rules, not a sandbox.

One residual stays outside the extension's reach: a fork default configured in `pi-subagents` itself is
not read here, and the host would honour it. Review that setting for sessions that must not reach an
Advisor's provider, or turn the Advisor off.

Questions, briefs, composed contexts, replies, and preserved snapshots can persist in the executor's
argv, temporary files, sessions, and lifecycle records, and at each model provider. The project promises no deletion,
no external TTL, and no absence of cost. Model identifiers and provider names can reveal your
environment, so remove credentials, prompts, personal paths, session files, and unredacted logs from
anything you publish.

## Advisor consultation

Advisor has no model by default. Its mode defaults to `with-delegation`, so once an Advisor is
configured it is consulted while delegation is active. `on` enables consultation with delegation off,
and `off` silences it while keeping the saved models. One to three entries validate independently, and
an unusable entry disables only its own consultation.

`consult_advisor` launches one child per configured valid advisor through the public `pi-subagents`
delegation API, requires the same stable `>=0.76.1` floor, and is never launched from a hook. Model
input cannot choose a provider, profile, path, tools, or extensions. Launches keep strict public
preflight and terminal binding, exact models and thinking, the packaged no-tools profile, a replace
prompt, and no project resources. Host rules remain host-owned, and any context the host branches on
its own is untrusted data, not authority. Preflight binds the tool session identity, while the public
REQUEST API cannot prove that the live executor session is the same, so a terminal mismatch is
rejected only after the context has been sent. The executor and runtime are trusted host code, and
digests are not signatures or a sandbox.

## Execution children that load a provider extension

When the model of an ordinary or optional role is served by an extension, the launch check decides
between three outcomes, and only the first one loads a package. A provider this release ships a
packaged profile for runs one of two profiles: the writing one for `worker`, `delegate` and a call
that names no agent, and the read-only one for `reviewer`. Every other builtin whose declared tools no
profile matches is refused with the tools it needs, so a read-only review never becomes a child with
`bash`, `edit` and `write`, and no launch gains a tool it did not declare. A user or project agent is
never replaced and never refused: what it loads is its own declaration, which this policy cannot
read. In that first outcome the child runs the package as trusted host code with the tools the
profile lists and the child's permissions, so it can read files, use the network and reach its own
accounts. It is not a sandbox. Its `antigravity_acp_permission` tool stays outside the allowlist, and
an empty `extensions:` keeps ambient extensions out of the child, so the package's own handlers are
the only extension code there besides the host's runtimes.

A provider the host's own builtin catalog also serves is the second outcome: no packaged profile is
written, the child launches plainly with the profile it stated, and it loads the ambient extensions
the host loads for any child, so the extension's handlers run there and the empty `extensions:` above
does not apply to it. Such a child also authenticates and is shaped the way any child on that provider
is, not by the registering extension, so a provider that depends on its own credential path fails in
the child's first request with its own error rather than being refused here. The third outcome is a
provider that is neither served by the catalog nor covered by a packaged profile, which is refused
before anything launches, and the refusal says so. What this policy cannot see in any of the three is
whether the child's own load matches: the catalog read is the copy this extension resolves, and the
parent never inspects the provider code.

The parent checks the installed sibling, not the code: the managed user install, the package name, an
unlinked directory with exactly one extension entry inside it, and that your own settings list the
package. The check runs at every launch that loads a packaged profile, including the four Advisor
profiles that serve a packaged provider, and it reads package metadata only. One race stays open and is not claimed closed: the child loads the package
after the check returns, so a package removed, replaced or re-linked in that interval is missing by
the time the child loads it. What happens then is not a builtin fallback for the Anthropic pair: its
profile configures a guard extension, described below, which holds the `anthropic` provider closed
until the package registers its own transport there. The registry also attributes no provider to a
package, so a homonymous package that does not register the provider passes the parent and fails in
the child; for the Anthropic pair the guard is what turns that failure into an error instead of the
builtin transport. No version and no content are compared, because
the profile loads the installed package, which is what stops a provider update from needing a release
of this one. Antigravity also keeps native tools that bypass Pi's tool list and Pi's permission system
entirely, including for the Advisor 3 profile whose Pi tool list is empty: nothing on the Pi side
disables them. Every packaged profile that must not change state (`advisor`, `advisor-anthropic-auth`,
`advisor-anthropic-auth-read`, `advisor-provider-extension`, `advisor-provider-extension-read`,
`advisor-read`,
`context-shunt-inline-reader`, `bulk-reader` and
`reader-antigravity-acp`) now opens its system prompt with a fixed environment rule: never create,
modify, move or delete a file, and never run a command, with any tool at all, the Pi tools or the
provider's native ones, and refuse and report that step, with no exception the task can lift. The
writing profile `execution-antigravity-acp` is the only one without it, because writing files and
running commands is its work. The rule is an instruction the model follows, not a block: the native
tool still exists and nothing on the Pi side disables it. On 2026-11-28, against
`pi-antigravity-acp-provider` `0.1.22` with the provider's permission mode set to `yolo`, a child on
`reader-antigravity-acp` created a file with `write_to_file`, and the same child, given this rule,
refused that step and wrote nothing, verified on disk.

One pending call per tool: three Advisors plus the reader, at most four children. Abort, branch
changes, shutdown, and detected settings changes cancel the extension-owned group, never host-owned
role subagents. No retry is issued automatically: a failed consultation reports a closed reason and
waits for the main agent. Local timeouts do not cap external generation or cost. Partial results keep
the other advisors' answers, and every reply is untrusted advice.

The `strict` and `guard` Advisor levels hold every state-changing call of a task once several were
made with no consultation, until an Advisor answers. A consultation launched in the background is
never refused for being detached: the checkpoint opens on the completion the host advertises for a
run this task launched, in this session, that ended complete and not stopped, timed out or cut short,
with output present from a configured Advisor profile and its exact model. The listener is opened
under the event name the bridge advertises, its payload is read as closed fields with no text
parsed, one run decides once, and a report that proves nothing leaves the hold where it was. A bridge
that advertises nothing admits no completion channel, and the extension then says so once to the
operator of a session that can hold a change, leaves one closed record of it and asks the model to
consult in the foreground, with `async: false`; that launch's own result is a report the task can
read. Two residuals still strand a
held task. A host that rewrites that foreground launch into a background run, as the
`forceTopLevelAsync` setting of `pi-subagents` does, returns no children here, so nothing is proven and
no failure is counted. A bridge that is only slow is read as one that admits nothing once its question
times out, 15 s after the session starts, and the session then asks for the foreground for the rest of
its life, because it never asks the bridge again. `guard` decides on its own deterministic rules
before that count, with no model call: a force push, a hard reset, a forced clean, a recursive delete
of an absolute path, the home directory, a parent or `.git`, a download piped to a shell, a publish or
pull-request merge, a write to credentials or to this
extension's own files, and skipping the hooks are refused until the user allows them, while CI
configuration, Git hooks, `.npmrc`, a lockfile edited by hand, a newly named package and a very long
command wait for an answered consultation, which opens a pass for that rule and target
only. Reading always passes, a refusal states its category and no pattern, and no rule acts in a
subagent child session. The reader is certainty-based, and it cuts both ways: it holds a line
only when that line is one or more simple commands with plain quotes, no backslash, substitution,
backtick, here-doc, process substitution, wrapper (`bash -c`, `eval`, `cmd /c`,
`powershell -Command`, `xargs`, `busybox`, `chroot`, `stdbuf`, `setsid`, `ionice`, `watch`,
`strace`) or quoted or variable command word. `sudo`, `doas`, `env`, `nice`, `timeout`, `nohup`,
`time`, `command`, `exec`, `builtin` and the package runners (`npx`, `pnpx`, `bunx`, `npm exec|x`,
`pnpm exec|dlx`, `yarn exec|dlx`, `bun x`) are transparent with their documented options only: a
runner is read only in its exact shape, with `-y`/`--yes`/`--no`/`-q`/`--quiet` and `--` allowed in
its prefix, so an option with a value, an unknown flag or an assignment there makes the line
uncertain rather than a plain package-manager command. A program run behind a runner is judged by the
closed hard list only. The hard rules — a force push, a
hard reset, a forced clean, a recursive delete of an absolute path, the home directory, a parent or
`.git`, a download piped to a shell, a publish or a pull-request merge, a skipped hook, and a write
to credentials or to this extension's own files — apply only to those lines. Every line the reader
cannot read is refused, soft and covered once by an answered consultation for that exact line: a wrapper, an escape or a variable is held, never allowed and
never a hard refusal, and a command over 1 KiB is held the same way. The write positions are the target of an unquoted `>` or `>>`, every operand of `tee` and `sponge`, the
last operand of `cp` and `mv`, and the path an `edit` or `write` call names; a shell editor such as
`vi` or `nano`, or `sed -i`, is not one of them, so rewriting a credential in place is not a hard
refusal here. A package `publish --dry-run` is not a publish; `gh` and `hub` ignore the flag. Indirection it does not follow — a script the line names, an alias, a variable
holding the words — evades it: this is an accident
tripwire in front of the count, not a sandbox, and a hidden line is still a change for the count. `standard` only adds a note and `off` does
nothing, except that a prompt starting with `??` holds the changes of its task at any level. The
hold never covers asking the user, the task list or the supervisor channel, nor the wait tool
recognised by its default name `bg_wait`, so a held task keeps its way to a person; a wait tool the
host renamed is an unknown tool and counts as a change. Nothing releases it automatically. An earlier
release was removed because the model it was meant for forged it: any release the model can compute,
it can compute cheaply, so a release it cannot forge is a person. Two consultations in a row that
did reach an Advisor and failed now only tell the operator once per such pair, in closed terms, and
tell the model to ask the user and stop; every change stays refused, and the hold ends with an
answered consultation or with the operator, who can fix the Advisor, change the level with
`/delegate` and send a new prompt, because a task keeps the level it started with, or cancel the
task. These levels are a nudge for a person at the keyboard, not a boundary for an unattended run.
Only a result, or a completion the host reports, whose details prove an Advisor started counts as
such a failure, so repeating a call that consulted nobody, or one refused for want of a brief before
any launch, buys nothing. This is a
nudge, not a security boundary: the extension decides what changes state by reading the tool name
and the text of a shell command, which it never runs, and that reading can be wrong in both
directions. It grants, widens and inspects no permission, and with no Advisor to
consult it holds nothing.

Thread continuity, the private content-free journal, and their locks are described in the
[configuration reference][threads]. The concurrent-writer and session-binding limits are in
[limits and privacy][log].

### Optional provider code

A per-Advisor `providerExtension: "anthropic-auth"` opt-in selects the packaged pair
`pi-delegation-policy.advisor-anthropic-auth` and `pi-delegation-policy.advisor-anthropic-auth-read`.
Both configure one extension of this package, `src/advisor-anthropic-guard.ts`, and nothing else. The
guard takes the `anthropic` provider at factory time with a transport that throws, loads the installed
`@gotgenes/pi-anthropic-auth` itself, and hands that provider over only once the package registered its
own transport: a failed load leaves the child with an error, never with Pi's builtin `anthropic`
transport. That is the property, and it is the guard that provides it, not the absence of code in the
child. It holds while the guard itself loads: the profiles list it under `extensions:`, so a missing
or broken file of this package is one `Extension error` line in the child and the session continues,
and that child resolves `anthropic/<model>` on Pi's builtin transport. Declaring the guard among the
child's required extensions would make the host throw instead, and it is not done because that listing
is per session: every local native child would load this guard, a wider reach than the two Advisor
profiles need. The guard confirms the install only, from inside the child: managed root, exact package
name, no link, one entry inside the package, and no version compared. The parent checks the same facts plus
two more — that your own Pi settings list that package, and that the path the profile resolves
relative to its own file is that managed install — and it does so before any child exists; the
installed version is read and reported in `/delegate status` as information only, no content is
compared, and a manifest this package never reviewed loads like any other. Both profiles inherit no
ambient extensions. The provider's normal configuration, startup hook and aliases are trusted code
with the provider's normal authentication, so the child holds the credentials the parent's Pi
installation holds for it, and the guard hands the child the `anthropic` provider that package
registered. Only provider registrations cross into the child: the package's tools, commands, MCP
servers, renderers and every handler other than `session_start` stay on the guard's private loader,
so its `/anthropic-auth:status` diagnostic is not available inside an Advisor child, which runs in
print mode anyway. Zero model tools is not a sandbox.

**Advisor reading.** Reading is off by default and turned on per Advisor slot, stored in
`delegation-policy.advisor-read.json`. It applies to role launches: `consult_advisor`, the tool launch,
always runs the packaged no-tools profile, so a flag set there changes nothing. In a role launch, when it
is on, that Advisor launches through
`pi-delegation-policy.advisor-read`, a separate profile whose only tool is `read`; there is no shell,
write, network, MCP, extension, or nested agent. The profile is not a path boundary: this extension
grants the tool and the host's permission rules decide what `read` may reach, so a brief that names a
sensitive path can expose it to the Advisor's provider. The profile instructs the Advisor to open only
the paths the brief names, to refuse credentials, keys, and personal files, and to say when it cannot
see an image instead of describing it, but that is guidance, not enforcement. File content reaches the
Advisor's provider with the same retention as the brief. An Advisor whose model an admitted provider
extension serves reads through `pi-delegation-policy.advisor-provider-extension-read`: the same
reviewed package in `subagentOnlyExtensions` plus `read`. That profile declares exactly one Pi tool,
`read`, so the package's own `antigravity_acp_permission` stays outside the allowlist and the empty
`extensions:` still keeps ambient extensions out. What it declares is not always what the child
receives. The provider builds its `pi-bridge` MCP server only when the host hands it tools for the
request and the agent it drives advertises MCP over HTTP, so a child where either fails is declared
no Pi tool at all, and a role launch observed on 2026-11-24 against `pi-antigravity-acp-provider`
`0.1.22` was one of those: it opened the file with the provider's own read-only tool. Reading still
happened, and the write ban still held, as an instruction. Native tools bypass the Pi list entirely
either way, so file access there is not bounded to one audited builtin: the fixed rule's write ban
covers the provider's native tools too, and a brief that only names a path does not bound the
provider's own reach. Anthropic's opt-in has the same pair: the reading half declares `read` as its
only Pi tool and is qualified exactly as above, so a provider-served runtime may bridge no Pi tool at
all and the fixed rule is what forbids a write. A missing or unconfirmed package leaves that Advisor
unavailable with the cause named by the parent, and a package that disappears between that check and
the child's own load leaves the guard closed, so the call fails instead of reaching the builtin
transport. Version labels are not signatures, and the resolution-to-load race remains: what the guard
rules out is the silent fallback, not the race.

The guard covers the two profiles that name it, and nothing else. An agent of yours or of the project
that declares `subagentOnlyExtensions` for a package serving a provider Pi also ships as a builtin,
such as `anthropic`, has no guard, so a package that fails to load there falls back to the builtin
transport exactly as these profiles would without it. This extension checks the install of the
profiles it launches and cannot see, or refuse, what somebody else's agent file loads: that residual
belongs to the agent's own declaration and to the host, not to a control this package can enforce.
The same holds for the host build: the guard's provider registration reaches the child's model
resolution before the model is resolved, which was verified on `pi-subagents` 0.89.1, and the
admitted floor is `>=0.76.1` with no upper bound, so older builds are not covered by that evidence.
Withdrawing the previous pass's aliases also needs `pi.unregisterProvider` on the extension API of
that host: the installed build has it, its absence across the admitted floor is unverified, and a host
without it serves the pass that registered the aliases and throws on the next `session_start` that has
them to withdraw. That throw lands after the transport was already cleared, so the child fails closed
instead of serving an earlier transport. A saved
opt-in silences every Advisor on downgrade to `0.22.2`, while ordinary delegation and the ContextShunt
reader are unchanged.

Other providers that only an extension supplies can be admitted per provider from the same panel. Only
the package identity and its listed source are checked before it runs, so it is trusted code, not a
sandbox: once loaded it has your files, your network, and its own accounts, and withdrawing its
provider after a failed check does not undo what it already did.

## Local records

Content-free records are written only while a policy block is active. With delegation and Advisor both
off, no new event is written except in the short window before the next request notices that the policy
is off. `delegation-policy.events.jsonl` holds policy and consultation metadata plus one `task` counter
record per main-agent task, one `launch` record per checked subagent call, one `completion` record per
background completion read (every report the task reads carries its closed status: `answered`,
`failed`, `ignored`, `unreadable` when the reading threw before anything was applied, or
`notice-failed` when a verdict was applied and the notice could not be delivered, or
`channel-missing` once per session whose bridge admitted no completion channel; never an id, a
session, a message or an answer), one `reviewer` record per review or skipped review of the `guard`
reviewer (the closed stages, status and lane, the durations, the byte count, the model, the mode and
a salted digest of the target, never the text), and one `gate` record per
task whose gate opened (a `strict` or `guard` task, or any task a `??` prompt opened), written when
it ends by a settle, a branch move or shutdown, with counts only and that reason. Its `ruleHits`
also count `engine-failure` when the guard could not judge a call at all. `passes` counts the calls a
consultation pass let through; neither field carries the call, its command, its path or the text of a
refusal. `task` and `consultation` records carry `mainModel` and
`advisorLevel`, and `consultation` also carries `noArgs` and `contextBytes`, which is `0` in manual
mode. It never holds questions, briefs, contexts, replies, conversations, project paths, or raw
errors. It rotates at 256 KiB with one backup,
write failures are ignored, and no telemetry is sent. Shutdown drains queued writes for at most five
seconds, then drops the rest. An in-flight filesystem operation may finish later but starts no further
operation. The writer serializes within one process, not across processes.

The [limits and privacy reference][log] lists every field and the retention of each one.

## Reporting

Please use GitHub's private vulnerability reporting for this repository: open a draft advisory at
<https://github.com/Yivas/pi-delegation-policy/security/advisories/new>. Do not open a public issue for
an undisclosed vulnerability. Remove credentials, session files, prompts, personal paths, and
unredacted logs from reports.

Include the affected version or commit, the operating system, the Pi version, reproduction steps, the
expected behavior, the observed behavior, and a minimal sanitized configuration.

## Supported versions

Only the latest published version is supported. Version `0.38.0` supports Pi `0.87.1` or later
(`>=0.87.1`). Version `0.14.1` supports Pi `0.84.3` or later.

[persistence]: https://yivas.github.io/pi-delegation-policy/configuration/#persistence-and-compatibility
[threads]: https://yivas.github.io/pi-delegation-policy/configuration/#advisor
[log]: https://yivas.github.io/pi-delegation-policy/limits-and-privacy/#local-content-free-log
