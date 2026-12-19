import type { Metadata } from "next";
import { MapExperience } from "@/components/map/MapExperience";
import { IncidentsBootstrap } from "@/components/data/IncidentsBootstrap";
import { BACKEND_URL } from "@/lib/backend";
import { readIncidents, USE_API } from "@/lib/incidents-source";

export const metadata: Metadata = {
  // Absolute, because the root layout's title template does not apply to the
  // page in its own segment — left as a bare string this rendered
  // "Live Incident Map" with no brand on the most-shared page of the site.
  title: { absolute: "Deckwatch Kenya — Live Incident Map" },
  description:
    "Live map of reported incidents across Kenya's 47 counties — crime, accidents, flooding, fire and unrest, with verification scoring on every report.",
};

export default async function Home() {
  const map = (
    <div className="h-full w-full">
      <MapExperience />
    </div>
  );
  // The one page sent with the incidents already in it, so the front door opens
  // on a populated map. It costs over 1 MB of HTML, which is why no other page
  // does this; they start empty and read /api/incidents.
  if (!USE_API || !BACKEND_URL) return map;
  const { incidents, unavailable } = await readIncidents();
  return (
    <IncidentsBootstrap incidents={incidents} asOf={new Date().toISOString()} available={!unavailable}>
      {map}
    </IncidentsBootstrap>
  );
}
