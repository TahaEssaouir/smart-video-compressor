"use client";

import { useEffect, useRef, useState } from "react";

import { WS_URL, api, withAccessCode, type JobSnapshot } from "@/lib/api";

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

/**
 * Follows a job over WebSocket, falling back to polling if the socket drops.
 * Mount with `key={jobId}` so a new job starts from a fresh state.
 */
export function useCompressionJob(jobId: string | null, initial: JobSnapshot | null) {
  const [snapshot, setSnapshot] = useState<JobSnapshot | null>(initial);
  const [connection, setConnection] = useState<"live" | "polling" | "closed">("closed");
  const latest = useRef<JobSnapshot | null>(initial);

  useEffect(() => {
    if (!jobId) return;
    let socket: WebSocket | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const accept = (job: JobSnapshot) => {
      latest.current = job;
      setSnapshot(job);
      if (TERMINAL.has(job.status)) {
        if (poll) clearInterval(poll);
        poll = null;
        setConnection("closed");
      }
    };

    const startPolling = () => {
      if (poll || disposed) return;
      setConnection("polling");
      poll = setInterval(async () => {
        try {
          accept(await api.status(jobId));
        } catch {
          /* transient: keep polling */
        }
      }, 1000);
    };

    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(withAccessCode(`${WS_URL}/ws/compression/${jobId}`));
      socket.onopen = () => {
        if (poll) clearInterval(poll);
        poll = null;
        setConnection("live");
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "snapshot") accept(message.job as JobSnapshot);
      };
      socket.onclose = () => {
        if (disposed || (latest.current && TERMINAL.has(latest.current.status))) {
          setConnection("closed");
          return;
        }
        startPolling();
        reconnect = setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (poll) clearInterval(poll);
      if (reconnect) clearTimeout(reconnect);
      socket?.close();
    };
  }, [jobId]);

  return { snapshot, connection, setSnapshot };
}
