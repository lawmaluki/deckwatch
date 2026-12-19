import { cache } from "react";
import { MOCK_INCIDENTS, DATA_REFERENCE_TIME } from "@/lib/data/mock-incidents";
import { BACKEND_URL } from "@/lib/backend";
import { POLL_INTERVAL_MS } from "@/lib/constants";
import type { Incident } from "@/lib/types";

// Single seam for incident data. Everything outside this module (and the
// tests that exercise the mock generator itself) must read incidents through
// getIncidents() (server), useIncidents() (client), or getLiveIncidents()
// (route handlers). A real backend replaces the bodies here without touching
// callers.

// Literal expression so Next inlines it into the client bundle; plain env
// read on the server.
export const USE_API = process.env.NEXT_PUBLIC_DATA_SOURCE === "api";

const IS_SERVER = typeof window === "undefined";

export interface DataSnapshot {
  incidents: Incident[];
  referenceTime: Date;
  /** True once the data came from a poll of /api/incidents. In api mode the
   * snapshot is empty until then; anything that tracks "what was already here"
   * (the alert watcher) must wait for real data. */
  polled: boolean;
}

// Pure: re-anchor the seeded dataset so its newest activity sits at nowMs.
// Data and clock shift by the same delta, so every duration-derived value
// (hoursAgo, withinHours counts, relativeTime strings, trend buckets) is
// exactly equal to mock mode's — the anchor cancels out.
export function shiftIncidents(incidents: Incident[], nowMs: number): Incident[] {
  const delta = nowMs - DATA_REFERENCE_TIME.getTime();
  return incidents.map((i) => ({
    ...i,
    reportedAt: new Date(Date.parse(i.reportedAt) + delta).toISOString(),
  }));
}

// Newest first — the order a feed is read in. Mirrors domain.sort_newest_first
// on the backend (same tie-break on id) so both modes agree exactly. The mock
// generator emits incidents in generation order, not chronological order, so
// without this the newest event lands wherever it happened to be generated.
export function sortNewestFirst(incidents: Incident[]): Incident[] {
  return [...incidents].sort(
    (a, b) =>
      Date.parse(b.reportedAt) - Date.parse(a.reportedAt) ||
      a.id.localeCompare(b.id)
  );
}

// Always-live read for the route handlers: the API simulates a live feed in
// every mode, anchored to the caller's request time.
export function getLiveIncidents(nowMs: number): Incident[] {
  return sortNewestFirst(shiftIncidents(MOCK_INCIDENTS, nowMs));
}

const MOCK_SNAPSHOT: DataSnapshot = {
  incidents: sortNewestFirst(MOCK_INCIDENTS),
  referenceTime: DATA_REFERENCE_TIME,
  polled: false,
};

function liveSnapshot(nowMs: number): DataSnapshot {
  return { incidents: getLiveIncidents(nowMs), referenceTime: new Date(nowMs), polled: false };
}

/** What a browser in api mode holds until its first poll returns: nothing,
 * rather than the sample set passed off as collected reporting. One object, so
 * the server render and hydration agree on it. */
export const PENDING_SNAPSHOT: DataSnapshot = {
  incidents: [],
  referenceTime: new Date(),
  polled: false,
};

// Client (api mode): the one mutable snapshot; advanced atomically by the useIncidents poll. Keeping incidents
// and referenceTime in one object keeps global-clock readers (stats/format)
// coherent with polled data.
let clientSnapshot: DataSnapshot | null = null;

// Memoized per request: getReferenceTime() (via getDataSnapshot) is a sync
// default-param dependency of hoursAgo/relativeTime/dailyTrend, so a single
// server render can call it many times. Without caching, each call reads a
// fresh Date.now(), and a page like the dashboard — which reads it directly
// for "data as of" *and* indirectly through dailyTrend()/relativeTime() for
// every listed incident — could see those calls straddle a minute boundary
// and render inconsistent text, which Next then flags as a hydration
// mismatch on top of the JSON, before there's even a client to hydrate
// against.
const getRequestNowMs = cache((): number => Date.now());

export function getDataSnapshot(): DataSnapshot {
  if (!USE_API) return MOCK_SNAPSHOT;
  if (IS_SERVER) return liveSnapshot(getRequestNowMs());
  clientSnapshot ??= PENDING_SNAPSHOT;
  return clientSnapshot;
}

/** Seeds the browser's store with the snapshot the home page was rendered
 * with (components/data/IncidentsBootstrap). Never replaces newer data: going
 * back to the home page must not undo a poll. */
export function primeClientSnapshot(snapshot: DataSnapshot): void {
  if (IS_SERVER || !snapshot.polled) return;
  if (clientSnapshot?.polled && clientSnapshot.referenceTime >= snapshot.referenceTime) return;
  clientSnapshot = snapshot;
}

// Called by the useIncidents poll (client, api mode).
export function replaceClientSnapshot(next: DataSnapshot): void {
  clientSnapshot = next;
}

// Server-rendered pages (dashboard, counties, county detail) read through
// here, not through useIncidents()/getDataSnapshot() — those exist to keep
// the client map's SSR and hydration snapshots identical, which server
// pages don't need. So this talks to the real backend directly, and filters
// to live incidents on success (matching the map's default).
//
// There is deliberately no seed fallback once a backend is configured: an
// unreachable backend renders an empty page rather than passing the seeded
// sample set off as collected reporting. The seed exists to keep local
// development populated, and a spun-down instance is exactly when a silent
// substitution would be least visible and most misleading.
//
// Wrapped in React's cache() so every getIncidents() call within one request
// shares a single fetch. Without this, Next can invoke a dynamic page's
// server component more than once per request (e.g. an aborted prerender
// attempt before the connection()-forced dynamic render), and since the
// ingest cron is writing continuously, two independent no-store fetches
// moments apart can return different data — producing a hydration mismatch
// between what got embedded in the HTML and what the client expects.
const fetchBackendIncidents = cache(async (): Promise<Incident[] | null> => {
  if (!BACKEND_URL) return null;
  try {
    // Shared across requests for the length of one poll. Every navigation used
    // to block on an uncached round trip to the API — which on a free instance
    // that has spun down is the better part of a minute — to recompute
    // aggregates over data the cron only moves hourly. Caching past
    // the poll would be pointless: nothing here can be fresher than that.
    const res = await fetch(`${BACKEND_URL}/incidents`, {
      next: { revalidate: POLL_INTERVAL_MS / 1000 },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { results: Incident[] };
    return body.results;
  } catch (err) {
    console.error("getIncidents: backend fetch failed, rendering empty", err);
    return null;
  }
});

export interface IncidentsRead {
  incidents: Incident[];
  /** The backend could not be reached. Distinguishes "nothing has been
   * collected" from "we cannot see what was collected" — without it an
   * outage reads as a country with no incidents, which is its own untruth. */
  unavailable: boolean;
}

export async function readIncidents(): Promise<IncidentsRead> {
  // BACKEND_URL, not USE_API, is what makes the seed inappropriate here.
  // `api` mode without a backend is a valid local setup — the /api routes
  // serve the seed themselves — and there the seed is the intended source.
  if (IS_SERVER && USE_API && BACKEND_URL) {
    const backend = await fetchBackendIncidents();
    if (!backend) return { incidents: [], unavailable: true };
    // Sorted again rather than trusted: server pages slice this for "recent"
    // lists, so the ordering guarantee should not depend on the backend's.
    return { incidents: sortNewestFirst(backend.filter((i) => i.isLive)), unavailable: false };
  }
  return { incidents: getDataSnapshot().incidents, unavailable: false };
}

export async function getIncidents(): Promise<Incident[]> {
  return (await readIncidents()).incidents;
}

// Synchronous snapshot for the client path (useIncidents only).
export function getIncidentsSnapshot(): Incident[] {
  return getDataSnapshot().incidents;
}

// Centralized clock: fixed while on mock data so SSR/client renders match;
// live (paired with shifted data) in api mode.
export function getReferenceTime(): Date {
  // The server needs only the clock. Going through getDataSnapshot() there
  // rebuilt and re-sorted the sample set on every call, and the stats helpers
  // call this once per incident.
  if (USE_API && IS_SERVER) return new Date(getRequestNowMs());
  return getDataSnapshot().referenceTime;
}
