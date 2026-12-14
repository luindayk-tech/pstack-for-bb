import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { modelPattern, ResolutionError } from "./roles.ts";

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
  return environment;
}

export async function piCatalog(sdk: Sdk, environmentId: string, signal?: AbortSignal) {
  const result = await sdk.providers.models({ environmentId, providerId: "pi", preferCached: false, signal }).catch(() => {
    throw new ResolutionError("Could not load the Pi catalog for the selected environment.");
  });
  // Do not surface raw provider error detail or accept a stale/selected-only entry.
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
  const models = result.models.filter(({ id }) => modelPattern.test(id));
  if (!models.length) throw new ResolutionError("Pi returned no selectable models for the selected environment.");
  return models;
}
