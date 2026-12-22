"use client";

import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { api, type QualitySample } from "@/lib/api";
import { formatClock, formatNumber } from "@/lib/format";

interface FrameCompareProps {
  jobId: string;
  samples: QualitySample[];
  width: number;
  height: number;
  hdr: boolean;
}

export function FrameCompare({ jobId, samples, width, height, hdr }: FrameCompareProps) {
  const [index, setIndex] = useState(samples[0]?.frame_index ?? 0);
  const [position, setPosition] = useState(50);
  const [actualSize, setActualSize] = useState(false);
  if (!samples.length) return null;

  const original = api.frameUrl(jobId, index, "original");
  const compressed = api.frameUrl(jobId, index, "compressed");
  const slider = (
    <input
      type="range"
      min={0}
      max={100}
      step={0.5}
      value={position}
      onChange={(e) => setPosition(Number(e.target.value))}
      aria-label="Position du comparateur original / compressé"
      className={
        actualSize
          ? "w-full cursor-ew-resize accent-[var(--signal)]"
          : "absolute inset-0 z-10 size-full cursor-ew-resize opacity-0"
      }
    />
  );

  const frames = (
    <div className="relative select-none" style={actualSize ? { width, height } : { aspectRatio: `${width} / ${height}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={compressed} alt="Image compressée" className="absolute inset-0 size-full object-contain" draggable={false} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={original}
        alt="Image originale"
        className="absolute inset-0 size-full object-contain"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        draggable={false}
      />
      <div className="pointer-events-none absolute inset-y-0 w-px bg-signal" style={{ left: `${position}%` }}>
        <div className="absolute top-1/2 left-1/2 flex h-8 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-0.5 rounded-md border border-signal/60 bg-background/90">
          <span className="h-3 w-px bg-signal" />
          <span className="h-3 w-px bg-signal" />
        </div>
      </div>
      <span className="pointer-events-none absolute top-3 left-3 rounded bg-background/80 px-1.5 py-0.5 font-mono text-[10px] tracking-wide uppercase">
        Original
      </span>
      <span className="pointer-events-none absolute top-3 right-3 rounded bg-background/80 px-1.5 py-0.5 font-mono text-[10px] tracking-wide text-signal uppercase">
        Compressé
      </span>
      {!actualSize && slider}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Images comparées" className="flex flex-wrap gap-1.5">
          {samples.map((sample) => (
            <button
              key={sample.frame_index}
              type="button"
              role="tab"
              aria-selected={sample.frame_index === index}
              onClick={() => setIndex(sample.frame_index)}
              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] tabular transition-colors ${
                sample.frame_index === index ? "border-signal/50 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {formatClock(sample.frame_time)}
              {sample.vmaf != null && <span className="ml-1.5 text-muted-foreground">VMAF {formatNumber(sample.vmaf, 1)}</span>}
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" onClick={() => setActualSize((v) => !v)}>
          {actualSize ? <Minimize2 data-icon="inline-start" /> : <Maximize2 data-icon="inline-start" />}
          {actualSize ? "Ajuster" : "Taille réelle (100 %)"}
        </Button>
      </div>

      <div className={`overflow-auto rounded-xl border border-border bg-black ${actualSize ? "max-h-[70vh]" : ""}`}>{frames}</div>
      {actualSize && slider}
      <p className="text-xs text-muted-foreground">
        Captures PNG sans perte extraites au même instant dans les deux fichiers. Faites glisser le curseur et passez en taille réelle pour inspecter les détails fins (peau, cheveux, aplats sombres).
        {hdr && " Source HDR : les captures sont affichées sans conversion de tonalité, elles paraissent donc ternes dans les deux cas."}
      </p>
    </div>
  );
}
