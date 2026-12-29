"use client";

import { useEffect, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ApiError, UNLOCKED_EVENT, api, type SystemInfo } from "@/lib/api";
import { formatBytes } from "@/lib/format";

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className="size-7">
      <rect x="1.5" y="5.5" width="29" height="21" rx="5" className="fill-none stroke-foreground/80" strokeWidth="1.5" />
      <path d="M9 12.5 12.5 16 9 19.5M23 12.5 19.5 16 23 19.5" className="fill-none stroke-signal" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="26" cy="9.5" r="1.6" className="fill-signal" />
    </svg>
  );
}

function SystemStatus() {
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [offline, setOffline] = useState(false);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const info = await api.system();
        if (cancelled) return;
        setSystem(info);
        setOffline(false);
        setLocked(false);
        if (!info.ready) setTimeout(load, 1500);
      } catch (error) {
        if (cancelled) return;
        const unauthorized = error instanceof ApiError && error.status === 401;
        setLocked(unauthorized);
        setOffline(!unauthorized);
      }
    };
    load();
    const interval = setInterval(load, 30000);
    window.addEventListener(UNLOCKED_EVENT, load);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener(UNLOCKED_EVENT, load);
    };
  }, []);

  const hardware = system?.hardware_encoders ?? [];
  const label = locked
    ? "Code d'accès requis"
    : offline
    ? "Backend hors ligne"
    : !system
      ? "Connexion…"
      : !system.ready
        ? "Détection des encodeurs…"
        : `FFmpeg${system.ffmpeg_version.startsWith("N-") ? "" : ` ${system.ffmpeg_version.split("-")[0]}`}${hardware.length ? ` · ${hardware[0].vendor}` : ""}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full border border-border bg-panel px-3 py-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          />
        }
      >
        <span
          className={`size-1.5 rounded-full ${offline ? "bg-destructive" : locked ? "bg-signal" : system?.ready ? "bg-success" : "bg-warning animate-pulse"}`}
        />
        {label}
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-sm flex-col items-start gap-1 text-left">
        {locked ? (
          <span>Saisissez le code d&apos;accès dans l&apos;atelier pour utiliser le serveur.</span>
        ) : offline || !system ? (
          <span>Backend injoignable : il est peut-être en veille ou en cours de démarrage.</span>
        ) : (
          <>
            <span>Logiciel : {Object.entries(system.software_encoders).filter(([, ok]) => ok).map(([c]) => c.toUpperCase()).join(" · ")}</span>
            <span>Matériel : {hardware.length ? hardware.map((h) => h.name).join(", ") : "aucun encodeur détecté"}</span>
            <span>Qualité : {system.vmaf ? "VMAF + SSIM" : system.ssim ? "SSIM" : "indisponible"}</span>
            <span>Espace libre : {formatBytes(system.free_space)}</span>
          </>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-hairline bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <a href="#" className="flex items-center gap-2.5 rounded-md outline-offset-4">
          <Logo />
          <span className="text-[15px] font-semibold tracking-tight">
            Smart Video <span className="text-muted-foreground">Compressor</span>
          </span>
        </a>
        <nav className="flex items-center gap-1 sm:gap-5">
          <a href="#atelier" className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline">
            Compresser
          </a>
          <a href="#methode" className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline">
            Méthode
          </a>
          <SystemStatus />
        </nav>
      </div>
    </header>
  );
}
