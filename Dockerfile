FROM python:3.12-slim

# ffmpeg: conversão MP3/WAV e junção vídeo+áudio.
# Deno: runtime JavaScript que o yt-dlp usa para resolver o desafio "n"
# do YouTube (sem ele os formatos somem ao rodar num servidor).
# bgutil-ytdlp-pot-provider: plugin que busca PO Tokens num provedor
# HTTP (container companheiro), necessário junto com os cookies para
# baixar a partir de IP de datacenter.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg curl unzip ca-certificates \
    && curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh \
    && pip install --no-cache-dir bgutil-ytdlp-pot-provider==2.0.2 yt-dlp-ejs \
    && apt-get purge -y curl unzip \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

ENV LUME_HOST=0.0.0.0 \
    LUME_PORT=8765 \
    LUME_DATA_DIR=/data \
    LUME_DOWNLOAD_DIR=/downloads \
    HOME=/data \
    PYTHONPATH=/app/vendor \
    PYTHONUNBUFFERED=1

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4)"

CMD ["python3", "server.py"]
