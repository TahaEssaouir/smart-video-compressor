from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass
class ProgressUpdate:
    out_time: float
    encode_fps: Optional[float]
    speed: Optional[float]
    total_size: int
    frame: int
    finished: bool


class ProgressParser:
    """Parses the key=value blocks written by `ffmpeg -progress pipe:1`.

    Each block ends with `progress=continue` or `progress=end`.
    """

    def __init__(self) -> None:
        self._block: dict[str, str] = {}

    def feed(self, line: str) -> Optional[ProgressUpdate]:
        line = line.strip()
        if not line or "=" not in line:
            return None
        key, value = line.split("=", 1)
        self._block[key.strip()] = value.strip()
        if key != "progress":
            return None
        block, self._block = self._block, {}
        return ProgressUpdate(
            out_time=_out_time(block),
            encode_fps=_float(block.get("fps")),
            speed=_float(block.get("speed", "").rstrip("x")),
            total_size=_int(block.get("total_size")),
            frame=_int(block.get("frame")),
            finished=value == "end",
        )


def _out_time(block: dict[str, str]) -> float:
    # `out_time_ms` is historically in microseconds, like `out_time_us`.
    for key in ("out_time_us", "out_time_ms"):
        raw = _int(block.get(key))
        if raw > 0:
            return raw / 1_000_000
    stamp = block.get("out_time")
    if stamp and ":" in stamp:
        try:
            hours, minutes, seconds = stamp.split(":")
            return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
        except ValueError:
            return 0.0
    return 0.0


def _float(value: Optional[str]) -> Optional[float]:
    if value is None or value in ("", "N/A"):
        return None
    try:
        return float(value)
    except ValueError:
        return None


def _int(value: Optional[str]) -> int:
    if value is None or value in ("", "N/A"):
        return 0
    try:
        return int(value)
    except ValueError:
        return 0
