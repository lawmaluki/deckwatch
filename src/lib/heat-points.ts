import type { Incident } from "@/lib/types";

/** All a heat layer reads. Server pages send only this to the browser: whole
 * incidents put over 1 MB into every dashboard render. */
export type HeatPoint = Pick<Incident, "lat" | "lng" | "severity">;

export function toHeatPoints(incidents: Incident[]): HeatPoint[] {
  return incidents.map(({ lat, lng, severity }) => ({ lat, lng, severity }));
}
