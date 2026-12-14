import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { activeTurnExecution } from "./active-turn.ts";
import { piCatalog, readyEnvironment, resolvePiModel } from "./catalog.ts";
import { contract, environmentIdSchema, overridesSchema } from "./contract.ts";
import type { Profile } from "./profiles.ts";
import {
  chooseFamily, isFamily, ResolutionError, roles,
  validateEffort, type Role,
} from "./roles.ts";

export default function plugin(bb: BbPluginApi) {
  const key = (profile: Profile) => `profile-override/v3/${profile}`;
  async function read(profile: Profile) {
    const stored = await bb.storage.kv.get<unknown>(key(profile));
    const parsed = overridesSchema.safeParse(stored);
    return stored === undefined ? [] : parsed.success ? parsed.data : null;
  }
  bb.rpc.register(contract, {
    read: ({ profile }) => read(profile),
    async save({ profile, overrides }, { experimental_signal: signal }) {
      signal.throwIfAborted();
      await bb.storage.kv.set(key(profile), overrides);
      return overrides;
    },
  });

  bb.cli.register(defineCli({
    name: "pstack",
    summary: "Resolve configured Pi arguments for an isolated pstack feature worker or reviewer",
    commands: {
      resolve: cliCommand({
        summary: "Validate settings on the actual target environment; never spawns a thread",
        options: {
          role: { type: "enum", values: roles, required: true, description: "Feature dispatch role" },
          environment: { type: "string", required: true, description: "Ready environment ID that will be passed to thread spawn" },
          json: { type: "boolean", description: "Print a machine-readable result or error" },
        },
        async run({ options }, { threadId, projectId, signal }) {
          try {
            if (!threadId) throw new ResolutionError("Run this command from the coordinating BB thread.");
            if (!environmentIdSchema.safeParse(options.environment).success) {
              throw new ResolutionError("Pass a target BB environment ID, not a path or a machine name.");
            }
            const thread = await bb.sdk.threads.get({ threadId, signal });
            const environment = await readyEnvironment(bb.sdk, options.environment, signal);
            if (environment.projectId !== thread.projectId || (projectId && projectId !== thread.projectId)) {
              throw new ResolutionError("The target environment must belong to the coordinating thread’s project.");
            }
            if (options.role === "implementation" && (environment.id === thread.environmentId || !environment.isWorktree || !environment.managed)) {
              throw new ResolutionError("Implementation requires a separate BB-managed worktree. Verify its exact base before dispatch.");
            }
            if (options.role === "review" && environment.id !== thread.environmentId) {
              throw new ResolutionError("Review must use the coordinating thread’s environment after integration.");
            }
            const values = await read(options.role === "implementation" ? "feature" : "swarm");
            if (values === null) throw new ResolutionError("Stored override is invalid. Reset the role in Pstack settings.");
            const override = values[0] ?? { model: "", effort: "" };
            const inherit = !override.effort || (!override.model && thread.providerId === "pi");
            const session = inherit && thread.status === "active" ? await activeTurnExecution(bb.sdk.threads, threadId, signal) : null;
            if (inherit && !session) throw new ResolutionError("No active coordinator turn. Use explicit overrides for settings that would otherwise inherit from it.");
            let selection: Parameters<typeof resolvePiModel>[3];
            if (override.model) {
              selection = { model: override.model };
            } else if (thread.providerId !== "pi") {
              selection = { family: chooseFamily(null, await piCatalog(bb.sdk, environment.id, signal, true)) };
            } else {
              const sessionModel = session?.model || undefined;
              const prefix = sessionModel?.match(/^([^/]+)\//)?.[1];
              // Resolve non-canonical IDs on the coordinator, never on a
              // worker that might offer the same ID through a different route.
              const catalog = sessionModel && (!prefix || !isFamily(prefix)) && thread.environmentId
                ? await piCatalog(bb.sdk, thread.environmentId, signal, true) : [];
              selection = { family: chooseFamily(sessionModel, catalog) };
            }
            const model = await resolvePiModel(bb.sdk, environment.id, options.role, selection, signal);
            const reasoningLevel = validateEffort(model, override.effort || session?.reasoningLevel || "", !override.effort);
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                provider: "pi", model: model.model, reasoningLevel,
                environmentId: environment.id, projectId: environment.projectId, parentThreadId: threadId,
                args: ["--provider", "pi", "--model", model.model, "--reasoning-level", reasoningLevel],
              }),
            };
          } catch (error) {
            throw new PluginCliError(error instanceof ResolutionError ? error.message : "Could not resolve Pstack settings. Verify the coordinating thread, environment and Pi setup in BB.", {
              code: "pstack_resolution_failed",
            });
          }
        },
      }),
    },
  }));
}
