"use client";

import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { FileVideo, Loader2, Pause, Play, RefreshCw, Upload, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { UploadProgress } from "@/hooks/use-chunked-upload";
import { extensionOf, formatBytes, formatDuration, formatPercent } from "@/lib/format";

const ACCEPT = ".mp4,.mov,.mxf,.m4v,.mts,.m2ts,.avi,.mkv,.webm,video/*";
const FORMATS = ["MP4", "MOV", "MXF", "MTS", "M2TS", "MKV", "AVI"];

export interface FileInfo {
  name: string;
  size: number;
  type?: string;
}

interface UploadPanelProps {
  file: FileInfo | null;
  progress: UploadProgress;
  onSelect: (file: File) => void;
  onRemove: () => void;
  onPause: () => void;
  onResume: () => void;
  locked: boolean;
}

export function UploadPanel({ file, progress, onSelect, onRemove, onPause, onResume, locked }: UploadPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const pick = () => inputRef.current?.click();
  const handleFiles = (files: FileList | null) => {
    const next = files?.[0];
    if (next) onSelect(next);
  };

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={ACCEPT}
      className="sr-only"
      tabIndex={-1}
      onChange={(e) => {
        handleFiles(e.target.files);
        e.target.value = "";
      }}
    />
  );

  if (!file) {
    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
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
          <p className="text-lg font-medium tracking-tight">{dragging ? "Relâchez pour importer" : "Déposez votre vidéo ici"}</p>
          <p className="text-sm text-muted-foreground">Fichiers de plusieurs dizaines de Go acceptés · envoi par fragments, reprise automatique</p>
        </div>
        <Button size="lg" onClick={pick} className="h-10 px-4 text-sm">
          <FileVideo data-icon="inline-start" />
          Sélectionner une vidéo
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

  const pct = progress.total ? (progress.sent / progress.total) * 100 : 0;
  const uploading = progress.phase === "uploading";
  const analyzing = progress.phase === "analyzing";
  const showBar = uploading || progress.phase === "paused" || analyzing;

  return (
    <div className="rounded-2xl border border-border bg-card">
      {input}
      <div className="flex items-center gap-4 p-4 sm:p-5">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-panel font-mono text-[10px] font-medium text-signal">
          {extensionOf(file.name)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={file.name}>
            {file.name}
          </p>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground tabular">
            {formatBytes(file.size, 2)} · {file.type || `video/${extensionOf(file.name).toLowerCase()}`}
          </p>
        </div>
        {!locked && (
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={pick} className="h-8 text-muted-foreground">
              <RefreshCw data-icon="inline-start" />
              <span className="hidden sm:inline">Remplacer</span>
            </Button>
            <Button variant="ghost" size="icon" onClick={onRemove} aria-label="Supprimer la vidéo" className="text-muted-foreground hover:text-destructive">
              <X />
            </Button>
          </div>
        )}
      </div>

      <AnimatePresence initial={false}>
        {showBar && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.25, 1, 0.5, 1] }}
            className="overflow-hidden"
          >
            <div className="border-t border-hairline px-4 py-4 sm:px-5">
              <div className="mb-2.5 flex items-baseline justify-between gap-3 text-sm">
                <span className="flex items-center gap-2 text-muted-foreground">
                  {analyzing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-signal" /> Analyse FFprobe en cours…
                    </>
                  ) : progress.phase === "paused" ? (
                    "Envoi en pause"
                  ) : (
                    <>
                      <span className="size-1.5 rounded-full bg-signal" />
                      {progress.resumed ? "Reprise de l'envoi" : "Envoi vers le serveur"}
                    </>
                  )}
                </span>
                <span className="font-mono text-sm tabular">{formatPercent(pct)}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ease-linear ${progress.phase === "paused" ? "bg-muted-foreground" : "bg-signal"}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-muted-foreground tabular">
                <span>
                  {formatBytes(progress.sent)} / {formatBytes(progress.total)}
                  {uploading && progress.bytesPerSecond ? ` · ${formatBytes(progress.bytesPerSecond)}/s` : ""}
                  {uploading && progress.eta != null ? ` · reste ${formatDuration(progress.eta)}` : ""}
                </span>
                {uploading && (
                  <Button variant="ghost" size="xs" onClick={onPause} className="text-muted-foreground">
                    <Pause data-icon="inline-start" /> Pause
                  </Button>
                )}
                {progress.phase === "paused" && (
                  <Button variant="outline" size="xs" onClick={onResume}>
                    <Play data-icon="inline-start" /> Reprendre
                  </Button>
                )}
              </div>
              {progress.phase === "paused" && progress.error && <p className="mt-2 text-xs text-warning">{progress.error}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
