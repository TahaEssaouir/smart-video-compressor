"use client";

import { useEffect, useState } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "framer-motion";
import { Check, Download, RotateCcw, Upload, X } from "lucide-react";

import { FrameCompare } from "@/components/frame-compare";
import { Button, buttonVariants } from "@/components/ui/button";
import { api, type CompressionResult, type VideoAnalysis } from "@/lib/api";
import { formatBytes, formatDuration, formatFps, formatNumber } from "@/lib/format";

const EASE = [0.25, 1, 0.5, 1] as const;

function SizeComparison({ result }: { result: CompressionResult }) {
  const reduce = useReducedMotion();
  const ratio = Math.max(result.final_size / result.original_size, 0.004);
  const grew = result.final_size > result.original_size;
  const counter = useMotionValue(0);
  const text = useTransform(counter, (v) => formatNumber(v, 1));

  useEffect(() => {
    const controls = animate(counter, Math.abs(result.reduction_percent), {
      duration: reduce ? 0 : 1,
      delay: reduce ? 0 : 0.15,
      ease: EASE,
    });
    return () => controls.stop();
  }, [counter, reduce, result.reduction_percent]);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <p className="text-sm text-muted-foreground">{grew ? "Le fichier a grossi" : "Réduction de taille"}</p>
          <p className="font-mono text-6xl font-medium tracking-tight tabular sm:text-7xl">
            {grew ? "+" : "−"}
            <motion.span>{text}</motion.span>
            <span className="ml-1 text-3xl text-muted-foreground">%</span>
          </p>
        </div>
        <p className="pb-2 text-right text-sm text-muted-foreground">
          <span className="font-mono text-lg text-success tabular">{formatBytes(result.saved_bytes)}</span>
          <br />
          d&apos;espace libéré
        </p>
      </div>

      <div className="mt-6 space-y-3">
        <div>
          <div className="mb-1.5 flex justify-between font-mono text-xs text-muted-foreground tabular">
            <span>Original</span>
            <span>{formatBytes(result.original_size, 2)}</span>
          </div>
          <div className="h-3 rounded-full bg-foreground/25" />
        </div>
        <div>
          <div className="mb-1.5 flex justify-between font-mono text-xs tabular">
            <span className="text-signal">Compressé</span>
            <span>{formatBytes(result.final_size, 2)}</span>
          </div>
          <div className="hatch relative h-3 overflow-hidden rounded-full">
            <motion.div
              className="h-full rounded-full bg-signal"
              initial={{ width: "100%" }}
              animate={{ width: `${Math.min(ratio, 1) * 100}%` }}
              transition={{ duration: reduce ? 0 : 1, delay: reduce ? 0 : 0.15, ease: EASE }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const LEVEL_STYLE = {
  excellent: "text-success border-success/30 bg-success/[0.06]",
  good: "text-success border-success/25 bg-success/[0.04]",
  fair: "text-warning border-warning/30 bg-warning/[0.06]",
  poor: "text-destructive border-destructive/30 bg-destructive/[0.06]",
} as const;

function QualityCard({ result }: { result: CompressionResult }) {
  const q = result.quality;
  const style = q.verdict_level ? LEVEL_STYLE[q.verdict_level] : "text-muted-foreground border-border bg-panel";
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <h3 className="text-[13px] font-medium">Qualité mesurée</h3>
      <div className="mt-4 grid grid-cols-3 gap-4">
        <div>
          <div className="text-[11px] tracking-wide text-muted-foreground uppercase">VMAF moyen</div>
          <div className="mt-1 font-mono text-2xl tabular">{q.vmaf_mean != null ? formatNumber(q.vmaf_mean, 1) : "—"}</div>
        </div>
        <div>
          <div className="text-[11px] tracking-wide text-muted-foreground uppercase">VMAF min.</div>
          <div className="mt-1 font-mono text-2xl tabular">{q.vmaf_min != null ? formatNumber(q.vmaf_min, 1) : "—"}</div>
        </div>
        <div>
          <div className="text-[11px] tracking-wide text-muted-foreground uppercase">SSIM</div>
          <div className="mt-1 font-mono text-2xl tabular">{q.ssim_mean != null ? formatNumber(q.ssim_mean, 4) : "—"}</div>
        </div>
      </div>
      {q.verdict && <p className={`mt-4 rounded-lg border px-3 py-2 text-sm ${style}`}>{q.verdict}</p>}
      {q.error && <p className="mt-2 text-sm text-warning">{q.error}</p>}
      <p className="mt-3 text-xs text-pretty text-muted-foreground">
        {q.mode === "off"
          ? "Aucune mesure objective n'a été effectuée."
          : `Mesuré sur ${formatNumber(q.measured_seconds, 0)} s ${q.mode === "full" ? "(vidéo entière)" : `réparties en ${q.samples.length} segment(s)`}. VMAF ≥ 95 : différence très rarement perceptible. Un score reste un indicateur : validez avec la comparaison visuelle.`}
      </p>
    </div>
  );
}

function ChecksCard({ result }: { result: CompressionResult }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <h3 className="text-[13px] font-medium">Vérifications du fichier</h3>
      <ul className="mt-3 space-y-2">
        {result.checks.map((check) => (
          <li key={check.label} className="flex items-start gap-2.5 text-sm">
            <span
              className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full ${
                check.ok ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive"
              }`}
            >
              {check.ok ? <Check className="size-3" strokeWidth={3} /> : <X className="size-3" strokeWidth={3} />}
            </span>
            <span className="min-w-0">
              <span className="font-medium">{check.label}</span>
              <span className="text-muted-foreground"> — {check.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ResultsPanelProps {
  jobId: string;
  result: CompressionResult;
  analysis: VideoAnalysis;
  onRetry: () => void;
  onNewVideo: () => void;
  newVideoLabel?: string;
}

export function ResultsPanel({ jobId, result, analysis, onRetry, onNewVideo, newVideoLabel = "Nouvelle vidéo" }: ResultsPanelProps) {
  const [downloadStarted, setDownloadStarted] = useState(result.downloaded);
  const stats = [
    { label: "Taille originale", value: formatBytes(result.original_size, 2) },
    { label: "Taille finale", value: formatBytes(result.final_size, 2) },
    { label: "Espace économisé", value: formatBytes(result.saved_bytes, 2) },
    { label: "Réduction", value: `${formatNumber(result.reduction_percent, 1)} %` },
    { label: "Codec final", value: result.codec, sub: result.encoder_label },
    { label: "Résolution", value: `${result.width}×${result.height}`, sub: `${formatFps(result.fps)} i/s · ${result.pix_fmt}` },
    { label: "Durée de compression", value: formatDuration(result.encode_seconds), sub: `+ ${formatDuration(result.verify_seconds)} de vérification` },
    { label: "Conteneur", value: result.container, sub: result.download_name },
  ];

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-border bg-card p-5 sm:p-7">
        <SizeComparison result={result} />

        <div className="mt-7 flex flex-col gap-3 border-t border-hairline pt-6 sm:flex-row sm:items-center">
          <a
            href={api.downloadUrl(jobId)}
            download={result.download_name}
            onClick={() => setDownloadStarted(true)}
            className={buttonVariants({ size: "lg", className: "h-12 cursor-pointer px-6 text-[15px] font-semibold" })}
          >
            <Download data-icon="inline-start" className="size-5" />
            Télécharger la vidéo
          </a>
          <Button variant="outline" size="lg" className="h-12 px-4" onClick={onRetry}>
            <RotateCcw data-icon="inline-start" />
            Recompresser avec un autre profil
          </Button>
          <Button variant="ghost" size="lg" className="h-12 px-4 text-muted-foreground sm:ml-auto" onClick={onNewVideo}>
            <Upload data-icon="inline-start" />
            {newVideoLabel}
          </Button>
        </div>
        {downloadStarted && (
          <p className="mt-3 text-sm text-muted-foreground">
            Téléchargement lancé ({formatBytes(result.final_size)}). Une fois transféré, le fichier compressé est supprimé du serveur après 30 minutes ; l&apos;original reste disponible pour un autre essai jusqu&apos;à expiration de la session.
          </p>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border lg:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="bg-card px-4 py-3.5">
            <dt className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{stat.label}</dt>
            <dd className="mt-1.5 font-mono text-[15px] font-medium tabular">{stat.value}</dd>
            {stat.sub && <dd className="mt-0.5 truncate text-xs text-muted-foreground" title={stat.sub}>{stat.sub}</dd>}
          </div>
        ))}
      </dl>

      <div className="grid gap-5 lg:grid-cols-2">
        <QualityCard result={result} />
        <ChecksCard result={result} />
      </div>

      {result.quality.samples.length > 0 && (
        <div className="rounded-2xl border border-border bg-card p-5">
          <h3 className="mb-3 text-[13px] font-medium">Comparaison visuelle</h3>
          <FrameCompare jobId={jobId} samples={result.quality.samples} width={result.width} height={result.height} hdr={analysis.hdr.is_hdr} />
        </div>
      )}
    </div>
  );
}
