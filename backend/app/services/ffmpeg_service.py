from __future__ import annotations

import collections
import logging
import os
import re
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator, Optional

from app.config import settings
from app.utils.progress_parser import ProgressParser, ProgressUpdate

logger = logging.getLogger(__name__)

_POPEN_FLAGS = 0
if sys.platform == "win32":
    _POPEN_FLAGS = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS


class FFmpegError(Exception):
    pass


def _niceness() -> None:  # pragma: no cover - POSIX only
    try:
        os.nice(5)
    except OSError:
        pass


class FFmpegProcess:
    """An FFmpeg child process whose stdout carries `-progress` blocks.

    stderr is drained on a separate thread so a chatty encoder can never
    block on a full pipe.
    """

    def __init__(self, cmd: list[str], cwd: Optional[Path] = None) -> None:
        self.cmd = cmd
        self.cwd = cwd
        self.stderr_tail: collections.deque[str] = collections.deque(maxlen=40)
        self._proc: Optional[subprocess.Popen[bytes]] = None
        self._stderr_thread: Optional[threading.Thread] = None
        self.killed = False

    def start(self) -> None:
        try:
            self._proc = subprocess.Popen(
                self.cmd,
                cwd=str(self.cwd) if self.cwd else None,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=_POPEN_FLAGS,
                preexec_fn=_niceness if sys.platform != "win32" else None,
            )
        except FileNotFoundError as exc:
            raise FFmpegError("FFmpeg est introuvable. Vérifiez l'installation.") from exc
        self._stderr_thread = threading.Thread(target=self._drain_stderr, daemon=True)
        self._stderr_thread.start()

    def _drain_stderr(self) -> None:
        assert self._proc and self._proc.stderr
        for raw in self._proc.stderr:
            line = raw.decode("utf-8", "replace").rstrip()
            if line:
                self.stderr_tail.append(line)

    def progress(self) -> Iterator[ProgressUpdate]:
        assert self._proc and self._proc.stdout
        parser = ProgressParser()
        for raw in self._proc.stdout:
            update = parser.feed(raw.decode("utf-8", "replace"))
            if update is not None:
                yield update

    def wait(self) -> int:
        assert self._proc
        code = self._proc.wait()
        if self._stderr_thread:
            self._stderr_thread.join(timeout=5)
        return code

    def kill(self) -> None:
        self.killed = True
        if self._proc and self._proc.poll() is None:
            try:
                self._proc.kill()
            except OSError:
                pass

    def error_message(self) -> str:
        lines = [l for l in self.stderr_tail if not l.startswith(("x265 [info]", "x264 [info]", "Svt[info]"))]
        relevant = [l for l in lines if re.search(r"error|invalid|failed|cannot|unsupported|no space", l, re.I)]
        picked = relevant[-3:] or lines[-3:]
        return " | ".join(picked) if picked else "FFmpeg s'est arrêté sans message d'erreur."


def run_quick(cmd: list[str], timeout: int = 60, cwd: Optional[Path] = None) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        cmd,
        capture_output=True,
        timeout=timeout,
        check=False,
        cwd=str(cwd) if cwd else None,
        creationflags=_POPEN_FLAGS,
    )


# ---------- Encoder capabilities ----------

HARDWARE_CANDIDATES: dict[str, list[tuple[str, str]]] = {
    "hevc": [("hevc_nvenc", "NVIDIA NVENC"), ("hevc_qsv", "Intel Quick Sync"), ("hevc_amf", "AMD AMF")],
    "av1": [("av1_nvenc", "NVIDIA NVENC"), ("av1_qsv", "Intel Quick Sync"), ("av1_amf", "AMD AMF")],
    "h264": [("h264_nvenc", "NVIDIA NVENC"), ("h264_qsv", "Intel Quick Sync"), ("h264_amf", "AMD AMF")],
}
SOFTWARE_ENCODERS = {"hevc": "libx265", "av1": "libsvtav1", "h264": "libx264"}


@dataclass
class HardwareEncoder:
    name: str
    vendor: str
    codec: str
    supports_10bit: bool


@dataclass
class Capabilities:
    ffmpeg_version: str = "inconnue"
    software: dict[str, bool] = field(default_factory=dict)
    hardware: list[HardwareEncoder] = field(default_factory=list)
    has_vmaf: bool = False
    has_ssim: bool = False
    ready: bool = False

    def hardware_for(self, codec: str, ten_bit: bool) -> Optional[HardwareEncoder]:
        for encoder in self.hardware:
            if encoder.codec == codec and (encoder.supports_10bit or not ten_bit):
                return encoder
        return None


capabilities = Capabilities()


def _test_encode(encoder: str, pix_fmt: str) -> bool:
    cmd = [
        settings.ffmpeg_bin,
        "-hide_banner",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=30:duration=0.3",
        "-pix_fmt",
        pix_fmt,
        "-c:v",
        encoder,
        "-f",
        "null",
        "-",
    ]
    try:
        return run_quick(cmd, timeout=30).returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        return False


_software_ready = threading.Event()


def wait_until_ready(timeout: float = 30) -> None:
    """Blocks until software encoders are known; hardware probing may still be running."""
    _software_ready.wait(timeout)


def detect_capabilities(caps: Capabilities) -> Capabilities:
    try:
        version = run_quick([settings.ffmpeg_bin, "-hide_banner", "-version"], timeout=15)
        first_line = version.stdout.decode("utf-8", "replace").splitlines()[0] if version.stdout else ""
        caps.ffmpeg_version = first_line.replace("ffmpeg version", "").strip().split(" ")[0] or "inconnue"
        encoders = run_quick([settings.ffmpeg_bin, "-hide_banner", "-encoders"], timeout=15).stdout.decode(
            "utf-8", "replace"
        )
        filters = run_quick([settings.ffmpeg_bin, "-hide_banner", "-filters"], timeout=15).stdout.decode(
            "utf-8", "replace"
        )
    except (OSError, subprocess.TimeoutExpired, IndexError):
        logger.error("FFmpeg introuvable : la compression sera indisponible.")
        caps.ready = True
        _software_ready.set()
        return caps

    for codec, name in SOFTWARE_ENCODERS.items():
        caps.software[codec] = re.search(rf"\b{name}\b", encoders) is not None
    caps.has_vmaf = re.search(r"\blibvmaf\b", filters) is not None
    caps.has_ssim = re.search(r"\bssim\b", filters) is not None
    _software_ready.set()

    for codec, candidates in HARDWARE_CANDIDATES.items():
        for name, vendor in candidates:
            if not re.search(rf"\b{name}\b", encoders):
                continue
            # Listed encoders are only usable if a driver and device answer.
            if not _test_encode(name, "nv12"):
                continue
            ten_bit = _test_encode(name, "p010le")
            caps.hardware.append(HardwareEncoder(name=name, vendor=vendor, codec=codec, supports_10bit=ten_bit))
            logger.info("Encodeur matériel disponible : %s (10-bit : %s)", name, ten_bit)

    caps.ready = True
    return caps


def refresh_capabilities() -> None:
    detect_capabilities(capabilities)
