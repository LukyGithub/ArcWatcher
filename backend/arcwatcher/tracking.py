"""Multi-ball detection, association and track clean-up."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np

from .calibration import CalibrationError, normalize_calibration, pixels_to_metric
from .detection import Detection, detect_balls, expected_area


@dataclass
class Track:
    color: str
    points: list[dict] = field(default_factory=list)
    missing: int = 0
    confirmed: bool = False
    dead: bool = False

    # -- geometry helpers -------------------------------------------------
    def last(self) -> dict:
        return self.points[-1]

    def _fit_xy(self, max_x: int = 12, max_y: int = 15) -> tuple[float, float, float, bool]:
        pts = self.points
        n = len(pts)
        if n == 1:
            return 0.0, 0.0, 0.0, False
        if n == 2:
            dt = float(pts[-1]["frame"] - pts[-2]["frame"]) or 1.0
            return (pts[-1]["x"] - pts[-2]["x"]) / dt, (pts[-1]["y"] - pts[-2]["y"]) / dt, 0.0, False
        t = np.array([p["frame"] for p in pts], float)
        xs = np.array([p["x"] for p in pts], float)
        ys = np.array([p["y"] for p in pts], float)
        tail = slice(max(0, n - max_x), n)
        vx = float(np.polyfit(t[tail], xs[tail], 1)[0])
        if n >= 5:
            ty = slice(max(0, n - max_y), n)
            # y(t) = ay*t^2 + by*t + cy, evaluated for a velocity/accel-free prediction
            coef = np.polyfit(t[ty], ys[ty], 2)
            return vx, float(2 * coef[0]), float(coef[1]), True
        return vx, 0.0, float(np.polyfit(t[tail], ys[tail], 1)[0]), False

    def predict(self, frame: float) -> tuple[float, float]:
        pts = self.points
        last = pts[-1]
        dt = float(frame - last["frame"])
        if len(pts) == 1:
            # A brand new track has no velocity yet.  Use a gentle upward prior so
            # the association gate is centred above the launch point.
            return last["x"], last["y"] - 20.0 * min(dt, 2.0)
        vx, ay, b, quad = self._fit_xy()
        if quad:
            # rebase the quadratic around the last observed sample
            t = np.array([p["frame"] for p in pts], float)
            ys = np.array([p["y"] for p in pts], float)
            ty = slice(max(0, len(pts) - 15), len(pts))
            coef = np.polyfit(t[ty], ys[ty], 2)
            pred_y = float(np.polyval(coef, frame))
            pred_x = last["x"] + vx * dt
            return pred_x, pred_y
        return last["x"] + vx * dt, last["y"] + b * dt

    def add(self, frame: int, det: Detection) -> None:
        self.points.append({"frame": int(frame), "x": float(det.x), "y": float(det.y),
                            "area": float(det.area), "w": int(det.w), "h": int(det.h)})
        self.missing = 0

    @property
    def first_frame(self) -> int:
        return int(self.points[0]["frame"]) if self.points else -1

    @property
    def last_frame(self) -> int:
        return int(self.points[-1]["frame"]) if self.points else -1


def _assign(active: list[Track], dets: list[Detection], frame: int, scale: float) -> tuple[list[int | None], set[int]]:
    """Globally assign tracks to detections (or None) using a small bitmask DP."""
    n = len(active)
    m = len(dets)
    if n == 0:
        return [], set()
    # cache gated costs
    preds = [tr.predict(frame) for tr in active]
    allowed: list[list[tuple[int, float]]] = []
    gates: list[float] = []
    for i, tr in enumerate(active):
        gate = ((72.0 if tr.confirmed else 150.0) + tr.missing * 14.0) * scale
        gates.append(gate)
        opts = []
        for j, det in enumerate(dets):
            if not tr.confirmed and det.y > tr.last()["y"] + 6.0 * scale:
                # During ascent a tentative ball must keep moving upward.
                continue
            d = math.hypot(det.x - preds[i][0], det.y - preds[i][1])
            if d <= gate:
                opts.append((j, d))
        allowed.append(opts)
    INF = float("inf")
    # DP state: used detection bitmask -> (cost, assignment tuple)
    dp: dict[int, tuple[float, tuple[int | None, ...]]] = {0: (0.0, ())}
    for i in range(n):
        ndp: dict[int, tuple[float, tuple[int | None, ...]]] = {}
        for mask, (cost, assignment) in dp.items():
            # Option 1: leave the track unmatched
            extra = gates[i] * 0.72
            nc = cost + extra
            old = ndp.get(mask)
            if old is None or nc < old[0]:
                ndp[mask] = (nc, assignment + (None,))
            for j, d in allowed[i]:
                if mask & (1 << j):
                    continue
                nm = mask | (1 << j)
                nc = cost + d
                old = ndp.get(nm)
                if old is None or nc < old[0]:
                    ndp[nm] = (nc, assignment + (j,))
        dp = ndp
    best_mask, (_, best_assignment) = min(dp.items(), key=lambda kv: kv[1][0])
    return list(best_assignment), {j for j in best_assignment if j is not None}


def track_color(video_path: str, color: str, cal: dict, *, max_tracks: int = 4,
                progress_cb=None, total_frames: int | None = None) -> tuple[list[dict], dict]:
    """Run detection + tracking for one colour in a video.

    Returns ``(tracks, meta)`` where each track has raw points and metadata.  The
    raw tracks still contain frames inside launches/merges; physics trimming is
    performed later with the calibrated trajectory.
    """
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video {video_path}")
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    if h <= 0 or w <= 0:
        cap.release()
        raise RuntimeError("Video has no readable frames")
    cal_v = normalize_calibration({**cal, "image_width": w, "image_height": h})
    scale = h / 2160.0
    launch_x = cal_v["launch_x_px"]
    launch_y = cal_v["launch_y_px"]
    exp_area = expected_area(color, h)
    tracks: list[Track] = []
    finished: list[Track] = []
    frame_i = 0
    total = total_frames or int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        good, _merged = detect_balls(frame, color)
        active = [tr for tr in tracks if not tr.dead]
        assignment, used = _assign(active, good, frame_i, scale)
        for tr, j in zip(active, assignment):
            if j is not None:
                tr.add(frame_i, good[j])
        for i, tr in enumerate(active):
            if assignment[i] is None:
                tr.missing += 1
                if tr.missing > (16 if tr.confirmed else 3):
                    tr.dead = True
                    if tr.confirmed:
                        finished.append(tr)
        # Births: only in the launcher zone, only while fewer than max_tracks balls exist.
        tentative = [tr for tr in tracks if not tr.dead and not tr.confirmed]
        confirmed_count = sum(1 for tr in tracks if tr.confirmed and not tr.dead) + len(finished)
        # confirmed tracks that died are already in finished; a dead confirmed is not double counted below
        if confirmed_count + len(tentative) < max_tracks:
            for j, det in enumerate(good):
                if j in used:
                    continue
                if not (abs(det.x - launch_x) < 135.0 * scale and
                        launch_y - 100.0 * scale < det.y < launch_y + 45.0 * scale):
                    continue
                # don't create a duplicate next to an existing tentative/confirmed track
                if any(math.hypot(det.x - tr.last()["x"], det.y - tr.last()["y"]) < 32.0 * scale
                       for tr in active if not tr.dead):
                    continue
                tr = Track(color)
                tr.add(frame_i, det)
                tracks.append(tr)
                used.add(j)
                break
        # Tentative validation.
        for tr in tracks:
            if tr.dead or tr.confirmed:
                continue
            if len(tr.points) >= 4:
                ys = [p["y"] for p in tr.points]
                if min(ys) < launch_y - 30.0 * scale:
                    tr.confirmed = True
                elif len(tr.points) >= 7 and (ys[0] - min(ys)) < 15.0 * scale:
                    tr.dead = True
        frame_i += 1
        if progress_cb and (frame_i % 8 == 0):
            progress_cb(frame_i, total)
    cap.release()
    # finalize
    final: list[Track] = []
    seen: set[int] = set()
    for tr in finished + [t for t in tracks if t.confirmed]:
        if id(tr) not in seen:
            seen.add(id(tr))
            final.append(tr)
    # Keep the best max_tracks (usually all of them are valid).  A track is stronger
    # with more samples and a smoother peak.
    def strength(tr: Track) -> float:
        ys = [p["y"] for p in tr.points]
        return len(tr.points) + (launch_y - min(ys)) * 0.05
    final.sort(key=strength, reverse=True)
    final = final[:max_tracks]
    final.sort(key=lambda t: t.first_frame)
    out = []
    for idx, tr in enumerate(final):
        out.append({
            "index": idx + 1,
            "color": color,
            "points": tr.points,
            "first_frame": tr.first_frame,
            "last_frame": tr.last_frame,
            "raw_count": len(tr.points),
        })
    meta = {
        "frames_read": frame_i,
        "color": color,
        "launch_x_px": launch_x,
        "launch_y_px": launch_y,
        "expected_area": exp_area,
    }
    return out, meta


# ---------------------------------------------------------------------------
# Final flight-segment selection and robust physics fit
# ---------------------------------------------------------------------------
def _robust_model(t: np.ndarray, X: np.ndarray, Y: np.ndarray, tol_x: float = 1.6, tol_y: float = 1.0,
                  rounds: int = 3) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Fit X linear / Y quadratic robustly.  Returns (mask, px, py, residuals)."""
    mask = np.ones(len(t), bool)
    px = py = None
    rx = ry = None
    for _ in range(rounds + 1):
        if mask.sum() < 5:
            break
        px = np.polyfit(t[mask], X[mask], 1)
        py = np.polyfit(t[mask], Y[mask], 2)
        rx = X - np.polyval(px, t)
        ry = Y - np.polyval(py, t)
        # tolerance adaptive to the observed scatter, but never less than a floor
        sx = max(tol_x * 0.55, 2.8 * np.median(np.abs(rx[mask])) * 1.4826)
        sy = max(tol_y * 0.55, 2.8 * np.median(np.abs(ry[mask])) * 1.4826)
        new_mask = (np.abs(rx) <= sx) & (np.abs(ry) <= sy)
        if new_mask.sum() < 5 or np.array_equal(new_mask, mask):
            mask = new_mask | mask if new_mask.sum() >= 5 else mask
            break
        mask = mask & new_mask
    if px is None:
        px = np.polyfit(t, X, 1)
        py = np.polyfit(t, Y, 2)
        rx = X - np.polyval(px, t); ry = Y - np.polyval(py, t)
        mask = np.ones(len(t), bool)
    return mask, px, py, np.sqrt(rx * rx + ry * ry)


# ---------------------------------------------------------------------------
# Practical flight selection (ground / interaction aware)
# ---------------------------------------------------------------------------
def _ground_cut_index(ys: np.ndarray, launch_y: float, scale: float, ground_y: float) -> int | None:
    """Return the index of the first ground bounce (local maximum of image y after apex)."""
    n = len(ys)
    if n < 8:
        return None
    apex = int(np.argmin(ys))
    if apex >= n - 4:
        return None
    # A bounce is a sustained turn from descending back to ascending.  The
    # cumulative rise threshold avoids reacting to centroid jitter near the apex.
    for i in range(apex + 3, n - 3):
        if ys[i] < launch_y + 15.0 * scale:
            continue
        prev = ys[max(apex, i - 3):i]
        nxt = ys[i + 1:min(n, i + 4)]
        if len(prev) < 2 or len(nxt) < 3:
            continue
        if ys[i] >= prev.max() - 0.5 and ys[i] > nxt.max() + 8.0 * scale:
            # require a real descending phase before this point
            if prev.max() - prev.min() >= 4.0 * scale or ys[i] > ground_y - 80.0 * scale:
                return i
    # Defensive: a track that runs well below the floor has already bounced/landed.
    over = np.where(ys >= ground_y + 35.0 * scale)[0]
    if len(over):
        idx = int(over[0])
        if idx >= apex:
            return idx
    return None


def select_flight_segment(points: list[dict], cal: dict, fps: float, image_height: int,
                          image_width: int) -> dict:
    """Choose the usable free-flight part of a raw track and fit a parabola.

    Trimming rules, in order of appearance:
      * a long detection gap after the ball has left the launcher indicates an
        overlap/interaction with another ball; the launch arc ends before it;
      * a ground bounce (image y turns from falling back to rising) ends the arc;
      * a hard run below the configured floor line ends the arc.

    A single quadratic is then robustly fitted to the remaining points.  Unlike a
    pure residual-based change-point test, this does not split clean, noisy arcs
    when balls merely fly close to each other in projection.
    """
    from .calibration import pixels_to_metric  # local import avoids a module cycle
    from .detection import expected_radius

    n_raw = len(points)
    if n_raw < 5:
        return {"ok": False, "reason": "too few detections", "points": points,
                "flags": ["Too few detections"]}
    scale = image_height / 2160.0
    radius = expected_radius("blue", image_height)  # same scale for both colours here
    launch_y = float(cal["launch_y_px"])
    frames = np.array([p["frame"] for p in points], float)
    raw = np.array([[p["x"], p["y"]] for p in points], float)
    ys = raw[:, 1]
    # 1) gap-based split
    gap_idx = n_raw
    for i in range(1, n_raw):
        gap = frames[i] - frames[i - 1] - 1.0
        if gap >= 3.0 and i >= 18 and ys[:i].min() < launch_y - 80.0 * scale:
            gap_idx = i
            break
    # 2) ground bounce (only before any gap cut)
    ground_idx = _ground_cut_index(ys[:gap_idx], launch_y, scale, float(cal.get("ground_y_px", 1840.0)))
    cut_idx = gap_idx
    trim_reason = None
    if ground_idx is not None and ground_idx < cut_idx:
        cut_idx = ground_idx
        trim_reason = "ground"
    elif gap_idx < n_raw:
        trim_reason = "gap"
    if cut_idx < 6:
        cut_idx = n_raw
        trim_reason = None
    kept = points[:cut_idx]
    frames_k = np.array([p["frame"] for p in kept], float)
    raw_k = np.array([[p["x"], p["y"]] for p in kept], float)
    t = frames_k / fps
    metric = pixels_to_metric(raw_k, cal)
    X, Y = metric[:, 0], metric[:, 1]
    mask, px, py, resid = _robust_model(t, X, Y)
    # Fallback: if the selected span still contains a tracking failure, pick the
    # longest well-fitting prefix.  This is deliberately conservative and only
    # triggers for clearly broken fits.
    rmsx = float(np.sqrt(np.mean((X[mask] - np.polyval(px, t[mask])) ** 2))) if mask.any() else 99.0
    rmsy = float(np.sqrt(np.mean((Y[mask] - np.polyval(py, t[mask])) ** 2))) if mask.any() else 99.0
    g_now = float(-2.0 * py[0] / 100.0) if mask.sum() >= 5 else 0.0
    if (mask.sum() < 10 or rmsx > 6.0 or rmsy > 4.0 or not (3.0 < g_now < 30.0)) and len(kept) > 20:
        best = None
        for e in range(len(kept) - 1, 11, -1):
            m2, px2, py2, _ = _robust_model(t[:e], X[:e], Y[:e])
            if m2.sum() < max(10, int(0.9 * e)):
                continue
            rx2 = X[:e] - np.polyval(px2, t[:e]); ry2 = Y[:e] - np.polyval(py2, t[:e])
            if (float(np.sqrt(np.mean(rx2[m2] ** 2))) <= 1.3 and
                    float(np.sqrt(np.mean(ry2[m2] ** 2))) <= 1.4):
                best = (e, m2, px2, py2)
                break
        if best is not None:
            e, m2, px2, py2 = best
            kept = kept[:e]
            frames_k = frames_k[:e]; t = t[:e]; X = X[:e]; Y = Y[:e]; raw_k = raw_k[:e]
            mask = m2
            px, py = px2, py2
            trim_reason = "fallback"
            if cut_idx < n_raw:
                trim_reason = trim_reason  # keep internal reason
    # Guard against an empty robust mask.
    if mask.sum() < 5:
        mask = np.ones(len(kept), bool)
    px = np.polyfit(t[mask], X[mask], 1)
    py = np.polyfit(t[mask], Y[mask], 2)
    rx = X - np.polyval(px, t)
    ry = Y - np.polyval(py, t)
    rms_x = float(np.sqrt(np.mean(rx[mask] ** 2)))
    rms_y = float(np.sqrt(np.mean(ry[mask] ** 2)))
    rms = float(math.sqrt(rms_x ** 2 + rms_y ** 2))
    a, b, c = float(py[0]), float(py[1]), float(py[2])
    vx, qx = float(px[0]), float(px[1])
    disc = b * b - 4.0 * a * c
    flags: list[str] = []
    first_t = float(t[mask][0])
    if disc < 0:
        # The calibration's provisional launch line can lie above the arc (in
        # homography mode it is only an image-space prior, not a fitted height).
        # Keep the free-flight segment; the common launch fit will determine the
        # actual launch time.
        launch_t = first_t - 2.0 / fps
    else:
        sq = math.sqrt(disc)
        roots = sorted([(-b - sq) / (2.0 * a), (-b + sq) / (2.0 * a)])
        launch_t = roots[0]
        if (not math.isfinite(launch_t)) or launch_t > first_t + 1.0 / fps:
            launch_t = min(roots, key=lambda r: abs(r - first_t))
    first_inlier_frame = float(frames_k[mask][0])
    last_inlier_frame = float(frames_k[mask][-1])
    launch_frame = launch_t * fps
    apex_t = -b / (2.0 * a)
    apex_frame = apex_t * fps
    if launch_t < -10.0 / fps:
        flags.append("Launch time extrapolated before recording")
    if apex_frame > last_inlier_frame + 1.0:
        flags.append("Partial arc (apex outside tracked frames)")
    if trim_reason == "ground":
        flags.append("Track ends at ground contact (data after bounce trimmed)")
    elif trim_reason == "gap":
        flags.append("Launch arc ends at a merge/interaction gap")
    elif trim_reason == "fallback":
        flags.append("Track trimmed to its well-fitting launch section")
    if cut_idx >= n_raw:
        if raw_k[-1, 1] < image_height * 0.035:
            flags.append("Ball leaves frame at top")
        elif raw_k[-1, 0] > image_width * 0.965:
            flags.append("Ball leaves frame at right")
    # Launch-x pixel (calibration is applied by caller for reporting); store world x.
    apex_height_cm = (c - b * b / (4.0 * a)) if abs(a) > 1e-12 else float("nan")
    if launch_frame < -0.5:
        flags.append("Already airborne at video start")
    # Raw observations after the fitted launch arc (normally after a mid-air
    # interaction) are still useful as a ghost overlay, but never feed the fit.
    # Stop the ghost at the first bounce or at the end of the track.
    display_end_idx = _ground_cut_index(ys, launch_y, scale, float(cal.get("ground_y_px", 1840.0)))
    if display_end_idx is None:
        display_end_idx = n_raw
    last_inlier_raw = int(np.where(mask)[0].max())
    continuation = []
    for ri in range(last_inlier_raw + 1, min(display_end_idx, n_raw)):
        p = points[ri]
        continuation.append([float(p["frame"]), float(p["x"]), float(p["y"])])
    model = {
        "px": [float(px[0]), float(px[1])],
        "py": [a, b, c],
        "rms_x_cm": rms_x,
        "rms_y_cm": rms_y,
        "rms_cm": rms,
        "n_inliers": int(mask.sum()),
        "n_used_total": int(len(kept)),
        "n_raw": n_raw,
        "inlier_mask": mask.tolist(),
        "cut_frame": int(frames[cut_idx]) if cut_idx < n_raw else None,
        "trim_reason": trim_reason,
        "flags": flags,
        "launch_t": float(launch_t),
        "launch_frame": float(launch_frame),
        "launch_x": float(vx * launch_t + qx),
        "launch_vx_cm_s": float(vx),
        "launch_vy_cm_s": float(2.0 * a * launch_t + b),
        "apex_t": float(apex_t) if math.isfinite(apex_t) else None,
        "apex_frame": float(apex_frame) if math.isfinite(apex_frame) else None,
        "apex_height_cm": float(apex_height_cm) if math.isfinite(apex_height_cm) else None,
        "g_measured": float(-2.0 * a / 100.0),
        "first_inlier_frame": first_inlier_frame,
        "last_inlier_frame": last_inlier_frame,
        "end_frame": last_inlier_frame,
        "continuation": continuation,
        "ok": True,
        "points": [kept[i] for i in range(len(kept)) if mask[i]],
    }
    return model
