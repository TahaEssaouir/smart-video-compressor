"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { API_URL, ApiError, api, authHeaders, notifyUnauthorized, type AnalyzeResponse, type UploadState } from "@/lib/api";

export type UploadPhase = "waiting" | "uploading" | "paused" | "analyzing" | "done" | "error";

export interface UploadProgress {
  phase: UploadPhase;
  sent: number;
  total: number;
  bytesPerSecond: number | null;
  eta: number | null;
  resumed: boolean;
  error: string | null;
  videoId: string | null;
}

const STORAGE_PREFIX = "svc-upload:";
const MAX_RETRIES = 6;
const MAX_PARALLEL = 2;

export const fingerprint = (file: File) => `${STORAGE_PREFIX}${file.name}:${file.size}:${file.lastModified}`;

interface ChunkResult {
  received: number;
}

function putChunk(
  id: string,
  offset: number,
  blob: Blob,
  onProgress: (loaded: number) => void,
  register: (xhr: XMLHttpRequest) => void,
): Promise<ChunkResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    xhr.open("PUT", `${API_URL}/api/videos/${id}/chunks?offset=${offset}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    for (const [name, value] of Object.entries(authHeaders())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () => {
      let body: { received?: number; detail?: unknown } = {};
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {
        /* non-JSON error page */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ received: body.received ?? offset + blob.size });
        return;
      }
      if (xhr.status === 401) notifyUnauthorized();
      const detail = body.detail as { received?: number; message?: string } | string | undefined;
      if (xhr.status === 409 && detail && typeof detail === "object" && typeof detail.received === "number") {
        resolve({ received: detail.received });
        return;
      }
      const message = typeof detail === "string" ? detail : detail?.message ?? `Erreur ${xhr.status}`;
      reject(new ApiError(message, xhr.status, detail));
    };
    xhr.onerror = () => reject(new ApiError("Connexion interrompue pendant l'envoi.", 0));
    xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
    xhr.send(blob);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

interface Task {
  key: string;
  file: File;
  videoId: string | null;
  xhr: XMLHttpRequest | null;
  run: number;
  running: boolean;
  samples: { t: number; bytes: number }[];
}

/** Uploads several files, a couple at a time, each with its own resumable session. */
export function useUploadQueue(onComplete: (key: string, analysis: AnalyzeResponse) => void) {
  const [uploads, setUploads] = useState<Record<string, UploadProgress>>({});
  const tasks = useRef(new Map<string, Task>());
  const waiting = useRef<string[]>([]);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const patch = useCallback((key: string, changes: Partial<UploadProgress>) => {
    setUploads((all) => (all[key] ? { ...all, [key]: { ...all[key], ...changes } } : all));
  }, []);

  const report = useCallback(
    (task: Task, sent: number) => {
      const now = performance.now();
      const samples = task.samples;
      samples.push({ t: now, bytes: sent });
      while (samples.length > 2 && now - samples[0].t > 4000) samples.shift();
      const elapsed = (now - samples[0].t) / 1000;
      const rate = elapsed > 0.5 ? (sent - samples[0].bytes) / elapsed : null;
      const total = task.file.size;
      patch(task.key, { sent, bytesPerSecond: rate, eta: rate && rate > 0 ? (total - sent) / rate : null });
    },
    [patch],
  );

  const execute = useCallback(
    async (task: Task) => {
      const run = ++task.run;
      const alive = () => task.run === run;
      const { key, file } = task;
      const fp = fingerprint(file);
      task.samples = [];
      patch(key, { phase: "uploading", error: null });

      const finish = (analysis: AnalyzeResponse) => {
        localStorage.removeItem(fp);
        patch(key, { phase: "done", sent: file.size, eta: 0 });
        onCompleteRef.current(key, analysis);
      };

      let state: UploadState | null = null;
      try {
        const savedId = task.videoId ?? localStorage.getItem(fp);
        if (savedId) {
          try {
            const saved = await api.uploadStatus(savedId);
            if (saved.size === file.size) state = saved;
          } catch {
            localStorage.removeItem(fp);
          }
        }
        if (!alive()) return;
        state ??= await api.initUpload(file.name, file.size);
        if (!alive()) {
          if (!tasks.current.has(key)) await api.deleteVideo(state.id).catch(() => undefined);
          else {
            task.videoId = state.id;
            localStorage.setItem(fp, state.id);
            patch(key, { videoId: state.id });
          }
          return;
        }
        task.videoId = state.id;
        localStorage.setItem(fp, state.id);
        patch(key, { videoId: state.id, sent: state.received, resumed: state.received > 0 });
        if (state.status === "ready") {
          patch(key, { phase: "analyzing", sent: file.size });
          const analysis = await api.analyze(state.id);
          if (alive()) finish(analysis);
          return;
        }
      } catch (error) {
        if (alive()) patch(key, { phase: "error", error: messageOf(error, "Import impossible.") });
        return;
      }

      let offset = state.received;
      let retries = 0;
      while (offset < file.size) {
        if (!alive()) return;
        const end = Math.min(offset + state.chunk_size, file.size);
        try {
          const result = await putChunk(
            state.id,
            offset,
            file.slice(offset, end),
            (loaded) => alive() && report(task, offset + loaded),
            (xhr) => (task.xhr = xhr),
          );
          offset = result.received;
          retries = 0;
          if (alive()) report(task, offset);
        } catch (error) {
          if (!alive() || (error instanceof DOMException && error.name === "AbortError")) return;
          const status = error instanceof ApiError ? error.status : 0;
          if (status === 404) {
            localStorage.removeItem(fp);
            task.videoId = null;
            patch(key, { phase: "error", videoId: null, error: "La session d'import a expiré côté serveur. Relancez l'import." });
            return;
          }
          if ((status === 0 || status >= 500 || status === 409) && retries < MAX_RETRIES) {
            retries += 1;
            await sleep(Math.min(1000 * 2 ** retries, 15000));
            try {
              offset = (await api.uploadStatus(state.id)).received;
            } catch {
              /* keep the local offset, the next PUT will resync */
            }
            continue;
          }
          patch(key, { phase: "paused", bytesPerSecond: null, eta: null, error: messageOf(error, "Envoi interrompu.") });
          return;
        }
      }

      if (!alive()) return;
      patch(key, { phase: "analyzing", sent: file.size, eta: 0 });
      try {
        const analysis = await api.completeUpload(state.id);
        if (alive()) finish(analysis);
      } catch (error) {
        if (!alive()) return;
        localStorage.removeItem(fp);
        task.videoId = null;
        patch(key, { phase: "error", videoId: null, error: messageOf(error, "Analyse impossible.") });
      }
    },
    [patch, report],
  );

  const pump = useCallback(() => {
    const next = () => {
      let active = [...tasks.current.values()].filter((t) => t.running).length;
      waiting.current = waiting.current.filter((key) => tasks.current.has(key));
      while (active < MAX_PARALLEL) {
        const index = waiting.current.findIndex((key) => !tasks.current.get(key)!.running);
        if (index < 0) return;
        const task = tasks.current.get(waiting.current.splice(index, 1)[0])!;
        task.running = true;
        active += 1;
        execute(task).finally(() => {
          task.running = false;
          next();
        });
      }
    };
    next();
  }, [execute]);

  const enqueue = useCallback(
    (key: string) => {
      if (!waiting.current.includes(key)) waiting.current.push(key);
      patch(key, { phase: "waiting", error: null });
      pump();
    },
    [patch, pump],
  );

  const add = useCallback(
    (key: string, file: File) => {
      tasks.current.set(key, { key, file, videoId: null, xhr: null, run: 0, running: false, samples: [] });
      setUploads((all) => ({
        ...all,
        [key]: { phase: "waiting", sent: 0, total: file.size, bytesPerSecond: null, eta: null, resumed: false, error: null, videoId: null },
      }));
      waiting.current.push(key);
      pump();
    },
    [pump],
  );

  const pause = useCallback(
    (key: string) => {
      const task = tasks.current.get(key);
      if (!task) return;
      waiting.current = waiting.current.filter((k) => k !== key);
      task.run += 1;
      task.xhr?.abort();
      patch(key, { phase: "paused", bytesPerSecond: null, eta: null });
    },
    [patch],
  );

  const remove = useCallback(async (key: string) => {
    const task = tasks.current.get(key);
    waiting.current = waiting.current.filter((k) => k !== key);
    setUploads((all) => {
      const rest = { ...all };
      delete rest[key];
      return rest;
    });
    if (!task) return;
    tasks.current.delete(key);
    task.run += 1;
    task.xhr?.abort();
    localStorage.removeItem(fingerprint(task.file));
    if (task.videoId) await api.deleteVideo(task.videoId).catch(() => undefined);
  }, []);

  return { uploads, add, pause, resume: enqueue, remove };
}
