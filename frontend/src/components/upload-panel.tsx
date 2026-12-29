"use client";

import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Download, FileVideo, Loader2, Pause, Play, Plus, RotateCcw, Upload, X } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import type { UploadProgress } from "@/hooks/use-chunked-upload";
import { api, type JobSnapshot } from "@/lib/api";
import { extensionOf, formatBytes, formatDuration, formatNumber, formatPercent } from "@/lib/format";

const ACCEPT = ".mp4,.mov,.mxf,.m4v,.mts,.m2ts,.avi,.mkv,.webm,video/*";
const FORMATS = ["MP4", "MOV", "MXF", "MTS", "M2TS", "MKV", "AVI"];

export interface FileInfo {
  name: string;
  size: number;
  type?: string;
}

export interface QueueEntry {
  key: string;
  file: FileInfo;
  upload: UploadProgress | undefined;
  ready: boolean;
  job: JobSnapshot | null;
  jobError: string | null;
}

interface UploadPanelProps {
  entries: QueueEntry[];
  selected: string | null;
  onAdd: (files: File[]) => void;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  onPause: (key: string) => void;
  onResume: (key: string) => void;
}

function Status({ entry }: { entry: QueueEntry }) {
  const { upload, job, ready, jobError } = entry;
  if (job) {
    if (job.status === "completed" && job.result) {
      return (
        <span className="flex items-center gap-1.5 text-success">
          <CheckCircle2 className="size-3.5" /> Terminé
          {job.result.reduction_percent > 0 ? ` · −${formatNumber(job.result.reduction_percent, 1)} %` : ""}
        </span>
      );
    }
    if (job.status === "queued") {
      return (
        <span className="flex items-center gap-1.5 text-warning">
          <Clock className="size-3.5" /> En attente de compression · n° {job.queue_position ?? 1}
        </span>
      );
    }
    return (
      <span className="flex items-center gap-1.5 text-foreground">
        <Loader2 className="size-3.5 animate-spin text-signal" />
        {job.status === "verifying" ? "Vérification…" : `Compression · ${formatPercent(job.progress)}`}
      </span>
    );
  }
  if (jobError) {
    return (
      <span className="flex items-center gap-1.5 text-destructive">
        <AlertTriangle className="size-3.5" /> Compression échouée
      </span>
    );
  }
  if (ready) return <span className="text-muted-foreground">Prête à compresser</span>;
  switch (upload?.phase) {
    case "waiting":
      return <span className="text-muted-foreground">En attente d&apos;envoi</span>;
    case "analyzing":
      return (
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin text-signal" /> Analyse FFprobe…
        </span>
      );
    case "paused":
      return <span className="text-warning">Envoi en pause</span>;
    case "error":
      return (
        <span className="flex items-center gap-1.5 text-destructive">
          <AlertTriangle className="size-3.5" /> Import impossible
        </span>
      );
    default:
      return <span className="text-muted-foreground">{upload?.resumed ? "Reprise de l'envoi" : "Envoi vers le serveur"}</span>;
  }
}

function QueueRow({
  entry,
  active,
  onSelect,
  onRemove,
  onPause,
  onResume,
}: { entry: QueueEntry; active: boolean } & Pick<UploadPanelProps, "onSelect" | "onRemove" | "onPause" | "onResume">) {
  const { key, file, upload, job, ready } = entry;
  const phase = upload?.phase;
  const pct = upload?.total ? (upload.sent / upload.total) * 100 : 0;
  const sending = !ready && (phase === "uploading" || phase === "paused");
  const encoding = job?.status === "encoding";
  const jobActive = job != null && job.status !== "completed";
  const result = job?.status === "completed" ? job.result : null;

  return (
    <li className={`rounded-2xl border transition-colors duration-200 ${active ? "border-signal/50 bg-signal/[0.04]" : "border-border bg-card hover:border-foreground/20"}`}>
      <div className="flex items-center gap-3 p-3 sm:gap-4 sm:p-4">
        <button
          type="button"
          onClick={() => onSelect(key)}
          aria-current={active ? "true" : undefined}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left sm:gap-4"
        >
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-panel font-mono text-[10px] font-medium text-signal">
            {extensionOf(file.name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium" title={file.name}>
              {file.name}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
              <span className="font-mono text-muted-foreground tabular">{formatBytes(file.size, 2)}</span>
              <Status entry={entry} />
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {phase === "uploading" || phase === "waiting" ? (
            <Button variant="ghost" size="icon" onClick={() => onPause(key)} aria-label={`Mettre en pause ${file.name}`} className="text-muted-foreground">
              <Pause />
            </Button>
          ) : null}
          {phase === "paused" && (
            <Button variant="outline" size="icon" onClick={() => onResume(key)} aria-label={`Reprendre ${file.name}`}>
              <Play />
            </Button>
          )}
          {phase === "error" && (
            <Button variant="outline" size="icon" onClick={() => onResume(key)} aria-label={`Réessayer ${file.name}`}>
              <RotateCcw />
            </Button>
          )}
          {result && job && (
            <a
              href={api.downloadUrl(job.id)}
              download={result.download_name}
              aria-label={`Télécharger ${result.download_name}`}
              className={buttonVariants({ variant: "outline", size: "icon", className: "cursor-pointer" })}
            >
              <Download />
            </a>
          )}
          {!jobActive && (
            <Button variant="ghost" size="icon" onClick={() => onRemove(key)} aria-label={`Supprimer ${file.name}`} className="text-muted-foreground hover:text-destructive">
              <X />
            </Button>
          )}
        </div>
      </div>

      {(sending || encoding) && (
        <div className="border-t border-hairline px-3 py-3 sm:px-4">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ease-linear ${phase === "paused" ? "bg-muted-foreground" : "bg-signal"}`}
              style={{ width: `${encoding ? job.progress : pct}%` }}
            />
          </div>
          {sending && upload && (
            <p className="mt-2 font-mono text-xs text-muted-foreground tabular">
              {formatPercent(pct)} · {formatBytes(upload.sent)} / {formatBytes(upload.total)}
              {phase === "uploading" && upload.bytesPerSecond ? ` · ${formatBytes(upload.bytesPerSecond)}/s` : ""}
              {phase === "uploading" && upload.eta != null ? ` · reste ${formatDuration(upload.eta)}` : ""}
            </p>
          )}
        </div>
      )}
      {!ready && upload?.error && <p className="border-t border-hairline px-3 py-2.5 text-xs text-destructive sm:px-4">{upload.error}</p>}
    </li>
  );
}

export function UploadPanel({ entries, selected, onAdd, onSelect, onRemove, onPause, onResume }: UploadPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const pick = () => inputRef.current?.click();
  const handleFiles = (files: FileList | null) => {
    const list = Array.from(files ?? []);
    if (list.length) onAdd(list);
  };
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      handleFiles(e.dataTransfer.files);
    },
  };

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={ACCEPT}
      multiple
      className="sr-only"
      tabIndex={-1}
      onChange={(e) => {
        handleFiles(e.target.files);
        e.target.value = "";
      }}
    />
  );

  if (!entries.length) {
    return (
      <div
        {...dropProps}
        className={`group relative flex min-h-72 flex-col items-center justify-center gap-5 rounded-2xl border border-dashed px-6 py-12 text-center transition-[border-color,background-color] duration-200 sm:min-h-80 ${
          dragging ? "border-signal bg-signal/[0.06]" : "border-foreground/15 bg-panel hover:border-foreground/25"
        }`}
      >
        {input}
        <div
          className={`flex size-14 items-center justify-center rounded-2xl border transition-[transform,border-color,color] duration-200 ${
            dragging ? "-translate-y-1 border-signal/50 text-signal" : "border-border text-muted-foreground"
          }`}
        >
          <Upload className="size-6" strokeWidth={1.6} />
        </div>
        <div className="space-y-1.5">
          <p className="text-lg font-medium tracking-tight">{dragging ? "Relâchez pour importer" : "Déposez une ou plusieurs vidéos ici"}</p>
          <p className="text-sm text-muted-foreground">Fichiers de plusieurs dizaines de Go acceptés · envoi par fragments, reprise automatique</p>
        </div>
        <Button size="lg" onClick={pick} className="h-10 px-4 text-sm">
          <FileVideo data-icon="inline-start" />
          Sélectionner des vidéos
        </Button>
        <div className="flex flex-wrap justify-center gap-1.5">
          {FORMATS.map((format) => (
            <span key={format} className="rounded-md border border-hairline px-1.5 py-0.5 font-mono text-[10px] tracking-wide text-muted-foreground">
              {format}
            </span>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div {...dropProps} className="space-y-2.5">
      {input}
      <ul className="space-y-2.5">
        {entries.map((entry) => (
          <QueueRow
            key={entry.key}
            entry={entry}
            active={entry.key === selected}
            onSelect={onSelect}
            onRemove={onRemove}
            onPause={onPause}
            onResume={onResume}
          />
        ))}
      </ul>
      <button
        type="button"
        onClick={pick}
        className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-3.5 text-sm transition-colors ${
          dragging ? "border-signal bg-signal/[0.06] text-foreground" : "border-foreground/15 text-muted-foreground hover:border-foreground/25 hover:text-foreground"
        }`}
      >
        <Plus className="size-4" />
        {dragging ? "Relâchez pour ajouter" : "Ajouter d'autres vidéos"}
      </button>
    </div>
  );
}
