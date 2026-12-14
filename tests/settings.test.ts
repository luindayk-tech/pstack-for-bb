import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeHostResponse, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { chooseFamily, defaultModel, type CatalogModel } from "../roles.ts";

const worker = "env_worker";
const parent = "env_parent";
const hostId = "host_test";
const otherHost = "host_other";
const ctx = { threadId: "thr_parent", projectId: "proj_test" };
const sol = "openai-codex/gpt-6.1-sol";
const preferred = "openai-codex/gpt-6.2-sol";
const claude = "anthropic/claude-opus-5-5";
const model = (id: string, effort = "medium"): CatalogModel => ({
  id, model: id, displayName: id, routeProviderId: id.split("/")[0],
  reasoningDiscovery: "known", supportedReasoningEfforts: [{ reasoningEffort: effort }],
});
const turn = (turnId: string) => ({ kind: "turn", turnId });
const event = (seq: number, type: string, data: object, scope: object = { kind: "thread" }) => ({ seq, type, data, scope });
const started = (seq: number, id = "active", data = {}) => event(seq, "turn/started", data, turn(id));
const accepted = (seq: number, requestId: string, id = "active") => event(seq, "turn/input/accepted", { clientRequestId: requestId }, turn(id));
const requested = (seq: number, execution: object, requestId = "req_active", target = { kind: "thread-start" }) =>
  event(seq, "client/turn/requested", { execution, requestId, target });

function fixture(t: TestContext) {
  let host = createFakePluginHost();
  t.after(() => host.harness.lifecycle.dispose());
  const state = {
    ready: true, connected: true, piAvailable: true, provider: "pi", status: "active" as "active" | "idle",
    sessionModel: preferred, sessionEffort: "medium", targetProject: ctx.projectId, targetHost: hostId,
    catalog: [model(sol), model(claude, "high")], events: undefined as ReturnType<typeof event>[] | undefined,
    selectedCatalog: new Map<string, CatalogModel[]>(), eventReadError: false,
    modelLoadError: null as null | { code: string; detail: string }, selectedOnlyModels: [] as CatalogModel[],
  };
  function stub({ sdk }: typeof host.harness) {
    sdk.stub("threads.get", async () => makeThreadResponse({ id: ctx.threadId, projectId: ctx.projectId,
      providerId: state.provider, environmentId: parent, status: state.status }));
    sdk.stub("threads.defaultExecutionOptions", async () => ({ model: claude, reasoningLevel: "max" }));
    sdk.stub("threads.events.list", async ({ types, beforeSeq, limit, order }: Parameters<BbPluginApi["sdk"]["threads"]["events"]["list"]>[0]) => {
      if (state.eventReadError) throw new Error("Unavailable events");
      const events = state.events ?? [requested(1, { model: state.sessionModel, reasoningLevel: state.sessionEffort }),
        started(17), accepted(18, "req_active")];
      assert.equal(order, "desc");
      const allowed = new Set<string>(types);
      return events.filter(({ seq, type }) => seq < Number(beforeSeq ?? Infinity) && allowed.has(type))
        .sort((a, b) => b.seq - a.seq).slice(0, Number(limit));
    });
    sdk.stub("environments.get", async ({ environmentId }: { environmentId: string }) => ({
      id: environmentId, projectId: state.targetProject, hostId: environmentId === worker ? state.targetHost : hostId,
      status: state.ready ? "ready" : "error", lifecycle: { phase: "active" }, managed: true, isWorktree: environmentId === worker,
    }));
    sdk.stub("hosts.get", async () => ({ ...makeHostResponse({ status: state.connected ? "connected" : "disconnected" }), lifecycle: { phase: "active" } }));
    sdk.stub("providers.models", async ({ selectedModel }: { selectedModel?: string }) => ({
      providers: [{ id: "pi", available: state.piAvailable }, { id: "codex", available: true }],
      models: state.selectedCatalog.get(selectedModel ?? "") ?? state.catalog,
      modelLoadError: state.modelLoadError, selectedOnlyModels: state.selectedOnlyModels,
    }));
  }
  stub(host.harness);
  plugin(host.bb);
  return {
    state,
    get bb() { return host.bb; },
    get behavior() { return host.harness.behavior; },
    get inspection() { return host.harness.inspection; },
    async reload() {
      host = await host.harness.lifecycle.reload(plugin);
      stub(host.harness);
    },
    read: (role = "implementation", hostIdArg = hostId) => host.harness.behavior.callRpc("read", { role, hostId: hostIdArg }),
    save: (model: string, effort: string, role = "implementation", previewFamily?: string, hostIdArg = hostId) => host.harness.behavior.callRpc("save", {
      role, override: { model, effort }, hostId: hostIdArg, environmentId: role === "review" ? parent : worker, previewFamily,
    }),
    clear: () => host.harness.behavior.callRpc("clearEffort", { role: "implementation", hostId, environmentId: worker }),
    resolve: (role = "implementation", env = role === "review" ? parent : worker, context = ctx) =>
      host.harness.behavior.runCli(["resolve", "--role", role, "--environment", env, "--json"], context),
  };
}

function args(result: { exitCode: number; stdout?: string; stderr?: string }) {
  assert.equal(result.exitCode, 0, result.stderr ?? result.stdout);
  return JSON.parse(result.stdout!);
}
function failure(result: { exitCode: number; stdout?: string }, message: RegExp) {
  assert.notEqual(result.exitCode, 0);
  const reply = JSON.parse(result.stdout!);
  assert.equal(reply.ok, false);
  assert.match(reply.error.message, message);
  assert.ok(!("args" in reply));
  return result.stdout!;
}
const saved = (model: string, effort: string, legacy = false) => ({ override: { model, effort }, legacy });

test("upstream roles keep distinct tiers and require a determinate family", () => {
  assert.equal(defaultModel("implementation", "anthropic"), "anthropic/claude-sonnet-5-5");
  assert.equal(defaultModel("review", "anthropic"), claude);
  assert.equal(chooseFamily("openai-codex/another-model", [model(claude)]), "openai-codex");
  assert.equal(chooseFamily(null, [model(claude)]), "anthropic");
  assert.equal(chooseFamily("other/model", [model("other/model")]), "anthropic");
  assert.throws(() => chooseFamily(null, [model(claude), model(sol)]), /single Pi model family/);
});

test("both roles probe upstream preferred and fallback models on their exact targets", async (t) => {
  const f = fixture(t);
  for (const [role, environmentId] of [["implementation", worker], ["review", parent]]) {
    assert.deepEqual(args(await f.resolve(role)), {
      provider: "pi", model: sol, reasoningLevel: "medium", environmentId,
      projectId: ctx.projectId, parentThreadId: ctx.threadId,
      args: ["--provider", "pi", "--model", sol, "--reasoning-level", "medium"],
    });
  }
  assert.deepEqual(f.inspection.sdk.callsTo("providers.models").map(([input]) => {
    const { environmentId, providerId, preferCached, selectedModel } = input as Record<string, unknown>;
    return { environmentId, providerId, preferCached, selectedModel };
  }), [worker, parent].flatMap((environmentId) => [preferred, sol].map((selectedModel) =>
    ({ environmentId, providerId: "pi", preferCached: false, selectedModel }))));
  f.state.catalog.push(model(preferred));
  assert.equal(args(await f.resolve()).model, preferred);
  f.state.catalog.at(-1)!.reasoningDiscovery = "unknown";
  failure(await f.resolve(), /Session effort.*not verified/); // do not downgrade to the fallback
  assert.equal(f.inspection.sdk.callsTo("threads.spawn").length, 0);
});

test("uses only the opening request of the active root turn, not steering, queued or next-turn settings", async (t) => {
  const f = fixture(t);
  f.state.events = [
    requested(1, { model: claude, reasoningLevel: "high" }, "old"), started(2, "old"), accepted(3, "old", "old"),
    event(4, "turn/completed", {}, turn("old")),
    requested(5, { model: preferred, reasoningLevel: "medium" }, "req_active", { kind: "new-turn" }),
    started(6), accepted(7, "req_active"), started(8, "nested", { parentToolCallId: "tool_1" }),
    requested(9, { model: claude, reasoningLevel: "max" }, "steer", { kind: "steer" }), accepted(10, "steer"),
    ...Array.from({ length: 100 }, (_, i) => requested(11 + i, { model: claude, reasoningLevel: "xhigh" }, `not-accepted-${i}`)),
  ];
  assert.equal(args(await f.resolve()).reasoningLevel, "medium");
  assert.equal(f.inspection.sdk.callsTo("threads.events.list").length, 2);
  assert.equal(f.inspection.sdk.callsTo("threads.defaultExecutionOptions").length, 0);
  f.state.events.push(event(200, "turn/completed", {}, turn("active")));
  failure(await f.resolve(), /could not verify.*active-turn/);
});

test("missing, unavailable or fallback turn metadata fails closed unless all needed values are explicit", async (t) => {
  const f = fixture(t);
  f.state.events = [requested(1, { model: preferred, reasoningLevel: "medium" }), started(2)];
  failure(await f.resolve(), /could not verify.*active-turn/);
  f.state.events.push(accepted(3, "req_active"), event(4, "provider/modelFallback", {}, turn("active")));
  failure(await f.resolve(), /could not verify.*active-turn/);
  f.state.events = [requested(1, { model: preferred, reasoningLevel: "medium" }),
    event(2, "provider/modelFallback", {}), started(3), accepted(4, "req_active")];
  failure(await f.resolve(), /could not verify.*active-turn/);
  f.state.eventReadError = true;
  failure(await f.resolve(), /could not verify.*active-turn/);
  await f.save(claude, "");
  failure(await f.resolve(), /could not verify.*active-turn/);
  await f.save(claude, "high");
  assert.equal(args(await f.resolve()).model, claude);
  f.state.status = "idle";
  await f.clear();
  failure(await f.resolve(), /No active coordinator turn/);
  f.state.status = "active";
  f.state.events = undefined;
  f.state.eventReadError = false;
  f.state.sessionEffort = "";
  failure(await f.resolve(), /no verified session effort/);
  f.state.sessionEffort = "high";
  assert.equal(args(await f.resolve()).reasoningLevel, "high");
});

test("validates exact selected-only values and rejects stale picker entries, ambiguity and unverified effort", async (t) => {
  const f = fixture(t);
  const exact = { ...model(claude, "high"), id: "catalog-row-id" };
  f.state.selectedOnlyModels = [exact];
  f.state.catalog = [model(sol)];
  await f.save(claude, "high");
  assert.equal(args(await f.resolve()).model, claude); // the wire value is .model, not .id
  f.state.catalog.push(model(claude, "high"));
  failure(await f.resolve(), /ambiguous/);
  f.state.selectedOnlyModels = [];
  f.state.selectedCatalog.set(claude, [model(sol)]); // picker still lists Claude; exact lookup no longer does
  failure(await f.resolve(), /Model override.*unavailable/);
  f.state.selectedCatalog.set(claude, [{ ...exact, reasoningDiscovery: "unknown" }]);
  failure(await f.resolve(), /Reasoning override.*not verified/);
  f.state.selectedCatalog.set(claude, [exact]);
  assert.equal(args(await f.resolve()).reasoningLevel, "high");
});

test("settings persist per machine and role, preserve legacy intent and clear effort without validating a retained model", async (t) => {
  const f = fixture(t);
  await f.bb.storage.kv.set("role-override/v1/implementation", { model: claude, effort: "high" });
  assert.deepEqual(await f.read(), saved(claude, "high", true));
  assert.deepEqual(await f.read("implementation", otherHost), saved(claude, "high", true));
  f.state.targetHost = otherHost;
  await assert.rejects(() => f.save(sol, "medium"), /changed machines/);
  await f.save(sol, "medium", "implementation", undefined, otherHost);
  await f.save("", "medium", "review", "openai-codex");
  await f.reload();
  assert.equal(args(await f.resolve()).model, sol);
  f.state.targetHost = hostId;
  assert.equal(args(await f.resolve()).model, claude);
  f.state.connected = false;
  const calls = f.inspection.sdk.callsTo("providers.models").length;
  assert.deepEqual(await f.clear(), { model: claude, effort: "" });
  assert.deepEqual(await f.read(), saved(claude, ""));
  await f.save("", "");
  assert.equal(f.inspection.sdk.callsTo("providers.models").length, calls);
  assert.deepEqual(await f.read(), saved("", ""));
  assert.deepEqual(await f.read("implementation", otherHost), saved(sol, "medium"));
  assert.deepEqual(await f.read("review"), saved("", "medium"));
  f.state.connected = true;
  assert.equal(args(await f.resolve()).model, sol); // reset masks the legacy row
});

test("RPC refuses other providers, invented models, incompatible effort and inactive roles", async (t) => {
  const f = fixture(t);
  await assert.rejects(() => f.behavior.callRpc("save", {
    role: "review", override: { model: claude, effort: "high", provider: "claude-code" }, hostId, environmentId: parent,
  }));
  await assert.rejects(() => f.save("not/a-model", "medium"), /unavailable/);
  await assert.rejects(() => f.save(claude, "max"), /not verified/);
  await assert.rejects(() => f.save("", "medium"), /preview the upstream model/);
  await assert.rejects(() => f.save(claude, "high", "strongest"));
  await f.bb.storage.kv.set(`role-override/v2/${hostId}/implementation`, { model: "--provider", effort: "" });
  assert.deepEqual(await f.read(), { override: null, legacy: false });
  failure(await f.resolve(), /Stored override is invalid/);
});

test("destination readiness, scope, Pi availability and errors are checked without leaking details", async (t) => {
  const f = fixture(t);
  failure(await f.resolve("implementation", parent), /separate BB-managed worktree/);
  failure(await f.resolve("review", worker), /coordinating thread’s environment/);
  failure(await f.resolve("implementation", "./some-path"), /environment ID/);
  failure(await f.resolve("implementation", worker, { ...ctx, threadId: "" }), /coordinating BB thread/);
  f.state.targetProject = "proj_other";
  failure(await f.resolve(), /coordinating thread’s project/);
  f.state.targetProject = ctx.projectId;
  f.state.ready = false;
  failure(await f.resolve(), /active, ready/);
  f.state.ready = true;
  f.state.connected = false;
  failure(await f.resolve(), /missing or disconnected/);
  assert.equal(f.inspection.sdk.callsTo("providers.models").length, 0);
  f.state.connected = true;
  f.state.piAvailable = false;
  failure(await f.resolve(), /Pi provider is unavailable/);
  f.state.modelLoadError = { code: "auth_required", detail: "test-secret-not-to-be-disclosed" };
  assert.doesNotMatch(failure(await f.resolve(), /needs authentication/), /test-secret/);
});

test("missing default and ambiguous Pi routes on non-Pi coordinators are not substituted", async (t) => {
  const f = fixture(t);
  f.state.catalog = [model(claude, "high")];
  failure(await f.resolve(), /Upstream default.*unavailable/);
  f.state.provider = "codex";
  f.state.selectedOnlyModels = [model(sol)];
  failure(await f.resolve(), /single Pi model family/);
  await f.save(claude, "high");
  assert.equal(args(await f.resolve()).provider, "pi");
});

test("skill transport forwards resolver argv verbatim and cannot spawn after a failed resolution", async (t) => {
  const f = fixture(t);
  await f.save(claude, "high");
  const response = await f.resolve();
  const skill = readFileSync(new URL("../skills/pstack-feature/SKILL.md", import.meta.url), "utf8");
  const dispatch = skill.match(/```bash\n( +resolved=\$\([\s\S]+?)```/)?.[1];
  assert.ok(dispatch, "expected the skill’s Bash dispatch example");
  const invoke = (exitCode: number) => spawnSync("bash", ["-c", `
    bb() {
      if [ "$1" = pstack ]; then
        printf '%s\\n' "$RESPONSE"
        return "$RESOLVE_EXIT"
      fi
      printf '%s\\n' "$@"
    }
    export BB_CLI=bb
    target_env=env_worker role=implementation title='Pstack: implement feature' brief='/tmp/worker brief.txt'
    ${dispatch}
  `], { encoding: "utf8", env: { ...process.env, BB_THREAD_ID: ctx.threadId, BB_PROJECT_ID: ctx.projectId,
    RESPONSE: response.stdout, RESOLVE_EXIT: String(exitCode) } });
  const success = invoke(response.exitCode);
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(success.stdout.trimEnd().split("\n"), [
    "thread", "spawn", "--project", ctx.projectId, "--parent-thread", ctx.threadId, "--environment", worker,
    "--provider", "pi", "--model", claude, "--reasoning-level", "high", "--title", "Pstack: implement feature",
    "--prompt-file", "/tmp/worker brief.txt", "--json",
  ]);
  const blocked = invoke(1);
  assert.equal(blocked.status, 1);
  assert.equal(blocked.stdout, "");
});
