import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { ResolutionError } from "./roles.ts";

type Threads = BbPluginApi["sdk"]["threads"];

export async function activeTurnExecution(threads: Threads, threadId: string, signal?: AbortSignal) {
  // Match BB's latest root turn, not an embedded child, the last completed
  // turn, or the execution options for a queued/steering request.
  const completed = new Set<string>();
  const fallback = new Set<string>();
  const accepted = new Map<string, string>();
  let latestSessionFallback = 0;
  let openingRequest: string | undefined;
  let beforeSeq: string | undefined;
  try {
    scan: for (let page = 0; page < 10; page++) {
      const events = await threads.events.list({ threadId, order: "desc", beforeSeq, limit: "100", signal,
        types: ["turn/started", "turn/completed", "turn/input/accepted", "client/turn/requested", "provider/modelFallback"],
      });
      for (const event of events) {
        if (event.type === "provider/modelFallback" && event.scope.kind === "thread") {
          latestSessionFallback = Math.max(latestSessionFallback, event.seq);
        }
        if (openingRequest !== undefined) {
          if (event.type !== "client/turn/requested" || event.data.requestId !== openingRequest) continue;
          const { target, execution } = event.data;
          if (latestSessionFallback > event.seq || target.kind === "steer" ||
            (target.kind === "auto" && target.expectedTurnId !== null)) break scan;
          if (execution) return execution;
          break scan;
        }
        if (event.scope.kind !== "turn") continue;
        const { turnId } = event.scope;
        if (event.type === "turn/completed") completed.add(turnId);
        if (event.type === "provider/modelFallback") fallback.add(turnId);
        if (event.type === "turn/input/accepted") accepted.set(turnId, event.data.clientRequestId);
        if (event.type === "turn/started" && event.data.parentToolCallId == null) {
          // BB persists the opening request before turn/started, and links it
          // with the first acceptance on that turn. A fallback leaves the
          // actual execution settings unverified.
          openingRequest = accepted.get(turnId);
          if (!openingRequest || completed.has(turnId) || fallback.has(turnId)) break scan;
        }
      }
      if (events.length < 100) break;
      beforeSeq = String(events[events.length - 1].seq);
    }
  } catch {
    signal?.throwIfAborted();
  }
  throw new ResolutionError("BB could not verify the coordinator’s active-turn execution settings. Set the required model and/or effort overrides in Pstack settings, then resolve again.");
}
