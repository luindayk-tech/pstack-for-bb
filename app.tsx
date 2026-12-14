import { useEffect, useRef, useState } from "react";
import { definePluginApp, useBbContext, useRealtimeConnectionState, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { piCatalog, readyEnvironment } from "./catalog";
import type { contract } from "./contract";
import { defaultModel, effortsFor, emptyOverride, families, isEmpty, isFamily, roleInfo, roles,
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
      `Loaded ${catalog.data.length} Pi models. Availability is checked again on the worker’s actual environment before dispatch.`
    );

  return <div className="pstack-settings">
    <p>Overrides apply to feature workers across projects on this BB server. All workers use Pi, including Claude and OpenAI models offered through Pi. This preview does not change where a worker runs.</p>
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
      <button type="button" disabled={!connected} onClick={() => setRefresh(refresh + 1)}>Refresh catalog</button>
      <p role="status">{previewStatus}</p>
    </fieldset>
    {roles.map((role) => <RoleSettings key={role} role={role} connected={connected} environmentId={selected?.id}
      models={catalog?.data} family={family} />)}
    <p>Other pstack roles are not active in BB. The upstream strongest tier (for example, openai-codex/gpt-6-astra) is not dispatched by this workflow.</p>
  </div>;
}

function RoleSettings({ role, connected, environmentId, models, family }: {
  role: Role; connected: boolean; environmentId?: string; models?: CatalogModel[]; family: Family | "";
}) {
  const rpc = useRpc<typeof contract>();
  const [reload, setReload] = useState(0);
  const stored = useLoad(connected ? String(reload) : "", () => rpc.call("read", { role }), "Could not load the saved override.");
  const [acknowledged, setAcknowledged] = useState<{ source: typeof stored; value: Override }>();
  const [draft, setDraft] = useState<Override>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const saved = acknowledged && acknowledged.source === stored ? acknowledged.value : stored?.data;
  const value = draft ?? saved ?? emptyOverride;
  const upstream = family ? defaultModel(role, family) : "";
  const effective = value.model || upstream;
  const available = models?.filter(({ id }) => id === effective) ?? [];
  const matching = available.length === 1 ? available[0] : undefined;
  const efforts = matching ? effortsFor(matching) : [];
  const effortAvailable = !value.effort || efforts.some(({ reasoningEffort }) => reasoningEffort === value.effort);
  const changed = Boolean(draft && saved && (draft.model !== saved.model || draft.effort !== saved.effort));
  const editable = connected && !busy && saved != null;

  async function save(next: Override) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await rpc.call("save", { role, override: next, ...(environmentId ? { environmentId } : {}), ...(family ? { previewFamily: family } : {}) });
      setAcknowledged({ source: stored, value: result });
      setDraft(undefined);
      setNotice(isEmpty(result) ? "Override reset." : "Override saved. It will be validated again at dispatch.");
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
    <p>Upstream model: {upstream || `${roleInfo[role].tier} tier (family resolved at dispatch)`}. Upstream effort: session (the coordinator’s BB reasoning level, validated at dispatch).</p>
    {connected && !stored && <p role="status">Loading saved override…</p>}
    {stored?.error && <><p role="alert">{stored.error}</p><button type="button" onClick={() => setReload(reload + 1)}>Retry loading {label.toLowerCase()}</button></>}
    {saved === null && <p role="alert">Invalid saved override. Reset this role before dispatch.</p>}
    <label>Model override
      <select value={value.model} disabled={!editable || !models} onChange={(event) => edit({ ...value, model: event.target.value })}>
        <option value="">Use upstream model</option>
        {value.model && !matching && <option value={value.model} disabled>{value.model} ({models ? "unavailable" : "not verified"})</option>}
        {models?.filter(({ id }, _, all) => all.filter((model) => model.id === id).length === 1)
          .map(({ id, displayName }) => <option key={id} value={id}>{displayName} · {id}</option>)}
      </select>
    </label>
    <label>Reasoning effort override
      <select value={value.effort} disabled={!editable || !matching} onChange={(event) => edit({ ...value, effort: event.target.value })}>
        <option value="">Use session effort</option>
        {!effortAvailable && <option value={value.effort} disabled>{value.effort} ({matching ? "unavailable" : "not verified"})</option>}
        {efforts.map(({ reasoningEffort, label }) => <option key={reasoningEffort} value={reasoningEffort}>{label ?? reasoningEffort}</option>)}
      </select>
    </label>
    {models && effective && !matching && <p role="status">{value.model ? "The selected override" : "The upstream default"} is unavailable in this Pi catalog. No model will be substituted.</p>}
    {matching && !efforts.length && <p role="status">This catalog does not verify any reasoning levels for the selected model.</p>}
    {matching && !effortAvailable && <p role="status">Choose a supported effort or clear the effort override before saving.</p>}
    <div className="pstack-actions">
      <button type="button" disabled={!editable || !changed || (!isEmpty(value) && (!matching || !effortAvailable))} onClick={() => void save(value)}>Save {label.toLowerCase()}</button>
      <button type="button" disabled={!connected || busy || saved === undefined || Boolean(saved && isEmpty(saved) && !changed)} onClick={() => void save(emptyOverride)}>Reset {label.toLowerCase()}</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "pi-roles", title: "Pstack Pi worker roles", component: ModelSettings });
});
