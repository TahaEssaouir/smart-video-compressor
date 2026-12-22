FROM python:3.12-slim

# Static FFmpeg build with libx265, libsvtav1, libx264 and libvmaf
# (the Debian package lacks libvmaf). Works on amd64 and arm64 (Oracle Ampere).
ARG TARGETARCH
ARG FFMPEG_RELEASE=https://github.com/BtbN/FFmpeg-Builds/releases/download/latest
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
         arm64) build=linuxarm64 ;; \
         *) build=linux64 ;; \
       esac \
    && curl -fsSL "$FFMPEG_RELEASE/ffmpeg-master-latest-$build-gpl.tar.xz" -o /tmp/ffmpeg.tar.xz \
    && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp \
    && mv /tmp/ffmpeg-*/bin/ffmpeg /tmp/ffmpeg-*/bin/ffprobe /usr/local/bin/ \
    && rm -rf /tmp/ffmpeg* \
    && apt-get purge -y curl xz-utils && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app

ENV SVC_STORAGE_DIR=/data/storage
VOLUME ["/data/storage"]
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
