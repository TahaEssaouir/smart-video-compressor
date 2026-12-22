export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");
export const WS_URL = API_URL.replace(/^http/, "ws");

const ACCESS_CODE_KEY = "svc-access-code";
export const UNAUTHORIZED_EVENT = "svc:unauthorized";
export const UNLOCKED_EVENT = "svc:unlocked";

export function getAccessCode(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(ACCESS_CODE_KEY) ?? "";
}

export function setAccessCode(code: string | null) {
  if (code) localStorage.setItem(ACCESS_CODE_KEY, code);
  else localStorage.removeItem(ACCESS_CODE_KEY);
}

export function authHeaders(): Record<string, string> {
  const code = getAccessCode();
  return code ? { "X-Access-Code": code } : {};
}

/** For requests the browser makes by itself (links, images, WebSocket), which cannot carry headers. */
export function withAccessCode(url: string): string {
  const code = getAccessCode();
  if (!code) return url;
  return `${url}${url.includes("?") ? "&" : "?"}code=${encodeURIComponent(code)}`;
}

export function notifyUnauthorized() {
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}

export type Codec = "hevc" | "av1" | "h264";
export type ProfileId = "quality" | "balanced" | "maximum";
export type EncoderMode = "software" | "hardware";
export type Speed = "slow" | "medium" | "fast";
export type PixelFormatMode = "preserve" | "compat";
export type AudioMode = "copy" | "aac";
export type QualityCheck = "sampled" | "full" | "off";
export type JobStatus = "queued" | "encoding" | "verifying" | "completed" | "failed" | "cancelled";

export interface UploadState {
  id: string;
  filename: string;
  size: number;
  received: number;
  chunk_size: number;
  status: "uploading" | "ready";
}

export interface AudioStreamInfo {
  index: number;
  codec: string;
  codec_long?: string | null;
  sample_rate?: number | null;
  channels?: number | null;
  channel_layout?: string | null;
  bit_depth?: number | null;
  bitrate?: number | null;
}

export interface VideoAnalysis {
  filename: string;
  container: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  fps_fraction: string;
  frame_count?: number | null;
  video_codec: string;
  video_codec_long?: string | null;
  video_profile?: string | null;
  video_bitrate?: number | null;
  overall_bitrate?: number | null;
  pix_fmt: string;
  bit_depth: number;
  chroma_subsampling: string;
  color_range?: string | null;
  color_primaries?: string | null;
  color_transfer?: string | null;
  color_space?: string | null;
  interlaced: boolean;
  hdr: { is_hdr: boolean; kind?: "HLG" | "PQ" | null; has_mastering_metadata: boolean };
  audio: AudioStreamInfo[];
  canon: { detected: boolean; signals: string[]; profile_hint?: string | null };
  bits_per_pixel?: number | null;
  warnings: string[];
}

export interface ProfileRecommendation {
  id: ProfileId;
  label: string;
  description: string;
  codec: Codec;
  crf: number;
  speed: Speed;
}

export interface AnalyzeResponse {
  video_id: string;
  analysis: VideoAnalysis;
  profiles: ProfileRecommendation[];
  recommended_profile: ProfileId;
  recommendation_reason: string;
}

export interface CompressionSettings {
  video_id: string;
  profile: ProfileId;
  codec: Codec | null;
  crf: number | null;
  speed: Speed | null;
  encoder: EncoderMode;
  pixel_format: PixelFormatMode;
  audio: AudioMode;
  quality_check: QualityCheck;
}

export interface CompressionPlan {
  codec: Codec;
  encoder: string;
  encoder_label: string;
  hardware: boolean;
  crf: number;
  rate_control_label: string;
  preset: string;
  pix_fmt: string;
  bit_depth: number;
  chroma_subsampling: string;
  container: string;
  audio_summary: string;
  preserves: string[];
  warnings: string[];
  command: string[];
}

export interface QualitySample {
  start: number;
  duration: number;
  vmaf?: number | null;
  ssim?: number | null;
  frame_time: number;
  frame_index: number;
}

export interface QualityReport {
  mode: QualityCheck;
  vmaf_mean?: number | null;
  vmaf_min?: number | null;
  ssim_mean?: number | null;
  verdict?: string | null;
  verdict_level?: "excellent" | "good" | "fair" | "poor" | null;
  samples: QualitySample[];
  measured_seconds: number;
  error?: string | null;
}

export interface CompressionResult {
  original_size: number;
  final_size: number;
  saved_bytes: number;
  reduction_percent: number;
  codec: string;
  encoder_label: string;
  width: number;
  height: number;
  fps: number;
  pix_fmt: string;
  duration: number;
  container: string;
  encode_seconds: number;
  verify_seconds: number;
  checks: { label: string; ok: boolean; detail: string }[];
  quality: QualityReport;
  download_name: string;
  downloaded: boolean;
  expires_in?: number | null;
}

export interface JobSnapshot {
  id: string;
  video_id: string;
  status: JobStatus;
  stage: string;
  progress: number;
  elapsed: number;
  eta?: number | null;
  speed?: number | null;
  encode_fps?: number | null;
  out_time: number;
  duration: number;
  current_size: number;
  queue_position?: number | null;
  plan: CompressionPlan;
  result?: CompressionResult | null;
  error?: string | null;
}

export interface SystemInfo {
  ready: boolean;
  ffmpeg_version: string;
  software_encoders: Record<Codec, boolean>;
  hardware_encoders: { name: string; vendor: string; codec: Codec; supports_10bit: boolean }[];
  vmaf: boolean;
  ssim: boolean;
  free_space: number;
  max_concurrent_jobs: number;
  chunk_size: number;
  active_jobs: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public detail?: unknown,
  ) {
    super(message);
  }
}

function messageFrom(detail: unknown, fallback: string): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "message" in detail) return String((detail as { message: unknown }).message);
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg);
  return fallback;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...authHeaders(),
        ...(init?.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new ApiError(
      "Le serveur de compression est injoignable. S'il était en veille, il redémarre : réessayez dans une minute.",
      0,
    );
  }
  if (response.status === 401) notifyUnauthorized();
  if (!response.ok) {
    let detail: unknown;
    try {
      detail = (await response.json()).detail;
    } catch {
      detail = undefined;
    }
    throw new ApiError(messageFrom(detail, `Erreur ${response.status}`), response.status, detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  system: () => request<SystemInfo>("/api/system"),
  initUpload: (filename: string, size: number) =>
    request<UploadState>("/api/videos/upload", { method: "POST", body: JSON.stringify({ filename, size }) }),
  uploadStatus: (id: string) => request<UploadState>(`/api/videos/${id}/upload`),
  completeUpload: (id: string) => request<AnalyzeResponse>(`/api/videos/${id}/complete`, { method: "POST" }),
  analyze: (id: string) => request<AnalyzeResponse>(`/api/videos/${id}/analyze`),
  deleteVideo: (id: string) => request<void>(`/api/videos/${id}`, { method: "DELETE" }),
  preview: (settings: CompressionSettings) =>
    request<CompressionPlan>("/api/compression/preview", { method: "POST", body: JSON.stringify(settings) }),
  start: (settings: CompressionSettings) =>
    request<JobSnapshot>("/api/compression/start", { method: "POST", body: JSON.stringify(settings) }),
  status: (jobId: string) => request<JobSnapshot>(`/api/compression/${jobId}/status`),
  cancel: (jobId: string) => request<JobSnapshot>(`/api/compression/${jobId}/cancel`, { method: "POST" }),
  health: () => request<{ status: string; access_code_required: boolean }>("/api/health"),
  downloadUrl: (jobId: string) => withAccessCode(`${API_URL}/api/compression/${jobId}/download`),
  frameUrl: (jobId: string, index: number, variant: "original" | "compressed") =>
    withAccessCode(`${API_URL}/api/compression/${jobId}/frames/${index}/${variant}`),
};
