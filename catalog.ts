import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { defaultModel, findModel, modelPattern, preferredModel, ResolutionError, type Family, type Role } from "./roles.ts";

type Sdk = Pick<BbPluginApi["sdk"], "environments" | "hosts" | "providers">;

export async function readyEnvironment(sdk: Sdk, environmentId: string, signal?: AbortSignal) {
  const environment = await sdk.environments.get({ environmentId, signal }).catch(() => {
    throw new ResolutionError("The selected environment could not be found or loaded.");
  });
  if (environment.status !== "ready" || environment.lifecycle.phase !== "active" || !environment.hostId) {
    throw new ResolutionError("The selected environment has no active, ready execution machine.");
  }
  const host = await sdk.hosts.get({ hostId: environment.hostId, signal }).catch(() => null);
  if (host?.status !== "connected" || host.lifecycle.phase !== "active") {
    throw new ResolutionError("The selected environment’s execution machine is missing or disconnected.");
  }
  return { ...environment, hostId: environment.hostId };
}

async function piOptions(sdk: Sdk, environmentId: string, signal?: AbortSignal, selectedModel?: string) {
  // BB 0.51 validation mode can serve last-known-good data. selectedModel is
  // the dispatch value (.model), and asks BB to discover unknown reasoning.
  const result = await sdk.providers.models({ environmentId, providerId: "pi", preferCached: false, selectedModel, signal }).catch(() => {
    throw new ResolutionError("Could not load the Pi catalog for the selected environment.");
  });
  // BB exposes errors, but not the age of a successful (possibly cached) result.
  if (result.modelLoadError) {
    const reason = {
      auth_required: "Pi needs authentication",
      missing_executable: "Pi is not installed",
      provider_unavailable: "Pi is unavailable",
      timeout: "Pi catalog lookup timed out",
      failed: "Pi catalog lookup failed",
    }[result.modelLoadError.code];
    throw new ResolutionError(`${reason} on the selected environment. Check BB’s machine and provider settings.`);
  }
  if (!result.providers.some(({ id, available }) => id === "pi" && available)) {
    throw new ResolutionError("The Pi provider is unavailable on the selected environment.");
  }
  return result;
}

export async function piCatalog(sdk: Sdk, environmentId: string, signal?: AbortSignal, includeSelectedOnly = false) {
  const result = await piOptions(sdk, environmentId, signal);
  return (includeSelectedOnly ? [...result.models, ...result.selectedOnlyModels] : result.models)
    .filter(({ model }) => modelPattern.test(model));
}

async function lookupModel(sdk: Sdk, environmentId: string, model: string, signal?: AbortSignal) {
  if (!modelPattern.test(model)) throw new ResolutionError("Invalid Pi model ID.");
  const result = await piOptions(sdk, environmentId, signal, model);
  // Selected-only entries are valid exact selections, not picker options.
  const matches = findModel([...result.models, ...result.selectedOnlyModels], model);
  if (matches.length > 1) throw new ResolutionError(`Pi model (${model}) is ambiguous on the selected environment.`);
  return matches[0];
}

export async function resolvePiModel(sdk: Sdk, environmentId: string, role: Role,
  selection: { model: string } | { family: Family }, signal?: AbortSignal) {
  if ("model" in selection) {
    const model = await lookupModel(sdk, environmentId, selection.model, signal);
    if (!model) throw new ResolutionError(`Model override (${selection.model}) is unavailable in BB’s Pi catalog for the selected environment.`);
    return model;
  }
  const preferred = preferredModel(selection.family);
  if (preferred) {
    const model = await lookupModel(sdk, environmentId, preferred, signal);
    if (model) return model;
  }
  const fallback = defaultModel(role, selection.family);
  const model = await lookupModel(sdk, environmentId, fallback, signal);
  if (!model) throw new ResolutionError(`Upstream default (${fallback}) is unavailable in BB’s Pi catalog for the selected environment.`);
  return model;
}
