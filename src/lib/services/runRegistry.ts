// Keeps an evaluation run alive independently of the browser connection.
//
// The run used to execute *inside* the SSE stream, with the request's
// AbortSignal wired into the cancel check — so a refresh, a tab close, or a
// flaky network read as "cancel this run". Here the execution is owned by this
// module instead: streams attach to it and detach from it, and only the
// explicit Cancel button (which flips STATUS_CD to 'CANCELLING' in the DB) stops
// it. A reconnecting client is replayed everything it missed.

import type { RunEvent } from "@/lib/types";
import { withRunSignal } from "@/lib/runSignal";
import type { Emit } from "./flow";

type Listener = (e: RunEvent) => void;

export const TERMINAL_EVENTS = ["DONE", "FAILED", "CANCELLED"] as const;

export function isTerminalEvent(e: RunEvent): boolean {
  return (TERMINAL_EVENTS as readonly string[]).includes(e.event);
}

interface LiveRun {
  /** The RUNNING event, replayed first so a reattaching client knows the total. */
  running: RunEvent | null;
  /** Latest event per result row, in first-seen order. SCORE overwrites the
   * case's earlier ANSWER, so this stays bounded by case count rather than
   * growing with every event — and replaying it rebuilds the table exactly. */
  cases: Map<number, RunEvent>;
  /** Set once the run ends; replayed last so the client closes its stream. */
  terminal: RunEvent | null;
  listeners: Set<Listener>;
  /** Cuts whatever this run has on the wire. Cancel aborts it so the stop is
   * felt at once instead of after the current call's timeout. */
  ctrl: AbortController;
  /** exec has returned. The entry then only lingers for replay (KEEP_AFTER_FINISH_MS). */
  ended: boolean;
}

// Module scope: one map per server process, shared by every request that lands
// on it. Runs do not survive a server restart — see the orphan handling in
// flow.ts, which fails such a run rather than silently re-running its cases.
const runs = new Map<number, LiveRun>();

/** How long a finished run stays attachable, so a client that reconnects just
 * after the end still gets its terminal event instead of a dead stream. */
const KEEP_AFTER_FINISH_MS = 60_000;

export function isLive(runId: number): boolean {
  return runs.has(runId);
}

/** Still executing — registered and not yet ended. Unlike ``isLive`` this is
 * false during the KEEP_AFTER_FINISH_MS replay window after the run ends. */
export function isExecuting(runId: number): boolean {
  const live = runs.get(runId);
  return !!live && !live.ended && live.terminal === null;
}

/**
 * Cut this run's in-flight work immediately. The DB flag ('CANCELLING') is only
 * read between cases, so on its own a cancel waits out whatever call is already
 * open — up to the full response timeout. Aborting ends that call now; the run
 * loop sees the signal on the very next check and finishes as CANCELLED.
 *
 * Returns false when the run is not executing in this process (already
 * finished, or lost to a restart) — there is nothing to abort.
 */
export function abortRun(runId: number): boolean {
  const live = runs.get(runId);
  if (!live) return false;
  live.ctrl.abort();
  return true;
}

/**
 * Begin executing ``runId`` in the background. Returns false when a run is
 * already registered under that id (a second stream must attach, not re-run).
 */
export function startRun(
  runId: number,
  exec: (emit: Emit, signal: AbortSignal) => Promise<void>,
): boolean {
  // 끝난 실행이 replay 용으로 남아 있는 동안 같은 id 로 다시 시작하면(제자리
  // 재실행을 연달아 누른 경우) 그 자리를 새 실행이 차지한다. 막아 두면 두 번째
  // 재실행이 아예 돌지 않고, 스트림은 지난 실행을 replay 하거나 PENDING 에 멈춘다.
  const prev = runs.get(runId);
  if (prev && !prev.ended) return false;
  const live: LiveRun = {
    running: null,
    cases: new Map(),
    terminal: null,
    listeners: new Set(),
    ctrl: new AbortController(),
    ended: false,
  };
  runs.set(runId, live);

  const emit: Emit = (e) => {
    if (e.event === "ANSWER" || e.event === "SCORE") live.cases.set(e.result.ragas_result_id, e);
    else if (e.event === "RUNNING") live.running = e;
    else live.terminal = e;
    // Copy: a listener may unsubscribe itself on the terminal event.
    for (const l of [...live.listeners]) {
      try {
        l(e);
      } catch {
        /* one bad listener must not stop the run */
      }
    }
  };

  // The scope wraps the whole execution, so every fetch made anywhere inside it
  // — agent, judge LLM, embeddings — sees this run's signal without each layer
  // having to pass it along.
  void withRunSignal(live.ctrl.signal, () => exec(emit, live.ctrl.signal))
    .catch(() => {
      /* executeRun records its own failures; nothing to add here */
    })
    .finally(() => {
      live.ended = true;
      // 그사이 같은 id 로 새 실행이 들어왔으면 그 항목은 건드리지 않는다.
      const t = setTimeout(() => { if (runs.get(runId) === live) runs.delete(runId); }, KEEP_AFTER_FINISH_MS);
      // Don't hold the process open just to expire a map entry.
      (t as unknown as { unref?: () => void }).unref?.();
    });
  return true;
}

/**
 * Attach ``listener`` to a live run, replaying everything emitted so far
 * (RUNNING → each case → terminal) before any new event. Returns an unsubscribe
 * function, or null when nothing is registered under ``runId``.
 *
 * The replay runs synchronously inside this call, so no event can slip between
 * the replay and the subscription.
 */
export function subscribe(runId: number, listener: Listener): (() => void) | null {
  const live = runs.get(runId);
  if (!live) return null;
  live.listeners.add(listener);
  if (live.running) listener(live.running);
  for (const e of live.cases.values()) listener(e);
  if (live.terminal) listener(live.terminal);
  return () => live.listeners.delete(listener);
}
