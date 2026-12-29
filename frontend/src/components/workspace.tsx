"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Copy, Layers, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AnalysisPanel } from "@/components/analysis-panel";
import { ProgressPanel } from "@/components/progress-panel";
import { ResultsPanel } from "@/components/results-panel";
import { SettingsPanel } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { UploadPanel, type FileInfo, type QueueEntry } from "@/components/upload-panel";
import { fingerprint, useUploadQueue } from "@/hooks/use-chunked-upload";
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

const SESSION_KEY = "svc-batch";
const EASE = [0.25, 1, 0.5, 1] as const;
const STEPS = ["Import", "Analyse", "Réglages", "Compression", "Résultat"];

interface Item {
  key: string;
  file: FileInfo;
  analysis: AnalyzeResponse | null;
  settings: CompressionSettings | null;
  job: JobSnapshot | null;
  jobError: string | null;
}

interface StoredItem {
  videoId: string;
  jobId: string | null;
  file: FileInfo;
  settings: CompressionSettings | null;
}

function defaultSettings(result: AnalyzeResponse): CompressionSettings {
  return {
    video_id: result.video_id,
    profile: result.recommended_profile,
    codec: null,
    crf: null,
    speed: null,
    encoder: "software",
    pixel_format: "preserve",
    audio: "copy",
    quality_check: "sampled",
  };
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

type Connection = ReturnType<typeof useCompressionJob>["connection"];

/** Follows one job even while another video is displayed. */
function JobTracker({
  itemKey,
  initial,
  onUpdate,
}: {
  itemKey: string;
  initial: JobSnapshot;
  onUpdate: (key: string, job: JobSnapshot, connection: Connection) => void;
}) {
  const { snapshot, connection } = useCompressionJob(initial.id, initial);
  useEffect(() => {
    if (snapshot) onUpdate(itemKey, snapshot, connection);
  }, [itemKey, snapshot, connection, onUpdate]);
  return null;
}

export function Workspace() {
  const [items, setItems] = useState<Item[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [connections, setConnections] = useState<Record<string, Connection>>({});
  const [plan, setPlan] = useState<{ videoId: string; plan: CompressionPlan | null; error: string | null } | null>(null);
  const [starting, setStarting] = useState(false);
  const [restored, setRestored] = useState(false);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const jobRef = useRef<HTMLDivElement>(null);

  const update = useCallback((key: string, change: (item: Item) => Partial<Item>) => {
    setItems((all) => all.map((item) => (item.key === key ? { ...item, ...change(item) } : item)));
  }, []);

  const handleAnalysis = useCallback(
    (key: string, result: AnalyzeResponse) => {
      update(key, () => ({ analysis: result, settings: defaultSettings(result) }));
    },
    [update],
  );

  const uploads = useUploadQueue(handleAnalysis);

  useEffect(() => {
    api.system().then(setSystem).catch(() => undefined);
  }, []);

  // Restore after a reload: the server keeps the files, the browser only lost the ids.
  useEffect(() => {
    let cancelled = false;
    let stored: StoredItem[] = [];
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "[]") as StoredItem[];
      stored = parsed.filter((entry, index) => parsed.findIndex((e) => e.videoId === entry.videoId) === index);
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
    }
    Promise.all(
      stored.map(async (entry): Promise<Item | null> => {
        try {
          const analysis = await api.analyze(entry.videoId);
          const job = entry.jobId ? await api.status(entry.jobId).catch(() => null) : null;
          const failed = job?.status === "failed";
          return {
            key: entry.videoId,
            file: entry.file,
            analysis,
            settings: entry.settings ?? defaultSettings(analysis),
            job: job && !failed && job.status !== "cancelled" ? job : null,
            jobError: failed ? job?.error ?? "La compression a échoué." : null,
          };
        } catch {
          return null;
        }
      }),
    ).then((list) => {
      if (cancelled) return;
      const kept = list.filter((item): item is Item => item != null);
      if (kept.length) {
        setItems((all) => [...kept.filter((k) => !all.some((i) => i.analysis?.video_id === k.key)), ...all]);
        setSelectedKey((current) => current ?? kept[0].key);
      }
      setRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const storedJson = JSON.stringify(
    items
      .filter((item) => item.analysis)
      .map((item): StoredItem => ({
        videoId: item.analysis!.video_id,
        jobId: item.job?.id ?? null,
        file: item.file,
        settings: item.settings,
      })),
  );
  useEffect(() => {
    if (restored) sessionStorage.setItem(SESSION_KEY, storedJson);
  }, [restored, storedJson]);

  const uploading = Object.values(uploads.uploads).some((u) => u.phase === "uploading" || u.phase === "waiting");
  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  const selected = items.find((item) => item.key === selectedKey) ?? items[0] ?? null;
  const analysis = selected?.analysis ?? null;
  const settings = selected?.settings ?? null;
  const job = selected?.job ?? null;

  useEffect(() => {
    if (!settings || job) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const next = await api.preview(settings);
        if (current) setPlan({ videoId: settings.video_id, plan: next, error: null });
      } catch (error) {
        if (current) setPlan({ videoId: settings.video_id, plan: null, error: error instanceof Error ? error.message : "Plan indisponible." });
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [settings, job]);

  const currentPlan = plan && settings && plan.videoId === settings.video_id ? plan : null;

  const addFiles = (files: File[]) => {
    const known = new Set(items.map((item) => item.key));
    const added: Item[] = [];
    for (const file of files) {
      const key = fingerprint(file);
      if (known.has(key)) {
        toast("Vidéo déjà dans la liste", { description: file.name });
        continue;
      }
      known.add(key);
      added.push({ key, file: { name: file.name, size: file.size, type: file.type }, analysis: null, settings: null, job: null, jobError: null });
      uploads.add(key, file);
    }
    if (!added.length) return;
    setItems((all) => [...all, ...added]);
    setSelectedKey((current) => current ?? added[0].key);
  };

  const removeItem = async (key: string) => {
    const item = items.find((i) => i.key === key);
    if (!item) return;
    const rest = items.filter((i) => i.key !== key);
    setItems((all) => all.filter((i) => i.key !== key));
    if (selected?.key === key) setSelectedKey(rest[0]?.key ?? null);
    const tracked = uploads.uploads[key]?.videoId;
    await uploads.remove(key);
    const id = item.analysis?.video_id;
    if (id && id !== tracked) await api.deleteVideo(id).catch(() => undefined);
  };

  const startItems = async (targets: Item[]) => {
    if (!targets.length) return;
    setStarting(true);
    let started = 0;
    for (const item of targets) {
      if (!item.settings) continue;
      update(item.key, () => ({ jobError: null }));
      try {
        const snapshot = await api.start(item.settings);
        update(item.key, () => ({ job: snapshot }));
        started += 1;
      } catch (error) {
        const message = error instanceof ApiError ? error.message : "Impossible de démarrer la compression.";
        update(item.key, () => ({ jobError: message }));
        toast.error(item.file.name, { description: message });
      }
    }
    setStarting(false);
    if (targets.length > 1 && started) {
      toast(`${started} vidéo${started > 1 ? "s" : ""} en file de compression`, { description: "Elles sont traitées l'une après l'autre." });
    }
    if (started && targets.some((t) => t.key === selected?.key)) {
      setTimeout(() => jobRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 320);
    }
  };

  const onJobUpdate = useCallback(
    (key: string, next: JobSnapshot, connection: Connection) => {
      setConnections((all) => (all[next.id] === connection ? all : { ...all, [next.id]: connection }));
      if (next.status === "cancelled" || next.status === "failed") {
        setItems((all) =>
          all.map((item) =>
            item.key === key && item.job?.id === next.id
              ? { ...item, job: null, jobError: next.status === "failed" ? next.error ?? "La compression a échoué." : null }
              : item,
          ),
        );
        if (next.status === "cancelled") {
          toast("Compression annulée", { id: next.id, description: "Le fichier partiel a été supprimé, l'original est conservé." });
        }
        return;
      }
      setItems((all) => all.map((item) => (item.key === key && item.job?.id === next.id && item.job !== next ? { ...item, job: next } : item)));
    },
    [],
  );

  const retry = () => {
    if (!selected) return;
    update(selected.key, () => ({ job: null, jobError: null }));
    setTimeout(() => settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  const pending = items.filter((item) => item.analysis && item.settings && !item.job);
  const others = pending.filter((item) => item.key !== selected?.key);

  const applyToOthers = () => {
    if (!settings) return;
    for (const item of others) {
      update(item.key, (current) => ({ settings: { ...settings, video_id: current.analysis!.video_id } }));
    }
    toast("Réglages appliqués aux autres vidéos");
  };

  const phase = selected ? uploads.uploads[selected.key]?.phase : undefined;
  const currentStep = job ? (job.status === "completed" ? 4 : 3) : analysis ? 2 : phase === "analyzing" ? 1 : 0;
  const hardwareCodecs = (system?.hardware_encoders ?? []).map((h) => h.codec) as Codec[];
  const effectiveCodec = settings && analysis ? settings.codec ?? analysis.profiles.find((p) => p.id === settings.profile)?.codec ?? "hevc" : "hevc";
  const hardwareName = system?.hardware_encoders.find((h) => h.codec === effectiveCodec)?.vendor ?? null;
  const totalSize = items.reduce((sum, item) => sum + item.file.size, 0);
  const entries: QueueEntry[] = items.map((item) => ({
    key: item.key,
    file: item.file,
    upload: uploads.uploads[item.key],
    ready: item.analysis != null,
    job: item.job,
    jobError: item.jobError,
  }));
  const batch = items.length > 1;

  return (
    <MotionConfig reducedMotion="user">
      {items.map((item) =>
        item.job ? <JobTracker key={item.job.id} itemKey={item.key} initial={item.job} onUpdate={onJobUpdate} /> : null,
      )}
      <div className="space-y-10">
        <Stepper current={currentStep} />

        <Section
          step={1}
          title="Import"
          aside={
            items.length ? (
              <span className="font-mono text-xs text-muted-foreground">
                {items.length} vidéo{items.length > 1 ? "s" : ""} · {formatBytes(totalSize, 2)}
              </span>
            ) : undefined
          }
        >
          <UploadPanel
            entries={entries}
            selected={selected?.key ?? null}
            onAdd={addFiles}
            onSelect={setSelectedKey}
            onRemove={removeItem}
            onPause={uploads.pause}
            onResume={uploads.resume}
          />
          {batch && pending.length > 0 && (
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-panel px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                Sélectionnez une vidéo pour voir son analyse et ses réglages.
              </p>
              <Button onClick={() => startItems(pending)} disabled={starting} className="shrink-0">
                {starting ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Layers data-icon="inline-start" />}
                Tout compresser ({pending.length})
              </Button>
            </div>
          )}
        </Section>

        <AnimatePresence mode="popLayout">
          {analysis && (
            <Section
              key={analysis.video_id}
              step={2}
              title="Analyse de la source"
              aside={batch && selected ? <span className="truncate font-mono text-xs text-muted-foreground">{selected.file.name}</span> : undefined}
            >
              <AnalysisPanel analysis={analysis.analysis} />
            </Section>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {selected && analysis && settings && !job && (
            <div key={`settings-${analysis.video_id}`} ref={settingsRef} className="scroll-mt-20">
              <Section
                step={3}
                title="Profil de compression"
                aside={
                  others.length ? (
                    <Button variant="outline" size="sm" onClick={applyToOthers}>
                      <Copy data-icon="inline-start" />
                      Appliquer aux autres
                    </Button>
                  ) : undefined
                }
              >
                <SettingsPanel
                  analysis={analysis}
                  settings={settings}
                  onChange={(changes) => update(selected.key, (item) => ({ settings: item.settings ? { ...item.settings, ...changes } : item.settings }))}
                  plan={currentPlan?.plan ?? null}
                  planError={currentPlan?.error ?? null}
                  hardwareCodecs={hardwareCodecs}
                  hardwareName={hardwareName}
                />
                {selected.jobError && (
                  <div className="flex gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                    <span>
                      <span className="font-medium">La compression précédente a échoué.</span> {selected.jobError}
                    </span>
                  </div>
                )}
                <div className="flex flex-col items-stretch gap-3 border-t border-hairline pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    L&apos;original n&apos;est jamais modifié ni supprimé avant la validation du résultat.
                  </p>
                  <Button
                    size="lg"
                    onClick={() => startItems([selected])}
                    disabled={starting || !!currentPlan?.error}
                    className="h-12 px-6 text-[15px] font-semibold"
                  >
                    {starting ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
                    Compresser la vidéo
                    {!starting && <ArrowRight data-icon="inline-end" />}
                  </Button>
                </div>
              </Section>
            </div>
          )}
          {selected && analysis && job && (
            <div key={job.id} ref={jobRef} className="scroll-mt-20">
              {job.status === "completed" && job.result ? (
                <Section step={5} title="Résultat">
                  <ResultsPanel
                    jobId={job.id}
                    result={job.result}
                    analysis={analysis.analysis}
                    onRetry={retry}
                    onNewVideo={() => removeItem(selected.key)}
                    newVideoLabel={batch ? "Retirer cette vidéo" : undefined}
                  />
                </Section>
              ) : (
                <Section step={4} title="Compression">
                  <ProgressPanel
                    job={job}
                    fps={analysis.analysis.fps}
                    connection={connections[job.id] ?? "closed"}
                    onCancel={async () => {
                      await api.cancel(job.id);
                    }}
                  />
                </Section>
              )}
            </div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
