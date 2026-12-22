const nf = (digits: number) =>
  new Intl.NumberFormat("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  const units = ["o", "Ko", "Mo", "Go", "To"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${nf(unit === 0 ? 0 : digits).format(value)} ${units[unit]}`;
}

export function formatBitrate(bps: number | null | undefined): string {
  if (!bps) return "—";
  if (bps >= 1_000_000) return `${nf(1).format(bps / 1_000_000)} Mb/s`;
  return `${nf(0).format(bps / 1000)} kb/s`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} h ${String(m).padStart(2, "0")} min`;
  if (m) return `${m} min ${String(s).padStart(2, "0")} s`;
  return `${s} s`;
}

export function formatClock(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "--:--:--";
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}

/** SMPTE-style HH:MM:SS:FF, the way a camera displays it. */
export function formatTimecode(seconds: number, fps: number): string {
  const safeFps = fps > 0 ? fps : 25;
  const frames = Math.floor((seconds % 1) * safeFps);
  return `${formatClock(seconds)}:${String(frames).padStart(2, "0")}`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${nf(digits).format(value)} %`;
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return nf(digits).format(value);
}

export function formatFps(fps: number): string {
  if (!fps) return "—";
  return Number.isInteger(fps) ? String(fps) : nf(fps % 1 > 0.9 || fps % 1 < 0.1 ? 2 : 3).format(fps);
}

export function resolutionLabel(width: number, height: number): string {
  const tag = height >= 4000 ? "8K" : width >= 3800 ? (width >= 4096 ? "DCI 4K" : "UHD 4K") : height >= 1400 ? "1440p" : height >= 1080 ? "Full HD" : height >= 720 ? "HD" : "SD";
  return tag;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toUpperCase() : "?";
}
