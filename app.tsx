import { useEffect, useRef, useState } from "react";
import { definePluginApp, useBbContext, useRealtimeConnectionState, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { piCatalog, readyEnvironment, resolvePiModel } from "./catalog";
import type { contract } from "./contract";
import { effortsFor, emptyOverride, families, isEmpty, isFamily, roleInfo, roles,
  type CatalogModel, type Family, type Override, type Role } from "./roles";
import "./settings.css";

function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>, failure: string, showError = false) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    setState(undefined);
    if (!key) return;
    const controller = new AbortController();
    void loader.current(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ key, data }); },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ key, error: showError && error instanceof Error ? error.message : failure });
      },
    );
    return () => controller.abort();
  }, [key, failure, showError]);
  return state?.key === key ? state : undefined;
}

function ModelSettings() {
  const sdk = useSdk();
  const { projectId } = useBbContext();
  const connection = useRealtimeConnectionState();
  const [project, setProject] = useState(projectId ?? "");
  const [environment, setEnvironment] = useState("");
  const [family, setFamily] = useState<Family | "">("");
  const [refresh, setRefresh] = useState(0);
  const connected = connection === "connected";
  const projects = useLoad(connected ? `projects:${refresh}` : "", (signal) => sdk.projects.list({ includePersonal: true, signal }), "Could not load projects.");
  const environments = useLoad(connected && project ? `${project}:${refresh}` : "",
    async (signal) => {
      const entries = [];
      for (let offset = 0; ; offset += 200) {
        const page = await sdk.environments.list({ projectId: project, status: "ready", limit: 200, offset, signal });
        entries.push(...page);
        if (page.length < 200) return entries;
      }
    }, "Could not load environments.");
  const selected = environments?.data?.find(({ id }) => id === environment);
  const catalogKey = connected && selected ? `${selected.id}:${refresh}` : "";
  const catalog = useLoad(catalogKey, async (signal) => {
    await readyEnvironment(sdk, selected!.id, signal);
    return piCatalog(sdk, selected!.id, signal);
  }, "Could not load the Pi catalog.", true);

  const previewStatus = !connected ? "Disconnected from BB. Catalog unavailable." :
    projects?.error ?? environments?.error ?? catalog?.error ?? (
      !projects?.data ? "Loading projects…" :
      !projects.data.length ? "No projects available." :
      !project ? "Select a project to preview models." :
      !environments?.data ? "Loading project environments…" :
      !environments.data.length ? "No ready environments in this project." :
      !selected ? "Select a ready environment to load its Pi catalog." :
      !catalog?.data ? "Loading the Pi catalog…" :
      `BB listed ${catalog.data.length} selectable Pi models. The list and model checks may use cached data.`
    );

  return <div className="pstack-settings">
    <p>Overrides are saved per execution machine and role, shared across projects on that machine. Select an environment on the worker’s machine to edit its settings. All workers use Pi, including Claude and OpenAI models offered through Pi. This preview does not change where workers run.</p>
    <fieldset>
      <legend>Catalog preview</legend>
      <label>Project
        <select value={project} disabled={!projects?.data?.length} onChange={(event) => { setProject(event.target.value); setEnvironment(""); }}>
          <option value="">Select a project</option>
          {project && !projects?.data?.some(({ id }) => id === project) && <option value={project} disabled>{project} (not loaded)</option>}
          {projects?.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <label>Execution environment
        <select value={environment} disabled={!environments?.data?.length} onChange={(event) => setEnvironment(event.target.value)}>
          <option value="">Select an environment</option>
          {environment && !selected && <option disabled value={environment}>{environment} (not ready or not loaded)</option>}
          {environments?.data?.map(({ id, name, branchName, hostId }) => <option key={id} value={id}>{name}{branchName ? ` · ${branchName}` : ""} · {hostId ?? "No machine"} · {id}</option>)}
        </select>
      </label>
      <label>Pi family (preview only)
        <select value={family} onChange={(event) => setFamily(isFamily(event.target.value) ? event.target.value : "")}>
          <option value="">Select a family to preview upstream defaults</option>
          {families.map((id) => <option key={id}>{id}</option>)}
        </select>
      </label>
      <button type="button" disabled={!connected} onClick={() => setRefresh(refresh + 1)}>Reload from BB</button>
      <p role="status">{previewStatus}</p>
    </fieldset>
    {selected?.hostId ? roles.map((role) => <RoleSettings key={`${selected.id}:${selected.hostId}:${role}`} role={role}
      connected={connected} environmentId={selected.id} hostId={selected.hostId} models={catalog?.data} family={family} refresh={refresh} />)
      : <p>Select an environment with an execution machine to edit Pstack’s feature roles.</p>}
  </div>;
}

function RoleSettings({ role, connected, environmentId, hostId, models, family, refresh }: {
  role: Role; connected: boolean; environmentId: string; hostId: string; models?: CatalogModel[]; family: Family | ""; refresh: number;
}) {
  const sdk = useSdk();
  const rpc = useRpc<typeof contract>();
  const [reload, setReload] = useState(0);
  const stored = useLoad(connected ? String(reload) : "", () => rpc.call("read", { role, hostId }), "Could not load the saved override.");
  const [acknowledged, setAcknowledged] = useState<{ source: typeof stored; value: Override }>();
  const [draft, setDraft] = useState<Override>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const savedHere = acknowledged && acknowledged.source === stored;
  const saved = savedHere ? acknowledged.value : stored?.data?.override;
  const value = draft ?? saved ?? emptyOverride;
  const selection = value.model ? { model: value.model } : family ? { family } : null;
  const capability = useLoad(connected && selection && saved != null ? `${refresh}:${JSON.stringify(selection)}` : "", async (signal) => {
    await readyEnvironment(sdk, environmentId, signal);
    return resolvePiModel(sdk, environmentId, role, selection!, signal);
  }, "Could not check the model in BB’s Pi catalog.", true);
  const matching = capability?.data;
  const efforts = matching ? effortsFor(matching) : [];
  const choices = models?.filter(({ model }, _, all) => all.filter((entry) => entry.model === model).length === 1) ?? [];
  const effortAvailable = !value.effort || efforts.some(({ reasoningEffort }) => reasoningEffort === value.effort);
  const changed = Boolean(draft && saved && (draft.model !== saved.model || draft.effort !== saved.effort));
  const editable = connected && !busy && saved != null;

  async function save(next: Override | "clear-effort") {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const scope = { role, hostId, environmentId };
      const result = next === "clear-effort" ? await rpc.call("clearEffort", scope)
        : await rpc.call("save", { ...scope, override: next, ...(family ? { previewFamily: family } : {}) });
      setAcknowledged({ source: stored, value: result });
      setDraft((current) => next === "clear-effort" && current && current.model !== result.model
        ? { ...current, effort: "" } : undefined);
      setNotice(isEmpty(result) ? "Overrides reset on this machine." : "Override saved on this machine. The exact model and effort will be checked again at dispatch.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this override. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const edit = (next: Override) => { setDraft(next); setError(""); setNotice(""); };
  const label = roleInfo[role].label;
  return <fieldset aria-busy={busy}>
    <legend>{label}</legend>
    <p>Upstream model: {roleInfo[role].tier} tier (family resolved at dispatch){!value.model && matching ? ` · preview: ${matching.model}` : ""}. Upstream effort: the coordinator’s active-turn reasoning level as recorded by BB.</p>
    {!savedHere && stored?.data?.legacy && <p>Using a legacy server-wide override. Save or reset to replace it on this machine only.</p>}
    {connected && !stored && <p role="status">Loading saved override…</p>}
    {stored?.error && <><p role="alert">{stored.error}</p><button type="button" onClick={() => setReload(reload + 1)}>Retry loading {label.toLowerCase()}</button></>}
    {saved === null && <p role="alert">Invalid saved override. Reset this role before dispatch.</p>}
    <label>Model override
      <select value={value.model} disabled={!editable || (!models && !value.model)} onChange={(event) => edit({ ...value, model: event.target.value })}>
        <option value="">Use upstream model</option>
        {value.model && !choices.some(({ model }) => model === value.model) && <option value={value.model} disabled>{value.model} ({matching ? "exact selection" : "not verified"})</option>}
        {choices.map(({ model, displayName }) => <option key={model} value={model}>{displayName} · {model}</option>)}
      </select>
    </label>
    <label>Exact Pi model ID (optional)
      <input type="text" value={value.model} disabled={!editable} autoComplete="off"
        onChange={(event) => edit({ ...value, model: event.target.value })}
        placeholder="Leave empty to use upstream model" />
    </label>
    <label>Reasoning effort override
      <select value={value.effort} disabled={!editable || !matching} onChange={(event) => edit({ ...value, effort: event.target.value })}>
        <option value="">Use session effort</option>
        {!effortAvailable && <option value={value.effort} disabled>{value.effort} ({matching ? "unavailable" : "not verified"})</option>}
        {efforts.map(({ reasoningEffort, label }) => <option key={reasoningEffort} value={reasoningEffort}>{label ?? reasoningEffort}</option>)}
      </select>
    </label>
    {capability?.error && <p role="status">{capability.error}</p>}
    {matching && !efforts.length && <p role="status">This catalog does not verify any reasoning levels for the selected model.</p>}
    {matching && !effortAvailable && <p role="status">Choose a supported effort or clear the effort override before saving.</p>}
    <div className="pstack-actions">
      <button type="button" disabled={!editable || !changed || (!isEmpty(value) && (!matching || !effortAvailable))} onClick={() => void save(value)}>Save {label.toLowerCase()}</button>
      <button type="button" disabled={!editable || !saved?.effort} onClick={() => void save("clear-effort")}>Clear saved effort</button>
      <button type="button" disabled={!connected || busy || saved === undefined || Boolean(saved && isEmpty(saved) && !changed && !stored?.data?.legacy)} onClick={() => void save(emptyOverride)}>Reset {label.toLowerCase()}</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "pi-roles", title: "Pstack Pi worker roles", component: ModelSettings });
});
