import { useEffect, useState } from 'react';
import { definePluginApp, useBbContext, useRealtimeConnectionState, useRpc, useSdk } from '@get-bb/plugin-sdk/app';
import { piCatalog } from './catalog';
import type { contract } from './contract';
import { profiles, profileIds, type Profile } from './profiles';
import { effortsFor, type CatalogModel, type Override } from './roles';
import './settings.css';

function ModelSettings() {
  const sdk = useSdk();
  const { projectId } = useBbContext();
  const connection = useRealtimeConnectionState();
  const [models, setModels] = useState<CatalogModel[]>([]);
  useEffect(() => {
    if (connection !== 'connected') return;
    const controller = new AbortController();
    void (async () => {
      const projects = await sdk.projects.list({ includePersonal: true, signal: controller.signal });
      const ordered = [...projects].sort((a, b) => Number(b.id === projectId) - Number(a.id === projectId));
      for (const project of ordered) {
        const environments = await sdk.environments.list({ projectId: project.id, status: 'ready', limit: 200, offset: 0, signal: controller.signal });
        for (const env of environments) {
          try { const found = await piCatalog(sdk, env.id, controller.signal); if (found.length) { setModels(found); return; } } catch { /* try the next environment */ }
        }
      }
    })().catch(() => {});
    return () => controller.abort();
  }, [sdk, projectId, connection]);
  return <div className="pstack-settings">
    <p>As escolhas são globais para todos os projetos e máquinas. Os modelos são usados pelo Pi; a disponibilidade é verificada na máquina de execução.</p>
    <p>Os perfis de feature e swarm já são usados no fluxo de feature. Os demais ficam disponíveis para configuração, mas seus playbooks ainda não foram adaptados ao BB.</p>
    {!models.length && <p>Catálogo Pi indisponível: informe o ID exato do modelo. Ele será verificado ao iniciar a thread.</p>}
    <datalist id="pstack-models">{models.map(m => <option key={m.model} value={m.model}>{m.displayName}</option>)}</datalist>
    <div className="pstack-head"><span>Papel</span><span>Custom</span><span>Padrão upstream</span></div>
    {profileIds.map(profile => <ProfileRow key={profile} profile={profile} models={models} connected={connection === 'connected'} />)}
  </div>;
}
function ProfileRow({ profile, models, connected }: { profile: Profile; models: CatalogModel[]; connected: boolean }) {
  const rpc = useRpc<typeof contract>();
  const info = profiles[profile];
  const [entries, setEntries] = useState<Override[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let live = true;
    if (!connected) { setLoaded(false); return; }
    void rpc.call('read', { profile }).then(value => {
      if (!live) return;
      if (value === null) { setMessage('Configuração inválida. Restaure o padrão.'); setEntries([]); }
      else { setEntries(value); setMessage(''); }
      setLoaded(true);
    }).catch(() => { if (live) { setMessage('Não foi possível carregar a configuração.'); setLoaded(false); } });
    return () => { live = false; };
  }, [profile, connected, rpc]);
  async function save(next: Override[]) {
    setBusy(true); setMessage('');
    try { setEntries(await rpc.call('save', { profile, overrides: next })); setMessage('Salvo globalmente.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'); }
    finally { setBusy(false); }
  }
  function update(index: number, entry: Override) { setEntries(entries.map((x, i) => i === index ? entry : x)); setMessage(''); }
  return <div className="pstack-row">
    <div><strong>{info.label}</strong><small>{info.detail}</small></div>
    <div className="pstack-custom">
      {entries.map((entry, index) => {
        const found = models.find(m => m.model === entry.model);
        const efforts = found ? effortsFor(found).map(e => e.reasoningEffort) : ['low', 'medium', 'high', 'xhigh', 'max'];
        return <div className="pstack-entry" key={index}>
          <input aria-label={`${info.label} modelo ${index + 1}`} list="pstack-models" value={entry.model} placeholder="ID do modelo Pi" onChange={e => update(index, { ...entry, model: e.target.value })} />
          <select aria-label={`${info.label} esforço ${index + 1}`} value={entry.effort} onChange={e => update(index, { ...entry, effort: e.target.value })}>
            <option value="">Sessão</option>{entry.effort && !efforts.includes(entry.effort) && <option value={entry.effort}>{entry.effort}</option>}{efforts.map(e => <option key={e}>{e}</option>)}
          </select>
          <button type="button" disabled={busy} onClick={() => setEntries(entries.filter((_, i) => i !== index))}>Remover</button>
        </div>;
      })}
      {(!entries.length || info.panel) && <button type="button" disabled={!loaded || busy || entries.length >= 16} onClick={() => setEntries([...entries, { model: '', effort: '' }])}>+ Adicionar modelo</button>}
      <div className="pstack-actions"><button type="button" disabled={!loaded || busy || entries.some(e => !e.model && !e.effort)} onClick={() => void save(entries)}>Salvar</button>
      <button type="button" disabled={!loaded || busy} onClick={() => void save([])}>Restaurar padrão</button></div>
      {message && <small role="status">{message}</small>}
    </div>
    <div><code>{info.default}</code><small>Esforço: sessão</small></div>
  </div>;
}
export default definePluginApp(app => {
  app.slots.settingsSection({ id: 'pi-roles', title: 'Pstack: modelos por papel', component: ModelSettings });
});
