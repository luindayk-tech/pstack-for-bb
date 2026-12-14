// Role names and defaults from upstream plugins/pstack/models.json.
export const profiles = {
  feature: { label: 'Funcionalidade e refatoração', detail: 'feature, refactoring', default: 'sonnet', panel: false },
  bugfix: { label: 'Correção de bug', detail: 'bug-fix', default: 'opus', panel: false },
  performance: { label: 'Desempenho', detail: 'perf-issue', default: 'opus', panel: false },
  hillclimb: { label: 'Hillclimb (métrica)', detail: 'hillclimb', default: 'opus', panel: false },
  judgment: { label: 'Julgamento e texto', detail: 'judgment and prose', default: 'opus', panel: false },
  strongest: { label: 'Julgamento mais forte', detail: 'strongest judgment', default: 'fable', panel: false },
  arena: { label: 'Arena: competidores', detail: 'arena runners', default: 'opus, fable, sonnet, haiku', panel: true },
  judges: { label: 'Arena: juízes', detail: 'arena cross-judge pool', default: 'opus, fable, sonnet, haiku', panel: true },
  swarm: { label: 'Swarm: workers e verificadores', detail: 'swarm workers', default: 'opus', panel: false },
  interrogate: { label: 'Interrogate: revisores', detail: 'interrogate reviewers', default: 'opus, fable, sonnet, haiku', panel: true },
  thermos: { label: 'Thermos: revisores', detail: 'thermos reviewers', default: 'opus', panel: false },
  comments: { label: 'No-comments: revisor', detail: 'no-comments reviewer', default: 'opus', panel: false },
} as const;
export type Profile = keyof typeof profiles;
export const profileIds = Object.keys(profiles) as [Profile, ...Profile[]];
