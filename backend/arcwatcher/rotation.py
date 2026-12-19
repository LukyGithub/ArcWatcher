"""Estimate ball spin with translation-compensated optical flow.

Only blue balls are analysed.  For each consecutive source-frame pair the ball
patch is re-centred to remove its translational motion, a dense DIS optical-flow
field is computed, and a rigid 3-D rotation vector is fitted to the residual flow
of the visible hemisphere:

    u =  w_y * z - w_z * y
    v =  w_z * x - w_x * z,          z = sqrt(R^2 - x^2 - y^2)

A small residual translation is removed per component before the fit.  The
result is intentionally reported with a confidence value: phone slow-motion
footage of a blurry ball only contains weak texture to lock onto.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

from .detection import expected_radius

_DIS_CACHE: cv2.DISOpticalFlow | None = None


def _get_dis():
    global _DIS_CACHE
    if _DIS_CACHE is None:
        _DIS_CACHE = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
        _DIS_CACHE.setUseSpatialPropagation(True)
    return _DIS_CACHE


def _patch(img: np.ndarray, cx: float, cy: float, pad: int, gray: bool = True) -> np.ndarray:
    m = np.float32([[1, 0, pad - cx], [0, 1, pad - cy]])
    p = cv2.warpAffine(img, m, (2 * pad, 2 * pad), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    if gray:
        p = cv2.cvtColor(p, cv2.COLOR_BGR2GRAY)
    return p


def estimate_pair(frame_a: np.ndarray, frame_b: np.ndarray, ca: tuple[float, float],
                  cb: tuple[float, float], radius: float) -> dict | None:
    """Estimate spin (rad per source frame) between two frames."""
    pad = int(math.ceil(2.5 * radius))
    a = _patch(frame_a, ca[0], ca[1], pad)
    b = _patch(frame_b, cb[0], cb[1], pad)
    a = cv2.GaussianBlur(a, (0, 0), 1.0)
    b = cv2.GaussianBlur(b, (0, 0), 1.0)
    if a.size == 0 or b.size == 0:
        return None
    flow = _get_dis().calc(a, b, None)
    yy, xx = np.mgrid[0:2 * pad, 0:2 * pad].astype(np.float32)
    u = xx - pad
    v = yy - pad
    r2 = u * u + v * v
    disk = r2 < (0.82 * radius) ** 2
    if int(disk.sum()) < 80:
        return None
    fu = flow[..., 0][disk].astype(np.float64)
    fv = flow[..., 1][disk].astype(np.float64)
    # Residual global translation (centroid / mask jitter) has an approximately
    # zero mean contribution from rotation over the symmetric visible disk.
    fu = fu - np.median(fu)
    fv = fv - np.median(fv)
    x = u[disk].astype(np.float64)
    y = v[disk].astype(np.float64)
    z = np.sqrt(np.maximum(radius * radius - x * x - y * y, 1e-6))
    n = x.size
    A = np.zeros((2 * n, 3), np.float64)
    rhs = np.empty(2 * n, np.float64)
    A[0::2, 1] = z
    A[0::2, 2] = -y
    rhs[0::2] = fu
    A[1::2, 0] = -z
    A[1::2, 2] = x
    rhs[1::2] = fv
    weights = np.ones(2 * n, np.float64)
    omega = np.zeros(3)
    for _ in range(4):
        try:
            omega, *_ = np.linalg.lstsq(A * weights[:, None], rhs * weights, rcond=None)
        except np.linalg.LinAlgError:
            return None
        res = A @ omega - rhs
        sigma = float(np.median(np.abs(res))) * 1.4826 + 1e-6
        weights = np.minimum(1.0, 1.5 * sigma / (np.abs(res) + 1e-6))
    res = A @ omega - rhs
    rms = float(np.sqrt(np.mean(res * res)))
    mag = float(np.linalg.norm(omega))
    if not math.isfinite(mag) or mag <= 0:
        return None
    return {
        "omega_per_frame": mag,
        "vector": [float(omega[0]), float(omega[1]), float(omega[2])],
        "rms_px": rms,
        "n_points": int(n),
    }


def estimate_rotation(video_path: str, tracks: list[dict], frame_height: int,
                      progress_cb=None) -> dict:
    """Analyse all blue tracks in a video, decoding it only once.

    Returns ``{"tracks": {track_index: {"radius_px", "points", "samples", "method"}}}``.
    """
    color_tracks = [tr for tr in tracks if tr.get("color") == "blue"]
    if not color_tracks:
        return {"tracks": {}, "method": "DIS optical flow (blue balls only)"}
    radius_default = expected_radius("blue", frame_height)
    result: dict[str, dict] = {}
    by_frame: list[dict[int, dict]] = []
    radii: list[float] = []
    for tr in color_tracks:
        pts = tr["points"]
        mp = {int(p["frame"]): p for p in pts}
        by_frame.append(mp)
        # preferred radius: median of the longer bounding-box side.  Fall back to
        # the colour area if a box is missing.
        rs = []
        for p in pts:
            if p.get("w") and p.get("h"):
                rs.append(0.5 * max(p["w"], p["h"]))
            elif p.get("area"):
                rs.append(math.sqrt(p["area"] / math.pi))
        radii.append(float(np.median(rs)) if rs else radius_default)
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video {video_path}")
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    prev_frame = None
    fi = -1
    samples: dict[int, list[dict]] = {i: [] for i in range(len(color_tracks))}
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        fi += 1
        if prev_frame is not None:
            for ti, mp in enumerate(by_frame):
                pa = mp.get(fi - 1)
                pb = mp.get(fi)
                if pa is None or pb is None:
                    continue
                est = estimate_pair(prev_frame, frame, (pa["x"], pa["y"]), (pb["x"], pb["y"]), radii[ti])
                if est is None:
                    continue
                samples[ti].append({
                    "frame": fi - 1,
                    "omega_per_frame": est["omega_per_frame"],
                    "rms_px": est["rms_px"],
                    "n_points": est["n_points"],
                    "vector": est["vector"],
                })
        prev_frame = frame
        if progress_cb and (fi % 10 == 0):
            progress_cb(fi, total)
    cap.release()
    for ti, tr in enumerate(color_tracks):
        result[str(tr["index"])] = {
            "radius_px": float(radii[ti]),
            "samples": samples[ti],
            "method": "DIS optical flow, translation compensated",
        }
    return {"tracks": result, "method": "DIS optical flow (blue balls only)"}
