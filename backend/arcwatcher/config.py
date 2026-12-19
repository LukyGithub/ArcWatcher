"""Application paths and constants."""
from __future__ import annotations

import os
from pathlib import Path

# backend/arcwatcher/config.py -> project root is two levels up from backend
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("ARCWATCHER_DATA_DIR", PROJECT_ROOT / "data")).resolve()
UPLOAD_DIR = DATA_DIR / "uploads"
CALIBRATION_MEDIA_DIR = DATA_DIR / "calibration_media"
ARTIFACT_DIR = DATA_DIR / "artifacts"
DB_PATH = DATA_DIR / "arcwatcher.db"
SAMPLE_DIR = Path(os.environ.get("ARCWATCHER_SAMPLE_DIR", PROJECT_ROOT)).resolve()
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"

# Visual constants used for detection. Radii are specified for 3840x2160 footage and
# scaled with video height so other resolutions work too.
BLUE_RADIUS_2160 = 43.0
YELLOW_RADIUS_2160 = 32.5
BLUE_REFERENCE_RGB = (55, 79, 156)
YELLOW_REFERENCE_RGB = (204, 159, 0)

DEFAULT_EFFECTIVE_FPS = 120.0
GRAVITY = 9.80665
PROXY_HEIGHT = 1080

# Default calibration derived from the notes supplied with the 4K sample footage:
# 99 px / 10 cm horizontally at the robot, 83 px / 10 cm 86 cm further right, and
# 101 px / 10 cm vertically.  The horizontal model s(x) = s0 + b*(x-x0) comes from
# integrating the 86 cm span.  The vertical value measured on the wall was rough;
# the vertical scale below is gravity-tuned on the supplied 120 fps sample clips
# (free-fall acceleration of 9.80665 m/s^2), because the ball plane is not the
# wall plane.  Use the Calibration tool to replace it with your own measurements.
DEFAULT_CALIBRATION = {
    "name": "Garage 4K (gravity-tuned)",
    "image_width": 3840,
    "image_height": 2160,
    "x_ref_px": 900.0,
    "horizontal": {"px_per_cm_at_ref": 9.9, "slope_per_px": -0.00205594},
    "vertical": {"px_per_cm_at_ref": 9.55, "slope_per_px": 0.0},
    "radial_k1": 0.0,
    "radial_k2": 0.0,
    "launch_x_px": 900.0,
    "launch_y_px": 1625.0,
    "ground_y_px": 1840.0,
    "gauges": [],
    "lens_reference_points": [],
    "perspective": {"enabled": False, "anchors": [], "matrix": None, "rms_px": None},
    "reference_video_id": None,
    "reference_media_id": None,
    "reference_frame": 0,
    "notes": (
        "Horizontal 99 px/10 cm at the robot and 83 px/10 cm 86 cm to the right "
        "(from the rig notes). Vertical scale is gravity-tuned on the sample clips; "
        "measure your own vertical gauge to replace it."
    ),
}


def ensure_dirs() -> None:
    for p in (DATA_DIR, UPLOAD_DIR, CALIBRATION_MEDIA_DIR, ARTIFACT_DIR):
        p.mkdir(parents=True, exist_ok=True)
