import * as sdk from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ANTHROPIC_PROVIDER_PACKAGE } from "./advisor-provider-extension.ts";
import { locateManagedPackage } from "./provider-package.ts";

/**
 * The one extension the Anthropic Advisor profiles configure: this guard.
 *
 * The child resolves its model before any extension `session_start` runs, and `anthropic` is also a
 * builtin provider, so a package that fails to load leaves a child that resolves `anthropic/<model>`
 * and streams it through Pi's own transport: the wrong billing path, and nothing in this package
 * would see it. The guard therefore takes the `anthropic` provider at factory time with a transport
 * that throws, loads the installed package itself, and hands the provider over only once that
 * package has registered its own `anthropic` transport. A failed load keeps the guard closed, and
 * what the child gets is an error rather than silent builtin transport.
 *
 * It checks the install only: the managed root, the package name, no link and one entry inside the
 * package. No version is compared. Whether that package is also listed in your settings is the
 * parent's check, which runs before any child.
 *
 * What crosses from the package into the child is deliberately narrow: provider registrations and
 * nothing else. Its tools, commands, MCP servers, renderers and every handler other than
 * `session_start` stay on this file's private loader runtime, because what may reach a model is each
 * profile's own tool allowlist, never a package's own idea of what it needs. The lifecycle is one
 * pass per `session_start`: the transport an earlier pass opened is withdrawn first, so a reload whose
 * package no longer loads cannot keep serving the transport of the pass that did, and the aliases
 * that pass added are withdrawn with it.
 */
export const ANTHROPIC_GUARD_EXTENSION = fileURLToPath(import.meta.url);
const UNAVAILABLE =
  "Advisor provider unavailable: the installed pi-anthropic-auth package did not register its anthropic provider in this child.";

/** Runs only in the separately selected, provider-specific Advisor profile. */
export default function advisorAnthropicGuard(pi: ExtensionAPI): void {
  let stream: ProviderConfig["streamSimple"];
  const closed = (): never => {
    throw new Error(UNAVAILABLE);
  };
  // Aliases the package configured in the pass this handler is serving, never a name from a model.
  const aliases = new Set<string>();
  // Registered before the model is resolved and never withdrawn: even an unregister/register cycle
  // inside the package is staged below, so the builtin transport is never the one that answers.
  pi.registerProvider("anthropic", {
    api: "anthropic-messages",
    streamSimple: (...args) => {
      if (!stream) return closed();
      return stream(...args);
    },
  });
  pi.on("session_start", async (event, ctx) => {
    // Withdrawn before anything else: a reload that fails below must not leave the transport of the
    // pass that succeeded, and an alias that pass added is no longer the package's configuration.
    stream = undefined;
    for (const name of aliases) pi.unregisterProvider(name);
    aliases.clear();
    // Another provider's model is not served by this package, so the guard stays closed.
    if (ctx.model?.provider !== "anthropic") return;
    const location = locateManagedPackage(ctx.cwd, ANTHROPIC_PROVIDER_PACKAGE);
    if (!location.ok || typeof sdk.DefaultResourceLoader !== "function") return;
    try {
      const loader = new sdk.DefaultResourceLoader({
        cwd: ctx.cwd,
        agentDir: sdk.getAgentDir(),
        settingsManager: sdk.SettingsManager.inMemory({}),
        noExtensions: true,
        additionalExtensionPaths: [location.entry],
        noSkills: true,
        noContextFiles: true,
        noPromptTemplates: true,
        noThemes: true,
      });
      await loader.reload();
      const loaded = loader.getExtensions();
      if (loaded.errors.length || loaded.extensions.length !== 1) return;
      const extension = loaded.extensions[0]!;
      if (realpathSync(extension.resolvedPath) !== location.entry) return;
      // The package's own registrations are captured instead of applied, so the guard decides what
      // reaches the child and in which order.
      const staged = new Map(
        loaded.runtime.pendingProviderRegistrations.map(({ name, config }) => [name, config]),
      );
      loaded.runtime.registerProvider = (name, config) => {
        staged.set(name, config);
      };
      loaded.runtime.unregisterProvider = (name) => {
        staged.delete(name);
      };
      for (const handler of extension.handlers.get("session_start") ?? [])
        await handler(event, ctx);
      const selected = staged.get("anthropic");
      if (!selected || typeof selected.streamSimple !== "function") return;
      if (Object.keys(selected).sort().join(",") !== "api,streamSimple") return;
      // Aliases come only from the package's own configuration, never from a model or a brief.
      for (const [name, config] of staged)
        if (name !== "anthropic") {
          pi.registerProvider(name, config);
          aliases.add(name);
        }
      stream = selected.streamSimple;
    } catch {
      // An extension error does not stop Pi, so the guard keeps its dispatch closed instead.
      stream = undefined;
    }
  });
}
