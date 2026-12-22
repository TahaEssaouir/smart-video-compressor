from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

Codec = Literal["hevc", "av1", "h264"]
ProfileId = Literal["quality", "balanced", "maximum"]
EncoderMode = Literal["software", "hardware"]
Speed = Literal["slow", "medium", "fast"]
PixelFormatMode = Literal["preserve", "compat"]
AudioMode = Literal["copy", "aac"]
QualityCheck = Literal["sampled", "full", "off"]

JobStatus = Literal["queued", "encoding", "verifying", "completed", "failed", "cancelled"]


# ---------- Upload ----------


class UploadInitRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0)


class UploadState(BaseModel):
    id: str
    filename: str
    size: int
    received: int
    chunk_size: int
    status: Literal["uploading", "ready"]


# ---------- Analysis ----------


class AudioStreamInfo(BaseModel):
    index: int
    codec: str
    codec_long: Optional[str] = None
    sample_rate: Optional[int] = None
    channels: Optional[int] = None
    channel_layout: Optional[str] = None
    bit_depth: Optional[int] = None
    bitrate: Optional[int] = None


class HdrInfo(BaseModel):
    is_hdr: bool
    kind: Optional[Literal["HLG", "PQ"]] = None
    has_mastering_metadata: bool = False


class CanonInfo(BaseModel):
    detected: bool
    signals: list[str] = []
    profile_hint: Optional[str] = None


class VideoAnalysis(BaseModel):
    filename: str
    container: str
    size: int
    duration: float
    width: int
    height: int
    fps: float
    fps_fraction: str
    frame_count: Optional[int] = None
    video_codec: str
    video_codec_long: Optional[str] = None
    video_profile: Optional[str] = None
    video_bitrate: Optional[int] = None
    overall_bitrate: Optional[int] = None
    pix_fmt: str
    bit_depth: int
    chroma_subsampling: str
    color_range: Optional[str] = None
    color_primaries: Optional[str] = None
    color_transfer: Optional[str] = None
    color_space: Optional[str] = None
    interlaced: bool = False
    hdr: HdrInfo
    audio: list[AudioStreamInfo]
    canon: CanonInfo
    bits_per_pixel: Optional[float] = None
    warnings: list[str] = []


class ProfileRecommendation(BaseModel):
    id: ProfileId
    label: str
    description: str
    codec: Codec
    crf: int
    speed: Speed


class AnalyzeResponse(BaseModel):
    video_id: str
    analysis: VideoAnalysis
    profiles: list[ProfileRecommendation]
    recommended_profile: ProfileId
    recommendation_reason: str


# ---------- Compression ----------


class CompressionSettings(BaseModel):
    video_id: str
    profile: ProfileId = "balanced"
    codec: Optional[Codec] = None
    crf: Optional[int] = Field(default=None, ge=0, le=63)
    speed: Optional[Speed] = None
    encoder: EncoderMode = "software"
    pixel_format: PixelFormatMode = "preserve"
    audio: AudioMode = "copy"
    quality_check: QualityCheck = "sampled"


class CompressionPlan(BaseModel):
    codec: Codec
    encoder: str
    encoder_label: str
    hardware: bool
    crf: int
    rate_control_label: str
    preset: str
    pix_fmt: str
    bit_depth: int
    chroma_subsampling: str
    container: str
    audio_summary: str
    preserves: list[str]
    warnings: list[str]
    command: list[str]


class QualitySample(BaseModel):
    start: float
    duration: float
    vmaf: Optional[float] = None
    ssim: Optional[float] = None
    frame_time: float
    frame_index: int


class QualityReport(BaseModel):
    mode: QualityCheck
    vmaf_mean: Optional[float] = None
    vmaf_min: Optional[float] = None
    ssim_mean: Optional[float] = None
    verdict: Optional[str] = None
    verdict_level: Optional[Literal["excellent", "good", "fair", "poor"]] = None
    samples: list[QualitySample] = []
    measured_seconds: float = 0.0
    error: Optional[str] = None


class VerificationCheck(BaseModel):
    label: str
    ok: bool
    detail: str


class CompressionResult(BaseModel):
    original_size: int
    final_size: int
    saved_bytes: int
    reduction_percent: float
    codec: str
    encoder_label: str
    width: int
    height: int
    fps: float
    pix_fmt: str
    duration: float
    container: str
    encode_seconds: float
    verify_seconds: float
    checks: list[VerificationCheck]
    quality: QualityReport
    download_name: str
    downloaded: bool = False
    expires_in: Optional[int] = None


class JobSnapshot(BaseModel):
    id: str
    video_id: str
    status: JobStatus
    stage: str
    progress: float
    elapsed: float
    eta: Optional[float] = None
    speed: Optional[float] = None
    encode_fps: Optional[float] = None
    out_time: float = 0.0
    duration: float
    current_size: int = 0
    queue_position: Optional[int] = None
    plan: CompressionPlan
    result: Optional[CompressionResult] = None
    error: Optional[str] = None
