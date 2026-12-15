FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

ENV LUME_HOST=0.0.0.0 \
    LUME_PORT=8765 \
    LUME_DATA_DIR=/data \
    LUME_DOWNLOAD_DIR=/downloads \
    HOME=/data \
    PYTHONUNBUFFERED=1

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4)"

CMD ["python3", "server.py"]
