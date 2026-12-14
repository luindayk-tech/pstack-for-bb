import { cliCommand, defineCli, experimental_PluginRpcRefusal, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { activeTurnExecution } from "./active-turn.ts";
import { piCatalog, readyEnvironment, resolvePiModel } from "./catalog.ts";
import { contract, environmentIdSchema, overrideSchema } from "./contract.ts";
import {
  chooseFamily, emptyOverride, isEmpty, isFamily, ResolutionError, roles,
  validateEffort, type Role,
} from "./roles.ts";

export default function plugin(bb: BbPluginApi) {
  const key = (hostId: string, role: Role) => `role-override/v2/${hostId}/${role}`;
  async function read(hostId: string, role: Role) {
    const scoped = await bb.storage.kv.get<unknown>(key(hostId, role));
    // Preserve the previous global intent until the user saves or resets on a
    // particular machine. An explicit empty host value masks that legacy row.
    const stored = scoped === undefined ? await bb.storage.kv.get<unknown>(`role-override/v1/${role}`) : scoped;
    const parsed = overrideSchema.safeParse(stored);
    return { override: stored === undefined ? emptyOverride : parsed.success ? parsed.data : null,
      legacy: scoped === undefined && stored !== undefined };
  }

  function refuse(error: unknown): never {
    if (error instanceof ResolutionError) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
    }
    throw new Error("Could not save this override. Try again.");
  }
  async function checkScope(environmentId: string, hostId: string, signal: AbortSignal, requireReady: boolean) {
    const environment = requireReady ? await readyEnvironment(bb.sdk, environmentId, signal)
      : await bb.sdk.environments.get({ environmentId, signal });
    if (environment.hostId !== hostId) throw new ResolutionError("The selected environment changed machines. Reload before saving.");
  }

  bb.rpc.register(contract, {
    read: ({ hostId, role }) => read(hostId, role),
    async clearEffort({ hostId, role, environmentId }, { experimental_signal: signal }) {
      try {
        await checkScope(environmentId, hostId, signal, false);
        const { override } = await read(hostId, role);
        if (!override) throw new ResolutionError("Stored override is invalid. Reset the role in Pstack settings.");
        const cleared = { model: override.model, effort: "" };
        signal.throwIfAborted();
        await bb.storage.kv.set(key(hostId, role), cleared);
        return cleared;
      } catch (error) {
        refuse(error);
      }
    },
    async save({ hostId, role, override, environmentId, previewFamily }, { experimental_signal: signal }) {
      try {
        await checkScope(environmentId, hostId, signal, !isEmpty(override));
        if (!isEmpty(override)) {
          const selection = override.model ? { model: override.model }
            : previewFamily && isFamily(previewFamily) ? { family: previewFamily } : null;
          if (!selection) throw new ResolutionError("Choose a Pi family to preview the upstream model before saving effort.");
          const model = await resolvePiModel(bb.sdk, environmentId, role, selection, signal);
          if (override.effort) validateEffort(model, override.effort, false);
        }
        signal.throwIfAborted();
        await bb.storage.kv.set(key(hostId, role), override);
        return override;
      } catch (error) {
        refuse(error);
      }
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
            const { override } = await read(environment.hostId, options.role);
            if (override === null) throw new ResolutionError("Stored override is invalid. Reset the role in Pstack settings.");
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
