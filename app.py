import os
import re
import uuid
import time
import shutil
import threading
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional, List

from flask import Flask, render_template, request, jsonify, send_from_directory
import yt_dlp

try:
    import pyperclip
except ImportError:
    pyperclip = None

app = Flask(__name__)

def get_default_download_dir() -> Path:
    for candidate in (
        Path.home() / "Downloads" / "SoloDL",
        Path(__file__).resolve().parent / "downloads",
        Path("/tmp/solodl_downloads"),
    ):
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            return candidate
        except OSError:
            continue
    return Path("/tmp")


DEFAULT_DOWNLOAD_DIR = get_default_download_dir()

def get_ffmpeg_path() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


FFMPEG_PATH = get_ffmpeg_path()
FFPROBE_PATH = shutil.which("ffprobe") or "ffprobe"


def get_cookie_file() -> Optional[str]:
    env_cookies = os.environ.get("YT_COOKIES", "").strip()
    if env_cookies:
        cookie_path = Path("/tmp/yt_cookies.txt") if os.name != "nt" else Path(__file__).resolve().parent / "yt_cookies.txt"
        cookie_path.write_text(env_cookies, encoding="utf-8")
        return str(cookie_path)
    local_cookies = Path(__file__).resolve().parent / "cookies.txt"
    if local_cookies.exists():
        return str(local_cookies)
    return None

# In-memory job store
JOBS: Dict[str, Dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name).strip()
    return cleaned[:140] or "video"


def format_seconds(sec: float) -> str:
    sec = max(0, int(round(sec)))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def list_recent_files(download_dir: Path, limit: int = 12) -> List[Dict[str, Any]]:
    if not download_dir.exists():
        return []
    files = []
    for p in download_dir.iterdir():
        if p.is_file() and not p.name.endswith((".part", ".ytdl", ".temp")):
            stat = p.stat()
            files.append({
                "name": p.name,
                "path": str(p),
                "ext": p.suffix.lstrip(".").upper() or "FILE",
                "size_mb": round(stat.st_size / (1024 * 1024), 2),
                "mtime": stat.st_mtime,
            })
    files.sort(key=lambda x: x["mtime"], reverse=True)
    return files[:limit]


@app.route("/")
def index():
    return render_template("index.html", default_dir=str(DEFAULT_DOWNLOAD_DIR))


@app.route("/config")
def hf_config():
    return jsonify({"version": "6.32.0", "mode": "blocks", "components": [], "dependencies": []})


@app.route("/healthz")
def healthz():
    return jsonify({"status": "ok"})


@app.route("/api/clipboard", methods=["GET"])
def get_clipboard():
    if pyperclip is None:
        return jsonify({"ok": False, "error": "pyperclip not available"}), 500
    try:
        text = pyperclip.paste() or ""
        return jsonify({"ok": True, "text": text.strip()})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)}), 500


@app.route("/api/info", methods=["POST"])
def fetch_info():
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not url:
        return jsonify({"ok": False, "error": "Please enter a YouTube URL."}), 400

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "remote_components": ["ejs:github"],
    }
    cookie_file = get_cookie_file()
    if cookie_file:
        ydl_opts["cookiefile"] = cookie_file
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as exc:
        return jsonify({"ok": False, "error": f"Could not fetch video info: {exc}"}), 400

    if not info:
        return jsonify({"ok": False, "error": "No video metadata returned."}), 404

    heights = set()
    for fmt in info.get("formats") or []:
        h = fmt.get("height")
        vcodec = fmt.get("vcodec")
        if h and vcodec and vcodec != "none":
            heights.add(int(h))

    duration = float(info.get("duration") or 0)
    return jsonify({
        "ok": True,
        "id": info.get("id"),
        "title": info.get("title") or "Untitled Video",
        "uploader": info.get("uploader") or info.get("channel") or "Unknown Channel",
        "duration": duration,
        "duration_str": format_seconds(duration),
        "thumbnail": info.get("thumbnail") or "",
        "view_count": info.get("view_count") or 0,
        "available_heights": sorted(list(heights), reverse=True),
        "webpage_url": info.get("webpage_url") or url,
    })


@app.route("/api/files", methods=["GET"])
def get_files():
    folder = request.args.get("folder") or str(DEFAULT_DOWNLOAD_DIR)
    download_dir = Path(folder)
    return jsonify({"ok": True, "files": list_recent_files(download_dir)})


@app.route("/api/open-folder", methods=["POST"])
def open_folder():
    if os.name != "nt":
        return jsonify({"ok": False, "error": "Folder reveal is only available on local Windows. Use Save File instead."}), 400
    data = request.get_json(silent=True) or {}
    file_path = data.get("path")
    folder_path = data.get("folder") or str(DEFAULT_DOWNLOAD_DIR)

    try:
        if file_path and Path(file_path).exists():
            subprocess.Popen(["explorer", "/select,", str(Path(file_path))])
        else:
            target = Path(folder_path)
            target.mkdir(parents=True, exist_ok=True)
            os.startfile(str(target))
        return jsonify({"ok": True})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)}), 500


@app.route("/api/download-file/<path:filename>", methods=["GET"])
def serve_file(filename: str):
    folder = request.args.get("folder") or str(DEFAULT_DOWNLOAD_DIR)
    return send_from_directory(folder, filename, as_attachment=True)


def update_job(job_id: str, **kwargs):
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(kwargs)


def run_download_job(job_id: str, params: Dict[str, Any]):
    url = params["url"]
    mode = params.get("mode", "video")  # "video" or "audio"
    video_format = params.get("video_format", "mp4_edit")  # mp4_edit, mp4_fast, mov, mkv, webm
    resolution = params.get("resolution", "best")  # best, 2160, 1440, 1080, 720, 480, 360, 240, 144
    mp3_quality = params.get("mp3_quality", "320")  # 320, 256, 192, 128, 96, 0
    trim_enabled = bool(params.get("trim_enabled", False))
    trim_start = float(params.get("trim_start") or 0)
    trim_end = float(params.get("trim_end") or 0)
    output_dir = Path(params.get("output_dir") or str(DEFAULT_DOWNLOAD_DIR))
    output_dir.mkdir(parents=True, exist_ok=True)

    update_job(job_id, status="downloading", stage="Initializing yt-dlp...", progress=2.0)

    def progress_hook(d: Dict[str, Any]):
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            pct = (downloaded / total * 100.0) if total > 0 else 0.0
            # Scale download phase to 5% - 82% if post-processing is needed
            scaled_pct = min(82.0, 5.0 + pct * 0.77)
            speed = d.get("_speed_str") or ""
            eta = d.get("_eta_str") or ""
            update_job(
                job_id,
                status="downloading",
                stage="Downloading stream...",
                progress=round(scaled_pct, 1),
                speed=speed.strip(),
                eta=eta.strip(),
            )
        elif status == "finished":
            update_job(
                job_id,
                status="processing",
                stage="FFmpeg processing & muxing...",
                progress=85.0,
                speed="",
                eta="",
            )

    def postprocessor_hook(d: Dict[str, Any]):
        if d.get("status") == "started":
            update_job(
                job_id,
                status="processing",
                stage=f"FFmpeg: {d.get('postprocessor', 'Converting')}...",
                progress=90.0,
            )
        elif d.get("status") == "finished":
            update_job(job_id, progress=96.0)

    trim_suffix = ""
    if trim_enabled and trim_end > trim_start:
        s_tag = format_seconds(trim_start).replace(":", "-")
        e_tag = format_seconds(trim_end).replace(":", "-")
        trim_suffix = f" [{s_tag}_to_{e_tag}]"

    unique_tag = uuid.uuid4().hex[:4]
    outtmpl = str(output_dir / f"%(title).120s{trim_suffix} ({unique_tag}).%(ext)s")

    ydl_opts: Dict[str, Any] = {
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": FFMPEG_PATH,
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [postprocessor_hook],
        "windowsfilenames": True,
        "remote_components": ["ejs:github"],
    }
    cookie_file = get_cookie_file()
    if cookie_file:
        ydl_opts["cookiefile"] = cookie_file

    if trim_enabled and trim_end > trim_start:
        ydl_opts["download_ranges"] = yt_dlp.utils.download_range_func(None, [(trim_start, trim_end)])
        ydl_opts["force_keyframes_at_cuts"] = True

    if mode == "audio":
        ydl_opts["format"] = "bestaudio/best"
        quality_val = "0" if mp3_quality == "V0" else mp3_quality
        ydl_opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": quality_val,
            },
            {"key": "FFmpegMetadata"},
        ]
    else:
        if resolution == "best":
            fmt_str = "bestvideo*+bestaudio/best"
        else:
            fmt_str = (
                f"bestvideo*[height<={resolution}]+bestaudio/"
                f"best[height<={resolution}]/bestvideo*+bestaudio/best"
            )

        if video_format == "mp4_fast":
            if resolution == "best":
                fmt_str = "bestvideo*[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/bestvideo*+bestaudio/best"
            else:
                fmt_str = (
                    f"bestvideo*[height<={resolution}][ext=mp4]+bestaudio[ext=m4a]/"
                    f"best[height<={resolution}][ext=mp4]/"
                    f"bestvideo*[height<={resolution}]+bestaudio/best[height<={resolution}]/best"
                )
            ydl_opts["format"] = fmt_str
            ydl_opts["merge_output_format"] = "mp4"
        elif video_format == "mp4_edit":
            ydl_opts["format"] = fmt_str
            ydl_opts["merge_output_format"] = "mkv"
            # Convert to universal editing-ready H.264 + AAC MP4 after download
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegVideoConvertor",
                    "preferedformat": "mp4",
                }
            ]
            ydl_opts["postprocessor_args"] = {
                "VideoConvertor": [
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "20",
                    "-threads", "2",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-movflags", "+faststart",
                ]
            }
        elif video_format == "mov":
            ydl_opts["format"] = fmt_str
            ydl_opts["merge_output_format"] = "mkv"
            ydl_opts["postprocessors"] = [
                {"key": "FFmpegVideoConvertor", "preferedformat": "mov"}
            ]
            ydl_opts["postprocessor_args"] = {
                "VideoConvertor": [
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "20",
                    "-threads", "2",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-movflags", "+faststart",
                ]
            }
        elif video_format == "mkv":
            ydl_opts["format"] = fmt_str
            ydl_opts["merge_output_format"] = "mkv"
        elif video_format == "webm":
            ydl_opts["format"] = fmt_str
            ydl_opts["merge_output_format"] = "webm"

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            final_path: Optional[str] = None
            if info:
                requested = info.get("requested_downloads")
                if requested and isinstance(requested, list):
                    final_path = requested[0].get("filepath")
                if not final_path:
                    final_path = ydl.prepare_filename(info)

            # Locate actual file on disk (extension may have changed via postprocessor)
            resolved_file: Optional[Path] = None
            if final_path:
                fp = Path(final_path)
                if fp.exists():
                    resolved_file = fp
                else:
                    # Search by unique_tag in output_dir
                    for cand in output_dir.glob(f"*({unique_tag})*"):
                        if cand.is_file() and not cand.name.endswith((".part", ".ytdl", ".temp")):
                            resolved_file = cand
                            break

            update_job(
                job_id,
                status="completed",
                stage="Ready for editing!",
                progress=100.0,
                file_path=str(resolved_file) if resolved_file else "",
                file_name=resolved_file.name if resolved_file else "",
            )
    except Exception as exc:
        update_job(
            job_id,
            status="error",
            stage="Download failed",
            error=str(exc),
        )


@app.route("/api/download", methods=["POST"])
def start_download():
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not url:
        return jsonify({"ok": False, "error": "URL is required."}), 400

    job_id = uuid.uuid4().hex[:10]
    with JOBS_LOCK:
        JOBS[job_id] = {
            "id": job_id,
            "status": "queued",
            "stage": "Queued...",
            "progress": 0.0,
            "speed": "",
            "eta": "",
            "file_path": "",
            "file_name": "",
            "error": "",
            "created_at": time.time(),
        }

    thread = threading.Thread(target=run_download_job, args=(job_id, data), daemon=True)
    thread.start()
    return jsonify({"ok": True, "job_id": job_id})


@app.route("/api/status/<job_id>", methods=["GET"])
def job_status(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return jsonify({"ok": False, "error": "Job not found"}), 404
        return jsonify({"ok": True, "job": dict(job)})


if __name__ == "__main__":
    import webbrowser
    is_hf = bool(os.environ.get("SPACE_ID"))
    env_port = os.environ.get("PORT")
    port = int(env_port or (7860 if is_hf else 5050))

    if is_hf:
        import gradio as gr
        from a2wsgi import WSGIMiddleware

        class KeepPrefixWSGI:
            def __init__(self, wsgi, prefix: str):
                self.wsgi = wsgi
                self.prefix = prefix

            def __call__(self, environ, start_response):
                environ["PATH_INFO"] = self.prefix + environ.get("PATH_INFO", "")
                environ["SCRIPT_NAME"] = ""
                return self.wsgi(environ, start_response)

        with gr.Blocks() as demo:
            gr.Markdown("### ⚡ Loading SOLO·DL Studio...")
            demo.load(None, None, None, js="() => { window.location.replace('/ui/'); }")

        demo.launch(server_name="0.0.0.0", server_port=port, ssr_mode=False, prevent_thread_lock=True)
        demo.app.mount("/ui", WSGIMiddleware(app))
        demo.app.mount("/api", WSGIMiddleware(KeepPrefixWSGI(app, "/api")))
        demo.app.mount("/static", WSGIMiddleware(KeepPrefixWSGI(app, "/static")))
        print("SoloDL (HF Gradio + Flask) mounted and running!")
        while True:
            time.sleep(3600)
    else:
        host = "0.0.0.0" if env_port else "127.0.0.1"
        url = f"http://{host}:{port}"
        print(f"SoloDL YouTube Downloader running at {url}")
        if not env_port and os.name == "nt":
            threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{port}")).start()
        app.run(host=host, port=port, debug=False, threaded=True)
