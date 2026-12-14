export const roles = ["implementation", "review"] as const;
export type Role = (typeof roles)[number];

export const roleInfo = {
  implementation: { label: "Feature implementation", tier: "worker" },
  review: { label: "Feature review", tier: "default" },
} as const;

// Upstream plugins/pstack/models.json: Pi aliases for sonnet (worker), opus
// (default), and fable (strongest). BB uses these IDs, not Pi extension aliases.
export const piDefaults = {
  anthropic: { worker: "anthropic/claude-sonnet-5-5", default: "anthropic/claude-opus-5-5", strongest: "anthropic/claude-fable-5-2" },
  openai: { worker: "openai/gpt-6.1-sol", default: "openai/gpt-6.1-sol", strongest: "openai/gpt-6-astra" },
  "openai-codex": { worker: "openai-codex/gpt-6.1-sol", default: "openai-codex/gpt-6.1-sol", strongest: "openai-codex/gpt-6-astra" },
  minimax: { worker: "minimax/MiniMax-M3.1-Flash", default: "minimax/MiniMax-M3", strongest: "minimax/MiniMax-M3" },
  "minimax-cn": { worker: "minimax-cn/MiniMax-M3.1-Flash", default: "minimax-cn/MiniMax-M3", strongest: "minimax-cn/MiniMax-M3" },
} as const;

export type Family = keyof typeof piDefaults;
export const families = Object.keys(piDefaults) as Family[];
export const isFamily = (value: string): value is Family => Object.hasOwn(piDefaults, value);
export const defaultModel = (role: Role, family: Family) => piDefaults[family][roleInfo[role].tier];
// Upstream prefers the Codex worker/default tier on either OpenAI route when
// that route's registry offers it. No other dynamic aliases are active here.
export const preferredModel = (family: Family) =>
  family === "openai" || family === "openai-codex" ? `${family}/gpt-6.2-sol` : undefined;

export type Override = { model: string; effort: string };
export const emptyOverride: Override = { model: "", effort: "" };
export const isEmpty = ({ model, effort }: Override) => !model && !effort;

export const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,255}$/;
export const effortPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export type CatalogModel = {
  id: string;
  model: string;
  displayName: string;
  routeProviderId?: string;
  reasoningDiscovery: "known" | "unknown";
  supportedReasoningEfforts: { reasoningEffort: string; label?: string }[];
};

export class ResolutionError extends Error {}

function route(model: CatalogModel) {
  return model.routeProviderId ?? model.id.match(/^([^/]+)\//)?.[1];
}

export function chooseFamily(coordinatorPiModel: string | null | undefined, catalog: CatalogModel[]): Family {
  if (coordinatorPiModel) {
    const prefix = coordinatorPiModel.match(/^([^/]+)\//)?.[1];
    if (prefix && isFamily(prefix)) return prefix;
    const matches = catalog.filter((model) => model.id === coordinatorPiModel || model.model === coordinatorPiModel);
    const routes = new Set(matches.map(route));
    if (routes.size === 1) {
      const [family] = routes;
      if (family) return isFamily(family) ? family : "anthropic"; // documented upstream fallback for a known, unmapped route
    }
  } else if (coordinatorPiModel === null) {
    const routes = new Set(catalog.map(route));
    if (routes.size === 1) {
      const [family] = routes;
      if (family) return isFamily(family) ? family : "anthropic";
    }
  }
  throw new ResolutionError("Cannot determine a single Pi model family. Set an explicit model override for this role in Pstack settings.");
}

export function findModel(catalog: CatalogModel[], model: string) {
  return catalog.filter((entry) => entry.model === model);
}

export function effortsFor(model: CatalogModel) {
  return model.reasoningDiscovery === "known"
    ? model.supportedReasoningEfforts.filter(({ reasoningEffort }, index, all) =>
      effortPattern.test(reasoningEffort) && all.findIndex((entry) => entry.reasoningEffort === reasoningEffort) === index)
    : [];
}

export function validateEffort(model: CatalogModel, effort: string, session: boolean) {
  if (!effort) throw new ResolutionError("The coordinator’s active turn has no verified session effort. Set an explicit reasoning override in Pstack settings.");
  if (!effortsFor(model).some(({ reasoningEffort }) => reasoningEffort === effort)) {
    throw new ResolutionError(`${session ? "Session effort" : "Reasoning override"} (${effortPattern.test(effort) ? effort : "invalid ID"}) is not verified for ${model.id}. Choose a supported effort in Pstack settings.`);
  }
  return effort;
}
