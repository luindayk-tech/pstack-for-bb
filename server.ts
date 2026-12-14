import { cliCommand, defineCli, experimental_PluginRpcRefusal, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { piCatalog, readyEnvironment } from "./catalog.ts";
import { contract, environmentIdSchema, overrideSchema } from "./contract.ts";
import {
  chooseFamily, defaultModel, emptyOverride, getModel, isEmpty, isFamily, ResolutionError, roles,
  validateEffort, type Role,
} from "./roles.ts";

export default function plugin(bb: BbPluginApi) {
  const key = (role: Role) => `role-override/v1/${role}`;
  async function read(role: Role) {
    const stored = await bb.storage.kv.get<unknown>(key(role));
    if (stored === undefined) return emptyOverride;
    const parsed = overrideSchema.safeParse(stored);
    return parsed.success ? parsed.data : null;
  }

  bb.rpc.register(contract, {
    read: ({ role }) => read(role),
    async save({ role, override, environmentId, previewFamily }, { experimental_signal: signal }) {
      try {
        if (isEmpty(override)) {
          await bb.storage.kv.delete(key(role));
          return emptyOverride;
        }
        if (!environmentId) throw new ResolutionError("Select an environment to validate this override.");
        const modelId = override.model || (previewFamily && isFamily(previewFamily) ? defaultModel(role, previewFamily) : "");
        if (!modelId) throw new ResolutionError("Choose a Pi family to preview the upstream model before saving effort.");
        await readyEnvironment(bb.sdk, environmentId, signal);
        const catalog = await piCatalog(bb.sdk, environmentId, signal);
        const model = getModel(catalog, modelId, !override.model);
        if (override.effort) validateEffort(model, override.effort, false);
        signal.throwIfAborted();
        await bb.storage.kv.set(key(role), override);
        return override;
      } catch (error) {
        if (error instanceof ResolutionError) {
          throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
        }
        throw new Error("Could not save this override. Try again.");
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
            const catalog = await piCatalog(bb.sdk, environment.id, signal);
            const override = await read(options.role);
            if (override === null) throw new ResolutionError("Stored override is invalid. Reset the role in Pstack settings.");
            const session = !override.model || !override.effort ? await bb.sdk.threads.defaultExecutionOptions({ threadId, signal }) : null;
            let modelId = override.model;
            if (!modelId) {
              if (thread.providerId !== "pi") {
                modelId = defaultModel(options.role, chooseFamily(null, catalog));
              } else {
                const sessionModel = session?.model || undefined;
                const prefix = sessionModel?.match(/^([^/]+)\//)?.[1];
                // A bare ID must be interpreted on the coordinator, not on a target
                // machine that may offer the same ID through different credentials.
                const sessionCatalog = sessionModel && (!prefix || !isFamily(prefix)) && thread.environmentId
                  ? thread.environmentId === environment.id ? catalog : await piCatalog(bb.sdk, thread.environmentId, signal)
                  : [];
                modelId = defaultModel(options.role, chooseFamily(sessionModel, sessionCatalog));
              }
            }
            const model = getModel(catalog, modelId, !override.model);
            const reasoningLevel = validateEffort(model, override.effort || session?.reasoningLevel || "", !override.effort);
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                provider: "pi", model: model.id, reasoningLevel,
                environmentId: environment.id, projectId: environment.projectId, parentThreadId: threadId,
                args: ["--provider", "pi", "--model", model.id, "--reasoning-level", reasoningLevel],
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
