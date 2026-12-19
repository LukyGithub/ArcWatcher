"""Ball detection using colour-excess segmentation.

The two ball families are strongly coloured (blue is larger and yellow smaller).
Subtracting the non-dominant channels gives a mask that is robust to exposure and
motion blur, and is much less sensitive to background greys than a raw HSV range.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .config import BLUE_RADIUS_2160, YELLOW_RADIUS_2160


@dataclass
class Detection:
    x: float
    y: float
    area: float
    w: int
    h: int
    fill: float
    r: float

    def as_dict(self) -> dict:
        return {"x": self.x, "y": self.y, "area": self.area, "w": self.w, "h": self.h}


def expected_radius(color: str, frame_height: int) -> float:
    base = BLUE_RADIUS_2160 if color == "blue" else YELLOW_RADIUS_2160
    return base * frame_height / 2160.0


def expected_area(color: str, frame_height: int) -> float:
    return float(np.pi * expected_radius(color, frame_height) ** 2)


def color_mask(frame_bgr: np.ndarray, color: str) -> np.ndarray:
    """Return a uint8 mask of pixels strongly belonging to the requested ball colour."""
    b, g, r = cv2.split(frame_bgr.astype(np.int16))
    if color == "blue":
        score = b - np.maximum(r, g)
        mask = (score > 22).astype(np.uint8) * 255
    elif color == "yellow":
        score = np.minimum(r, g) - b
        mask = (score > 40).astype(np.uint8) * 255
    else:
        raise ValueError(f"Unknown colour: {color}")
    return mask


def detect_balls(frame_bgr: np.ndarray, color: str) -> tuple[list[Detection], list[dict]]:
    """Detect ball candidates of one colour in a frame.

    Returns ``(detections, merged)``.  Components too large to be a single ball are
    treated as overlaps and returned separately; the tracker coasts through those
    frames and reacquires the balls once they separate.
    """
    h, w = frame_bgr.shape[:2]
    exp_area = expected_area(color, h)
    mask = color_mask(frame_bgr, color)
    # Discard tiny noise with a small opening; the ball core is large.
    k = max(3, int(round(5 * h / 2160)) | 1)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    n, labels, stats, centroids = cv2.connectedComponentsWithStats(mask)
    good: list[Detection] = []
    merged: list[dict] = []
    max_factor = 1.75 if color == "blue" else 1.85
    for i in range(1, n):
        area = float(stats[i, cv2.CC_STAT_AREA])
        if area < 0.33 * exp_area:
            continue
        x, y, bw, bh = (int(v) for v in stats[i, :4])
        cx, cy = centroids[i]
        if area > max_factor * exp_area:
            merged.append({"x": float(cx), "y": float(cy), "area": area, "w": bw, "h": bh})
            continue
        aspect = bw / max(bh, 1)
        fill = area / max(bw * bh, 1)
        if not (0.62 < aspect < 1.6):
            continue
        if fill < 0.55:
            continue
        # The colour-weighted centroid is stable across blur and slightly asymmetric
        # highlights; distance-transform peaks were found to jitter more.
        good.append(
            Detection(
                x=float(cx), y=float(cy), area=area, w=bw, h=bh,
                fill=float(fill), r=float(np.sqrt(area / np.pi)),
            )
        )
    good.sort(key=lambda d: -d.area)
    return good, merged


def _refine_center(mask, labels, idx, cx, cy, bw, bh):
    """Use a distance-transform peak inside the blob when it is strong enough.

    The colour-centroid of a motion-blurred ball can shift towards the sharp core.
    The centre of the largest inscribed circle is less sensitive to interior
    texture and blur, so use it when it lands near the centroid.
    """
    try:
        x0 = max(0, int(cx - bw / 2) - 2); x1 = min(mask.shape[1], int(cx + bw / 2) + 3)
        y0 = max(0, int(cy - bh / 2) - 2); y1 = min(mask.shape[0], int(cy + bh / 2) + 3)
        sub = (labels[y0:y1, x0:x1] == idx).astype(np.uint8)
        if sub.size == 0 or sub.sum() < 30:
            return cx, cy
        dist = cv2.distanceTransform(sub, cv2.DIST_L2, 5)
        _, maxval, _, maxloc = cv2.minMaxLoc(dist)
        if maxval <= 0:
            return cx, cy
        px = x0 + maxloc[0]; py = y0 + maxloc[1]
        if np.hypot(px - cx, py - cy) <= max(6.0, 0.22 * bw):
            # distance-transform maxima can be slightly biased; blend for stability
            return 0.65 * px + 0.35 * cx, 0.65 * py + 0.35 * cy
    except cv2.error:
        pass
    return cx, cy
