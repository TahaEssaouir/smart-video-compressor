"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AnalysisPanel } from "@/components/analysis-panel";
import { ProgressPanel } from "@/components/progress-panel";
import { ResultsPanel } from "@/components/results-panel";
import { SettingsPanel } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { UploadPanel, type FileInfo } from "@/components/upload-panel";
import { useChunkedUpload } from "@/hooks/use-chunked-upload";
import { useCompressionJob } from "@/hooks/use-compression-job";
import {
  ApiError,
  api,
  type AnalyzeResponse,
  type Codec,
  type CompressionPlan,
  type CompressionSettings,
  type JobSnapshot,
  type SystemInfo,
} from "@/lib/api";
import { formatBytes } from "@/lib/format";

const SESSION_KEY = "svc-session";
const EASE = [0.25, 1, 0.5, 1] as const;
const STEPS = ["Import", "Analyse", "Réglages", "Compression", "Résultat"];

interface StoredSession {
  videoId: string;
  jobId: string | null;
  file: FileInfo;
}

function Section({ step, title, children, aside }: { step: number; title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <motion.section
      layout="position"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6, transition: { duration: 0.16 } }}
      transition={{ duration: 0.26, ease: EASE }}
      className="space-y-4"
    >
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="flex items-baseline gap-3 text-lg font-semibold tracking-tight">
          <span className="font-mono text-xs font-medium text-signal">{String(step).padStart(2, "0")}</span>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </motion.section>
  );
}

function Stepper({ current }: { current: number }) {
  return (
    <ol className="flex items-center gap-2 overflow-x-auto pb-1 text-xs sm:gap-3">
      {STEPS.map((label, index) => {
        const state = index < current ? "done" : index === current ? "active" : "todo";
        return (
          <li key={label} className="flex shrink-0 items-center gap-2 sm:gap-3">
            <span
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors duration-300 ${
                state === "active"
                  ? "border-signal/50 text-foreground"
                  : state === "done"
                    ? "border-border text-muted-foreground"
                    : "border-transparent text-muted-foreground/60"
              }`}
            >
              <span className={`font-mono ${state === "active" ? "text-signal" : ""}`}>{String(index + 1).padStart(2, "0")}</span>
              {label}
            </span>
            {index < STEPS.length - 1 && <span className="h-px w-3 bg-border sm:w-6" />}
          </li>
        );
      })}
    </ol>
  );
}

function JobView({
  initial,
  analysis,
  onEnded,
  onRetry,
  onNewVideo,
}: {
  initial: JobSnapshot;
  analysis: AnalyzeResponse;
  onEnded: (job: JobSnapshot) => void;
  onRetry: () => void;
  onNewVideo: () => void;
}) {
  const { snapshot, connection } = useCompressionJob(initial.id, initial);
  const job = snapshot ?? initial;
  const ended = useRef(false);

  useEffect(() => {
    if (!ended.current && (job.status === "failed" || job.status === "cancelled")) {
      ended.current = true;
      onEnded(job);
    }
  }, [job, onEnded]);

  if (job.status === "completed" && job.result) {
    return (
      <Section step={5} title="Résultat">
        <ResultsPanel jobId={job.id} result={job.result} analysis={analysis.analysis} onRetry={onRetry} onNewVideo={onNewVideo} />
      </Section>
    );
  }
  return (
    <Section step={4} title="Compression">
      <ProgressPanel
        job={job}
        fps={analysis.analysis.fps}
        connection={connection}
        onCancel={async () => {
          await api.cancel(job.id);
        }}
      />
    </Section>
  );
}

export function Workspace() {
  const [file, setFile] = useState<FileInfo | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [settings, setSettings] = useState<CompressionSettings | null>(null);
  const [plan, setPlan] = useState<CompressionPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const jobRef = useRef<HTMLDivElement>(null);

  const handleAnalysis = useCallback((result: AnalyzeResponse) => {
    setAnalysis(result);
    setSettings({
      video_id: result.video_id,
      profile: result.recommended_profile,
      codec: null,
      crf: null,
      speed: null,
      encoder: "software",
      pixel_format: "preserve",
      audio: "copy",
      quality_check: "sampled",
    });
  }, []);

  const upload = useChunkedUpload(handleAnalysis);

  useEffect(() => {
    api.system().then(setSystem).catch(() => undefined);
  }, []);

  // Restore after a reload: the server keeps the files, the browser only lost the ids.
  useEffect(() => {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw) as StoredSession;
    (async () => {
      try {
        const restored = await api.analyze(stored.videoId);
        setFile(stored.file);
        handleAnalysis(restored);
        if (stored.jobId) setJob(await api.status(stored.jobId));
      } catch {
        sessionStorage.removeItem(SESSION_KEY);
      }
    })();
  }, [handleAnalysis]);

  useEffect(() => {
    if (analysis && file) {
      const stored: StoredSession = { videoId: analysis.video_id, jobId: job?.id ?? null, file: { name: file.name, size: file.size, type: file.type } };
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(stored));
    }
  }, [analysis, file, job?.id]);

  useEffect(() => {
    if (upload.progress.phase !== "uploading") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [upload.progress.phase]);

  useEffect(() => {
    if (!settings || job) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const next = await api.preview(settings);
        if (current) {
          setPlan(next);
          setPlanError(null);
        }
      } catch (error) {
        if (current) setPlanError(error instanceof Error ? error.message : "Plan indisponible.");
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [settings, job]);

  const clearAll = useCallback(() => {
    sessionStorage.removeItem(SESSION_KEY);
    setFile(null);
    setAnalysis(null);
    setSettings(null);
    setPlan(null);
    setJob(null);
    setJobError(null);
  }, []);

  const removeVideo = useCallback(async () => {
    const id = analysis?.video_id;
    await upload.reset(true);
    if (id) await api.deleteVideo(id).catch(() => undefined);
    clearAll();
  }, [analysis?.video_id, clearAll, upload]);

  const selectFile = useCallback(
    async (next: File) => {
      if (file) await removeVideo();
      setFile(next);
      upload.start(next);
    },
    [file, removeVideo, upload],
  );

  const startCompression = async () => {
    if (!settings) return;
    setStarting(true);
    setJobError(null);
    try {
      const snapshot = await api.start(settings);
      setJob(snapshot);
      setTimeout(() => jobRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 320);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : "Impossible de démarrer la compression.";
      setJobError(message);
      toast.error(message);
    } finally {
      setStarting(false);
    }
  };

  const onJobEnded = useCallback((ended: JobSnapshot) => {
    setJob(null);
    if (ended.status === "cancelled") {
      toast("Compression annulée", { description: "Le fichier partiel a été supprimé, l'original est conservé." });
    } else {
      setJobError(ended.error ?? "La compression a échoué.");
    }
  }, []);

  const retry = useCallback(() => {
    setJob(null);
    setJobError(null);
    setTimeout(() => settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, []);

  const phase = upload.progress.phase;
  const jobActive = job != null && job.status !== "completed";
  const currentStep = job ? (job.status === "completed" ? 4 : 3) : analysis ? 2 : phase === "analyzing" ? 1 : 0;
  const hardwareCodecs = (system?.hardware_encoders ?? []).map((h) => h.codec) as Codec[];
  const effectiveCodec = settings && analysis ? settings.codec ?? analysis.profiles.find((p) => p.id === settings.profile)?.codec ?? "hevc" : "hevc";
  const hardwareName = system?.hardware_encoders.find((h) => h.codec === effectiveCodec)?.vendor ?? null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-10">
        <Stepper current={currentStep} />

        <Section
          step={1}
          title="Import"
          aside={file && analysis ? <span className="font-mono text-xs text-muted-foreground">{formatBytes(file.size, 2)} sur le serveur</span> : undefined}
        >
          <UploadPanel
            file={file}
            progress={upload.progress}
            onSelect={selectFile}
            onRemove={removeVideo}
            onPause={upload.pause}
            onResume={upload.resume}
            locked={jobActive}
          />
          {phase === "error" && upload.progress.error && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              <span className="flex gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {upload.progress.error}
              </span>
              <Button variant="outline" size="sm" onClick={removeVideo}>
                Choisir un autre fichier
              </Button>
            </div>
          )}
        </Section>

        <AnimatePresence mode="popLayout">
          {analysis && (
            <Section key="analysis" step={2} title="Analyse de la source">
              <AnalysisPanel analysis={analysis.analysis} />
            </Section>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {analysis && settings && !job && (
            <div key="settings" ref={settingsRef} className="scroll-mt-20">
              <Section step={3} title="Profil de compression">
                <SettingsPanel
                  analysis={analysis}
                  settings={settings}
                  onChange={(patch) => setSettings((s) => (s ? { ...s, ...patch } : s))}
                  plan={plan}
                  planError={planError}
                  hardwareCodecs={hardwareCodecs}
                  hardwareName={hardwareName}
                />
                {jobError && (
                  <div className="flex gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                    <span>
                      <span className="font-medium">La compression précédente a échoué.</span> {jobError}
                    </span>
                  </div>
                )}
                <div className="flex flex-col items-stretch gap-3 border-t border-hairline pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    L&apos;original n&apos;est jamais modifié ni supprimé avant la validation du résultat.
                  </p>
                  <Button size="lg" onClick={startCompression} disabled={starting || !!planError} className="h-12 px-6 text-[15px] font-semibold">
                    {starting ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
                    Compresser la vidéo
                    {!starting && <ArrowRight data-icon="inline-end" />}
                  </Button>
                </div>
              </Section>
            </div>
          )}
          {analysis && job && (
            <div key={job.id} ref={jobRef} className="scroll-mt-20">
              <JobView initial={job} analysis={analysis} onEnded={onJobEnded} onRetry={retry} onNewVideo={removeVideo} />
            </div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
