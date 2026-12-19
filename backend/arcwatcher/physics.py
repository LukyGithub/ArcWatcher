"""Trajectory physics: ballistic fits, launch metrics and rotation summaries."""
from __future__ import annotations

import math
import threading
from collections import OrderedDict
from typing import Any

import numpy as np

from .calibration import CalibrationError, metric_to_pixels, normalize_calibration, pixels_to_metric
from .config import GRAVITY
from .tracking import select_flight_segment


def clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def robust_linear(x: np.ndarray, y: np.ndarray, weights: np.ndarray | None = None,
                  rounds: int = 4) -> tuple[float, float]:
    """Robust straight-line fit.  Returns (slope, intercept)."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    if len(x) == 0:
        return 0.0, 0.0
    if len(x) == 1:
        return 0.0, float(y[0])
    w = np.ones(len(x)) if weights is None else np.asarray(weights, float).copy()
    slope, intercept = np.polyfit(x, y, 1, w=np.sqrt(np.maximum(w, 1e-6)))
    for _ in range(rounds):
        res = y - (slope * x + intercept)
        sigma = np.median(np.abs(res)) * 1.4826 + 1e-9
        ww = np.minimum(1.0, 1.5 * sigma / (np.abs(res) + 1e-9)) * (w if weights is not None else 1.0)
        if np.count_nonzero(ww > 1e-6) < 2:
            break
        new_slope, new_intercept = np.polyfit(x, y, 1, w=np.sqrt(np.maximum(ww, 1e-6)))
        if abs(new_slope - slope) < 1e-9 and abs(new_intercept - intercept) < 1e-9:
            break
        slope, intercept = new_slope, new_intercept
    return float(slope), float(intercept)


def path_in_pixels(px: np.ndarray, py: np.ndarray, frames: np.ndarray, fps: float, cal: dict) -> list[list[float]]:
    if len(frames) == 0:
        return []
    t = np.asarray(frames, float) / fps
    X = px[0] * t + px[1]
    Y = py[0] * t * t + py[1] * t + py[2]
    pts = metric_to_pixels(np.stack([X, Y], axis=-1), cal)
    return [[float(f), float(p[0]), float(p[1])] for f, p in zip(frames, pts)]


# ---------------------------------------------------------------------------
# Rotation trend
# ---------------------------------------------------------------------------
def summarize_rotation(track_rotation: dict | None, fps: float, launch_frame: float,
                       apex_frame: float | None, first_obs_frame: float, last_obs_frame: float) -> dict:
    """Convert optical-flow samples into launch / peak spin estimates.

    Samples are omega (rad per source frame).  We convert to RPM and fit a robust
    straight line in time.  A light trend keeps the estimate stable despite the
    noisy per-pair flow field, while still allowing spin-down to show up.
    """
    empty = {
        "initial_rotation_rpm": None,
        "peak_rotation_rpm": None,
        "rotation_confidence": 0.0,
        "rotation_uncertainty_rpm": None,
        "rotation_series": [],
        "rotation_method": None,
        "rotation_flags": [],
    }
    if not track_rotation:
        return empty
    raw = track_rotation.get("samples") or []
    if len(raw) < 3:
        return {**empty, "rotation_method": track_rotation.get("method"),
                "rotation_flags": ["Insufficient spin samples"]}
    frames, rpms, rms_vals = [], [], []
    for s in raw:
        try:
            f = float(s["frame"])
            omega = float(s["omega_per_frame"])
            rms = float(s.get("rms_px", 0.0))
            npts = int(s.get("n_points", 0) or 0)
        except (KeyError, TypeError, ValueError):
            continue
        rpm = omega * fps * 60.0 / (2.0 * math.pi)
        if not (math.isfinite(rpm) and 0.0 < rpm < 3000.0):
            continue
        if rms > 6.5 or npts < 80:
            continue
        frames.append(f); rpms.append(rpm); rms_vals.append(rms)
    if len(frames) < 3:
        return {**empty, "rotation_method": track_rotation.get("method"),
                "rotation_flags": ["Insufficient reliable spin samples"]}
    frames = np.array(frames, float)
    rpms = np.array(rpms, float)
    rms_vals = np.array(rms_vals, float)
    med = float(np.median(rpms))
    mad = float(np.median(np.abs(rpms - med))) * 1.4826
    keep = np.abs(rpms - med) <= max(5.0 * mad, 450.0)
    frames, rpms, rms_vals = frames[keep], rpms[keep], rms_vals[keep]
    if len(frames) < 3:
        return {**empty, "rotation_method": track_rotation.get("method"),
                "rotation_flags": ["Spin signal too inconsistent"]}
    # Theil-Sen slope, then robust intercept for a stable trend.
    slopes = []
    for i in range(len(frames)):
        df = frames[i] - frames[:i]
        nz = np.abs(df) > 1e-9
        if np.any(nz):
            slopes.append((rpms[i] - rpms[:i][nz]) / df[nz])
    if slopes:
        slope = float(np.median(np.concatenate(slopes)))
    else:
        slope = 0.0
    intercept = float(np.median(rpms - slope * frames))
    # Clip extreme slope that extrapolates into nonsense.
    slope = clamp(slope, -8.0, 8.0)
    intercept = float(np.median(rpms - slope * frames))
    resid = rpms - (slope * frames + intercept)
    scatter = float(np.median(np.abs(resid)) * 1.4826)
    rms_med = float(np.median(rms_vals))
    expected_pairs = max(1.0, last_obs_frame - first_obs_frame)
    cov = clamp(len(frames) / (0.5 * expected_pairs), 0.0, 1.0)
    confidence = clamp(cov * math.exp(-rms_med / 4.0), 0.0, 1.0)
    flags: list[str] = []
    # Extrapolation penalty / uncertainty.
    extrap_launch = max(0.0, float(frames[0]) - launch_frame) + max(0.0, launch_frame - float(frames[-1]))
    extrap_peak = 0.0
    if apex_frame is not None:
        extrap_peak = max(0.0, float(frames[0]) - apex_frame) + max(0.0, apex_frame - float(frames[-1]))
    unc_launch = math.sqrt(max(scatter, 1.0) ** 2 + (0.06 * abs(slope) * extrap_launch) ** 2)
    unc_peak = math.sqrt(max(scatter, 1.0) ** 2 + (0.06 * abs(slope) * extrap_peak) ** 2)
    if extrap_launch > 12.0:
        flags.append("Initial spin extrapolated over a gap")
    initial = max(0.0, slope * launch_frame + intercept)
    if apex_frame is not None:
        peak = max(0.0, slope * apex_frame + intercept)
    else:
        peak = None
    # Series for the scrubber animation.
    f0 = max(0.0, math.floor(float(frames[0])))
    f1 = math.ceil(float(frames[-1]))
    step = max(1, int(round((f1 - f0) / 80.0)))
    series = []
    for f in range(int(f0), int(f1) + 1, step):
        series.append([float(f), max(0.0, slope * f + intercept)])
    return {
        "initial_rotation_rpm": float(initial),
        "peak_rotation_rpm": float(peak) if peak is not None else None,
        "rotation_confidence": float(confidence),
        "rotation_uncertainty_rpm": float(unc_launch),
        "rotation_series": series,
        "rotation_method": track_rotation.get("method"),
        "rotation_flags": flags,
        "spin_slope_rpm_per_frame": float(slope),
        "spin_scatter_rpm": float(scatter),
        "spin_median_rms_px": rms_med,
        "spin_valid_pairs": int(len(frames)),
    }


# ---------------------------------------------------------------------------
# Common launch point + anchored ballistic fit
# ---------------------------------------------------------------------------
_LAUNCH_FLAGS_TO_RECOMPUTE = (
    "Partial arc", "Already airborne", "Launch time extrapolated",
)


def _detected_launch_point(candidates: list[dict], cal: dict) -> dict:
    """Return the fixed common launch point indicated by the detections.

    The first in-launch detection of every valid track is treated as an observation
    of the physical launch position.  A per-clip median gives the fixed point used
    by every ball's ballistic fit.  The spread is retained for diagnostics.
    """
    pts = np.array(
        [[float(c["birth"][1]), float(c["birth"][2])] for c in candidates],
        dtype=np.float64,
    )
    if len(pts) == 0:
        raise CalibrationError("No valid launch detections")
    center_px = np.median(pts, axis=0)
    spread_px = float(np.median(np.hypot(pts[:, 0] - center_px[0], pts[:, 1] - center_px[1])))
    world = pixels_to_metric([center_px], cal)[0]
    return {
        "x_world": float(world[0]),
        "y_world": float(world[1]),
        "x_px": float(center_px[0]),
        "y_px": float(center_px[1]),
        "spread_px": spread_px,
        "n_balls": int(len(pts)),
    }


def _anchored_fit(t: np.ndarray, X: np.ndarray, Y: np.ndarray, X0: float, Y0: float,
                  t_lo: float, t_hi: float, n_iter: int = 36) -> dict:
    """Fit X = X0 + vx*tau, Y = Y0 + vy*tau - g*tau^2/2 for a fixed launch point."""
    def evaluate(tl: float):
        tau = t - tl
        denom = float(np.sum(tau * tau))
        if denom < 1e-12:
            return 1e18, 0.0, 0.0, 0.0, np.zeros_like(t), np.zeros_like(t)
        vx = float(np.sum(tau * (X - X0)) / denom)
        u = -0.5 * tau * tau
        b = Y - Y0
        s00 = denom
        s01 = float(np.sum(tau * u))
        s11 = float(np.sum(u * u))
        b0 = float(np.sum(tau * b))
        b1 = float(np.sum(u * b))
        det = s00 * s11 - s01 * s01
        if abs(det) < 1e-18:
            return 1e18, vx, 0.0, 0.0, np.zeros_like(t), np.zeros_like(t)
        vy = (b0 * s11 - b1 * s01) / det
        g = (s00 * b1 - s01 * b0) / det
        rx = X - (X0 + vx * tau)
        ry = b - (vy * tau + g * u)
        return float(np.sum(rx * rx + ry * ry)), vx, vy, g, rx, ry

    lo, hi = float(t_lo), float(t_hi)
    if not (math.isfinite(lo) and math.isfinite(hi)) or hi <= lo:
        tl = (lo + hi) / 2.0 if math.isfinite(lo + hi) else 0.0
        _, vx, vy, g, rx, ry = evaluate(tl)
    else:
        gr = (math.sqrt(5.0) - 1.0) / 2.0
        c = hi - gr * (hi - lo)
        d = lo + gr * (hi - lo)
        fc = evaluate(c)[0]
        fd = evaluate(d)[0]
        for _ in range(n_iter):
            if fc < fd:
                hi = d
                d = c
                fd = fc
                c = hi - gr * (hi - lo)
                fc = evaluate(c)[0]
            else:
                lo = c
                c = d
                fc = fd
                d = lo + gr * (hi - lo)
                fd = evaluate(d)[0]
        tl = (lo + hi) / 2.0
        _, vx, vy, g, rx, ry = evaluate(tl)
    rms_x = float(np.sqrt(np.mean(rx * rx))) if len(rx) else float("inf")
    rms_y = float(np.sqrt(np.mean(ry * ry))) if len(ry) else float("inf")
    return {
        "tl": float(tl), "vx": float(vx), "vy": float(vy), "g": float(g),
        "rms_x": rms_x, "rms_y": rms_y, "rms": float(math.hypot(rms_x, rms_y)),
    }


# ---------------------------------------------------------------------------
# Balls
# ---------------------------------------------------------------------------
def build_balls_for_shot(shot: dict, batch: dict, cal_snapshot: dict) -> list[dict]:
    """Turn raw tracks + rotation samples into complete ball objects for one shot."""
    settings = shot.get("settings") or {}
    tracks = shot.get("tracks") or []
    rotation = shot.get("rotation") or {}
    fps = float(settings.get("effective_fps") or 120.0)
    if fps <= 0:
        raise CalibrationError("effective_fps must be positive")
    cal = normalize_calibration(cal_snapshot)
    # make calibration match the video pixel grid (important if a profile is reused)
    width = int(shot.get("width") or cal["image_width"])
    height = int(shot.get("height") or cal["image_height"])
    if width != cal["image_width"] or height != cal["image_height"]:
        from .calibration import scale_to
        cal = scale_to(cal, width, height)
    process_trajectory = bool(settings.get("process_trajectory", True))
    process_rotation = bool(settings.get("process_rotation", True))
    rpm = float(settings.get("rpm") or 0.0)
    ball_type = str(settings.get("ball_type") or "blue")
    rot_tracks = rotation.get("tracks") or {}
    balls: list[dict] = []
    candidates: list[dict] = []

    def failed_ball(tr: dict, color, seg: dict) -> dict:
        return {
            "id": f"{shot['id']}:track{tr.get('index')}:failed",
            "shot_id": shot["id"], "batch_id": batch["id"], "batch_name": batch.get("name"),
            "video_id": shot.get("video_id"), "video_name": shot.get("video_name"),
            "color": color, "track_index": tr.get("index"),
            "fit_ok": False,
            "fit_error": seg.get("reason"),
            "flags": seg.get("flags", []),
            "rpm": rpm,
        }

    for tr in tracks:
        color = tr.get("color")
        if ball_type in ("blue", "yellow") and color != ball_type:
            continue
        try:
            seg = select_flight_segment(tr["points"], cal, fps, height, width)
        except CalibrationError as exc:
            seg = {"ok": False, "reason": str(exc), "flags": [str(exc)]}
        except Exception as exc:  # keep one bad track from killing a whole batch
            seg = {"ok": False, "reason": f"track fit failed: {exc}", "flags": ["Track fit failed"]}
        if not seg.get("ok"):
            balls.append(failed_ball(tr, color, seg))
            continue
        try:
            frames = np.array([float(p["frame"]) for p in seg["points"]], float)
            t = frames / fps
            raw = np.array([[float(p["x"]), float(p["y"])] for p in seg["points"]], float)
            metric = pixels_to_metric(raw, cal)
            X = metric[:, 0]
            Y = metric[:, 1]
            first_frame = float(seg["first_inlier_frame"])
            first_t = first_frame / fps
            first_raw = tr["points"][0]
            candidates.append({
                "tr": tr, "seg": seg, "color": color, "frames": frames, "t": t,
                "X": X, "Y": Y, "first_frame": first_frame, "first_t": first_t,
                "last_frame": float(seg["last_inlier_frame"]),
                "birth": (float(first_raw["frame"]), float(first_raw["x"]), float(first_raw["y"])),
            })
        except Exception as exc:  # noqa: BLE001
            balls.append(failed_ball(tr, color, {"reason": f"track fit failed: {exc}", "flags": ["Track fit failed"]}))

    # All balls from one clip share a physical launcher.  The first detection of
    # each track is an observation of that known launch position; a per-clip median
    # is held fixed in every ball's ballistic fit.
    detected_launch = _detected_launch_point(candidates, cal) if candidates else None

    for ci, cand in enumerate(candidates):
        tr = cand["tr"]
        seg = cand["seg"]
        color = cand["color"]
        t = cand["t"]
        X = cand["X"]
        Y = cand["Y"]
        frames = cand["frames"]
        first_t = cand["first_t"]
        X0 = float(detected_launch["x_world"])
        Y0 = float(detected_launch["y_world"])
        launch_method = "detected"
        launch_n_balls = int(detected_launch["n_balls"])
        t_lo = first_t - 0.50
        t_hi = first_t + 0.25 / fps
        if not (math.isfinite(t_lo) and math.isfinite(t_hi)) or t_hi <= t_lo:
            t_hi = t_lo + 0.1

        fit = _anchored_fit(t, X, Y, X0, Y0, t_lo, t_hi)
        launch_t = fit["tl"]
        launch_frame = launch_t * fps
        vx = fit["vx"]
        vy = fit["vy"]
        g = fit["g"]
        px_coef = np.array([vx, X0 - vx * launch_t], float)
        py_coef = np.array([-0.5 * g, vy + g * launch_t, Y0 - vy * launch_t - 0.5 * g * launch_t * launch_t], float)
        apex_frame = None
        apex_height_cm = None
        if g > 1e-9:
            apex_frame = float((launch_t + vy / g) * fps)
            apex_height_cm = float(vy * vy / (2.0 * g))
        speed = math.hypot(vx, vy) / 100.0
        angle = math.degrees(math.atan2(vy, vx)) if (vx != 0 or vy != 0) else 0.0
        launch_px = metric_to_pixels([[X0, Y0]], cal)[0]

        # Segment-level trim flags are kept; launch/apex flags are recomputed from
        # the anchored fit because they depend on the common launch point.
        flags = [
            f for f in (seg.get("flags") or [])
            if not any(str(f).startswith(prefix) for prefix in _LAUNCH_FLAGS_TO_RECOMPUTE)
        ]
        if launch_frame < -10.0:
            flags.append("Launch time extrapolated before recording")
        if apex_frame is not None and apex_frame > cand["last_frame"] + 1.0:
            flags.append("Partial arc (apex outside tracked frames)")
        if launch_frame < -0.5:
            flags.append("Already airborne at video start")
        g_meas = float(g / 100.0)
        g_rel = abs(g_meas - GRAVITY) / GRAVITY
        if g_meas <= 0 or g_rel > 0.05:
            flags.append(
                f"Gravity check: measured {g_meas:.2f} m/s² ({100 * (g_meas / GRAVITY - 1):+.1f}%)"
            )
        if not (0 <= angle <= 90):
            flags.append("Launch angle outside the usual 0–90° range")
        if speed <= 0.05:
            flags.append("Implausibly low launch speed")
        if abs(vx) < 0.05 and abs(vy) > 1:
            flags.append("Near-vertical launch; horizontal scale has little effect")

        partial_apex = any("Partial arc" in f for f in flags)
        rms = float(fit["rms"])
        fit_conf = clamp(1.0 - rms / 5.0, 0.05, 1.0)
        n_conf = clamp(seg["n_inliers"] / 30.0, 0.1, 1.0)
        g_conf = math.exp(-((g_meas - GRAVITY) / (0.14 * GRAVITY)) ** 2) if g_meas > 0 else 0.0
        coverage = clamp((float(seg["end_frame"]) - max(0.0, launch_frame)) / max(1.0, float(seg["end_frame"])), 0.2, 1.0)
        confidence = clamp(0.38 * fit_conf + 0.17 * n_conf + 0.30 * g_conf + 0.15 * coverage, 0.0, 1.0)
        if partial_apex:
            confidence *= 0.85

        rot = summarize_rotation(rot_tracks.get(str(tr.get("index"))), fps, launch_frame,
                                 apex_frame, seg["first_inlier_frame"], seg["last_inlier_frame"])
        rotation_available = bool(process_rotation and color == "blue" and rot.get("initial_rotation_rpm") is not None)
        if not process_rotation or color != "blue":
            rot = {**rot, "initial_rotation_rpm": None, "peak_rotation_rpm": None,
                   "rotation_confidence": 0.0, "rotation_series": []}

        f_start = max(0.0, launch_frame)
        f_end = float(seg["end_frame"])
        if f_end >= f_start:
            sample_frames = np.arange(math.floor(f_start * 2.0) / 2.0, f_end + 0.25, 0.5)
            sample_frames = np.unique(np.concatenate([[f_start], sample_frames, [f_end]]))
            path = path_in_pixels(px_coef, py_coef, sample_frames, fps, cal)
        else:
            path = []
        obs = []
        for i, p in enumerate(tr["points"]):
            if i < len(seg["inlier_mask"]) and seg["inlier_mask"][i]:
                obs.append([float(p["frame"]), float(p["x"]), float(p["y"])])
        launch_offset_s = launch_frame / fps
        ball = {
            "id": f"{shot['id']}:{tr.get('index')}",
            "shot_id": shot["id"],
            "batch_id": batch["id"],
            "batch_name": batch.get("name"),
            "video_id": shot.get("video_id"),
            "video_name": shot.get("video_name"),
            "track_index": tr.get("index"),
            "fit_ok": True,
            "color": color,
            "rpm": rpm,
            "ball_type_metadata": ball_type,
            "effective_fps": fps,
            "blurry": bool(settings.get("blurry", False)),
            "trajectory_processed": process_trajectory,
            "rotation_processed": bool(process_rotation and color == "blue"),
            "rotation_available": rotation_available,
            # timings
            "launch_time": launch_t,
            "launch_frame": launch_frame,
            "launch_offset_s": launch_offset_s,
            "apex_frame": apex_frame,
            "apex_time": (apex_frame / fps) if apex_frame is not None else None,
            "end_frame": f_end,
            "cut_frame": seg.get("cut_frame"),
            "observed_first_frame": float(seg["first_inlier_frame"]),
            "observed_last_frame": float(seg["last_inlier_frame"]),
            # launch geometry
            "launch_x_px": float(launch_px[0]),
            "launch_y_px": float(launch_px[1]),
            "launch_x_world_cm": float(X0),
            "launch_y_world_cm": float(Y0),
            "launch_point_method": launch_method,
            "launch_point_n_balls": int(launch_n_balls),
            "launch_detection_spread_px": float(detected_launch["spread_px"]) if detected_launch else None,
            "launch_vx_cm_s": float(vx),
            "launch_vy_cm_s": float(vy),
            "vx_m_s": vx / 100.0,
            "vy_m_s": vy / 100.0,
            "apex_height_cm": apex_height_cm,
            "flight_time_s": max(0.0, f_end - max(0.0, launch_frame)) / fps,
            "speed_m_s": speed if process_trajectory else None,
            "angle_deg": angle if process_trajectory else None,
            "gravity_measured_m_s2": g_meas if process_trajectory else None,
            "fit_rms_cm": rms,
            "fit_rms_x_cm": float(fit["rms_x"]),
            "fit_rms_y_cm": float(fit["rms_y"]),
            "n_inliers": int(seg["n_inliers"]),
            "n_observations": int(seg["n_raw"]),
            "confidence": float(confidence),
            "flags": flags,
            "path_px": path,
            "observations_px": obs,
            "continuation_px": seg.get("continuation") or [],
            "initial_rotation_rpm": rot.get("initial_rotation_rpm"),
            "peak_rotation_rpm": rot.get("peak_rotation_rpm"),
            "rotation_confidence": float(rot.get("rotation_confidence") or 0.0),
            "rotation_uncertainty_rpm": rot.get("rotation_uncertainty_rpm"),
            "rotation_series": rot.get("rotation_series") or [],
            "rotation_method": rot.get("rotation_method"),
            "rotation_flags": rot.get("rotation_flags") or [],
        }
        ball["_launch_frame_sort"] = launch_frame
        balls.append(ball)

    balls.sort(key=lambda b: (b.get("launch_frame", 1e18), b.get("track_index", 99)))
    valid = [b for b in balls if b.get("fit_ok")]
    first_launch = min((b["launch_frame"] for b in valid), default=0.0)
    last_launch = max((b["launch_frame"] for b in valid), default=0.0)
    for i, b in enumerate(balls, start=1):
        b["index"] = i
        b["name"] = f"{_fmt_rpm(b.get('rpm'))} rpm {b.get('color')} #{i}"
        if b.get("fit_ok"):
            b["launch_time_s"] = float((b["launch_frame"] - first_launch) / fps)
            b["launch_offset_s"] = float(b["launch_frame"] / fps)
        else:
            b["launch_time_s"] = None
        b.pop("_launch_frame_sort", None)
    for b in balls:
        if b.get("fit_ok"):
            b["first_launch_frame"] = float(first_launch)
            b["last_launch_frame"] = float(last_launch)
    return balls


# Fitted balls are static once a shot is complete: the tracks, rotation samples and
# the batch's calibration snapshot never change in place.  Computing them on every
# page switch was the main source of UI latency, so keep an LRU of the finished
# results keyed by shot and batch.
_BALL_CACHE: "OrderedDict[tuple[str, str, int], list[dict]]" = OrderedDict()
_BALL_CACHE_LOCK = threading.Lock()
_BALL_CACHE_LIMIT = 512
_PHYSICS_CACHE_VERSION = 2


def build_balls_for_shot_cached(shot: dict, batch: dict, cal_snapshot: dict) -> list[dict]:
    key = (str(shot.get("id")), str(batch.get("id")), _PHYSICS_CACHE_VERSION)
    with _BALL_CACHE_LOCK:
        cached = _BALL_CACHE.get(key)
        if cached is not None:
            _BALL_CACHE.move_to_end(key)
            return cached
    balls = build_balls_for_shot(shot, batch, cal_snapshot)
    with _BALL_CACHE_LOCK:
        _BALL_CACHE[key] = balls
        _BALL_CACHE.move_to_end(key)
        while len(_BALL_CACHE) > _BALL_CACHE_LIMIT:
            _BALL_CACHE.popitem(last=False)
    return balls


def _fmt_rpm(value: Any) -> str:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return "?"
    if abs(v - round(v)) < 1e-9:
        return str(int(round(v)))
    return f"{v:.3g}"


def build_batch_results(batch: dict, shots: list[dict], cal_snapshot: dict) -> list[dict]:
    out: list[dict] = []
    for shot in shots:
        if shot.get("status") != "done":
            continue
        out.extend(build_balls_for_shot_cached(shot, batch, cal_snapshot))
    return out
