"use client";

import { useContext, useSyncExternalStore } from "react";
import { IncidentsBootstrapContext } from "@/components/data/IncidentsBootstrap";
import {
  getDataSnapshot,
  PENDING_SNAPSHOT,
  replaceClientSnapshot,
  USE_API,
} from "@/lib/incidents-source";
import type { Incident } from "@/lib/types";
import { POLL_INTERVAL_MS } from "@/lib/constants";
import { wantsBackgroundAlerts } from "@/lib/alerts";
import { useAppStore } from "@/store/useAppStore";

// Module-scoped poller shared by every component using this hook: one
// interval and one in-flight request total, not one per consumer.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

// Nothing is on screen until the first poll lands, so a failed one is retried
// soon instead of a whole interval later. Capped: errors are not edge-cached,
// and an outage should not turn every open tab into a stream of requests.
const FIRST_LOAD_RETRY_MS = 15_000;
let retriesLeft = 2;

function retryFirstLoad(): void {
  if (getDataSnapshot().polled || retriesLeft === 0) return;
  retriesLeft -= 1;
  setTimeout(() => void refresh(), FIRST_LOAD_RETRY_MS);
}

async function refresh(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("/api/incidents");
    if (!res.ok) {
      retryFirstLoad();
      return; // keep last good snapshot
    }
    const body = (await res.json()) as { asOf: string; results: Incident[] };
    // Incidents and clock advance atomically so duration math stays coherent.
    replaceClientSnapshot({
      incidents: body.results,
      referenceTime: new Date(body.asOf),
      polled: true,
    });
    listeners.forEach((l) => l());
  } catch {
    // Network failure: keep last good snapshot. Error surfacing comes with
    // real data.
    retryFirstLoad();
  } finally {
    inFlight = false;
  }
}

// Polling stops while the tab is hidden: a map left open in a background tab
// all day used to re-download every incident on every tick, for no reader.
// Coming back to the tab refreshes at once if the data is due, then resumes.
// The exception is a reader waiting on desktop notifications, who is only
// reached while the tab is hidden (see wantsBackgroundAlerts).
let lastRefreshAt = 0;

function keepPollingWhileHidden(): boolean {
  const { notifications, savedRoutes } = useAppStore.getState();
  const permission = typeof Notification === "undefined" ? null : Notification.permission;
  return wantsBackgroundAlerts(notifications, savedRoutes.some((r) => r.alerts), permission);
}

function startTimer(): void {
  if (timer !== null) return;
  // Data that came with the page counts as a read, so the home page does not
  // download the list a second time unless its cached copy has gone stale.
  const { polled, referenceTime } = getDataSnapshot();
  if (polled) lastRefreshAt = Math.max(lastRefreshAt, referenceTime.getTime());
  if (Date.now() - lastRefreshAt >= POLL_INTERVAL_MS) {
    lastRefreshAt = Date.now();
    void refresh();
  }
  timer = setInterval(() => {
    lastRefreshAt = Date.now();
    void refresh();
  }, POLL_INTERVAL_MS);
}

function stopTimer(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function onVisibilityChange(): void {
  if (document.hidden) {
    if (!keepPollingWhileHidden()) stopTimer();
  } else if (listeners.size > 0) startTimer();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (USE_API && listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (!document.hidden || keepPollingWhileHidden()) startTimer();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopTimer();
    }
  };
}

export interface IncidentsResult {
  incidents: Incident[];
  referenceTime: Date;
  polled: boolean;
}

// Client adapter over the incidents-source seam. Mock mode returns the fixed
// deterministic snapshot with no fetching. In api mode it is read from
// /api/incidents and then every POLL_INTERVAL_MS. The server renders the home
// page with the list it was given and everything else empty, so hydration
// matches.
export function useIncidents(): IncidentsResult {
  const bootstrap = useContext(IncidentsBootstrapContext);
  return useSyncExternalStore(
    subscribe,
    getDataSnapshot,
    () => bootstrap ?? (USE_API ? PENDING_SNAPSHOT : getDataSnapshot())
  );
}
