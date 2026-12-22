"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { API_URL, ApiError, api, authHeaders, notifyUnauthorized, type AnalyzeResponse, type UploadState } from "@/lib/api";

export type UploadPhase = "idle" | "uploading" | "paused" | "analyzing" | "done" | "error";

export interface UploadProgress {
  phase: UploadPhase;
  sent: number;
  total: number;
  bytesPerSecond: number | null;
  eta: number | null;
  resumed: boolean;
  error: string | null;
}

const STORAGE_PREFIX = "svc-upload:";
const MAX_RETRIES = 6;

const fingerprint = (file: File) => `${STORAGE_PREFIX}${file.name}:${file.size}:${file.lastModified}`;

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

export function useChunkedUpload(onComplete: (analysis: AnalyzeResponse) => void) {
  const [progress, setProgress] = useState<UploadProgress>({
    phase: "idle",
    sent: 0,
    total: 0,
    bytesPerSecond: null,
    eta: null,
    resumed: false,
    error: null,
  });
  const [videoId, setVideoId] = useState<string | null>(null);

  const fileRef = useRef<File | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const runRef = useRef(0);
  const samplesRef = useRef<{ t: number; bytes: number }[]>([]);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const report = useCallback((sent: number, total: number) => {
    const now = performance.now();
    const samples = samplesRef.current;
    samples.push({ t: now, bytes: sent });
    while (samples.length > 2 && now - samples[0].t > 4000) samples.shift();
    const first = samples[0];
    const elapsed = (now - first.t) / 1000;
    const rate = elapsed > 0.5 ? (sent - first.bytes) / elapsed : null;
    setProgress((p) => ({
      ...p,
      sent,
      total,
      bytesPerSecond: rate,
      eta: rate && rate > 0 ? (total - sent) / rate : null,
    }));
  }, []);

  const run = useCallback(
    async (file: File, state: UploadState, resumed: boolean) => {
      const run = ++runRef.current;
      const alive = () => runRef.current === run;
      samplesRef.current = [];
      setVideoId(state.id);
      setProgress({ phase: "uploading", sent: state.received, total: file.size, bytesPerSecond: null, eta: null, resumed, error: null });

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
            (loaded) => alive() && report(offset + loaded, file.size),
            (xhr) => (xhrRef.current = xhr),
          );
          offset = result.received;
          retries = 0;
          report(offset, file.size);
        } catch (error) {
          if (!alive() || (error instanceof DOMException && error.name === "AbortError")) return;
          const status = error instanceof ApiError ? error.status : 0;
          if (status === 404) {
            localStorage.removeItem(fingerprint(file));
            setProgress((p) => ({ ...p, phase: "error", error: "La session d'import a expiré côté serveur. Relancez l'import." }));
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
          setProgress((p) => ({ ...p, phase: "paused", error: error instanceof Error ? error.message : "Envoi interrompu." }));
          return;
        }
      }

      if (!alive()) return;
      setProgress((p) => ({ ...p, phase: "analyzing", sent: file.size, eta: 0 }));
      try {
        const analysis = await api.completeUpload(state.id);
        if (!alive()) return;
        localStorage.removeItem(fingerprint(file));
        setProgress((p) => ({ ...p, phase: "done" }));
        onCompleteRef.current(analysis);
      } catch (error) {
        if (!alive()) return;
        localStorage.removeItem(fingerprint(file));
        setProgress((p) => ({ ...p, phase: "error", error: error instanceof Error ? error.message : "Analyse impossible." }));
      }
    },
    [report],
  );

  const start = useCallback(
    async (file: File) => {
      fileRef.current = file;
      runRef.current += 1;
      setProgress({ phase: "uploading", sent: 0, total: file.size, bytesPerSecond: null, eta: null, resumed: false, error: null });
      try {
        const savedId = localStorage.getItem(fingerprint(file));
        if (savedId) {
          try {
            const state = await api.uploadStatus(savedId);
            if (state.size === file.size) {
              if (state.status === "ready") {
                setVideoId(state.id);
                setProgress((p) => ({ ...p, phase: "analyzing", sent: file.size }));
                const analysis = await api.analyze(state.id);
                localStorage.removeItem(fingerprint(file));
                setProgress((p) => ({ ...p, phase: "done" }));
                onCompleteRef.current(analysis);
                return;
              }
              await run(file, state, state.received > 0);
              return;
            }
          } catch {
            localStorage.removeItem(fingerprint(file));
          }
        }
        const state = await api.initUpload(file.name, file.size);
        localStorage.setItem(fingerprint(file), state.id);
        await run(file, state, false);
      } catch (error) {
        setProgress((p) => ({ ...p, phase: "error", error: error instanceof Error ? error.message : "Import impossible." }));
      }
    },
    [run],
  );

  const pause = useCallback(() => {
    runRef.current += 1;
    xhrRef.current?.abort();
    setProgress((p) => ({ ...p, phase: "paused", bytesPerSecond: null, eta: null }));
  }, []);

  const resume = useCallback(async () => {
    const file = fileRef.current;
    if (!file || !videoId) return;
    try {
      const state = await api.uploadStatus(videoId);
      await run(file, state, true);
    } catch (error) {
      setProgress((p) => ({ ...p, phase: "error", error: error instanceof Error ? error.message : "Reprise impossible." }));
    }
  }, [run, videoId]);

  const reset = useCallback(
    async (deleteRemote: boolean) => {
      runRef.current += 1;
      xhrRef.current?.abort();
      const file = fileRef.current;
      if (file) localStorage.removeItem(fingerprint(file));
      if (deleteRemote && videoId) await api.deleteVideo(videoId).catch(() => undefined);
      fileRef.current = null;
      setVideoId(null);
      setProgress({ phase: "idle", sent: 0, total: 0, bytesPerSecond: null, eta: null, resumed: false, error: null });
    },
    [videoId],
  );

  return { progress, videoId, start, pause, resume, reset };
}
