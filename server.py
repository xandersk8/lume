#!/usr/bin/env python3
"""Lume - baixador local de vídeos e músicas do YouTube com interface web.

Roda apenas na sua máquina (127.0.0.1), usando yt-dlp + ffmpeg.
Links do Spotify são reconhecidos apenas para buscar a mesma faixa no YouTube;
o Lume não baixa arquivos do Spotify nem contorna DRM.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
VENDOR_DIR = APP_DIR / "vendor"
if str(VENDOR_DIR) not in sys.path:
    sys.path.insert(0, str(VENDOR_DIR))

import yt_dlp  # noqa: E402  (yt-dlp atualizado embutido no projeto)

STATIC_DIR = APP_DIR / "static"
DATA_DIR = Path(
    os.environ.get("LUME_DATA_DIR") or (APP_DIR / "data")
).expanduser().resolve()
THUMBS_DIR = DATA_DIR / "thumbs"
LIBRARY_FILE = DATA_DIR / "library.json"
COOKIES_FILE = Path(
    os.environ.get("LUME_COOKIES_FILE") or (DATA_DIR / "cookies.txt")
).expanduser().resolve()
YTDLP_BIN = APP_DIR / "bin" / "yt-dlp"
DOWNLOAD_DIR = Path(
    os.environ.get("LUME_DOWNLOAD_DIR") or (Path.home() / "Downloads" / "Lume")
).expanduser().resolve()
HOST = os.environ.get("LUME_HOST", "127.0.0.1")
PORT = int(os.environ.get("LUME_PORT", "8765"))
# URL de um provedor de PO Token (ex.: bgutil-ytdlp-pot-provider).
# Junto com os cookies, é o que permite baixar a partir de um servidor:
# sem PO Token o YouTube esconde os formatos ("No video formats found").
POT_PROVIDER_URL = os.environ.get("LUME_POT_PROVIDER_URL", "").strip()
UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

for _folder in (DATA_DIR, THUMBS_DIR, DOWNLOAD_DIR):
    _folder.mkdir(parents=True, exist_ok=True)

LOCK = threading.RLock()
JOBS: dict[str, dict] = {}
LIBRARY: list[dict] = []

AUDIO_QUALITIES = {
    "mp3-320": {"codec": "mp3", "quality": "320", "label": "MP3 320 kbps", "ext": "mp3"},
    "mp3-128": {"codec": "mp3", "quality": "128", "label": "MP3 128 kbps", "ext": "mp3"},
    "m4a": {"codec": "m4a", "quality": "192", "label": "M4A 192 kbps", "ext": "m4a"},
    "wav": {"codec": "wav", "quality": None, "label": "WAV sem perdas", "ext": "wav"},
}
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


class MediaError(Exception):
    """Erro com mensagem amigável para mostrar na interface."""


class _SilentLogger:
    def debug(self, msg):
        pass

    def warning(self, msg):
        pass

    def error(self, msg):
        pass


# --------------------------------------------------------------------------
# Utilidades gerais
# --------------------------------------------------------------------------

def friendly_error(raw) -> str:
    text = ANSI_RE.sub("", str(raw or ""))
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    err_line = next((ln for ln in reversed(lines) if "ERROR:" in ln), lines[-1] if lines else "")
    msg = re.sub(r"^ERROR:\s*", "", err_line)
    msg = re.sub(r"^\[[^\]]+\]\s*(?:[^:\s]+:\s*)?", "", msg)
    low = msg.lower()
    if "sign in to confirm" in low or "not a bot" in low or ("login" in low and "youtube" in low):
        return "O YouTube pediu uma verificação de login. Tente novamente em instantes ou use outro link."
    if "playlist" in low:
        return "Playlists ainda não são suportadas. Cole o link de um vídeo."
    if "private video" in low:
        return "Este vídeo é privado."
    if "members-only" in low or "join this channel" in low:
        return "Este vídeo é exclusivo para membros do canal."
    if "video unavailable" in low or "this video is unavailable" in low:
        return "Este vídeo não está disponível."
    if "not a valid url" in low:
        return "Link inválido."
    if "unsupported url" in low:
        return "Esse link não é do YouTube."
    if "requested format is not available" in low:
        return "Não encontramos um formato disponível para este vídeo."
    if "no video formats found" in low or "report this issue" in low or "is live" in low or "live event" in low:
        return (
            "Não foi possível analisar este vídeo. Ele pode ser uma transmissão ao vivo "
            "ou ter alguma restrição de acesso, e isso não é suportado."
        )
    if "timed out" in low or "timeout" in low:
        return "A conexão demorou demais. Tente novamente."
    if not msg or "traceback" in low or "http://" in low or "https://" in low or len(msg) > 200:
        return "Não foi possível analisar este vídeo. Tente novamente em instantes ou use outro link."
    return msg[:240]


def normalize_link(raw) -> tuple[str, str, urllib.parse.ParseResult]:
    text = str(raw or "").strip()
    if not text:
        raise MediaError("Cole um link para começar.")
    match = re.search(r"https?://[^\s<>\"']+", text)
    url = match.group(0) if match else text
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", url):
        url = "https://" + url
    url = url.rstrip(".,;)]}")
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in ("http", "https") or not host:
        raise MediaError("Link inválido. Cole um endereço do YouTube ou do Spotify.")
    return url, host, parsed


def is_youtube_host(host: str) -> bool:
    return host in ("youtube.com", "youtu.be") or host.endswith(".youtube.com")


def is_spotify_host(host: str) -> bool:
    return host == "spotify.com" or host.endswith(".spotify.com")


def cookies_file() -> Path | None:
    """Arquivo de cookies do YouTube (opcional).

    Necessário ao rodar num servidor/VPS: o YouTube bloqueia IPs de
    datacenter pedindo verificação de login ("Sign in to confirm you're
    not a bot"). Exporte os cookies de um navegador logado no YouTube
    (formato Netscape) e salve em data/cookies.txt ou aponte
    LUME_COOKIES_FILE para o arquivo.
    """
    try:
        if COOKIES_FILE.is_file() and COOKIES_FILE.stat().st_size > 0:
            return COOKIES_FILE
    except OSError:
        pass
    return None


def run_ytdlp_json(args: list[str], timeout: int = 75) -> dict:
    # O zipapp de bin/ carrega os plugins instalados no ambiente
    # (como o provedor de PO Token) normalmente.
    cmd = [sys.executable, str(YTDLP_BIN)]
    cookies = cookies_file()
    if cookies:
        cmd += ["--cookies", str(cookies)]
    if POT_PROVIDER_URL:
        cmd += ["--extractor-args", f"youtubepot-bgutilhttp:base_url={POT_PROVIDER_URL}"]
    cmd += args
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise MediaError("O YouTube demorou demais para responder. Tente novamente.")
    except OSError as exc:
        raise MediaError("Não foi possível iniciar o leitor de links: " + str(exc))
    if proc.returncode != 0:
        raise MediaError(friendly_error(proc.stderr or proc.stdout))
    out = (proc.stdout or "").strip()
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        start = out.find("{")
        if start >= 0:
            try:
                return json.loads(out[start:])
            except json.JSONDecodeError:
                pass
        raise MediaError(friendly_error(proc.stderr or out))


def save_library_locked() -> None:
    try:
        tmp = LIBRARY_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(LIBRARY, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, LIBRARY_FILE)
    except OSError:
        traceback.print_exc()


def load_library() -> None:
    if not LIBRARY_FILE.exists():
        return
    try:
        data = json.loads(LIBRARY_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    if not isinstance(data, list):
        return
    for item in data:
        if not isinstance(item, dict) or not item.get("id") or not item.get("file"):
            continue
        if (DOWNLOAD_DIR / str(item["file"])).is_file():
            LIBRARY.append(item)


# --------------------------------------------------------------------------
# Miniaturas (capas)
# --------------------------------------------------------------------------

def detect_image_ext(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return None


def cached_thumb_path(video_id: str) -> Path | None:
    for ext in (".jpg", ".webp", ".png"):
        candidate = THUMBS_DIR / f"{video_id}{ext}"
        if candidate.exists() and candidate.stat().st_size > 512:
            return candidate
    return None


def cached_thumb_url(video_id: str) -> str | None:
    found = cached_thumb_path(video_id)
    return f"/thumbs/{found.name}" if found else None


def ensure_thumb(url: str, video_id: str) -> str | None:
    if not url or not re.fullmatch(r"[A-Za-z0-9_-]{6,24}", video_id or ""):
        return None
    existing = cached_thumb_path(video_id)
    if existing:
        return f"/thumbs/{existing.name}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = resp.read(3_000_001)
        if not data or len(data) > 3_000_000:
            return None
        ext = detect_image_ext(data)
        if not ext:
            return None
        dest = THUMBS_DIR / f"{video_id}{ext}"
        dest.write_bytes(data)
        return f"/thumbs/{dest.name}"
    except Exception:
        return None


# --------------------------------------------------------------------------
# Busca, Spotify e análise de links
# --------------------------------------------------------------------------

def search_youtube(query: str, limit: int = 6) -> list[dict]:
    q = str(query or "").strip()
    if not q:
        raise MediaError("Digite o nome de uma música ou vídeo para buscar.")
    q = q[:160]
    data = run_ytdlp_json(
        ["--flat-playlist", "-J", "--no-warnings", f"ytsearch{limit}:{q}"], timeout=50
    )
    entries = data.get("entries") or []
    results: list[dict] = []
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        vid = str(entry.get("id") or "")
        if not vid or vid in seen or not re.fullmatch(r"[A-Za-z0-9_-]{6,24}", vid):
            continue
        seen.add(vid)
        results.append(
            {
                "id": vid,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "title": entry.get("title") or "Vídeo sem título",
                "channel": entry.get("channel") or entry.get("uploader") or "YouTube",
                "duration": entry.get("duration"),
                "thumbnail": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
            }
        )
    if not results:
        raise MediaError("Não encontramos resultados para essa busca. Tente outras palavras.")
    return results


def spotify_info(url: str, parsed: urllib.parse.ParseResult) -> dict:
    if "/track/" not in parsed.path:
        raise MediaError(
            "Por enquanto o Lume entende links de faixas individuais do Spotify. "
            "Playlists e álbuns não são baixados."
        )
    oembed = "https://open.spotify.com/oembed?url=" + urllib.parse.quote(url, safe="")
    try:
        req = urllib.request.Request(oembed, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=12) as resp:
            meta = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        raise MediaError(
            "Não conseguimos ler esse link do Spotify. Confira se a faixa é pública e tente de novo."
        )
    title = str(meta.get("title") or "Faixa do Spotify").strip()
    artist = str(meta.get("artist_name") or meta.get("author_name") or "").strip()
    query = f"{title} {artist}".strip()
    candidates: list[dict] = []
    search_error = None
    try:
        candidates = search_youtube(query, 5)
    except MediaError as exc:
        search_error = str(exc)
    return {
        "type": "spotify",
        "source": "Spotify",
        "title": title,
        "artist": artist,
        "query": query,
        "thumbnail": meta.get("thumbnail_url") or "",
        "spotifyUrl": url,
        "candidates": candidates,
        "searchError": search_error,
    }


def video_info(url: str, parsed: urllib.parse.ParseResult) -> dict:
    if parsed.path.rstrip("/") == "/playlist":
        raise MediaError("Playlists ainda não são suportadas. Cole o link de um vídeo.")
    data = run_ytdlp_json(
        ["-J", "--skip-download", "--no-playlist", "--no-warnings", url], timeout=90
    )
    if data.get("_type") in ("playlist", "multi_video"):
        raise MediaError("Playlists ainda não são suportadas. Cole o link de um vídeo.")
    if data.get("is_live") or data.get("live_status") in ("is_live", "is_upcoming"):
        raise MediaError("Transmissões ao vivo não são suportadas. Use um vídeo já publicado.")
    vid = str(data.get("id") or "")
    raw_heights: set[int] = set()
    for fmt in data.get("formats") or []:
        if not isinstance(fmt, dict):
            continue
        height = fmt.get("height")
        vcodec = fmt.get("vcodec")
        if not height or not vcodec or vcodec == "none":
            continue
        if str(fmt.get("protocol") or "").startswith("mhtml"):
            continue
        raw_heights.add(int(height))
    heights = [h for h in (1080, 720, 480, 360) if h in raw_heights]
    if not heights and raw_heights:
        heights = [max(raw_heights)]
    if not heights:
        heights = ["best"]

    title = str(data.get("title") or "Vídeo sem título")
    channel = str(data.get("channel") or data.get("uploader") or "YouTube")
    duration = int(data.get("duration") or 0)
    views = int(data.get("view_count") or 0)
    raw_thumb = data.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    thumb = ensure_thumb(raw_thumb, vid)
    if not thumb:
        thumb = ensure_thumb(f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg", vid)
    return {
        "type": "video",
        "source": "YouTube",
        "id": vid,
        "url": data.get("webpage_url") or url,
        "title": title,
        "channel": channel,
        "duration": duration,
        "viewCount": views,
        "thumbnail": thumb or raw_thumb,
        "heights": heights,
    }


def get_info(raw) -> dict:
    url, host, parsed = normalize_link(raw)
    if is_spotify_host(host):
        return spotify_info(url, parsed)
    if is_youtube_host(host):
        return video_info(url, parsed)
    raise MediaError("Por enquanto o Lume aceita links do YouTube e do Spotify.")


# --------------------------------------------------------------------------
# Downloads
# --------------------------------------------------------------------------

def build_options(job: dict, progress_hook, pp_hook) -> dict:
    mode = job["mode"]
    quality = job["quality"]
    opts: dict = {
        "outtmpl": str(DOWNLOAD_DIR / "%(title).120s [%(id)s].%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "retries": 3,
        "fragment_retries": 3,
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [pp_hook],
        "logger": _SilentLogger(),
        "nocolor": True,
        "consoletitle": False,
    }
    cookies = cookies_file()
    if cookies:
        opts["cookiefile"] = str(cookies)
    if POT_PROVIDER_URL:
        opts["extractor_args"] = {
            "youtubepot-bgutilhttp": {"base_url": [POT_PROVIDER_URL]}
        }
    if mode == "audio":
        spec = AUDIO_QUALITIES[quality]
        opts["format"] = "bestaudio/best"
        pp = {"key": "FFmpegExtractAudio", "preferredcodec": spec["codec"]}
        if spec.get("quality"):
            pp["preferredquality"] = spec["quality"]
        opts["postprocessors"] = [pp]
    else:
        if quality == "best":
            opts["format"] = (
                "bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/"
                "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best"
            )
        else:
            h = int(quality)
            opts["format"] = (
                f"bestvideo[height<={h}][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={h}]+bestaudio/best[height<={h}]/best"
            )
        opts["merge_output_format"] = "mp4"
    return opts


def locate_download(video_id: str, before: set[str]) -> Path | None:
    marker = f"[{video_id}]."
    candidates: list[Path] = []
    try:
        names = os.listdir(DOWNLOAD_DIR)
    except OSError:
        return None
    for name in names:
        if marker not in name or name.startswith("."):
            continue
        if name.endswith((".part", ".ytdl", ".temp", ".tmp")):
            continue
        path = DOWNLOAD_DIR / name
        if path.is_file():
            candidates.append(path)
    if not candidates:
        return None
    fresh = [p for p in candidates if p.name not in before] or candidates
    fresh.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return fresh[0]


def _set_job(job_id: str, **fields) -> None:
    with LOCK:
        job = JOBS.get(job_id)
        if job is not None:
            job.update(fields)


def download_worker(job_id: str) -> None:
    with LOCK:
        job = dict(JOBS[job_id])
    mode, quality = job["mode"], job["quality"]
    video_id = job["videoId"]
    url = job["url"]
    try:
        before = set(os.listdir(DOWNLOAD_DIR))
    except OSError:
        before = set()

    def progress_hook(d: dict) -> None:
        try:
            status = d.get("status")
            if status == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                done_bytes = d.get("downloaded_bytes") or 0
                pct = None
                if total and total > 0:
                    pct = round(min(99.0, max(0.0, done_bytes / total * 100.0)), 1)
                _set_job(
                    job_id,
                    status="downloading",
                    stage="",
                    progress=pct,
                    downloaded=done_bytes,
                    total=total or None,
                    speed=d.get("speed"),
                    eta=d.get("eta"),
                )
            elif status == "finished":
                _set_job(
                    job_id,
                    status="processing",
                    progress=99,
                    stage="Preparando o arquivo...",
                    speed=None,
                    eta=0,
                )
        except Exception:
            pass

    def pp_hook(d: dict) -> None:
        try:
            if d.get("status") != "started":
                return
            pp = str(d.get("postprocessor") or "")
            if pp == "ExtractAudio":
                target = (AUDIO_QUALITIES.get(quality) or {}).get("ext", "audio").upper()
                stage = f"Convertendo para {target}..."
            elif pp == "Merger":
                stage = "Juntando vídeo e áudio em MP4..."
            elif pp == "FFmpegMetadata":
                stage = "Ajustando os detalhes..."
            elif pp == "MoveFiles":
                stage = "Salvando na pasta..."
            elif pp in ("FFmpegVideoRemuxer", "FFmpegVideoConvertor"):
                stage = "Preparando o vídeo em MP4..."
            else:
                stage = "Finalizando os detalhes..."
            _set_job(job_id, status="processing", progress=99, stage=stage, speed=None, eta=0)
        except Exception:
            pass

    opts = build_options(job, progress_hook, pp_hook)
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([url])
    except Exception as exc:
        _set_job(
            job_id,
            status="error",
            stage="",
            error=friendly_error(exc),
            speed=None,
            eta=None,
        )
        return

    final_path = locate_download(video_id, before)
    if not final_path:
        _set_job(
            job_id,
            status="error",
            stage="",
            error="O download terminou, mas não encontramos o arquivo na pasta.",
            speed=None,
            eta=None,
        )
        return

    try:
        size = final_path.stat().st_size
    except OSError:
        size = 0

    fmt_short = "MP4" if mode == "video" else AUDIO_QUALITIES[quality]["ext"].upper()
    with LOCK:
        current = JOBS.get(job_id)
        if current is None:
            return
        now = time.time()
        current.update(
            {
                "status": "done",
                "stage": "",
                "progress": 100,
                "downloaded": size,
                "total": size,
                "speed": None,
                "eta": 0,
                "file": final_path.name,
                "filesize": size,
                "doneAt": now,
                "error": None,
            }
        )
        entry = {
            "id": uuid.uuid4().hex[:12],
            "jobId": job_id,
            "videoId": video_id,
            "title": current["title"],
            "channel": current["channel"],
            "mode": mode,
            "format": fmt_short,
            "quality": quality,
            "qualityLabel": current["qualityLabel"],
            "file": final_path.name,
            "filesize": size,
            "duration": current.get("duration") or 0,
            "thumb": current.get("thumb"),
            "sourceUrl": url,
            "createdAt": now,
        }
        current["libraryId"] = entry["id"]
        LIBRARY.insert(0, entry)
        save_library_locked()


def public_job(job: dict) -> dict:
    return dict(job)


def create_download(body: dict) -> dict:
    mode = str(body.get("mode") or "")
    quality = str(body.get("quality") or "")
    meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
    video_id = str(meta.get("id") or "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,24}", video_id):
        raise MediaError("Não conseguimos identificar o vídeo. Analise o link novamente.")
    if mode == "audio":
        if quality not in AUDIO_QUALITIES:
            raise MediaError("Formato de áudio inválido.")
        spec = AUDIO_QUALITIES[quality]
        fmt_short = spec["ext"].upper()
        quality_label = spec["label"]
    elif mode == "video":
        if quality != "best" and not (quality.isdigit() and 144 <= int(quality) <= 4320):
            raise MediaError("Qualidade de vídeo inválida.")
        fmt_short = "MP4"
        quality_label = "MP4 melhor qualidade" if quality == "best" else f"MP4 {quality}p"
    else:
        raise MediaError("Escolha entre baixar música ou vídeo.")

    title = str(meta.get("title") or "Vídeo sem título").strip()[:300] or "Vídeo sem título"
    channel = str(meta.get("channel") or "YouTube").strip()[:200] or "YouTube"
    raw_duration = meta.get("duration")
    duration = float(raw_duration) if isinstance(raw_duration, (int, float)) else 0
    cached = cached_thumb_url(video_id)
    remote = meta.get("thumbnail")
    if not (isinstance(remote, str) and remote.startswith("https://")):
        remote = None
    thumb = cached or remote
    url = f"https://www.youtube.com/watch?v={video_id}"

    with LOCK:
        job_id = uuid.uuid4().hex[:12]
        now = time.time()
        job = {
            "id": job_id,
            "url": url,
            "videoId": video_id,
            "title": title,
            "channel": channel,
            "duration": duration,
            "mode": mode,
            "quality": quality,
            "format": fmt_short,
            "qualityLabel": quality_label,
            "thumb": thumb,
            "status": "queued",
            "stage": "Na fila...",
            "progress": 0,
            "speed": None,
            "eta": None,
            "downloaded": 0,
            "total": None,
            "file": None,
            "filesize": None,
            "error": None,
            "createdAt": now,
            "doneAt": None,
            "libraryId": None,
        }
        JOBS[job_id] = job
        snapshot = public_job(job)
    threading.Thread(target=download_worker, args=(job_id,), daemon=True).start()
    return {"job": snapshot}


# --------------------------------------------------------------------------
# Estado e ações auxiliares
# --------------------------------------------------------------------------

def pretty_dir() -> str:
    try:
        rel = DOWNLOAD_DIR.relative_to(Path.home())
        return "~/" + rel.as_posix()
    except ValueError:
        return str(DOWNLOAD_DIR)


def build_state() -> dict:
    with LOCK:
        jobs = sorted(JOBS.values(), key=lambda j: j.get("createdAt") or 0, reverse=True)
        lib: list[dict] = []
        for item in LIBRARY:
            file_name = str(item.get("file") or "")
            if not file_name or not (DOWNLOAD_DIR / file_name).is_file():
                continue
            entry = dict(item)
            entry["mediaUrl"] = "/media/" + urllib.parse.quote(file_name)
            lib.append(entry)
        return {
            "app": "Lume",
            "jobs": [public_job(j) for j in jobs],
            "library": lib,
            "downloadDir": pretty_dir(),
            "ytdlp": getattr(yt_dlp.version, "__version__", ""),
            "cookies": cookies_file() is not None,
            "libraryBytes": sum(
                int(i.get("filesize") or 0) for i in lib
            ),
        }


def delete_library_item(item_id: str) -> dict:
    """Remove um item da biblioteca e apaga o arquivo do disco."""
    item_id = str(item_id or "").strip()
    with LOCK:
        item = next((i for i in LIBRARY if str(i.get("id")) == item_id), None)
        if item is None:
            raise MediaError("Esse item não está mais na biblioteca.")
        LIBRARY.remove(item)
        save_library_locked()
        same_video = any(
            str(i.get("videoId")) == str(item.get("videoId")) for i in LIBRARY
        )
    freed = 0
    file_name = Path(str(item.get("file") or "")).name
    if file_name:
        target = DOWNLOAD_DIR / file_name
        try:
            if target.is_file():
                freed = target.stat().st_size
                target.unlink()
        except OSError as exc:
            raise MediaError("Não foi possível apagar o arquivo: " + str(exc))
    thumb = str(item.get("thumb") or "")
    if not same_video and thumb.startswith("/thumbs/"):
        try:
            (THUMBS_DIR / Path(thumb).name).unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True, "freed": freed, "title": item.get("title") or file_name}


def reveal_folder() -> dict:
    opener = shutil.which("xdg-open")
    if not opener:
        raise MediaError("Não encontrei um gerenciador de pastas neste sistema.")
    try:
        subprocess.Popen(
            [opener, str(DOWNLOAD_DIR)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        raise MediaError("Não foi possível abrir a pasta de downloads.")
    return {"ok": True}


# --------------------------------------------------------------------------
# Servidor HTTP
# --------------------------------------------------------------------------

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".wav": "audio/wav",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
}


class LumeHandler(BaseHTTPRequestHandler):
    server_version = "Lume/1.0"

    def log_message(self, fmt, *args):  # silencia o log de acesso padrão
        pass

    # ----- respostas -----
    def _send_json(self, obj: dict, status: int = 200) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_bytes(self, data: bytes, ctype: str, status: int, cache: str, head: bool) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        if head:
            return
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _serve_file(
        self, path: Path, ctype: str | None = None, cache: str = "no-store",
        range_ok: bool = False, head: bool = False,
    ) -> None:
        if ctype is None:
            ctype = CONTENT_TYPES.get(path.suffix.lower()) or "application/octet-stream"
        try:
            size = path.stat().st_size
        except OSError:
            self._send_json({"error": "Arquivo não encontrado."}, 404)
            return

        range_header = self.headers.get("Range")
        if range_ok and range_header:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if m and (m.group(1) or m.group(2)):
                if m.group(1):
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                else:
                    length = int(m.group(2))
                    start = max(0, size - length)
                    end = size - 1
                if start < 0 or start >= size or end < start:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, size - 1)
                length = end - start + 1
                self.send_response(206)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", cache)
                self.end_headers()
                if head:
                    return
                try:
                    with path.open("rb") as fh:
                        fh.seek(start)
                        remaining = length
                        while remaining > 0:
                            chunk = fh.read(min(65536, remaining))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            remaining -= len(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return

        if not range_ok and size <= 2_000_000:
            try:
                data = path.read_bytes()
            except OSError:
                self._send_json({"error": "Arquivo não encontrado."}, 404)
                return
            self._send_bytes(data, ctype, 200, cache, head)
            return

        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        if range_ok:
            self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        if head:
            return
        try:
            with path.open("rb") as fh:
                while True:
                    chunk = fh.read(262144)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _safe_child(self, base: Path, name: str) -> Path | None:
        if not name or "/" in name or "\\" in name or name.startswith(".") or "\x00" in name:
            return None
        base_resolved = base.resolve()
        target = (base_resolved / name).resolve()
        if target.parent != base_resolved:
            return None
        return target if target.is_file() else None

    # ----- GET / HEAD -----
    def do_GET(self):
        self._handle_get(head=False)

    def do_HEAD(self):
        self._handle_get(head=True)

    def _handle_get(self, head: bool):
        try:
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)
            if path in ("/", "/index.html"):
                self._serve_file(STATIC_DIR / "index.html", "text/html; charset=utf-8", "no-cache", head=head)
            elif path.startswith("/static/"):
                rel = path[len("/static/"):]
                target = (STATIC_DIR / rel).resolve()
                static_root = STATIC_DIR.resolve()
                if static_root not in target.parents or not target.is_file():
                    self._send_json({"error": "Arquivo não encontrado."}, 404)
                    return
                cache = "no-cache" if target.suffix.lower() in (".css", ".js") else "public, max-age=86400"
                self._serve_file(target, cache=cache, head=head)
            elif path.startswith("/thumbs/"):
                target = self._safe_child(THUMBS_DIR, path[len("/thumbs/"):])
                if not target:
                    self._send_json({"error": "Imagem não encontrada."}, 404)
                    return
                self._serve_file(target, cache="public, max-age=86400", head=head)
            elif path.startswith("/media/"):
                target = self._safe_child(DOWNLOAD_DIR, path[len("/media/"):])
                if not target:
                    self._send_json({"error": "Arquivo não encontrado."}, 404)
                    return
                self._serve_file(target, cache="no-store", range_ok=True, head=head)
            elif path == "/api/state":
                self._send_json(build_state())
            elif path == "/api/health":
                self._send_json({"ok": True, "app": "Lume"})
            else:
                self._send_json({"error": "Página não encontrada."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            traceback.print_exc()
            try:
                self._send_json({"error": "Algo deu errado no servidor. Tente novamente."}, 500)
            except Exception:
                pass

    # ----- POST -----
    def do_POST(self):
        try:
            path = urllib.parse.urlparse(self.path).path
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length > 2_000_000:
                raise MediaError("Requisição grande demais.")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise MediaError("Dados inválidos.")
            if not isinstance(body, dict):
                raise MediaError("Dados inválidos.")

            if path == "/api/info":
                self._send_json(get_info(body.get("url") or ""))
            elif path == "/api/search":
                self._send_json({"results": search_youtube(str(body.get("query") or ""), 6)})
            elif path == "/api/download":
                self._send_json(create_download(body))
            elif path == "/api/delete":
                self._send_json(delete_library_item(body.get("id") or ""))
            elif path == "/api/reveal":
                self._send_json(reveal_folder())
            else:
                self._send_json({"error": "Página não encontrada."}, 404)
        except MediaError as exc:
            self._send_json({"error": str(exc)}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            traceback.print_exc()
            try:
                self._send_json({"error": "Algo deu errado no servidor. Tente novamente."}, 500)
            except Exception:
                pass


def main() -> None:
    load_library()
    try:
        httpd = ThreadingHTTPServer((HOST, PORT), LumeHandler)
    except OSError:
        print(f"Já existe um Lume rodando em http://{HOST}:{PORT}", flush=True)
        return
    httpd.daemon_threads = True
    print(f"Lume no ar em http://{HOST}:{PORT}", flush=True)
    print(f"Pasta de downloads: {DOWNLOAD_DIR}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
