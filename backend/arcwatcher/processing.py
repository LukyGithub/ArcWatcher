"""Background batch processing."""
from __future__ import annotations

import math
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

from . import db
from .calibration import normalize_calibration, scale_to
from .config import GRAVITY
from .media import ensure_proxy
from .physics import build_batch_results
from .rotation import estimate_rotation
from .tracking import select_flight_segment, track_color

_BATCH_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="batch")
_SHOT_RETRY = ThreadPoolExecutor(max_workers=1, thread_name_prefix="shot-retry")


class _Throttle:
    def __init__(self, min_interval: float = 0.35):
        self.min_interval = min_interval
        self.last = 0.0

    def ready(self) -> bool:
        now = time.monotonic()
        if now - self.last >= self.min_interval:
            self.last = now
            return True
        return False


def start_batch(batch_id: str) -> None:
    _BATCH_POOL.submit(_run_batch, batch_id)


def _colors_for(ball_type: str) -> list[str]:
    if ball_type == "mixed":
        return ["blue", "yellow"]
    if ball_type == "yellow":
        return ["yellow"]
    return ["blue"]


def _prune_tracks(tracks: list[dict], cal: dict, settings: dict, width: int, height: int) -> list[dict]:
    if len(tracks) <= 4:
        return tracks
    fps = float(settings.get("effective_fps") or 120.0)
    scored = []
    for tr in tracks:
        try:
            seg = select_flight_segment(tr["points"], cal, fps, height, width)
            score = (seg.get("n_inliers", 0) if seg.get("ok") else 0) * (1.0 if seg.get("ok") else 0.01)
        except Exception:
            score = 0
        scored.append((score, tr))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [tr for _, tr in scored[:4]]


def _analysis_source(video: dict) -> tuple[str, int, int, bool]:
    """Return (path, width, height, used_proxy).

    Tracking is resolution-hungry but robust: running it on our aligned 1080p
    H.264 proxy is ~4x faster than 4K HEVC while giving practically identical
    centres.  The frame count must match exactly (mapped 1:1 to source indices).
    """
    src = video["source_path"]
    sw, sh = int(video["width"]), int(video["height"])
    pp = video.get("proxy_path")
    if pp and video.get("proxy_status") == "ready":
        try:
            cap = cv2.VideoCapture(pp)
            if cap.isOpened():
                pw = int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
                ph = int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
                pn = int(round(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0))
                cap.release()
                want = int(video.get("frame_count") or 0)
                if pw > 0 and ph > 0 and (want == 0 or pn == want):
                    return pp, pw, ph, True
            else:
                cap.release()
        except cv2.error:
            pass
    return src, sw, sh, False


def _tracks_to_source(tracks: list[dict], aw: int, ah: int, sw: int, sh: int) -> list[dict]:
    if aw == sw and ah == sh:
        return tracks
    kx = sw / float(aw); ky = sh / float(ah)
    for tr in tracks:
        for p in tr.get("points", []):
            p["x"] = float(p["x"]) * kx
            p["y"] = float(p["y"]) * ky
            if "w" in p:
                p["w"] = int(round(p["w"] * kx))
            if "h" in p:
                p["h"] = int(round(p["h"] * ky))
            if "area" in p:
                p["area"] = float(p["area"]) * kx * ky
    return tracks


def process_shot(shot_id: str, batch: dict) -> None:
    shot = db.get_shot(shot_id)
    if shot is None:
        raise RuntimeError("Shot disappeared")
    settings = dict(shot["settings"] or {})
    video = db.get_video(shot["video_id"]) if shot.get("video_id") else None
    if video is None:
        raise RuntimeError("Source video is no longer in the library")
    cal_batch = normalize_calibration(batch["calibration_snapshot"])
    if video["width"] != cal_batch["image_width"] or video["height"] != cal_batch["image_height"]:
        cal_video = scale_to(cal_batch, video["width"], video["height"])
    else:
        cal_video = cal_batch
    fps = float(settings.get("effective_fps") or 120.0)
    process_trajectory = bool(settings.get("process_trajectory", True))
    process_rotation = bool(settings.get("process_rotation", True)) and settings.get("ball_type") != "yellow"
    settings["process_rotation"] = process_rotation
    db.update_shot(shot_id, {"status": "processing", "progress": 0.01, "stage": "Preparing preview", "error": None})
    # Explore needs a browser-friendly proxy; make it if background work hasn't.
    ensure_proxy(video)
    video = db.get_video(shot["video_id"]) or video
    total_frames = int(video["frame_count"] or 0)
    analysis_path, aw, ah, used_proxy = _analysis_source(video)
    cal_analysis = scale_to(cal_video, aw, ah)
    meta: dict = {"tracking": {}, "timings": {}, "analysis_source": "proxy" if used_proxy else "source"}
    tracks: list[dict] = []
    throttle = _Throttle(0.4)
    if process_trajectory or process_rotation:
        colors = _colors_for(settings.get("ball_type") or "blue")
        per_color_share = 0.50 / max(1, len(colors))
        for ci, color in enumerate(colors):
            base = 0.02 + ci * per_color_share

            def track_progress(frame_i: int, total: int, base=base) -> None:
                if throttle.ready():
                    db.update_shot(shot_id, {"progress": min(0.96, base + per_color_share * 0.95 * (frame_i / max(1, total))),
                                             "stage": f"Tracking {color} balls"})

            color_tracks, color_meta = track_color(analysis_path, color, cal_analysis,
                                                   progress_cb=track_progress, total_frames=total_frames)
            _tracks_to_source(color_tracks, aw, ah, video["width"], video["height"])
            tracks.extend(color_tracks)
            meta["tracking"][color] = color_meta
            db.update_shot(shot_id, {"progress": min(0.96, base + per_color_share), "stage": f"Tracked {color} balls"})
        # Global indices are used by the rotation results and ball IDs.
        tracks.sort(key=lambda t: (t.get("first_frame", 0), 0 if t.get("color") == "blue" else 1))
        tracks = _prune_tracks(tracks, cal_video, settings, video["width"], video["height"])
        for i, tr in enumerate(tracks, start=1):
            tr["index"] = i
    rotation: dict = {"tracks": {}, "method": "DIS optical flow (blue balls only)"}
    if process_rotation and any(tr.get("color") == "blue" for tr in tracks):
        rot_throttle = _Throttle(0.4)

        def rot_progress(frame_i: int, total: int) -> None:
            if rot_throttle.ready():
                db.update_shot(shot_id, {"progress": min(0.99, 0.70 + 0.28 * (frame_i / max(1, total))),
                                         "stage": "Measuring ball spin"})

        try:
            # Spin needs texture detail, so use the original-resolution source even
            # when tracking ran on the 1080p preview proxy.
            rotation = estimate_rotation(video["source_path"], tracks, video["height"], progress_cb=rot_progress)
        except Exception as exc:  # rotation is optional analysis; record it but keep trajectory
            rotation = {"tracks": {}, "method": "DIS optical flow (blue balls only)", "error": str(exc)}
            meta["rotation_error"] = str(exc)
    db.update_shot(shot_id, {
        "status": "done", "progress": 1.0, "stage": "Done", "tracks": tracks, "rotation": rotation,
        "processing_meta": meta,
    })


def _run_batch(batch_id: str) -> None:
    batch = db.get_batch(batch_id)
    if batch is None:
        return
    db.update_batch(batch_id, {"status": "processing", "progress": 0.0, "stage": "Starting",
                               "message": "Preparing videos", "started_at": db.now_iso()})
    try:
        shots = db.list_shots(batch_id, with_payload=False)
        total = len(shots)
        done = 0
        failed = 0
        last_frac = -1.0
        batch_throttle = _Throttle(0.5)
        for i, s in enumerate(shots):
            db.update_batch(batch_id, {"stage": "Processing videos", "message": f"{i + 1}/{total}: {s['video_name']}",
                                       "progress": max(0.01, i / max(1, total))})
            try:
                process_shot(s["id"], batch)
                done += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                db.update_shot(s["id"], {"status": "failed", "error": f"{type(exc).__name__}: {exc}", "stage": "Failed"})
            frac = (i + 1) / max(1, total)
            if batch_throttle.ready() or i == total - 1:
                db.update_batch(batch_id, {"stage": "Processing videos", "progress": round(frac * 0.96, 4),
                                           "message": f"{done} done, {failed} failed"})
            last_frac = frac
        db.update_batch(batch_id, {"stage": "Summarising", "progress": 0.97, "message": "Fitting launch data"})
        dbshots = db.list_shots(batch_id, with_payload=True)
        balls = build_batch_results({**batch, "id": batch_id, "name": batch.get("name")}, dbshots,
                                    batch["calibration_snapshot"])
        valid = [b for b in balls if b.get("fit_ok")]
        gs = [float(b["gravity_measured_m_s2"]) for b in valid if b.get("gravity_measured_m_s2") is not None]
        gravity_mean = float(np.mean(gs)) if gs else None
        gravity_std = float(np.std(gs)) if len(gs) > 1 else (0.0 if gs else None)
        rot_count = sum(1 for b in valid if b.get("initial_rotation_rpm") is not None)
        summary = {
            "balls": len(valid),
            "balls_total_created": len(balls),
            "videos_done": done,
            "videos_failed": failed,
            "blue_balls": sum(1 for b in valid if b.get("color") == "blue"),
            "yellow_balls": sum(1 for b in valid if b.get("color") == "yellow"),
            "rotation_balls": rot_count,
            "gravity_mean_m_s2": gravity_mean,
            "gravity_std_m_s2": gravity_std,
            "gravity_relative_error_pct": (100.0 * (gravity_mean / GRAVITY - 1.0)) if gravity_mean else None,
        }
        # status
        if total == 0:
            status, error = "failed", "No videos were queued"
        elif done == 0:
            status, error = "failed", "Every video failed to process"
        else:
            status, error = "done", None
            if failed:
                status = "done"
        db.update_batch(batch_id, {
            "status": status, "progress": 1.0, "stage": "Done" if status == "done" else "Failed",
            "message": (f"{done}/{total} videos · {len(valid)} balls" if status == "done" else error),
            "error": error, "ball_count": len(valid), "summary": summary, "finished_at": db.now_iso(),
        })
    except Exception as exc:  # noqa: BLE001
        db.update_batch(batch_id, {
            "status": "failed", "progress": 1.0, "stage": "Failed",
            "message": "Batch processing failed", "error": f"{type(exc).__name__}: {exc}",
            "finished_at": db.now_iso(),
        })
        traceback.print_exc()


def shutdown() -> None:
    _BATCH_POOL.shutdown(wait=False, cancel_futures=False)
    _SHOT_RETRY.shutdown(wait=False, cancel_futures=False)
