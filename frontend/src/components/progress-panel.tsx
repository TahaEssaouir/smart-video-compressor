"use client";

import { useState } from "react";
import { Loader2, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { JobSnapshot } from "@/lib/api";
import { formatBytes, formatClock, formatDuration, formatNumber, formatTimecode } from "@/lib/format";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{label}</div>
      <div className="mt-1 font-mono text-[15px] tabular">{value}</div>
    </div>
  );
}

interface ProgressPanelProps {
  job: JobSnapshot;
  fps: number;
  connection: "live" | "polling" | "closed";
  onCancel: () => Promise<void>;
}

export function ProgressPanel({ job, fps, connection, onCancel }: ProgressPanelProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const verifying = job.status === "verifying";
  const queued = job.status === "queued";
  const pct = verifying ? 100 : job.progress;

  const cancel = async () => {
    setCancelling(true);
    try {
      await onCancel();
    } finally {
      setCancelling(false);
      setConfirmOpen(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <div className="p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              {queued ? (
                <span className="size-2 rounded-full bg-warning" />
              ) : verifying ? (
                <Loader2 className="size-3.5 animate-spin text-signal" />
              ) : (
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-signal/60 motion-reduce:hidden" />
                  <span className="relative inline-flex size-2 rounded-full bg-signal" />
                </span>
              )}
              <span aria-live="polite">
                {queued ? `En file d'attente — position ${job.queue_position ?? 1}` : job.stage}
              </span>
            </div>
            <div className="mt-2 font-mono text-5xl font-medium tracking-tight tabular sm:text-6xl">
              {formatNumber(pct, 1)}
              <span className="ml-1 text-2xl text-muted-foreground">%</span>
            </div>
          </div>
          <Button variant="outline" onClick={() => setConfirmOpen(true)} disabled={cancelling} className="h-9">
            <Square data-icon="inline-start" className="fill-current" />
            Annuler
          </Button>
        </div>

        <div
          className="relative mt-5 h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct)}
          aria-label="Progression de la compression"
        >
          <div className="h-full rounded-full bg-signal transition-[width] duration-500 ease-linear" style={{ width: `${pct}%` }} />
          {verifying && <div className="absolute inset-0 animate-pulse bg-foreground/10" />}
        </div>

        <div className="mt-2.5 flex justify-between font-mono text-xs text-muted-foreground tabular">
          <span>{formatTimecode(job.out_time, fps)}</span>
          <span>{formatTimecode(job.duration, fps)}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-px border-t border-border bg-border sm:grid-cols-5">
        <Stat label="Écoulé" value={formatClock(job.elapsed)} />
        <Stat label="Restant" value={verifying ? "vérification" : job.eta != null ? formatDuration(job.eta) : "—"} />
        <Stat label="Vitesse" value={job.speed ? `${formatNumber(job.speed, 2)}×` : "—"} />
        <Stat label="Images/s" value={job.encode_fps ? formatNumber(job.encode_fps, 1) : "—"} />
        <Stat label="Taille produite" value={job.current_size ? formatBytes(job.current_size) : "—"} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-5 py-3 text-xs text-muted-foreground sm:px-6">
        <span className="font-mono">
          {job.plan.encoder_label} · {job.plan.rate_control_label} · {job.plan.pix_fmt}
        </span>
        <span>{connection === "live" ? "Suivi en direct (WebSocket)" : connection === "polling" ? "Reconnexion… suivi par requêtes" : ""}</span>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Annuler la compression ?</DialogTitle>
            <DialogDescription>
              FFmpeg sera arrêté et le fichier partiel supprimé. Votre vidéo originale reste sur le serveur : vous pourrez relancer avec un autre profil.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Continuer</DialogClose>
            <Button variant="destructive" onClick={cancel} disabled={cancelling}>
              {cancelling && <Loader2 className="animate-spin" data-icon="inline-start" />}
              Arrêter l&apos;encodage
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
