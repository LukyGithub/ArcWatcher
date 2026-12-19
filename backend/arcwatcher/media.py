"""Video probing, thumbnails and browser-friendly H.264 proxies."""
from __future__ import annotations

import math
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from .calibration import CalibrationError
from .config import ARTIFACT_DIR, PROXY_HEIGHT, ensure_dirs
from . import db

_PROXY_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="proxy")
_PROXY_LOCK = threading.Lock()
_PROXY_INFLIGHT: dict[str, threading.Event] = {}


def probe_video(path: str | Path) -> dict:
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"Video not found: {p}")
    cap = cv2.VideoCapture(str(p))
    if not cap.isOpened():
        raise RuntimeError("OpenCV could not open this video")
    width = int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
    height = int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
    frame_count = int(round(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0))
    ok, _ = cap.read()
    cap.release()
    if not ok or width <= 0 or height <= 0:
        raise RuntimeError("No decodable video frames were found")
    if fps <= 0:
        fps = 30.0
    # Some containers report a nominal frame count slightly off; it is only used
    # for the initial timeline and updated from the proxy if necessary.
    duration = frame_count / fps if frame_count > 0 else 0.0
    return {
        "width": width, "height": height, "container_fps": fps, "frame_count": frame_count,
        "duration": duration, "file_size": p.stat().st_size,
    }


def probe_image(path: str | Path) -> dict:
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"Image not found: {p}")
    try:
        data = np.fromfile(str(p), dtype=np.uint8)
        img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError("OpenCV could not decode this image") from exc
    if img is None or img.shape[0] <= 0 or img.shape[1] <= 0:
        raise RuntimeError("No decodable image was found")
    h, w = img.shape[:2]
    return {"width": int(w), "height": int(h), "file_size": p.stat().st_size}


def read_image_jpeg(path: str | Path, quality: int = 95) -> bytes | None:
    p = Path(path)
    try:
        data = np.fromfile(str(p), dtype=np.uint8)
        img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    except Exception:  # noqa: BLE001
        return None
    if img is None:
        return None
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, int(quality)])
    return buf.tobytes() if ok else None


_FILENAME_RE = re.compile(
    r"(?P<rpm>\d{2,4}(?:\.\d+)?)\s*(?:rpm)?[\s_\-]*(?P<type>blue|yellow|mixed)(?:[\s_\-]|$)",
    re.IGNORECASE,
)


def guess_metadata(filename: str) -> dict:
    """Guess RPM / ball type / effective FPS from a filename like ``130-blue.mp4``."""
    stem = Path(filename).stem
    out = {"rpm": 0.0, "ball_type": "blue", "effective_fps": None, "blurry": False}
    m = _FILENAME_RE.search(stem)
    if m:
        try:
            out["rpm"] = float(m.group("rpm"))
        except ValueError:
            pass
        out["ball_type"] = m.group("type").lower()
    else:
        low = stem.lower()
        for t in ("yellow", "blue", "mixed"):
            if t in low:
                out["ball_type"] = t
                break
        m2 = re.search(r"(\d{2,4})\s*(?:rpm)?", stem)
        if m2:
            try:
                out["rpm"] = float(m2.group(1))
            except ValueError:
                pass
    if "blur" in stem.lower():
        out["blurry"] = True
    m3 = re.search(r"(\d{2,3})\s*fps", stem, re.IGNORECASE)
    if m3:
        try:
            out["effective_fps"] = float(m3.group(1))
        except ValueError:
            pass
    return out


def safe_filename(name: str) -> str:
    base = Path(name or "video.mp4").name
    base = re.sub(r"[^A-Za-z0-9._\- ()\[\]]+", "_", base)
    return base[:180] or "video.mp4"


def thumbnail_path(video_id: str) -> Path:
    return ARTIFACT_DIR / f"thumb_{video_id}.jpg"


def proxy_path(video_id: str) -> Path:
    return ARTIFACT_DIR / f"proxy_{video_id}.mp4"


def frame_cache_path(video_id: str, frame: int) -> Path:
    return ARTIFACT_DIR / f"frame_{video_id}_{int(frame)}.jpg"


def generate_thumbnail(source: str, video_id: str, frame: int | None = None) -> str | None:
    ensure_dirs()
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        return None
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        target = int(count * 0.28) if frame is None and count > 0 else int(frame or 0)
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, target))
        ok, img = cap.read()
        if not ok:
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ok, img = cap.read()
        if not ok:
            return None
        h, w = img.shape[:2]
        tw = 720
        if w > tw:
            img = cv2.resize(img, (tw, int(round(h * tw / w))), interpolation=cv2.INTER_AREA)
        dest = thumbnail_path(video_id)
        if not cv2.imwrite(str(dest), img, [cv2.IMWRITE_JPEG_QUALITY, 82]):
            return None
        return str(dest)
    finally:
        cap.release()


def read_frame(source: str, frame: int, cache_key: str | None = None) -> bytes | None:
    """Read one original-resolution frame and return JPEG bytes (cached on disk)."""
    ensure_dirs()
    cache = None
    if cache_key:
        cache = frame_cache_path(cache_key, frame)
        if cache.exists():
            try:
                return cache.read_bytes()
            except OSError:
                pass
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        return None
    try:
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(frame)))
        ok, img = cap.read()
        if not ok:
            return None
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        if not ok:
            return None
        data = buf.tobytes()
        if cache is not None:
            try:
                cache.write_bytes(data)
            except OSError:
                pass
        return data
    finally:
        cap.release()


def proxy_frame_times(proxy: str, video_id: str, frame_count: int) -> list[float]:
    """Frame presentation times (seconds, first frame at 0) for the preview proxy.

    Phone clips are often slightly variable-frame-rate, so the browser's
    currentTime must be mapped with real frame times rather than a nominal fps.
    """
    ensure_dirs()
    cache = ARTIFACT_DIR / f"times_{video_id}.json"
    if cache.exists():
        try:
            import json
            arr = json.loads(cache.read_text(encoding="utf-8"))
            if isinstance(arr, list) and len(arr) == frame_count and all(isinstance(x, (int, float)) for x in arr):
                return [float(x) for x in arr]
        except Exception:  # noqa: BLE001
            pass
    times: list[float] = []
    try:
        ff = get_ffmpeg_exe()
        r = subprocess.run(
            [ff, "-hide_banner", "-loglevel", "info", "-i", proxy, "-an", "-vf", "showinfo", "-f", "null", "-"],
            capture_output=True, text=True, timeout=180,
        )
        for m in re.finditer(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)", r.stderr or ""):
            times.append(float(m.group(1)))
    except Exception:  # noqa: BLE001
        times = []
    if len(times) != frame_count or not times:
        # fallback to a nominal uniform timeline
        fps = 30.0
        try:
            cap = cv2.VideoCapture(proxy)
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
            cap.release()
        except cv2.error:
            pass
        times = [i / max(1.0, fps) for i in range(frame_count)]
    t0 = times[0]
    times = [max(0.0, t - t0) for t in times]
    try:
        import json
        cache.write_text(json.dumps(times), encoding="utf-8")
    except OSError:
        pass
    return times


def _build_proxy(src: str, video_id: str, fps: float) -> tuple[bool, str | None]:
    ensure_dirs()
    dest = proxy_path(video_id)
    ff = get_ffmpeg_exe()
    tmp = dest.with_suffix(".tmp.mp4")
    base = [
        ff, "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-map", "0:v:0", "-an",
        "-vf", f"scale=-2:{PROXY_HEIGHT}:flags=lanczos",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
    ]
    # Important: frame count of the proxy must match the source exactly, because the
    # analysis and overlays are keyed by source-frame index.  Forcing CFR can insert
    # duplicate frames at phone clip boundaries, so pass timestamps through.
    cmd = base + ["-fps_mode", "passthrough", str(tmp)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
        if r.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 1024:
            err = (r.stderr or "ffmpeg failed").strip().splitlines()[-1:] or ["ffmpeg failed"]
            # fallback: let ffmpeg choose its default timing mode
            r2 = subprocess.run(base + [str(tmp)], capture_output=True, text=True, timeout=900)
            if r2.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 1024:
                return False, (err[0] if err else "Proxy generation failed")[:500]
        tmp.replace(dest)
        # Cached frame timestamps belong to the previous proxy.
        try:
            (ARTIFACT_DIR / f"times_{video_id}.json").unlink(missing_ok=True)
            for old in ARTIFACT_DIR.glob(f"frame_{video_id}_*.jpg"):
                old.unlink(missing_ok=True)
        except OSError:
            pass
        return True, None
    except Exception as exc:  # noqa: BLE001
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False, str(exc)[:500]


def _finish_proxy(video_id: str, ok: bool, err: str | None) -> None:
    if ok:
        db.update_video(video_id, {"proxy_path": str(proxy_path(video_id)), "proxy_status": "ready", "proxy_error": None})
    else:
        db.update_video(video_id, {"proxy_status": "failed", "proxy_error": err})


def _proxy_task(video_id: str, event: threading.Event) -> None:
    try:
        video = db.get_video(video_id)
        if video is None:
            return
        ok, err = _build_proxy(video["source_path"], video_id, float(video["container_fps"] or 30.0))
        _finish_proxy(video_id, ok, err)
    finally:
        with _PROXY_LOCK:
            _PROXY_INFLIGHT.pop(video_id, None)
        event.set()


def queue_proxy(video_id: str) -> None:
    with _PROXY_LOCK:
        if video_id in _PROXY_INFLIGHT:
            return
        event = threading.Event()
        _PROXY_INFLIGHT[video_id] = event
    _PROXY_POOL.submit(_proxy_task, video_id, event)


def ensure_proxy(video: dict) -> None:
    """Make sure a ready proxy exists.

    If a background build is already in flight for this video, wait for it instead
    of launching a second ffmpeg process against the same output.  Otherwise build
    synchronously in the caller.
    """
    vid = video["id"]

    def ready() -> bool:
        return bool(video.get("proxy_path") and Path(video["proxy_path"]).exists() and video.get("proxy_status") == "ready")

    if ready():
        return
    with _PROXY_LOCK:
        inflight = _PROXY_INFLIGHT.get(vid)
        if inflight is None:
            inflight = threading.Event()
            _PROXY_INFLIGHT[vid] = inflight
            owner = True
        else:
            owner = False
    if owner:
        try:
            fresh = db.get_video(vid) or video
            ok, err = _build_proxy(fresh["source_path"], vid, float(fresh["container_fps"] or 30.0))
            _finish_proxy(vid, ok, err)
        finally:
            with _PROXY_LOCK:
                _PROXY_INFLIGHT.pop(vid, None)
            inflight.set()
        return
    # A background worker is already producing this proxy.
    inflight.wait(timeout=900)
    fresh = db.get_video(vid)
    if fresh and not (fresh.get("proxy_path") and Path(fresh["proxy_path"]).exists() and fresh.get("proxy_status") == "ready"):
        # The background attempt failed; retry synchronously once.
        ok, err = _build_proxy(fresh["source_path"], vid, float(fresh["container_fps"] or 30.0))
        _finish_proxy(vid, ok, err)


def read_metadata_text(path: str) -> str:
    try:
        ff = get_ffmpeg_exe()
        r = subprocess.run([ff, "-hide_banner", "-i", path], capture_output=True, text=True, timeout=30)
        return (r.stderr or "")[:2000]
    except Exception:
        return ""
