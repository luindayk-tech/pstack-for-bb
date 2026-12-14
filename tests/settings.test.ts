import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createFakePluginHost, makeHostResponse, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { chooseFamily, defaultModel, getModel, piDefaults, type CatalogModel } from "../roles.ts";

const implementation = "env_worker";
const review = "env_parent";
const ctx = { threadId: "thr_parent", projectId: "proj_test" };
const sol = "openai-codex/gpt-6.1-sol";
const claude = "anthropic/claude-opus-5-5";

const model = (id: string, effort = "medium"): CatalogModel => ({
  id, model: id, displayName: id, routeProviderId: id.split("/")[0],
  reasoningDiscovery: "known", supportedReasoningEfforts: [{ reasoningEffort: effort }],
});

function fixture(t: TestContext) {
  let host = createFakePluginHost();
  t.after(() => host.harness.lifecycle.dispose());
  const state = {
    ready: true, connected: true, piAvailable: true, provider: "pi", sessionModel: "openai-codex/gpt-6.2-sol",
    sessionEffort: "medium", targetProject: ctx.projectId, catalog: [model(sol), model(claude, "high")],
    modelLoadError: null as null | { code: string; detail: string }, selectedOnlyModels: [] as CatalogModel[],
  };
  function stub({ sdk }: typeof host.harness) {
    sdk.stub("threads.get", async () => makeThreadResponse({ id: ctx.threadId, projectId: ctx.projectId, providerId: state.provider, environmentId: review }));
    sdk.stub("threads.defaultExecutionOptions", async () => ({ model: state.sessionModel, reasoningLevel: state.sessionEffort }));
    sdk.stub("environments.get", async ({ environmentId }: { environmentId: string }) => ({
      id: environmentId, projectId: state.targetProject, hostId: "host_test", status: state.ready ? "ready" : "error",
      lifecycle: { phase: "active" }, managed: true, isWorktree: environmentId === implementation,
    }));
    sdk.stub("hosts.get", async () => ({ ...makeHostResponse({ status: state.connected ? "connected" : "disconnected" }), lifecycle: { phase: "active" } }));
    sdk.stub("providers.models", async () => ({
      providers: [{ id: "pi", available: state.piAvailable }, { id: "codex", available: true }],
      models: state.catalog, modelLoadError: state.modelLoadError, selectedOnlyModels: state.selectedOnlyModels,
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
    read: (role = "implementation") => host.harness.behavior.callRpc("read", { role }),
    save: (model: string, effort: string, role = "implementation", previewFamily?: string) => host.harness.behavior.callRpc("save", {
      role, override: { model, effort }, environmentId: role === "review" ? review : implementation, previewFamily,
    }),
    resolve: (role = "implementation", env = role === "review" ? review : implementation, context = ctx) =>
      host.harness.behavior.runCli(["resolve", "--role", role, "--environment", env, "--json"], context),
  };
}

function args(result: { exitCode: number; stdout?: string; stderr?: string }) {
  assert.equal(result.exitCode, 0, result.stderr);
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

test("upstream roles keep distinct tiers and require a determinate family", () => {
  assert.equal(defaultModel("implementation", "anthropic"), "anthropic/claude-sonnet-5-5");
  assert.equal(defaultModel("review", "anthropic"), claude);
  assert.equal(piDefaults["openai-codex"].strongest, "openai-codex/gpt-6-astra");
  assert.equal(chooseFamily("openai-codex/another-model", [model(claude)]), "openai-codex");
  assert.equal(chooseFamily(null, [model(claude)]), "anthropic");
  assert.equal(chooseFamily("other/model", [model("other/model")]), "anthropic");
  assert.throws(() => chooseFamily(null, [model(claude), model(sol)]), /single Pi model family/);
  assert.throws(() => chooseFamily(undefined, [model(claude)]), /single Pi model family/);
  assert.throws(() => getModel([model(sol), model(sol)], sol, true), /ambiguous/);
});

test("defaults resolve both roles against their exact targets and explicitly pass session effort", async (t) => {
  const f = fixture(t);
  for (const [role, environmentId] of [["implementation", implementation], ["review", review]]) {
    const result = args(await f.resolve(role));
    assert.deepEqual(result, {
      provider: "pi", model: sol, reasoningLevel: "medium", environmentId,
      projectId: ctx.projectId, parentThreadId: ctx.threadId,
      args: ["--provider", "pi", "--model", sol, "--reasoning-level", "medium"],
    });
  }
  assert.deepEqual(f.inspection.sdk.callsTo("providers.models").map(([input]) => {
    const { environmentId, providerId, preferCached } = input as Record<string, unknown>;
    return { environmentId, providerId, preferCached };
  }), [implementation, review].map((environmentId) => ({ environmentId, providerId: "pi", preferCached: false })));
  assert.equal(f.inspection.sdk.callsTo("threads.spawn").length, 0);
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
    "thread", "spawn", "--project", ctx.projectId, "--parent-thread", ctx.threadId, "--environment", implementation,
    "--provider", "pi", "--model", claude, "--reasoning-level", "high", "--title", "Pstack: implement feature",
    "--prompt-file", "/tmp/worker brief.txt", "--json",
  ]);
  const blocked = invoke(1);
  assert.equal(blocked.status, 1);
  assert.equal(blocked.stdout, "");
});

test("settings save through the UI RPC, persist across plugin reload and reset independently", async (t) => {
  const f = fixture(t);
  await f.save(claude, "high");
  await f.save("", "medium", "review", "openai-codex");
  assert.deepEqual(await f.read(), { model: claude, effort: "high" });
  assert.deepEqual(await f.read("review"), { model: "", effort: "medium" });
  await f.reload();
  assert.deepEqual(await f.read(), { model: claude, effort: "high" });
  assert.deepEqual(args(await f.resolve()).args, ["--provider", "pi", "--model", claude, "--reasoning-level", "high"]);
  f.state.sessionEffort = "high";
  const reviewer = args(await f.resolve("review"));
  assert.equal(reviewer.model, sol);
  assert.equal(reviewer.reasoningLevel, "medium");
  f.state.sessionEffort = "medium";
  f.state.catalog = [model(sol)];
  failure(await f.resolve(), /Model override.*unavailable/);
  f.state.connected = false;
  await f.behavior.callRpc("save", { role: "implementation", override: { model: "", effort: "" } });
  assert.deepEqual(await f.read(), { model: "", effort: "" });
  assert.deepEqual(await f.read("review"), { model: "", effort: "medium" });
  f.state.connected = true;
  assert.equal(args(await f.resolve()).model, sol);
});

test("RPC neither accepts another provider nor saves fabricated or unverified choices", async (t) => {
  const f = fixture(t);
  await assert.rejects(() => f.behavior.callRpc("save", {
    role: "review", override: { model: claude, effort: "high", provider: "claude-code" }, environmentId: review,
  }));
  await assert.rejects(() => f.save("not/a-model", "medium"), /unavailable/);
  await assert.rejects(() => f.save(claude, "max"), /not verified/);
  await assert.rejects(() => f.save("", "medium"), /preview the upstream model/);
  await assert.rejects(() => f.save(claude, "high", "strongest"));
  assert.deepEqual(await f.read(), { model: "", effort: "" });
});

test("fails closed on unavailable defaults, retired models and ambiguous routing", async (t) => {
  const f = fixture(t);
  f.state.selectedOnlyModels = [model(sol)];
  f.state.catalog = [model(claude)];
  failure(await f.resolve(), /Upstream default.*unavailable/);
  f.state.provider = "codex";
  f.state.catalog = [model(claude, "high"), model(sol)];
  failure(await f.resolve(), /single Pi model family/);
  await f.save(claude, "high");
  assert.equal(args(await f.resolve()).provider, "pi");
});

test("fails closed on missing session effort, changed effort capability and invalid storage", async (t) => {
  const f = fixture(t);
  f.state.sessionEffort = "max";
  failure(await f.resolve(), /Session effort.*not verified/);
  f.state.sessionEffort = "";
  failure(await f.resolve(), /no known session effort/);
  await f.save(claude, "");
  f.state.sessionEffort = "high";
  assert.equal(args(await f.resolve()).reasoningLevel, "high");
  await f.save(sol, "medium");
  f.state.catalog[0].reasoningDiscovery = "unknown";
  failure(await f.resolve(), /Reasoning override.*not verified/);
  await f.bb.storage.kv.set("role-override/v1/implementation", { model: "--provider", effort: "" });
  assert.equal(await f.read(), null);
  failure(await f.resolve(), /Stored override is invalid/);
});

test("destination readiness, scope, Pi availability and errors are checked without leaking details", async (t) => {
  const f = fixture(t);
  failure(await f.resolve("implementation", review), /separate BB-managed worktree/);
  failure(await f.resolve("review", implementation), /coordinating thread’s environment/);
  failure(await f.resolve("implementation", "./some-path"), /environment ID/);
  failure(await f.resolve("implementation", implementation, { ...ctx, threadId: "" }), /coordinating BB thread/);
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
