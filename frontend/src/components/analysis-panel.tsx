"use client";

import { motion } from "framer-motion";
import { AlertTriangle, Camera } from "lucide-react";

import type { VideoAnalysis } from "@/lib/api";
import { formatBitrate, formatBytes, formatFps, formatTimecode, resolutionLabel } from "@/lib/format";

function Readout({ label, value, sub, index }: { label: string; value: string; sub?: string; index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, delay: index * 0.035, ease: [0.25, 1, 0.5, 1] }}
      className="bg-card px-4 py-3.5"
    >
      <dt className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="mt-1.5 font-mono text-[17px] leading-tight font-medium tabular">{value}</dd>
      {sub && <dd className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</dd>}
    </motion.div>
  );
}

function Chip({ children, tone = "default" }: { children: React.ReactNode; tone?: "default" | "signal" }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] ${
        tone === "signal" ? "border-signal/30 bg-signal/[0.07] text-signal" : "border-border bg-panel text-muted-foreground"
      }`}
    >
      {children}
    </span>
  );
}

export function AnalysisPanel({ analysis }: { analysis: VideoAnalysis }) {
  const a = analysis;
  const readouts = [
    { label: "Résolution", value: `${a.width}×${a.height}`, sub: resolutionLabel(a.width, a.height) },
    { label: "Durée", value: formatTimecode(a.duration, a.fps), sub: "HH:MM:SS:FF" },
    { label: "Cadence", value: `${formatFps(a.fps)} i/s`, sub: a.interlaced ? "Entrelacé" : "Progressif" },
    { label: "Codec", value: a.video_codec.toUpperCase(), sub: a.video_profile ?? a.video_codec_long ?? undefined },
    { label: "Taille", value: formatBytes(a.size, 2), sub: a.container.split(",")[0] },
    {
      label: "Débit vidéo",
      value: formatBitrate(a.video_bitrate ?? a.overall_bitrate),
      sub: a.bits_per_pixel != null ? `${a.bits_per_pixel.toFixed(2)} bit/pixel` : undefined,
    },
  ];

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3 lg:grid-cols-6">
        {readouts.map((item, index) => (
          <Readout key={item.label} index={index} {...item} />
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-1.5">
        {a.canon.detected && (
          <Chip tone="signal">
            <Camera className="size-3" /> Source Canon{a.canon.profile_hint ? ` · ${a.canon.profile_hint}` : ""}
          </Chip>
        )}
        {!a.canon.detected && a.canon.profile_hint && <Chip>{a.canon.profile_hint}</Chip>}
        <Chip>
          {a.chroma_subsampling} · {a.bit_depth}-bit
        </Chip>
        <Chip>{a.pix_fmt}</Chip>
        {a.hdr.is_hdr ? (
          <Chip tone="signal">HDR {a.hdr.kind}{a.hdr.has_mastering_metadata ? " · métadonnées mastering" : ""}</Chip>
        ) : (
          a.color_primaries && <Chip>{a.color_primaries}{a.color_transfer ? ` / ${a.color_transfer}` : ""}</Chip>
        )}
        {a.color_range && <Chip>{a.color_range === "pc" ? "Plage complète" : "Plage limitée"}</Chip>}
        {a.audio.length === 0 && <Chip>Sans audio</Chip>}
        {a.audio.map((track) => (
          <Chip key={track.index}>
            {track.codec.replace("pcm_", "PCM ").toUpperCase()}
            {track.bit_depth ? ` ${track.bit_depth}-bit` : ""}
            {track.sample_rate ? ` · ${track.sample_rate / 1000} kHz` : ""}
            {track.channels ? ` · ${track.channels} can.` : ""}
          </Chip>
        ))}
      </div>

      {a.canon.detected && a.canon.signals.length > 0 && (
        <p className="text-xs text-muted-foreground">Détection Canon : {a.canon.signals.join(" · ")}</p>
      )}

      {a.warnings.length > 0 && (
        <ul className="space-y-1.5">
          {a.warnings.map((warning) => (
            <li key={warning} className="flex gap-2 text-sm text-warning">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {warning}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
