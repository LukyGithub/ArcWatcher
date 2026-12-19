"""Camera calibration model: radial lens correction + perspective-aware px/cm.

Coordinates are in original video pixels.  A small radial distortion model is
applied around the image centre, then independent horizontal / vertical scale
models linear in the (undistorted) x coordinate are used around ``x_ref``.  This
captures the dominant perspective effect in the sample footage without requiring
a full checkerboard calibration.
"""
from __future__ import annotations

import copy
import math
from typing import Iterable, Sequence

import numpy as np


class CalibrationError(ValueError):
    pass


def _as_points(points) -> np.ndarray:
    arr = np.asarray(points, dtype=np.float64)
    if arr.ndim == 1:
        arr = arr.reshape(1, -1)
    if arr.shape[-1] != 2:
        raise CalibrationError("points must have shape (..., 2)")
    return arr


def _normalize_anchor_list(anchors) -> list[dict]:
    out: list[dict] = []
    for i, a in enumerate(anchors or []):
        try:
            out.append({
                "wx": float(a["wx"]), "wy": float(a["wy"]),
                "x": float(a["x"]), "y": float(a["y"]),
            })
        except (KeyError, TypeError, ValueError) as exc:
            raise CalibrationError(f"Anchor {i + 1} needs wx, wy, x and y") from exc
    return out


def _homography_normalizer(points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mean = points.mean(axis=0)
    d = np.sqrt(np.mean(np.sum((points - mean) ** 2, axis=1)))
    if d < 1e-9:
        raise CalibrationError("Anchor points are degenerate")
    s = math.sqrt(2.0) / d
    T = np.array([[s, 0.0, -s * mean[0]], [0.0, s, -s * mean[1]], [0.0, 0.0, 1.0]])
    P = np.column_stack([(points - mean) * s, np.ones(len(points))])
    return P, T


def _homography_from_points(world: np.ndarray, image: np.ndarray) -> np.ndarray:
    if len(world) < 4:
        raise CalibrationError("Planar perspective needs at least four anchor points")
    W, Tw = _homography_normalizer(world)
    I, Ti = _homography_normalizer(image)
    rows = []
    for (X, Y, _), (u, v, _) in zip(W, I):
        rows.append([-X, -Y, -1, 0, 0, 0, u * X, u * Y, u])
        rows.append([0, 0, 0, -X, -Y, -1, v * X, v * Y, v])
    A = np.asarray(rows, dtype=np.float64)
    try:
        _, _, vt = np.linalg.svd(A)
    except np.linalg.LinAlgError as exc:
        raise CalibrationError("Could not solve a homography from these anchors") from exc
    # With exactly four anchors the 8x9 system has an exact one-dimensional
    # nullspace, so there is no "ninth" singular value to test.  A rank check
    # instead catches degenerate/collinear point sets.
    if np.linalg.matrix_rank(A) < 8:
        raise CalibrationError("Anchor points are too close to collinear for a stable perspective fit")
    Hn = vt[-1].reshape(3, 3)
    H = np.linalg.inv(Ti) @ Hn @ Tw
    if abs(H[2, 2]) < 1e-12:
        raise CalibrationError("Perspective solution is not normalisable")
    return H / H[2, 2]


def _apply_homography_matrix(H: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = np.column_stack([pts, np.ones(len(pts))])
    q = (H @ p.T).T
    if np.any(np.abs(q[:, 2]) < 1e-12):
        raise CalibrationError("Point lies on the horizon of the perspective transform")
    return q[:, :2] / q[:, 2:3]


def _solve_perspective_matrix(cal: dict, anchors: list[dict]) -> tuple[np.ndarray, float]:
    base = {**cal, "perspective": {"enabled": False, "anchors": [], "matrix": None, "rms_px": None}}
    raw = np.array([[a["x"], a["y"]] for a in anchors], dtype=np.float64)
    world = np.array([[a["wx"], a["wy"]] for a in anchors], dtype=np.float64)
    ideal = undistort_points(raw, base)
    H = _homography_from_points(world, ideal)
    reprojected = _apply_homography_matrix(H, world)
    rms = float(np.sqrt(np.mean(np.sum((reprojected - ideal) ** 2, axis=1))))

    # Validate that the supplied world axes point right and up in the image at the
    # optical centre.  This catches mirrored / swapped coordinate assignments.
    try:
        Hinv = np.linalg.inv(H)
    except np.linalg.LinAlgError as exc:
        raise CalibrationError("Perspective solution is singular") from exc
    c = np.array([cal["image_width"] / 2.0, cal["image_height"] / 2.0, 1.0])
    w = Hinv @ c
    if abs(w[2]) < 1e-12:
        raise CalibrationError("Perspective frame centre is not on the world plane")
    X0, Y0 = w[0] / w[2], w[1] / w[2]
    p0 = H @ np.array([X0, Y0, 1.0]); pX = H @ np.array([X0 + 1.0, Y0, 1.0]); pY = H @ np.array([X0, Y0 + 1.0, 1.0])
    if abs(p0[2]) < 1e-12 or abs(pX[2]) < 1e-12 or abs(pY[2]) < 1e-12:
        raise CalibrationError("Perspective solution is not valid at the image centre")
    x0, y0 = p0[0] / p0[2], p0[1] / p0[2]
    dx_dX = (pX[0] / pX[2]) - x0
    dy_dX = (pX[1] / pX[2]) - y0
    dx_dY = (pY[0] / pY[2]) - x0
    dy_dY = (pY[1] / pY[2]) - y0
    if (dx_dX <= 0 or dy_dY >= 0
            or dx_dX <= abs(dy_dX) or abs(dy_dY) <= abs(dx_dY)):
        raise CalibrationError(
            "World axes must point roughly right (+X) and up (+Y) in the image. "
            "Check the world coordinates (and any axis swap) of the anchors."
        )
    return H, rms


def solve_perspective(cal: dict, anchors) -> dict:
    """Return a normalised calibration with planar perspective solved from anchors."""
    base = normalize_calibration({
        **(cal or {}),
        "perspective": {"enabled": False, "anchors": [], "matrix": None, "rms_px": None},
    })
    base["perspective"] = {
        "enabled": True, "anchors": _normalize_anchor_list(anchors), "matrix": None, "rms_px": None,
    }
    return normalize_calibration(base)


def normalize_calibration(cal: dict) -> dict:
    """Return a validated, filled-out copy of a calibration dict."""
    cal = copy.deepcopy(cal or {})
    try:
        w = float(cal.get("image_width", 3840))
        h = float(cal.get("image_height", 2160))
        cal["image_width"] = int(round(w))
        cal["image_height"] = int(round(h))
        cal["x_ref_px"] = float(cal.get("x_ref_px", 0.0))
        for key, default in (("horizontal", 9.9), ("vertical", 10.1)):
            block = cal.get(key) or {}
            cal[key] = {
                "px_per_cm_at_ref": float(block.get("px_per_cm_at_ref", default)),
                "slope_per_px": float(block.get("slope_per_px", 0.0)),
            }
        cal["radial_k1"] = float(cal.get("radial_k1", 0.0))
        cal["radial_k2"] = float(cal.get("radial_k2", 0.0))
        cal["launch_x_px"] = float(cal.get("launch_x_px", cal["x_ref_px"]))
        cal["launch_y_px"] = float(cal.get("launch_y_px", 1625.0))
        cal["ground_y_px"] = float(cal.get("ground_y_px", 1840.0))
        cal["gauges"] = list(cal.get("gauges") or [])
        cal["lens_reference_points"] = list(cal.get("lens_reference_points") or [])
        cal["reference_video_id"] = cal.get("reference_video_id")
        cal["reference_media_id"] = cal.get("reference_media_id")
        cal["reference_frame"] = int(cal.get("reference_frame") or 0)
        persp = cal.get("perspective") or {}
        cal["perspective"] = {
            "enabled": bool(persp.get("enabled", False)),
            "anchors": _normalize_anchor_list(persp.get("anchors")),
            "matrix": persp.get("matrix"),
            "rms_px": persp.get("rms_px"),
        }
        cal["name"] = str(cal.get("name") or "Calibration")
        cal["notes"] = str(cal.get("notes") or "")
    except (TypeError, ValueError) as exc:
        raise CalibrationError(f"Invalid calibration value: {exc}") from exc

    if abs(cal["radial_k1"]) > 2.0 or abs(cal["radial_k2"]) > 2.0:
        raise CalibrationError("lens distortion coefficients are out of a sensible range")
    if cal["perspective"]["enabled"]:
        anchors = cal["perspective"]["anchors"]
        if len(anchors) < 4:
            raise CalibrationError("Planar perspective needs at least four anchor points")
        H, rms = _solve_perspective_matrix(cal, anchors)
        cal["perspective"]["matrix"] = [[float(v) for v in row] for row in H]
        cal["perspective"]["rms_px"] = float(rms)
    else:
        cal["perspective"]["matrix"] = None
        cal["perspective"]["rms_px"] = None

    if not cal["perspective"]["enabled"]:
        if cal["horizontal"]["px_per_cm_at_ref"] <= 0 or cal["vertical"]["px_per_cm_at_ref"] <= 0:
            raise CalibrationError("px/cm scales must be positive")
        # Scales must stay positive across the image width, otherwise metric
        # reconstruction would invert on one side of the frame.
        x_min = 0.0 - cal["x_ref_px"]
        x_max = w - cal["x_ref_px"]
        for key in ("horizontal", "vertical"):
            a = cal[key]["px_per_cm_at_ref"]
            b = cal[key]["slope_per_px"]
            if a + b * x_min <= 0.05 or a + b * x_max <= 0.05:
                raise CalibrationError(
                    f"{key} scale is not positive across the frame; reduce the perspective slope"
                )
    return cal


def scale_to(cal: dict, width: int, height: int) -> dict:
    """Adapt a calibration profile measured on another resolution."""
    cal = normalize_calibration(cal)
    kx = float(width) / cal["image_width"]
    ky = float(height) / cal["image_height"]
    if abs(kx - 1.0) < 1e-9 and abs(ky - 1.0) < 1e-9:
        return cal
    out = copy.deepcopy(cal)
    out["image_width"] = int(width)
    out["image_height"] = int(height)
    for key in ("x_ref_px", "launch_x_px"):
        out[key] = float(cal[key]) * kx
    for key in ("launch_y_px", "ground_y_px"):
        out[key] = float(cal[key]) * ky
    out["horizontal"]["px_per_cm_at_ref"] *= kx
    out["vertical"]["px_per_cm_at_ref"] *= ky
    out["gauges"] = [
        {
            **g,
            "x1": float(g.get("x1", 0)) * kx,
            "x2": float(g.get("x2", 0)) * kx,
            "y1": float(g.get("y1", 0)) * ky,
            "y2": float(g.get("y2", 0)) * ky,
        }
        for g in cal["gauges"]
    ]
    out["lens_reference_points"] = [
        [float(p[0]) * kx, float(p[1]) * ky] for p in cal["lens_reference_points"]
    ]
    if cal["perspective"]["anchors"]:
        out["perspective"]["anchors"] = [
            {**a, "x": float(a["x"]) * kx, "y": float(a["y"]) * ky} for a in cal["perspective"]["anchors"]
        ]
        out["perspective"]["matrix"] = None
        out["perspective"]["rms_px"] = None
        return normalize_calibration(out)
    return out


# ---------------------------------------------------------------------------
# Radial lens model
# ---------------------------------------------------------------------------
def _distort_normalized(q: np.ndarray, k1: float, k2: float) -> np.ndarray:
    r2 = np.sum(q * q, axis=-1, keepdims=True)
    return q * (1.0 + k1 * r2 + k2 * r2 * r2)


def distort_points(points, cal: dict) -> np.ndarray:
    """Map ideal (undistorted) pixels to recorded (distorted) pixels."""
    cal = normalize_calibration(cal)
    p = _as_points(points)
    k1, k2 = cal["radial_k1"], cal["radial_k2"]
    if abs(k1) < 1e-12 and abs(k2) < 1e-12:
        return p.copy()
    w, h = cal["image_width"], cal["image_height"]
    c = np.array([w / 2.0, h / 2.0])
    r0 = 0.5 * math.hypot(w, h)
    q = (p - c) / r0
    qd = _distort_normalized(q, k1, k2)
    return qd * r0 + c


def undistort_points(points, cal: dict) -> np.ndarray:
    """Map recorded pixels to ideal (undistorted) pixels by inverting the radial model."""
    cal = normalize_calibration(cal)
    p = _as_points(points)
    k1, k2 = cal["radial_k1"], cal["radial_k2"]
    if abs(k1) < 1e-12 and abs(k2) < 1e-12:
        return p.copy()
    w, h = cal["image_width"], cal["image_height"]
    c = np.array([w / 2.0, h / 2.0])
    r0 = 0.5 * math.hypot(w, h)
    qd = (p - c) / r0
    # Solve qd = q*(1 + k1 r^2 + k2 r^4) for q with Newton iterations on the
    # radial magnitude.  Works for the barrel/pincushion range we support.
    r = np.linalg.norm(qd, axis=-1)
    u = r.copy()
    for _ in range(15):
        r2 = u * u
        f = u * (1.0 + k1 * r2 + k2 * r2 * r2) - r
        df = 1.0 + 3.0 * k1 * r2 + 5.0 * k2 * r2 * r2
        step = np.where(np.abs(df) > 1e-6, f / np.maximum(np.abs(df), 1e-6) * np.sign(df), 0.0)
        u = np.clip(u - step, 0.0, 3.0)
        if np.max(np.abs(step)) < 1e-12:
            break
    scale = np.where(r > 1e-12, u / np.maximum(r, 1e-12), 1.0)
    q = qd * scale[..., None]
    return q * r0 + c


# ---------------------------------------------------------------------------
# Metric mapping
# ---------------------------------------------------------------------------
def _sh(cal: dict, x: np.ndarray) -> np.ndarray:
    return cal["horizontal"]["px_per_cm_at_ref"] + cal["horizontal"]["slope_per_px"] * (x - cal["x_ref_px"])


def _sv(cal: dict, x: np.ndarray) -> np.ndarray:
    return cal["vertical"]["px_per_cm_at_ref"] + cal["vertical"]["slope_per_px"] * (x - cal["x_ref_px"])


def world_x_from_ideal_x(x: np.ndarray, cal: dict) -> np.ndarray:
    x = np.asarray(x, dtype=np.float64)
    h0 = cal["horizontal"]["px_per_cm_at_ref"]
    b = cal["horizontal"]["slope_per_px"]
    dx = x - cal["x_ref_px"]
    if abs(b) < 1e-12:
        return dx / h0
    return np.log1p(b * dx / h0) / b


def ideal_x_from_world_x(X: np.ndarray, cal: dict) -> np.ndarray:
    X = np.asarray(X, dtype=np.float64)
    h0 = cal["horizontal"]["px_per_cm_at_ref"]
    b = cal["horizontal"]["slope_per_px"]
    if abs(b) < 1e-12:
        return cal["x_ref_px"] + X * h0
    return cal["x_ref_px"] + (np.exp(b * X) - 1.0) * h0 / b


def pixels_to_metric(points, cal: dict) -> np.ndarray:
    """Convert raw pixels to metric (cm).  Returns columns [X_cm, Y_cm].

    X is increasing to the right, Y is height above the launch line (positive up).
    The launch line is the configured ``launch_y_px``.
    """
    cal = normalize_calibration(cal)
    p = _as_points(points)
    ideal = undistort_points(p, cal)
    if cal["perspective"]["enabled"]:
        H = np.asarray(cal["perspective"]["matrix"], dtype=np.float64)
        return _apply_homography_matrix(np.linalg.inv(H), ideal)
    x = ideal[:, 0]
    y = ideal[:, 1]
    X = world_x_from_metric_x_helper(x, cal)
    Y = (cal["launch_y_px"] - y) / _sv(cal, x)
    return np.stack([X, Y], axis=-1)


def world_x_from_metric_x_helper(x, cal):
    return world_x_from_ideal_x(x, cal)


def metric_to_pixels(points, cal: dict) -> np.ndarray:
    """Inverse of :func:`pixels_to_metric`.  Columns [X_cm, Y_cm] -> raw pixels."""
    cal = normalize_calibration(cal)
    m = _as_points(points)
    if cal["perspective"]["enabled"]:
        H = np.asarray(cal["perspective"]["matrix"], dtype=np.float64)
        ideal = _apply_homography_matrix(H, m)
        return distort_points(ideal, cal)
    X = m[:, 0]
    Y = m[:, 1]
    x_ideal = ideal_x_from_world_x(X, cal)
    y_ideal = cal["launch_y_px"] - Y * _sv(cal, x_ideal)
    ideal = np.stack([x_ideal, y_ideal], axis=-1)
    return distort_points(ideal, cal)


def local_scale_at_image(cal: dict, x_px: float, y_px: float | None = None) -> tuple[float, float]:
    """Approximate local px/cm along world-X and world-Y at an image point."""
    cal = normalize_calibration(cal)
    if not cal["perspective"]["enabled"]:
        return float(_sh(cal, np.array([x_px]))[0]), float(_sv(cal, np.array([x_px]))[0])
    p = np.array([[x_px, float(y_px if y_px is not None else cal["launch_y_px"])]])
    ideal = undistort_points(p, cal)
    H = np.asarray(cal["perspective"]["matrix"], dtype=np.float64)
    w = _apply_homography_matrix(np.linalg.inv(H), ideal)[0]
    p0 = H @ np.array([w[0], w[1], 1.0])
    pX = H @ np.array([w[0] + 1.0, w[1], 1.0])
    pY = H @ np.array([w[0], w[1] + 1.0, 1.0])
    if abs(p0[2]) < 1e-12 or abs(pX[2]) < 1e-12 or abs(pY[2]) < 1e-12:
        return 0.0, 0.0
    q0 = p0[:2] / p0[2]
    qX = pX[:2] / pX[2]
    qY = pY[:2] / pY[2]
    return float(np.linalg.norm(qX - q0)), float(np.linalg.norm(qY - q0))


def local_scale(cal: dict, x_px: float) -> tuple[float, float]:
    """Backward-compatible helper: local px/cm at the nominal launch y."""
    cal = normalize_calibration(cal)
    return local_scale_at_image(cal, x_px, cal["launch_y_px"])


def sample_grid(cal: dict, spacing_cm: float = 10.0, extents: dict | None = None) -> list[dict]:
    """Sample a metric grid back into raw pixel polylines for UI overlay.

    Returns a list of ``{"kind": "h"|"v", "value_cm": float, "points": [[x,y],...]}``.
    Only the part of a line that falls inside the frame (+ a small margin) is kept.
    This works for both the scale model and planar homography.
    """
    cal = normalize_calibration(cal)
    w, h = cal["image_width"], cal["image_height"]
    corners = pixels_to_metric([[0, 0], [w, 0], [0, h], [w, h]], cal)
    ext = extents or {}
    x_min = float(ext.get("x_min_cm", math.floor(corners[:, 0].min() / spacing_cm) * spacing_cm))
    x_max = float(ext.get("x_max_cm", math.ceil(corners[:, 0].max() / spacing_cm) * spacing_cm))
    y_min = float(ext.get("y_min_cm", math.floor(corners[:, 1].min() / spacing_cm) * spacing_cm))
    y_max = float(ext.get("y_max_cm", math.ceil(corners[:, 1].max() / spacing_cm) * spacing_cm))
    lines: list[dict] = []
    xs = np.arange(math.floor(x_min / spacing_cm) * spacing_cm, x_max + 1e-6, spacing_cm)
    ys = np.arange(math.floor(y_min / spacing_cm) * spacing_cm, y_max + 1e-6, spacing_cm)
    for X in xs:
        Ys = np.linspace(min(y_min, y_max) - spacing_cm, max(y_min, y_max) + spacing_cm, 100)
        raw = metric_to_pixels(np.stack([np.full_like(Ys, X), Ys], axis=-1), cal)
        pts = [[float(a), float(b)] for a, b in raw if -0.08 * w <= a <= 1.08 * w and -0.08 * h <= b <= 1.08 * h]
        if len(pts) >= 2:
            lines.append({"kind": "v", "value_cm": float(X), "points": pts})
    for Y in ys:
        Xs = np.linspace(min(x_min, x_max) - spacing_cm, max(x_min, x_max) + spacing_cm, 120)
        raw = metric_to_pixels(np.stack([Xs, np.full_like(Xs, Y)], axis=-1), cal)
        pts = [[float(a), float(b)] for a, b in raw if -0.08 * w <= a <= 1.08 * w and -0.08 * h <= b <= 1.08 * h]
        if len(pts) >= 2:
            lines.append({"kind": "h", "value_cm": float(Y), "points": pts})
    return lines


# ---------------------------------------------------------------------------
# Gauge fitting
# ---------------------------------------------------------------------------
def _fit_scale_group(entries: list[tuple[float, float]], x_ref: float) -> dict | None:
    """entries = [(x_mid_px, px_per_cm)] -> {px_per_cm_at_ref, slope_per_px}."""
    if not entries:
        return None
    arr = np.asarray(entries, dtype=np.float64)
    dx = arr[:, 0] - x_ref
    s = arr[:, 1]
    if len(entries) == 1 or np.allclose(dx, dx[0]):
        return {"px_per_cm_at_ref": float(np.mean(s)), "slope_per_px": 0.0}
    A = np.stack([np.ones_like(dx), dx], axis=1)
    coef, *_ = np.linalg.lstsq(A, s, rcond=None)
    return {"px_per_cm_at_ref": float(coef[0]), "slope_per_px": float(coef[1])}


def gauges_from_calibration(cal: dict) -> list[dict]:
    return copy.deepcopy(cal.get("gauges") or [])


def solve_gauges(cal: dict, gauges: Sequence[dict]) -> dict:
    """Fill horizontal/vertical scale models from gauge segments.

    Each gauge: {type: "horizontal"|"vertical", x1,y1,x2,y2, length_cm}.  A
    horizontal gauge measures local horizontal scale at its midpoint x; a vertical
    gauge measures local vertical scale at its midpoint x.
    """
    cal = normalize_calibration(cal)
    h_entries: list[tuple[float, float]] = []
    v_entries: list[tuple[float, float]] = []
    for g in gauges:
        try:
            x1, y1, x2, y2 = (float(g[k]) for k in ("x1", "y1", "x2", "y2"))
            cm = float(g.get("length_cm") or g.get("cm") or 10.0)
            kind = str(g.get("type") or "horizontal").lower()
        except (KeyError, TypeError, ValueError) as exc:
            raise CalibrationError("Each gauge needs x1, y1, x2, y2, length_cm and type") from exc
        if cm <= 0:
            raise CalibrationError("Gauge length must be positive")
        length = math.hypot(x2 - x1, y2 - y1)
        if length < 1.0:
            raise CalibrationError("Gauge segment is too short")
        xm = 0.5 * (x1 + x2)
        if kind.startswith("h"):
            h_entries.append((xm, length / cm))
        elif kind.startswith("v"):
            v_entries.append((xm, length / cm))
        else:
            raise CalibrationError("Gauge type must be horizontal or vertical")
    h = _fit_scale_group(h_entries, cal["x_ref_px"])
    v = _fit_scale_group(v_entries, cal["x_ref_px"])
    if h is None and v is None:
        raise CalibrationError("Add at least one gauge before fitting")
    if h is None:
        # isotropic fallback: use the vertical model for the horizontal axis
        h = dict(v)
    if v is None:
        v = dict(h)
    out = copy.deepcopy(cal)
    out["horizontal"] = h
    out["vertical"] = v
    out["gauges"] = gauges
    return normalize_calibration(out)


# ---------------------------------------------------------------------------
# Lens distortion solving from a straight reference line
# ---------------------------------------------------------------------------
def _collinearity_residual(points: np.ndarray) -> float:
    if len(points) < 3:
        return 0.0
    c = points - points.mean(axis=0)
    # smallest singular value of centered coordinates, normalised by line length
    sv = np.linalg.svd(c, compute_uv=False)
    span = max(float(sv[0]), 1e-9)
    return float(sv[-1] / span)


def solve_radial_k1(points, cal: dict) -> dict:
    """Estimate k1 that straightens a user-marked straight reference line.

    Works in normalised image coordinates.  Returns k1, residuals before/after and
    a confidence indicator.  A line passing through the optical centre carries no
    information about radial distortion, so the solver reports that case.
    """
    cal = normalize_calibration(cal)
    p = _as_points(points)
    if len(p) < 3:
        raise CalibrationError("Mark at least three points along a straight reference line")
    base_res = _collinearity_residual(undistort_points(p, {**cal, "radial_k1": 0.0, "radial_k2": 0.0}))

    def residual(k1: float) -> float:
        test = {**cal, "radial_k1": float(k1)}
        return _collinearity_residual(undistort_points(p, test))

    grid = np.linspace(-0.6, 0.6, 121)
    vals = np.array([residual(k) for k in grid])
    i = int(np.argmin(vals))
    best = float(grid[i])
    # golden-section refinement around the best grid point
    step = float(grid[1] - grid[0])
    lo, hi = max(-0.8, best - step), min(0.8, best + step)
    phi = (math.sqrt(5) - 1) / 2
    for _ in range(35):
        c = hi - phi * (hi - lo)
        d = lo + phi * (hi - lo)
        if residual(c) < residual(d):
            hi = d
        else:
            lo = c
    k1 = 0.5 * (lo + hi)
    if residual(k1) > residual(best):
        k1 = best
    best_res = residual(k1)
    # Improvement threshold: avoid chasing noise from imprecise clicks.
    rel_improvement = (base_res - best_res) / max(base_res, 1e-9)
    return {
        "k1": float(k1),
        "residual_before": float(base_res),
        "residual_after": float(best_res),
        "relative_improvement": float(rel_improvement),
        "confident": bool(rel_improvement > 0.03 and best_res < 0.03),
    }


def calibration_summary(cal: dict) -> dict:
    """Convenience values used by UI cards."""
    cal = normalize_calibration(cal)
    h0 = cal["horizontal"]["px_per_cm_at_ref"]
    v0 = cal["vertical"]["px_per_cm_at_ref"]
    persp = cal["perspective"]
    return {
        "mode": "perspective" if persp["enabled"] else "scales",
        "horizontal_px_per_10cm": h0 * 10.0,
        "vertical_px_per_10cm": v0 * 10.0,
        "horizontal_slope_per_1000px": cal["horizontal"]["slope_per_px"] * 1000.0,
        "vertical_slope_per_1000px": cal["vertical"]["slope_per_px"] * 1000.0,
        "x_ref_px": cal["x_ref_px"],
        "launch_x_px": cal["launch_x_px"],
        "launch_y_px": cal["launch_y_px"],
        "perspective_anchors": len(persp["anchors"]),
        "perspective_rms_px": persp.get("rms_px"),
    }
