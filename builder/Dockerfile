FROM python:3.12-slim

ARG RENPY_VERSION=8.6.2
ENV DEBIAN_FRONTEND=noninteractive
ENV RENPY_SDK=/opt/renpy
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl bzip2 unzip xvfb xauth \
    libgl1 libglib2.0-0 libx11-6 libxext6 libxrender1 libxtst6 libxi6 \
    libxrandr2 libxcursor1 libxinerama1 libasound2 libpulse0 libfontconfig1 \
    libfreetype6 libsm6 libice6 libxfixes3 libxkbcommon0 libwayland-client0 \
    libegl1 libopengl0 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/renpy-unpack && \
    curl -fsSL "https://www.renpy.org/dl/${RENPY_VERSION}/renpy-${RENPY_VERSION}-sdk.tar.bz2" -o /tmp/renpy-sdk.tar.bz2 && \
    tar -xjf /tmp/renpy-sdk.tar.bz2 -C /opt/renpy-unpack && \
    SDK_DIR="$(find /opt/renpy-unpack -mindepth 1 -maxdepth 1 -type d | head -n 1)" && \
    test -n "$SDK_DIR" && mv "$SDK_DIR" "${RENPY_SDK}" && \
    curl -fsSL "https://www.renpy.org/dl/${RENPY_VERSION}/renpy-${RENPY_VERSION}-web.zip" -o /tmp/renpy-web.zip && \
    unzip -q /tmp/renpy-web.zip -d "${RENPY_SDK}" && \
    chmod +x "${RENPY_SDK}/renpy.sh" && \
    rm -rf /opt/renpy-unpack /tmp/renpy-sdk.tar.bz2 /tmp/renpy-web.zip

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py .
RUN useradd --create-home --uid 10001 builder && chown -R builder:builder /app /opt/renpy
USER builder

ENV PORT=10000
EXPOSE 10000
CMD ["sh", "-c", "uvicorn app:APP --host 0.0.0.0 --port ${PORT}"]
