"""ArcWatcher FastAPI application."""
from __future__ import annotations

import copy
import math
import mimetypes
import re
import shutil
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from . import db, media, processing
from .calibration import (
    CalibrationError,
    calibration_summary,
    normalize_calibration,
    scale_to,
    solve_gauges,
    solve_perspective,
    solve_radial_k1,
)
from .config import (
    ARTIFACT_DIR, CALIBRATION_MEDIA_DIR, DEFAULT_CALIBRATION, FRONTEND_DIST, SAMPLE_DIR, UPLOAD_DIR,
    ensure_dirs,
)
from .physics import build_batch_results, build_balls_for_shot_cached

app = FastAPI(title="ArcWatcher API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_ALLOWED_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
_CAL_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}
_CAL_VIDEO_EXT = _ALLOWED_EXT


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------
class VideoUpdate(BaseModel):
    model_config = ConfigDict(extra="ignore")
    rpm: float | None = None
    ball_type: str | None = None
    effective_fps: float | None = None
    process_trajectory: bool | None = None
    process_rotation: bool | None = None
    blurry: bool | None = None
    selected: bool | None = None
    calibration_id: int | None = None


class BulkVideoUpdate(BaseModel):
    ids: list[str]
    changes: VideoUpdate


class CalibrationCreate(BaseModel):
    name: str | None = None
    data: dict | None = None


class CalibrationUpdate(BaseModel):
    name: str | None = None
    data: dict | None = None
    is_default: bool | None = None


class GaugeSolveRequest(BaseModel):
    calibration: dict
    gauges: list[dict]


class LensSolveRequest(BaseModel):
    calibration: dict
    points: list[list[float]]


class PerspectiveSolveRequest(BaseModel):
    calibration: dict
    anchors: list[dict]


class BatchCreate(BaseModel):
    name: str | None = None
    video_ids: list[str] = Field(default_factory=list)
    calibration_id: int | None = None


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------
def serialize_video(v: dict) -> dict:
    d = {k: v.get(k) for k in (
        "id", "filename", "width", "height", "container_fps", "frame_count", "duration", "file_size",
        "rpm", "ball_type", "effective_fps", "process_trajectory", "process_rotation", "blurry",
        "selected", "calibration_id", "proxy_status", "proxy_error", "source_kind", "created_at",
        "updated_at",
    )}
    d["thumbnail_url"] = f"/api/videos/{v['id']}/thumbnail"
    d["proxy_url"] = f"/api/videos/{v['id']}/proxy"
    d["frame_url"] = f"/api/videos/{v['id']}/frame"
    return d


def serialize_shot(s: dict, include_payload: bool = False) -> dict:
    d = {
        "id": s["id"], "batch_id": s["batch_id"], "video_id": s.get("video_id"),
        "shot_index": s.get("shot_index"), "video_name": s.get("video_name"),
        "settings": s.get("settings") or {}, "width": s.get("width"), "height": s.get("height"),
        "frame_count": s.get("frame_count"), "container_fps": s.get("container_fps"),
        "status": s.get("status"), "progress": s.get("progress"), "stage": s.get("stage"),
        "error": s.get("error"), "created_at": s.get("created_at"),
        "processing_meta": s.get("processing_meta") or {},
    }
    if include_payload:
        d["tracks"] = s.get("tracks") or []
        d["rotation"] = s.get("rotation") or {}
    return d


def serialize_batch(b: dict, include_shots: bool = True) -> dict:
    out = {
        "id": b["id"], "name": b["name"], "calibration_id": b.get("calibration_id"),
        "calibration": b.get("calibration_snapshot") or {},
        "status": b.get("status"), "progress": b.get("progress"), "stage": b.get("stage"),
        "message": b.get("message"), "error": b.get("error"), "video_count": b.get("video_count"),
        "ball_count": b.get("ball_count"), "summary": b.get("summary"),
        "created_at": b.get("created_at"), "started_at": b.get("started_at"),
        "finished_at": b.get("finished_at"),
    }
    if include_shots:
        shots = db.list_shots(b["id"], with_payload=False)
        out["shots"] = [serialize_shot(s) for s in shots]
    return out


def light_ball(b: dict) -> dict:
    """Drop heavy overlay fields for the Data page."""
    drop = {"path_px", "observations_px", "continuation_px", "rotation_series"}
    out = {k: v for k, v in b.items() if k not in drop}
    return out


# ---------------------------------------------------------------------------
# File helpers
# ---------------------------------------------------------------------------
def _range_response(path: Path, request: Request, media_type: str) -> Response:
    if not path.exists():
        raise HTTPException(404, "File not found")
    data = path.read_bytes()
    size = len(data)
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600"}
    rng = request.headers.get("range")
    if rng:
        m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
        if m:
            start_s, end_s = m.groups()
            if start_s == "" and end_s:
                start = max(0, size - int(end_s)); end = size - 1
            else:
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else size - 1
            if start >= size or start > end:
                return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
            end = min(end, size - 1)
            chunk = data[start:end + 1]
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            headers["Content-Length"] = str(len(chunk))
            return Response(content=chunk, status_code=206, media_type=media_type, headers=headers)
    headers["Content-Length"] = str(size)
    return Response(content=data, media_type=media_type, headers=headers)


def _sample_files() -> list[Path]:
    try:
        return sorted(p for p in SAMPLE_DIR.iterdir() if p.is_file() and p.suffix.lower() == ".mp4")
    except OSError:
        return []


def _import_one_video(path: Path, *, source_kind: str = "sample") -> dict:
    meta = media.probe_video(path)
    guessed = media.guess_metadata(path.name)
    vid = uuid.uuid4().hex
    source = str(path.resolve())
    thumb = media.generate_thumbnail(source, vid)
    data = {
        "id": vid, "filename": path.name, "source_path": source, "thumbnail_path": thumb,
        "width": meta["width"], "height": meta["height"], "container_fps": meta["container_fps"],
        "frame_count": meta["frame_count"], "duration": meta["duration"], "file_size": meta["file_size"],
        "rpm": guessed["rpm"], "ball_type": guessed["ball_type"],
        "effective_fps": guessed["effective_fps"] or 120.0,
        "process_trajectory": True,
        "process_rotation": guessed["ball_type"] != "yellow",
        "blurry": guessed["blurry"], "selected": True, "source_kind": source_kind,
        "proxy_status": "pending",
    }
    video = db.insert_video(data)
    media.queue_proxy(vid)
    return video


# ---------------------------------------------------------------------------
# Lifecycle
# ---------------------------------------------------------------------------
@app.on_event("startup")
def _startup() -> None:
    ensure_dirs()
    db.init_db()


@app.on_event("shutdown")
def _shutdown() -> None:
    processing.shutdown()


# ---------------------------------------------------------------------------
# Health / samples
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "name": "ArcWatcher", "version": "0.1.0"}


@app.get("/api/samples")
def samples() -> dict:
    files = _sample_files()
    with db.connect() as conn:
        existing = {r["source_path"] for r in conn.execute("SELECT source_path FROM videos").fetchall()}
    available = [{"filename": p.name, "imported": str(p.resolve()) in existing} for p in files]
    return {"sample_dir": str(SAMPLE_DIR), "available": available,
            "new_count": sum(1 for a in available if not a["imported"])}


@app.post("/api/samples/import")
def import_samples() -> dict:
    files = [p for p in _sample_files() if p.suffix.lower() == ".mp4"]
    if not files:
        raise HTTPException(404, "No sample .mp4 files were found in the sample folder")
    imported, skipped, errors = [], [], []
    for p in files:
        source = str(p.resolve())
        with db.connect() as conn:
            row = conn.execute("SELECT id FROM videos WHERE source_path=?", (source,)).fetchone()
        if row:
            skipped.append(p.name)
            continue
        try:
            v = _import_one_video(p, source_kind="sample")
            imported.append(serialize_video(v))
        except Exception as exc:  # noqa: BLE001
            errors.append({"filename": p.name, "error": str(exc)})
    return {"imported": imported, "skipped": skipped, "errors": errors}


# ---------------------------------------------------------------------------
# Videos
# ---------------------------------------------------------------------------
@app.get("/api/videos")
def list_videos() -> dict:
    return {"videos": [serialize_video(v) for v in db.list_videos()]}


@app.post("/api/videos/upload")
async def upload_videos(files: list[UploadFile] = File(...)) -> dict:
    ensure_dirs()
    uploaded, errors = [], []
    for uf in files:
        try:
            original_name = media.safe_filename(uf.filename or "video.mp4")
            suffix = Path(original_name).suffix.lower()
            if suffix not in _ALLOWED_EXT:
                suffix = ".mp4"
            vid = uuid.uuid4().hex
            dest = (ARTIFACT_DIR.parent / "uploads" / f"{vid}{suffix}").resolve()
            with dest.open("wb") as out:
                shutil.copyfileobj(uf.file, out, length=1024 * 1024)
            meta = media.probe_video(dest)
            guessed = media.guess_metadata(original_name)
            thumb = media.generate_thumbnail(str(dest), vid)
            video = db.insert_video({
                "id": vid, "filename": original_name, "source_path": str(dest), "thumbnail_path": thumb,
                "width": meta["width"], "height": meta["height"], "container_fps": meta["container_fps"],
                "frame_count": meta["frame_count"], "duration": meta["duration"], "file_size": meta["file_size"],
                "rpm": guessed["rpm"], "ball_type": guessed["ball_type"],
                "effective_fps": guessed["effective_fps"] or 120.0,
                "process_trajectory": True,
                "process_rotation": guessed["ball_type"] != "yellow",
                "blurry": guessed["blurry"], "selected": True, "source_kind": "upload",
                "proxy_status": "pending",
            })
            media.queue_proxy(vid)
            uploaded.append(serialize_video(video))
        except Exception as exc:  # noqa: BLE001
            errors.append({"filename": uf.filename, "error": str(exc)})
        finally:
            try:
                await uf.close()
            except Exception:  # noqa: BLE001
                pass
    return {"uploaded": uploaded, "errors": errors}


def _apply_video_changes(changes: VideoUpdate) -> dict:
    raw = changes.model_dump(exclude_unset=True, exclude_none=True)
    if "ball_type" in raw and raw["ball_type"] not in ("blue", "yellow", "mixed"):
        raise HTTPException(400, "ball_type must be blue, yellow or mixed")
    if "rpm" in raw and is_finite_number(raw["rpm"]) and raw["rpm"] < 0:
        raise HTTPException(400, "rpm cannot be negative")
    if "effective_fps" in raw:
        if not is_finite_number(raw["effective_fps"]) or raw["effective_fps"] <= 0 or raw["effective_fps"] > 5000:
            raise HTTPException(400, "effective_fps must be a positive number (frames per second)")
    if "process_rotation" in raw and raw.get("ball_type") == "yellow":
        raw["process_rotation"] = False
    return raw


def is_finite_number(v: Any) -> bool:
    try:
        return math.isfinite(float(v))
    except (TypeError, ValueError):
        return False


@app.patch("/api/videos/{vid}")
def patch_video(vid: str, changes: VideoUpdate) -> dict:
    v = db.get_video(vid)
    if v is None:
        raise HTTPException(404, "Video not found")
    raw = _apply_video_changes(changes)
    if raw.get("ball_type") == "yellow" and "process_rotation" not in raw:
        raw["process_rotation"] = False
    if raw.get("calibration_id") is not None:
        if db.get_calibration(raw["calibration_id"]) is None:
            raise HTTPException(400, "Calibration profile not found")
    updated = db.update_video(vid, raw)
    return {"video": serialize_video(updated)}


@app.post("/api/videos/bulk-update")
def bulk_update_videos(payload: BulkVideoUpdate) -> dict:
    raw = _apply_video_changes(payload.changes)
    updated = []
    for vid in payload.ids:
        v = db.get_video(vid)
        if v is None:
            continue
        if raw:
            v = db.update_video(vid, raw)
        updated.append(serialize_video(v))
    return {"videos": updated}


@app.delete("/api/videos/{vid}")
def delete_video(vid: str) -> dict:
    v = db.get_video(vid)
    if v is None:
        raise HTTPException(404, "Video not found")
    for active_batch in db.list_batches():
        if active_batch["status"] not in ("queued", "processing"):
            continue
        if any(shot.get("video_id") == vid for shot in db.list_shots(active_batch["id"], with_payload=False)):
            raise HTTPException(409, "This clip is part of an active batch. Wait for the batch to finish before removing it.")
    db.delete_video(vid)
    # Only delete files that we own. Sample clips in the project folder and any
    # user-managed source paths are always left untouched.
    owned_candidates = [v.get("thumbnail_path"), v.get("proxy_path")]
    if v.get("source_kind") == "upload":
        owned_candidates.append(v.get("source_path"))
    for p in owned_candidates:
        try:
            if not p:
                continue
            pp = Path(p).resolve()
            if ARTIFACT_DIR.resolve() in pp.parents or UPLOAD_DIR.resolve() in pp.parents:
                pp.unlink(missing_ok=True)
        except OSError:
            pass
    try:
        for pattern in (f"frame_{vid}_*.jpg", f"times_{vid}.json"):
            for p in ARTIFACT_DIR.glob(pattern):
                p.unlink(missing_ok=True)
    except OSError:
        pass
    return {"ok": True}


@app.get("/api/videos/{vid}/thumbnail")
def video_thumbnail(vid: str) -> Response:
    v = db.get_video(vid)
    if v is None:
        raise HTTPException(404, "Video not found")
    p = Path(v["thumbnail_path"]) if v.get("thumbnail_path") else None
    if p is None or not p.exists():
        thumb = media.generate_thumbnail(v["source_path"], vid)
        if thumb:
            db.update_video(vid, {"thumbnail_path": thumb})
            p = Path(thumb)
    if p is None or not p.exists():
        raise HTTPException(404, "Thumbnail not available")
    return FileResponse(str(p), media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/videos/{vid}/proxy")
def video_proxy(vid: str, request: Request) -> Response:
    v = db.get_video(vid)
    if v is None:
        raise HTTPException(404, "Video not found")
    p = Path(v["proxy_path"]) if v.get("proxy_path") else media.proxy_path(vid)
    if not p.exists():
        raise HTTPException(404, "Preview is not ready yet")
    return _range_response(p, request, "video/mp4")


@app.get("/api/videos/{vid}/frame")
def video_frame(vid: str, frame: int = Query(0, ge=0)) -> Response:
    v = db.get_video(vid)
    if v is None:
        raise HTTPException(404, "Video not found")
    max_frame = max(0, int(v["frame_count"]) - 1)
    f = min(max(0, frame), max_frame)
    data = media.read_frame(v["source_path"], f, cache_key=f"{vid}_{f}")
    if data is None:
        raise HTTPException(404, "Frame not available")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


# ---------------------------------------------------------------------------
# Calibration media (reference images / videos separate from analysed clips)
# ---------------------------------------------------------------------------
def serialize_calibration_media(m: dict) -> dict:
    d = {k: m.get(k) for k in (
        "id", "filename", "kind", "width", "height", "frame_count", "fps", "created_at",
    )}
    d["frame_url"] = f"/api/calibration-media/{m['id']}/frame"
    return d


@app.get("/api/calibration-media")
def list_calibration_media() -> dict:
    return {"media": [serialize_calibration_media(m) for m in db.list_calibration_media()]}


@app.post("/api/calibration-media")
async def upload_calibration_media(file: UploadFile = File(...)) -> dict:
    filename = (file.filename or "calibration").strip()
    suffix = Path(filename).suffix.lower()
    if suffix in _CAL_IMAGE_EXT:
        kind = "image"
    elif suffix in _CAL_VIDEO_EXT:
        kind = "video"
    else:
        raise HTTPException(400, "Use an image (JPG, PNG, WebP, BMP, TIFF) or a video (MP4, MOV, WebM, MKV)")
    ensure_dirs()
    mid = uuid.uuid4().hex
    dest = (CALIBRATION_MEDIA_DIR / f"{mid}{suffix}").resolve()
    if CALIBRATION_MEDIA_DIR.resolve() not in dest.parents:
        raise HTTPException(400, "Invalid filename")
    try:
        with dest.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
        if kind == "image":
            info = media.probe_image(dest)
            frame_count, fps = 1, 0.0
        else:
            info = media.probe_video(dest)
            frame_count, fps = int(info["frame_count"]), float(info["container_fps"])
        row = db.create_calibration_media({
            "id": mid, "filename": filename, "path": str(dest), "kind": kind,
            "width": int(info["width"]), "height": int(info["height"]),
            "frame_count": frame_count, "fps": fps,
        })
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        dest.unlink(missing_ok=True)
        raise HTTPException(400, f"Could not read calibration media: {exc}") from exc
    return {"media": serialize_calibration_media(row)}


@app.get("/api/calibration-media/{mid}/frame")
def calibration_media_frame(mid: str, frame: int = Query(0, ge=0)) -> Response:
    m = db.get_calibration_media(mid)
    if m is None:
        raise HTTPException(404, "Calibration media not found")
    if m.get("kind") == "image":
        data = media.read_image_jpeg(m["path"])
    else:
        f = min(max(0, frame), max(0, int(m.get("frame_count") or 1) - 1))
        data = media.read_frame(m["path"], f, cache_key=f"cal_{mid}")
    if data is None:
        raise HTTPException(404, "Frame not available")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@app.delete("/api/calibration-media/{mid}")
def remove_calibration_media(mid: str) -> dict:
    m = db.get_calibration_media(mid)
    if m is None:
        raise HTTPException(404, "Calibration media not found")
    try:
        p = Path(m["path"]).resolve()
        if CALIBRATION_MEDIA_DIR.resolve() in p.parents:
            p.unlink(missing_ok=True)
        for pattern in (f"frame_cal_{mid}_*.jpg",):
            for cached in ARTIFACT_DIR.glob(pattern):
                cached.unlink(missing_ok=True)
    except OSError:
        pass
    db.delete_calibration_media(mid)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Calibration
# ---------------------------------------------------------------------------
def _serialize_calibration(c: dict) -> dict:
    data = normalize_calibration(c["data"])
    return {**c, "data": data, "summary": calibration_summary(data)}


@app.get("/api/calibrations")
def get_calibrations() -> dict:
    return {"calibrations": [_serialize_calibration(c) for c in db.list_calibrations()]}


@app.post("/api/calibrations")
def create_calibration(payload: CalibrationCreate) -> dict:
    base = copy.deepcopy(db.get_default_calibration()["data"])
    if payload.data:
        base = payload.data
    name = (payload.name or "New calibration").strip() or "New calibration"
    try:
        base = normalize_calibration({**base, "name": name})
    except CalibrationError as exc:
        raise HTTPException(400, str(exc)) from exc
    c = db.create_calibration(name, base)
    return {"calibration": _serialize_calibration(c)}


@app.patch("/api/calibrations/{cid}")
def patch_calibration(cid: int, payload: CalibrationUpdate) -> dict:
    current = db.get_calibration(cid)
    if current is None:
        raise HTTPException(404, "Calibration profile not found")
    try:
        c = db.update_calibration(cid, name=payload.name, data=payload.data, is_default=payload.is_default)
    except CalibrationError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"calibration": _serialize_calibration(c)}


@app.delete("/api/calibrations/{cid}")
def remove_calibration(cid: int) -> dict:
    if db.get_calibration(cid) is None:
        raise HTTPException(404, "Calibration profile not found")
    if not db.delete_calibration(cid):
        raise HTTPException(400, "The default profile cannot be deleted")
    return {"ok": True}


@app.post("/api/calibrations/solve-gauges")
def solve_calibration_gauges(payload: GaugeSolveRequest) -> dict:
    try:
        data = solve_gauges(payload.calibration, payload.gauges)
    except CalibrationError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"data": data, "summary": calibration_summary(data)}


@app.post("/api/calibrations/solve-lens")
def solve_calibration_lens(payload: LensSolveRequest) -> dict:
    try:
        result = solve_radial_k1(payload.points, payload.calibration)
    except CalibrationError as exc:
        raise HTTPException(400, str(exc)) from exc
    return result


@app.post("/api/calibrations/solve-perspective")
def solve_calibration_perspective(payload: PerspectiveSolveRequest) -> dict:
    try:
        data = solve_perspective(payload.calibration, payload.anchors)
    except CalibrationError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"data": data, "summary": calibration_summary(data)}


# ---------------------------------------------------------------------------
# Batches / processing
# ---------------------------------------------------------------------------
@app.get("/api/batches")
def list_batches() -> dict:
    return {"batches": [serialize_batch(b) for b in db.list_batches()]}


@app.post("/api/batches")
def create_batch(payload: BatchCreate) -> dict:
    if not payload.video_ids:
        raise HTTPException(400, "Select at least one video to process")
    cal_row = db.get_calibration(payload.calibration_id) if payload.calibration_id is not None else db.get_default_calibration()
    if cal_row is None:
        raise HTTPException(400, "Calibration profile not found")
    cal_snapshot = normalize_calibration(cal_row["data"])
    videos = []
    seen = set()
    for vid in payload.video_ids:
        if vid in seen:
            continue
        seen.add(vid)
        v = db.get_video(vid)
        if v is None:
            raise HTTPException(400, f"A selected video no longer exists ({vid})")
        videos.append(v)
    if not videos:
        raise HTTPException(400, "Select at least one video to process")
    problems = []
    for v in videos:
        if not is_finite_number(v["rpm"]) or float(v["rpm"]) <= 0:
            problems.append(f"{v['filename']}: RPM must be greater than 0")
        if not is_finite_number(v["effective_fps"]) or float(v["effective_fps"]) <= 0:
            problems.append(f"{v['filename']}: effective capture FPS must be greater than 0")
        if v["ball_type"] not in ("blue", "yellow", "mixed"):
            problems.append(f"{v['filename']}: invalid ball type")
        if not v["process_trajectory"] and not (v["process_rotation"] and v["ball_type"] != "yellow"):
            problems.append(f"{v['filename']}: enable Trajectory or Spin (spin is blue-only)")
        if v["width"] <= 0 or v["height"] <= 0:
            problems.append(f"{v['filename']}: video metadata is incomplete")
    if problems:
        raise HTTPException(400, "; ".join(problems[:6]))
    bid = uuid.uuid4().hex
    batch_name = (payload.name or "").strip() or f"Batch {db.now_iso()[:16].replace('T', ' ')}"
    batch = db.insert_batch({
        "id": bid, "name": batch_name, "calibration_id": cal_row["id"],
        "calibration_snapshot": cal_snapshot, "status": "queued", "progress": 0.0,
        "stage": "Queued", "message": "Waiting for worker", "video_count": len(videos),
        "ball_count": 0,
    })
    for i, v in enumerate(videos):
        settings = {
            "rpm": float(v["rpm"]), "ball_type": v["ball_type"], "effective_fps": float(v["effective_fps"]),
            "process_trajectory": bool(v["process_trajectory"]),
            "process_rotation": bool(v["process_rotation"] and v["ball_type"] != "yellow"),
            "blurry": bool(v["blurry"]),
        }
        db.insert_shot({
            "id": uuid.uuid4().hex, "batch_id": bid, "video_id": v["id"], "shot_index": i,
            "video_name": v["filename"], "settings": settings, "width": v["width"], "height": v["height"],
            "frame_count": v["frame_count"], "container_fps": v["container_fps"],
            "status": "queued", "progress": 0.0, "stage": "Queued",
        })
    processing.start_batch(bid)
    return {"batch": serialize_batch(db.get_batch(bid))}


@app.get("/api/batches/{bid}")
def get_batch(bid: str) -> dict:
    b = db.get_batch(bid)
    if b is None:
        raise HTTPException(404, "Batch not found")
    return {"batch": serialize_batch(b)}


@app.delete("/api/batches/{bid}")
def remove_batch(bid: str) -> dict:
    b = db.get_batch(bid)
    if b is None:
        raise HTTPException(404, "Batch not found")
    if b["status"] in ("queued", "processing"):
        raise HTTPException(409, "A batch cannot be deleted while it is processing")
    db.delete_batch(bid)
    return {"ok": True}


def _batch_balls(b: dict) -> list[dict]:
    shots = db.list_shots(b["id"], with_payload=True)
    return build_batch_results(b, shots, b["calibration_snapshot"])


@app.get("/api/batches/{bid}/balls")
def batch_balls(bid: str) -> dict:
    b = db.get_batch(bid)
    if b is None:
        raise HTTPException(404, "Batch not found")
    balls = _batch_balls(b)
    return {"batch": serialize_batch(b, include_shots=False), "balls": [light_ball(x) for x in balls if x.get("fit_ok")]}


@app.get("/api/balls")
def all_balls(batch_id: str | None = None, include_paths: bool = False) -> dict:
    batches = [db.get_batch(batch_id)] if batch_id else db.list_batches()
    batches = [b for b in batches if b is not None and b["status"] == "done"]
    out: list[dict] = []
    summaries: list[dict] = []
    for b in batches:
        if b is None:
            continue
        balls = [x for x in _batch_balls(b) if x.get("fit_ok")]
        for x in balls:
            out.append(x if include_paths else light_ball(x))
        summaries.append({"id": b["id"], "name": b["name"], "summary": b.get("summary"),
                          "created_at": b.get("created_at"), "calibration": b.get("calibration_snapshot", {}).get("name"),
                          "status": b.get("status")})
    # newest batch first for consistent table ordering, while keeping ball index order inside a batch
    order = {b["id"]: i for i, b in enumerate(batches) if b is not None}
    out.sort(key=lambda x: (order.get(x.get("batch_id"), 999), x.get("video_name") or "", x.get("index", 0)))
    return {"balls": out, "batches": summaries}


@app.get("/api/explore/{shot_id}")
def explore(shot_id: str) -> dict:
    shot = db.get_shot(shot_id)
    if shot is None:
        raise HTTPException(404, "Shot not found")
    batch = db.get_batch(shot["batch_id"])
    if batch is None:
        raise HTTPException(404, "Batch not found")
    if shot["status"] != "done":
        raise HTTPException(409, "This video has not finished processing")
    video = db.get_video(shot["video_id"]) if shot.get("video_id") else None
    if video is None:
        raise HTTPException(410, "The source video was removed from the library")
    if video.get("proxy_status") != "ready" or not video.get("proxy_path") or not Path(video["proxy_path"]).exists():
        try:
            media.ensure_proxy(video)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(500, f"Could not prepare the video preview: {exc}") from exc
        video = db.get_video(shot["video_id"]) or video
    if video.get("proxy_status") != "ready":
        raise HTTPException(503, video.get("proxy_error") or "Preview is still being prepared")
    balls = build_balls_for_shot_cached(shot, batch, batch["calibration_snapshot"])
    valid = [b for b in balls if b.get("fit_ok")]
    first_launch = min((b["launch_frame"] for b in valid), default=0.0)
    last_launch = max((b["launch_frame"] for b in valid), default=0.0)
    frame_times = media.proxy_frame_times(video["proxy_path"], video["id"], int(video["frame_count"]))
    return {
        "shot": serialize_shot(shot, include_payload=False),
        "batch": serialize_batch(batch, include_shots=False),
        "video": serialize_video(video),
        "calibration": normalize_calibration(batch["calibration_snapshot"]),
        "balls": valid,
        "failed_tracks": len(balls) - len(valid),
        "first_launch_frame": float(first_launch),
        "last_launch_frame": float(last_launch),
        "frame_count": int(video["frame_count"]),
        "container_fps": float(video["container_fps"]),
        "effective_fps": float((shot.get("settings") or {}).get("effective_fps") or 120.0),
        "frame_times": frame_times,
    }


# ---------------------------------------------------------------------------
# Static frontend
# ---------------------------------------------------------------------------
@app.get("/api/{path:path}")
def api_not_found(path: str) -> JSONResponse:
    return JSONResponse({"detail": "Not found"}, status_code=404)


@app.get("/{full_path:path}")
def spa(full_path: str) -> Response:
    dist = FRONTEND_DIST.resolve()
    index = dist / "index.html"
    if not dist.exists() or not index.exists():
        return JSONResponse(
            {"detail": "Frontend has not been built yet. Run `npm run build` in frontend/."},
            status_code=503,
        )
    target = (dist / full_path).resolve()
    if full_path and target.is_file() and (dist == target or dist in target.parents):
        return FileResponse(str(target))
    return FileResponse(str(index), media_type="text/html")
