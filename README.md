# ArcWatcher

> **AI disclaimer:** This entire repository is made by AI. It is only inteded as a tool and could be done manually (it would just take a lot of time). I read close to none of the code and and only made sure it somehow works.

ArcWatcher turns slow-motion ball-launcher clips into calibrated ballistics data. For each clip it finds every blue and yellow ball, links detections into trajectories, trims each trajectory when the ball hits the ground or its launch arc is interrupted, fixes each fit to the launch position seen in the first detections, and derives launch speed, launch angle and timing. Blue-ball spin can optionally be estimated with translation-compensated optical flow. This tool is intended for calibrating shooting mechanisms for FIRST Tech challenge robots in the 2026/2027 season BIOBUZZ.

It is a local full-stack app: **Python / FastAPI / OpenCV** in the backend and **React + TypeScript** in the frontend, served from one local process.

The current workspace contains the supplied 4K clips (kept in the project root) plus their previews and user data, so the app is usable immediately. Those clips, the SQLite database and generated artifacts are local-only and intentionally ignored by git; a fresh clone starts with an empty library and can upload its own clips, or you can place sample files in the project root and use **Import samples**.

![Explore page with calibrated grid, raw-detection rings, trails, spin rings and ghost detections](docs/screenshots/explore.png)

| Setup | Data lab |
| --- | --- |
| ![Setup page](docs/screenshots/setup.png) | ![Data lab](docs/screenshots/data.png) |

More screenshots: [data beside video](docs/screenshots/explore-data.png) · [calibration](docs/screenshots/calibration.png)

---

## Quick start

```powershell
cd C:\Users\lukys\Documents\Code\ArcWatcher
.\run.ps1
```

Then open **http://127.0.0.1:8000**.

To use another port:

```powershell
.\run.ps1 -Port 8010
```

### Quick start without PowerShell (macOS, Linux, or Windows shells)

Run these from the project root. You do not need to activate the environment if you call the interpreter inside `.venv` directly.

**macOS / Linux (bash or zsh):**

```bash
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt

# Only needed if frontend/dist is missing or you changed frontend source:
cd frontend
npm install
npm run build
cd ..

.venv/bin/python backend/run.py --port 8000
```

**Windows (PowerShell), without `run.ps1`:**

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# Only needed if frontend/dist is missing or you changed frontend source:
cd frontend
npm install
npm run build
cd ..

.\.venv\Scripts\python.exe backend\run.py --port 8000
```

Then open **http://127.0.0.1:8000**. Stop the server with `Ctrl+C`.

- Use `--host 0.0.0.0` to expose the app to another device on your network (there is no login, so only do this on a trusted network).
- `ARCWATCHER_HOST` and `ARCWATCHER_PORT` environment variables can replace the CLI flags.
- The frontend build output (`frontend/dist`) is platform-independent but not tracked in git. Run `npm install` and `npm run build` once after checkout, and again after frontend changes. The backend still needs its Python packages.
- FFmpeg is bundled by `imageio-ffmpeg`; no separate system FFmpeg install is required.
- On Windows-on-ARM, use an **x64** Python for the venv (for example `py -3.13-64 -m venv .venv`) so OpenCV installs from wheels.
- If your Python installation lacks the venv module (common on minimal Debian/Ubuntu), install it first, for example `sudo apt install python3-venv`. On Windows, replace `py -3` with `python` if the py launcher is unavailable.

### Requirements

- **Python 3.10+** (tested with 3.13). On this Windows-on-ARM machine the project uses an **x64 Python 3.13** virtual environment so that OpenCV wheels are available; the global ARM64 Python cannot install OpenCV from wheels. On ordinary x64/ARM64 Linux, macOS and Windows, a normal 64-bit Python works.

On this particular Windows-on-ARM machine the environment was created with:

```powershell
py -3.13-64 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

- Python packages listed in [`requirements.txt`](requirements.txt). The current `.venv` has OpenCV 5.1.0, FastAPI 0.168.3 and imageio-ffmpeg, which bundles the FFmpeg binary used for previews. No separate system FFmpeg install is needed.
- **Node.js 18+ with npm** to build the frontend. The build output is generated in `frontend/dist/` and is not tracked.
- A Chromium-based browser (Chrome or Edge) for H.264 preview playback.

---

## The three main pages

### 1. Setup — upload, configure, process

- Upload MP4/MOV/WebM files by drag-and-drop or file picker, or import the clips that sit in the project folder with **Import samples**.
- Each video row has its own:
  - **FPS** — *effective capture FPS* (the real frame rate of the slow-motion recording, not the container's ~30 fps playback rate). The supplied clips default to **120 fps**, i.e. about 4× slow-motion.
  - **RPM** — the RPM value associated with the clip, used in names and graphs.
  - **Ball type** — Blue, Yellow or Mixed. Spin is only available for blue balls, so it is disabled for Yellow clips.
  - **Fit / Spin / Blur** toggles. Blur is metadata; detection adapts automatically, and the flag stays with the results.
- **Remove** at the end of each video row drops that clip from the library. For uploads it deletes the stored original and generated previews; for root sample clips the file stays on disk and can be re-imported. Finished batch results are kept, and removal is disabled while a batch using the clip is queued or processing. If a calibration profile uses the clip as its reference, the confirmation says so before you remove it.
- Use the selection checkboxes to choose which clips go into the next batch. A bulk **Set 120 fps** button is included.
- **Process N videos** creates a batch. The batch card tracks progress per clip and shows fitted-ball counts and a gravity check when done. If you leave the page, processing continues in the background.
- **Batch history** lists every processed batch newest-first with clip/ball counts plus **Explore**, **Data lab** and **Delete** actions. Deleting a batch removes only its results; video files and calibration profiles stay. The latest batch card also has a delete icon.
- The **Video preview** modal uses a browser-friendly H.264 proxy generated by FFmpeg. Original 4K HEVC clips are never uploaded to a cloud service.

### 2. Explore — scrub, overlay, compare

- Pick a batch and a video, then scrub or play the clip. The timeline is frame-accurate and the canvas overlay stays locked to the source frame.
- **Time zero** can be set to:
  - **All fired (last launch)** — zero is the last ball launch, matching the brief's “when all balls are fired”.
  - **Firing starts (first launch)** — zero is the first ball launch.
  - **Video start** — zero is the first frame.
  Launch-time labels for each ball update to the chosen zero. Raw launch offsets are available in tooltips and in the Data lab.
- Choose which balls to overlay (`All` / `None` or individually).
- Overlay layers:
  - **Trail** — a fitted arc trail up to the current frame.
  - **Fitted arc** — the whole fitted launch arc, dashed.
  - **Spin rings** — rotating rings drawn at the fitted ball spin; only for blue balls with spin data. Rings use the fitted launch-common origin and the source timing.
  - **10 cm grid** — a metric grid generated from the batch calibration snapshot. For planar-perspective profiles the grid follows the solved homography.
  - **Raw detections** — per-frame detection centres.
  - **Labels** — ball number and current spin value.
- Ball markers are transparent rings around the real ball, not filled discs. At any frame with a real detection, the ring is anchored to that detection centre; the fitted path is used for in-between frames, missing detections and the launch extrapolation. This keeps the marker on the recorded ball and shows the fitted arc separately. All balls in a clip share one fixed launch position taken from their first detections.
- Ball cards show launch-relative time, speed, angle, spin, and **Launch** / **Apex** jump buttons. Warning icons summarize fit/consistency flags.
- **Data lab tab** in the sidebar opens the Data lab beside the video (with the same scope and graph tools) so page 2 and page 3 can be used together. **New window** opens the full Data lab in a separate browser window.

### 3. Data lab — fitted data, batch comparison, graph builder

- Scope: **This batch** or **All data**.
- Filters: colour, RPM chips, and “Hide flagged”.
- **Individual plot selection** — every row in the Ball data table has a **Plot** checkbox. Unticking a ball dims the row and excludes it from the KPIs, batch comparison cards and graphs. The graph header shows `Plotted N of M` and offers **Include all**; the table header offers **Include all** / **Exclude all**. Selection is session-local to the Data lab view.
- **Batch comparison** cards group balls by RPM × colour and show mean ± standard deviation of speed, angle and initial spin, computed from the plotted balls.
- The **Ball data** table lists per-ball speed, angle, launch time, spin at launch, spin at apex, RPM, quality, flags and colour (colour dot + name). Launch time is measured from the first launch in each clip. Rows/points can be pinned; **Open in Explore** jumps to that clip with that ball focused.
- **Graph builder** plots any pair from RPM, speed, angle, initial spin, spin at apex, launch time, apex height, flight time and fit RMS. Fit options are No curve, Linear, Quadratic, Cubic, Power, Exponential, Logarithmic and Auto (best adjusted R²). It shows the equation, R², adjusted R², RMSE and the number of points. Points are colour-coded by ball colour and can be clicked to pin a ball.

### Calibration

Open **Calibration** to make the measurements match your rig.

- **Reference source** — choose any analysed video, or upload a separate calibration image/video (JPG/PNG/WebP/BMP/TIFF or MP4/MOV/WebM/MKV/AVI). The separate reference is stored under `data/calibration_media`, is not part of the analysis library, and can be referenced by saved profiles. Frame steps work for video sources; still images are labelled as such.
- **Zoom & pan** — zoom from 100% up to 1200% with the Zoom buttons or **Ctrl+wheel**, then drag the frame with the **Hand/Pan** tool. The image is rescaled, but gauges, anchors, labels and the warp grid render as a separate screen-space SVG gizmo layer: they keep their on-screen size and stay crisp instead of being scaled as bitmaps. Cursor positions still map to the correct source pixels.
- **Display adjustments** — expand **Enhance** for contrast, saturation, sharpness and definition sliders. These are display-only filters so faint features are easier to see; measurements, processing and saved data always use the original pixels.
- **Measured gauges** — add horizontal or vertical gauges on any frame, drag their endpoints or bodies, type the real length (cm), and press **Fit scales from gauges**. Horizontal gauges define horizontal px/cm at their midpoint x; vertical gauges define vertical px/cm. With gauges at two or more x positions the scale model fits perspective drift automatically. If only one axis has gauges, that scale is copied to the other axis (the UI warns about this).
- **Planar perspective** — switch the metric model to **Planar perspective**. The quickest workflow is the **known rectangle** helper: enter the real width and height, click **Mark rectangle**, then place the four corners in order (bottom-left → bottom-right → top-right → top-left). World X then runs along the rectangle's width and world Y along its height. You can also add or refine individual anchors manually; world X points right, Y up, and the origin is arbitrary. Press **Solve perspective** to fit the full homography, so image axes need not remain perpendicular.
- **Warp preview** — after a perspective is solved, the calibration frame shows the warped 10 cm world grid plus **+X / +Y** axis arrows at the frame centre, making the homography and its orientation visible. The grid can be toggled in the anchor panel. Four anchors give an exact solution; more, well-spread anchors give a meaningful RMS and a more stable fit. The solver rejects mirrored/swapped axis assignments and near-collinear sets.
- **Scale & anchors** — px/cm at `x_ref`, drift per px, reference x, a visual reference launch marker (x/height), and the ground line.
- **Lens distortion** — a radial `k1` slider or the **Straight-edge tool**: click 3+ points on a known straight edge (away from the image centre), solve `k1`, inspect the residual improvement, and apply. The solver reports an unreliable result rather than silently applying a weak fit.
- **Profiles** — the profile bar always shows whether you are **Editing existing profile** or creating a **New profile**. Saving while editing updates only the selected profile (or renames it if you changed the name — the mode line says so); **New profile** starts an unsaved copy of the current settings and **Create profile** adds it separately. Use **Discard new** to cancel the new copy. Profile names must be unique, and switching profiles or discarding with unsaved changes asks first. Batches store a snapshot of the calibration they were processed with, so editing a profile never changes old results; run a new batch to use the new calibration. Saving an active planar-perspective profile re-solves its homography with the current lens k1 and frame dimensions.

#### Calibration model

Coordinates are in raw source pixels. First an optional radial distortion correction is applied around the image centre.

**Scale model (default).** Independent scale models linear in the undistorted x coordinate:

```
s_h(x) = h0 + b_h · (x − x_ref)     horizontal px/cm
s_v(x) = v0 + b_v · (x − x_ref)     vertical px/cm
```

Horizontal world positions use `X = ∫ dx / s_h(x)` (a log when `b_h ≠ 0`); vertical positions use `Y = (launch_y − y) / s_v(x)`. The supplied scale-model profile uses:

- horizontal 9.9 px/cm at x=900 with the slope implied by your note “83 px/10 cm at 86 cm to the right”,
- vertical **9.55 px/cm**, chosen so the supplied 120 fps clips measure free-fall at 9.81 m/s²,
- reference launch marker = 900 px / 1625 px, ground line = 1840 px, no lens correction.

**Planar perspective.** With at least four anchor correspondences, a 3×3 homography `H` maps world-plane centimetres to undistorted image pixels. `pixels_to_metric` and `metric_to_pixels` use the inverse/forward homography, and the same mapping drives the 10 cm grid in Explore. The world X and Y axes are checked at the image centre to point roughly right and up so mirrored axis entry is caught; the mapping itself may converge and shear across the frame.

**Detected launch anchor.** The launch position is read from the early detections instead of being assumed or inferred. For each valid track the first detection is treated as an observation of the physical launch position; the fixed point for the clip is the robust median of those first detections. That point is held fixed while each ball's ballistic fit solves only its launch time and velocity (plus `g`):

```
X(t) = X0 + vx · (t − tl)
Y(t) = Y0 + vy · (t − tl) − ½·g·(t − tl)²
```

Launch time `tl`, speed and angle are evaluated at that fixed point; apex height is relative to it. All balls in a clip share the same launch point, including single-ball clips (which use that ball's first detection). The median radial spread of the first detections is reported as `launch_detection_spread_px` for diagnostics. The calibration's **reference launch marker** is only used as a visual guide in the Calibration tool and is not part of the ballistic fit.

The batch card's **Gravity check** and every ball's measured gravity value make it easy to see whether the calibration (or effective FPS) is consistent with free fall. Use this as a sanity check after editing scales or anchor coordinates.

---

## How the analysis works

1. **Proxy and FPS handling** — uploads/samples get a 1080p H.264 preview with the *same frame count* as the source (timestamps passed through). Frame timestamps are read with FFmpeg so the browser scrubber maps time to the exact source frame even for slightly variable-frame-rate phone clips. Tracking runs on the 1080p proxy for speed and its centres are mapped back to source pixels. Ball spin uses the original 4K source for more texture detail.
2. **Detection** — blue and yellow are segmented with colour-excess masks (blue: `B − max(R,G)`; yellow: `min(R,G) − B`) rather than a rigid HSV range, so exposure and motion blur matter less. Candidates are filtered by expected radius/aspect/fill; overlapping blobs are skipped and the tracker coasts through them.
3. **Tracking** — an ascending prior while a track is tentative, a small global assignment per frame, and up to four balls per clip. Tracks begin only in the launcher zone. Gaps are tolerated, and missing detections cause the tracker to coast and reacquire rather than create duplicate balls.
4. **Trim** — each track is cut at:
   - a ground bounce (image y turns from falling back to rising, or the track runs clearly below the floor line),
   - a sustained detection gap after launch (a merge/interaction; launch data after such an interaction is not trustworthy),
   - a clearly broken fit (conservative fallback).
   These trims are individual to each ball and are reported in the flags.
5. **Trajectory fit** — a robust free-flight fit in calibrated metric coordinates, followed by the detected-launch anchored fit described above. The fit reports RMS in cm, measured gravity, number of inliers, and a confidence value. Later raw observations after a trim are still shown in Explore as hollow ghost rings and dotted lines, but are **never** part of the fit. At frames with a raw detection the marker is placed on the detection; the smooth parabola is shown as the fitted arc/trail.
6. **Spin** — for consecutive source-frame pairs the ball crop is re-centred to remove translation, DIS optical flow is computed, and a rigid 3D rotation vector is fitted to the flow of the visible hemisphere. RPM samples are converted with the effective FPS and a robust trend gives the initial spin (at launch) and spin at apex, with confidence, uncertainty and a per-frame series for the overlay. This is marked experimental/low-confidence when the texture signal is weak; yellow balls are not analysed.
7. **Results** — ball objects are named `{rpm} rpm {colour} #{position}` (position sorted by launch time) and always reflect the batch's calibration and FPS. Fitted shot results are cached in memory for the running server, so switching between Explore and Data lab does not re-solve every trajectory request; the first request after a server start or for a newly finished batch does the fitting once.

The camera/lens notes from the brief are handled as follows: the scale model varies horizontal scale with x, while planar perspective uses a full homography for converging/non-perpendicular axes; the Explore grid uses the same model; vertical scale is independently calibratable; radial distortion is optional and solved from straight edges.

---

## Accuracy notes and limitations

- **Calibration dominates accuracy.** A 1% speed/angle error is realistic only with good px/cm scales or a good homography, the right effective FPS, and a calibration plane close to the ball flight plane. Use the gravity check (target 9.81 ± a few %) and inspect the grid overlay.
- The current launch-anchored fit on the supplied sample balls measures mean gravity of about **9.87 m/s²**, with the per-ball spread reported in the Data lab.
- Launch speed/angle are evaluated at the fixed launch anchor taken from the first detections. The calibration **reference launch marker** (default 1625 px) is visual only and no longer forces the trajectory origin.
- If the first detections are spread around the launcher (for example because a ball was first seen partially inside the barrel), the median is used and the spread is recorded in `launch_detection_spread_px`. The anchored fit may then show somewhat larger residuals at the very start of the track; those early residuals are visible in the Data lab.
- Mid-air interactions are common in these clips. A trimmed launch arc can mean fewer inliers and a lower confidence; the Data lab flags this. The ghost overlay shows what happened afterwards.
- Spin estimation is inherently limited by blur, rolling textures, compression and uniform ball areas. Values are estimates with confidence and should be treated as experimental, especially below ~0.5 confidence.
- Motion blur can bias ball centres slightly; the detector uses colour-centroid centres, which were most stable in testing.
- Display enhancement filters in Calibration never change the pixels used for measurements or processing. Only full-resolution frame crops are used.
- All data stays in `data/` (SQLite database plus generated thumbnails, proxies, calibration media and frame caches). The sample videos in the project root are never modified.

---

## Project layout

```
backend/
  run.py                  entry point (uvicorn)
  arcwatcher/
    main.py               FastAPI routes (videos, samples, calibration media, calibrations, batches, balls, explore)
    db.py                 SQLite schema and helpers
    calibration.py        scale/homography mappings, gauges, lens/perspective solvers, grid sampling
    detection.py          colour-excess ball detection
    tracking.py           multi-ball tracker, trim logic, robust free-flight fit
    physics.py            detected-launch anchored fit, launch metrics, spin summaries, ball-object builder
    rotation.py           DIS optical-flow spin estimation
    processing.py         background batch worker
    media.py              probing, thumbnails, preview proxies, frame timestamps, image handling
frontend/
  src/                     React/TypeScript app
  scripts/build.mjs        esbuild-based production build
  dist/                    built frontend served by FastAPI (generated, not tracked)
data/                      SQLite DB + generated artifacts, uploads, calibration_media (local only, not tracked)
run.ps1                    start script
requirements.txt
```

### Rebuild the frontend

```powershell
cd frontend
npm install
npm run build        # writes frontend/dist
npm run typecheck    # optional TypeScript check
```

No frontend dev server is needed: FastAPI serves `frontend/dist`, including SPA fallback for direct links such as `/explore` and `/data`.

### Reset or re-run the sample data

The supplied sample clips are referenced from the project root, so importing them does not copy the 4K files; both the clips and everything under `data/` are kept out of git. To start clean, stop the server, remove `data/arcwatcher.db*`, `data/artifacts/*`, `data/uploads/*` and `data/calibration_media/*`, start again, then place your clips in the project root and use **Import samples** on Setup (or upload through the browser). Finished batches can also simply be re-run after editing FPS/RPM/ball type or creating a new calibration profile.

### Version control

Local-only files are intentionally ignored: `data/` (database, artifacts, uploads, calibration media), `frontend/dist/`, the large input videos in the project root, virtual environments, `node_modules` and test caches. The tracked documentation screenshots live in `docs/screenshots/`. After cloning, install the Python packages and run the frontend build once. Removing generated files from tracking does not rewrite earlier git history; they remain in older commits unless history is rewritten separately.
