"use client";

import dynamic from "next/dynamic";
import type { HeatPoint } from "@/lib/heat-points";

const MiniHeatmapInner = dynamic(() => import("@/components/map/MiniHeatmapInner"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse rounded-xl bg-surface" />,
});

export function MiniHeatmap({
  incidents,
  center,
  zoom,
  minZoom,
  maxZoom,
}: {
  incidents: HeatPoint[];
  center?: [number, number];
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
}) {
  return (
    <MiniHeatmapInner
      incidents={incidents}
      center={center}
      zoom={zoom}
      minZoom={minZoom}
      maxZoom={maxZoom}
    />
  );
}
