import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react'
import type { Ball, ExplorePayload } from '../api'
import { sampleGridLines, type GridLine } from '../calibration'
import {
  BLUE_RADIUS_SRC,
  YELLOW_RADIUS_SRC,
  alignmentReferenceFrame,
  clampFrame,
  frameFromTime,
  frameSeekTime,
  samplePath,
  spinRpmAt,
  type Alignment,
  type OverlayToggles,
} from '../explore'
import { ballColor, num } from '../format'
import { Segmented, Spinner } from './ui'

export interface ExploreStageHandle {
  seekTo: (frame: number) => void
  play: () => void
  pause: () => void
  getFrame: () => number
}

interface ExploreStageProps {
  payload: ExplorePayload
  selectedIds: Set<string>
  toggles: OverlayToggles
  alignment: Alignment
  initialFrame: number
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

function traceStroke(ctx: CanvasRenderingContext2D, path: [number, number, number][], sx: number, sy: number) {
  if (path.length < 2) return false
  ctx.beginPath()
  ctx.moveTo(path[0][1] * sx, path[0][2] * sy)
  for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][1] * sx, path[i][2] * sy)
  return true
}

interface PaintArgs {
  payload: ExplorePayload
  selected: Set<string>
  toggles: OverlayToggles
  frame: number
  grid: GridLine[]
  phases: Record<string, number>
  dt: number
  playbackRate: number
}

function paintOverlay(ctx: CanvasRenderingContext2D, cssW: number, cssH: number, args: PaintArgs) {
  const { payload, selected, toggles, frame, grid, phases, dt, playbackRate } = args
  const { video, balls, calibration } = payload
  const sx = cssW / video.width
  const sy = cssH / video.height
  const scale = (sx + sy) / 2
  const visible = balls.filter((b) => selected.has(b.id))

  // --- metric grid ---------------------------------------------------------
  if (toggles.grid) {
    ctx.save()
    ctx.lineWidth = 1
    for (const line of grid) {
      ctx.strokeStyle =
        Math.abs(line.value) < 1e-6
          ? 'rgba(255,255,255,0.34)'
          : line.kind === 'v'
            ? 'rgba(132,176,255,0.20)'
            : 'rgba(255,208,120,0.19)'
      ctx.beginPath()
      ctx.moveTo(line.points[0][0] * sx, line.points[0][1] * sy)
      for (let i = 1; i < line.points.length; i++) ctx.lineTo(line.points[i][0] * sx, line.points[i][1] * sy)
      ctx.stroke()
    }
    ctx.restore()
  }

  // --- full fitted arcs ----------------------------------------------------
  if (toggles.arc) {
    ctx.save()
    ctx.lineWidth = 1.7
    ctx.setLineDash([5, 6])
    ctx.lineCap = 'round'
    for (const ball of visible) {
      if (!ball.path_px?.length) continue
      const color = ballColor(ball.color)
      ctx.strokeStyle = hexToRgba(color, 0.62)
      if (traceStroke(ctx, ball.path_px, sx, sy)) ctx.stroke()
    }
    ctx.restore()
  }

  // --- trails and markers --------------------------------------------------
  for (const ball of visible) {
    const color = ballColor(ball.color)
    const path = ball.path_px || []
    const current = samplePath(path, frame)
    // When a real detection exists at this exact frame, anchor the marker to it
    // instead of the smoothed parabola.  The parabola remains the fitted arc; this
    // keeps the ball marker on the recorded ball even where the fit is imperfect.
    const rawCurrent = (ball.observations_px || []).find((o) => Math.round(o[0]) === Math.round(frame))

    if (toggles.trail && path.length) {
      const upto: [number, number, number][] = []
      for (const p of path) {
        if (p[0] <= frame + 1e-9) upto.push(p)
        else break
      }
      if (current && (!upto.length || upto[upto.length - 1][0] < current.frame)) {
        upto.push([current.frame, current.x, current.y])
      }
      if (rawCurrent) {
        upto.push([rawCurrent[0], rawCurrent[1], rawCurrent[2]])
      }
      if (upto.length >= 2) {
        const p0 = upto[0]
        const p1 = upto[upto.length - 1]
        ctx.save()
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        const gradient = ctx.createLinearGradient(p0[1] * sx, p0[2] * sy, p1[1] * sx, p1[2] * sy)
        gradient.addColorStop(0, hexToRgba(color, 0.05))
        gradient.addColorStop(0.55, hexToRgba(color, 0.45))
        gradient.addColorStop(1, hexToRgba(color, 0.95))
        ctx.strokeStyle = gradient
        ctx.lineWidth = 2.8
        if (traceStroke(ctx, upto, sx, sy)) ctx.stroke()
        ctx.restore()
      }
    }

    if (toggles.detections) {
      ctx.save()
      for (const obs of ball.observations_px || []) {
        if (obs[0] > frame + 1e-9) continue
        ctx.beginPath()
        ctx.arc(obs[1] * sx, obs[2] * sy, 2.1, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255,255,255,0.62)'
        ctx.fill()
        ctx.lineWidth = 0.8
        ctx.strokeStyle = 'rgba(8,13,24,0.45)'
        ctx.stroke()
      }
      ctx.restore()
    }

    if (!current) {
      // Ghost overlay: raw observations after the fitted launch arc (e.g. after a
      // mid-air interaction, or when the launch fit was trimmed).  These are shown
      // as hollow rings so they are never mistaken for trusted trajectory points.
      const cont = ball.continuation_px || []
      const contSample = samplePath(cont, frame)
      const contTrail = cont.filter((p) => p[0] <= frame + 1e-9)
      if (toggles.trail && contTrail.length >= 2) {
        ctx.save()
        ctx.strokeStyle = hexToRgba(color, 0.45)
        ctx.lineWidth = 1.5
        ctx.setLineDash([2.5, 5])
        ctx.lineCap = 'round'
        if (traceStroke(ctx, contTrail, sx, sy)) ctx.stroke()
        ctx.restore()
      }
      if (contSample) {
        const gx = contSample.x * sx
        const gy = contSample.y * sy
        const ghostR = Math.max(5.5, (ball.color === 'blue' ? BLUE_RADIUS_SRC : YELLOW_RADIUS_SRC) * scale * 0.55)
        ctx.save()
        ctx.beginPath()
        ctx.arc(gx, gy, ghostR, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(8,13,24,0.35)'
        ctx.fill()
        ctx.setLineDash([3, 3])
        ctx.lineWidth = 1.8
        ctx.strokeStyle = hexToRgba(color, 0.92)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.arc(gx, gy, 1.8, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255,255,255,0.85)'
        ctx.fill()
        ctx.restore()
      }
      continue
    }
    const markerX = rawCurrent ? rawCurrent[1] : current.x
    const markerY = rawCurrent ? rawCurrent[2] : current.y
    const cx = markerX * sx
    const cy = markerY * sy
    const radius = (ball.color === 'blue' ? BLUE_RADIUS_SRC : YELLOW_RADIUS_SRC) * scale
    const markerR = Math.max(6, radius)

    // spin ring -------------------------------------------------------------
    let rpm: number | null = null
    if ((toggles.spin || toggles.labels) && ball.rotation_available) rpm = spinRpmAt(ball, frame)
    if (toggles.spin && rpm !== null) {
      const factor = (payload.container_fps / Math.max(1, payload.effective_fps)) * playbackRate
      const omega = (rpm * Math.PI * 2) / 60 * factor
      phases[ball.id] = (phases[ball.id] || 0) + omega * dt
    }
    if (toggles.spin && rpm !== null) {
      const phase = phases[ball.id] || 0
      const ringR = markerR * 1.62
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(phase)
      ctx.lineCap = 'round'
      ctx.strokeStyle = 'rgba(8,13,24,0.5)'
      ctx.lineWidth = 5.2
      for (const start of [0, Math.PI]) {
        ctx.beginPath()
        ctx.arc(0, 0, ringR, start, start + Math.PI * 0.52)
        ctx.stroke()
      }
      ctx.strokeStyle = ball.color === 'yellow' ? '#ffe6a6' : '#dbe7ff'
      ctx.lineWidth = 2.3
      for (const start of [0, Math.PI]) {
        ctx.beginPath()
        ctx.arc(0, 0, ringR, start, start + Math.PI * 0.52)
        ctx.stroke()
        const ax = Math.cos(start + Math.PI * 0.52) * ringR
        const ay = Math.sin(start + Math.PI * 0.52) * ringR
        const tangent = start + Math.PI * 0.52 + Math.PI / 2
        ctx.save()
        ctx.translate(ax, ay)
        ctx.rotate(tangent)
        ctx.beginPath()
        ctx.moveTo(5.2, 0)
        ctx.lineTo(-2.6, 3.6)
        ctx.lineTo(-2.6, -3.6)
        ctx.closePath()
        ctx.fillStyle = ball.color === 'yellow' ? '#ffe6a6' : '#dbe7ff'
        ctx.fill()
        ctx.restore()
      }
      ctx.restore()
    }

    // ball marker: a transparent ring around the actual ball plus a small centre
    // dot. This keeps the real pixels visible underneath the overlay.
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, markerR, 0, Math.PI * 2)
    ctx.fillStyle = hexToRgba(color, 0.16)
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy, 1.6, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fill()
    ctx.restore()

    // label -----------------------------------------------------------------
    if (toggles.labels) {
      const text = rpm !== null && toggles.spin ? `#${ball.index} · ${num(rpm, 0)} rpm` : `#${ball.index}`
      ctx.save()
      ctx.font = '650 12px Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif'
      const textW = ctx.measureText(text).width
      const lx = cx + markerR * 0.85
      const ly = cy - markerR * 1.35 - 18
      ctx.fillStyle = 'rgba(8,13,24,0.82)'
      ctx.strokeStyle = hexToRgba(color, 0.55)
      ctx.lineWidth = 1
      const rectW = textW + 16
      const rectH = 22
      const r = 7
      ctx.beginPath()
      ctx.roundRect(lx, ly, rectW, rectH, r)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#f0f5ff'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, lx + 8, ly + rectH / 2 + 0.5)
      ctx.restore()
    }
  }

  // keep calibration referenced so TS and future grid tweaks remain explicit
  void calibration
}

function fallbackTimes(count: number, fps: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => i / Math.max(1, fps))
}

const ExploreStage = forwardRef<ExploreStageHandle, ExploreStageProps>(function ExploreStage(
  { payload, selectedIds, toggles, alignment, initialFrame },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [frame, setFrameState] = useState(() => clampFrame(initialFrame, payload.frame_count))
  const [playing, setPlaying] = useState(false)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [videoLoading, setVideoLoading] = useState(true)
  const frameRef = useRef(frame)
  const frameCount = payload.frame_count
  const times = useMemo(
    () =>
      payload.frame_times && payload.frame_times.length === payload.frame_count
        ? payload.frame_times
        : fallbackTimes(payload.frame_count, payload.container_fps),
    [payload.frame_times, payload.frame_count, payload.container_fps],
  )
  const timesRef = useRef(times)
  const grid = useMemo(() => sampleGridLines(payload.calibration, 10), [payload.calibration])
  const gridRef = useRef(grid)
  const payloadRef = useRef(payload)
  const selectedRef = useRef(selectedIds)
  const togglesRef = useRef(toggles)
  const alignmentRef = useRef(alignment)
  const rateRef = useRef(playbackRate)
  const phasesRef = useRef<Record<string, number>>({})
  const playingRef = useRef(playing)
  const needsDrawRef = useRef(true)
  const lastTimeRef = useRef(0)

  frameRef.current = frame
  timesRef.current = times
  gridRef.current = grid
  payloadRef.current = payload
  selectedRef.current = selectedIds
  togglesRef.current = toggles
  alignmentRef.current = alignment
  rateRef.current = playbackRate
  playingRef.current = playing

  const applyFrame = useCallback(
    (next: number) => {
      const clamped = clampFrame(next, frameCount)
      if (clamped !== frameRef.current) {
        frameRef.current = clamped
        setFrameState(clamped)
      }
      needsDrawRef.current = true
    },
    [frameCount],
  )

  const seekToFrame = useCallback(
    (target: number, pause = true) => {
      const v = videoRef.current
      const clamped = clampFrame(target, frameCount)
      if (pause && v && !v.paused) v.pause()
      applyFrame(clamped)
      if (v) {
        const t = frameSeekTime(timesRef.current, clamped)
        if (Number.isFinite(t)) {
          try {
            v.currentTime = t
          } catch {
            // metadata may not be ready yet
          }
        }
      }
    },
    [applyFrame, frameCount],
  )

  useImperativeHandle(
    ref,
    () => ({
      seekTo: (f: number) => seekToFrame(f, true),
      play: () => void videoRef.current?.play(),
      pause: () => videoRef.current?.pause(),
      getFrame: () => frameRef.current,
    }),
    [seekToFrame],
  )

  useEffect(() => {
    needsDrawRef.current = true
  }, [selectedIds, toggles, payload, frame])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.playbackRate = playbackRate
    rateRef.current = playbackRate
  }, [playbackRate, ready])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    const onEnded = () => setPlaying(false)
    const onPlaying = () => setVideoLoading(false)
    const onWaiting = () => setVideoLoading(true)
    const onError = () => {
      setFailed(true)
      setVideoLoading(false)
    }
    v.addEventListener('play', onPlay)
    v.addEventListener('pause', onPause)
    v.addEventListener('ended', onEnded)
    v.addEventListener('playing', onPlaying)
    v.addEventListener('waiting', onWaiting)
    v.addEventListener('error', onError)
    return () => {
      v.removeEventListener('play', onPlay)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('ended', onEnded)
      v.removeEventListener('playing', onPlaying)
      v.removeEventListener('waiting', onWaiting)
      v.removeEventListener('error', onError)
    }
  }, [ready])

  // Main animation / playback sync loop.
  useEffect(() => {
    let raf = 0
    const loop = (ts: number) => {
      const v = videoRef.current
      const last = lastTimeRef.current || ts
      const dt = Math.min(0.1, Math.max(0, (ts - last) / 1000))
      lastTimeRef.current = ts
      if (v && !v.paused) {
        const f = frameFromTime(timesRef.current, v.currentTime)
        if (f !== frameRef.current) {
          frameRef.current = f
          setFrameState(f)
        }
      }
      const shouldAnimateSpin = togglesRef.current.spin && selectedRef.current.size > 0
      if ((v && !v.paused) || shouldAnimateSpin || needsDrawRef.current) {
        const canvas = canvasRef.current
        if (canvas) {
          const cssW = canvas.clientWidth
          const cssH = canvas.clientHeight
          if (cssW > 0 && cssH > 0) {
            const dpr = window.devicePixelRatio || 1
            const w = Math.round(cssW * dpr)
            const h = Math.round(cssH * dpr)
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w
              canvas.height = h
            }
            const ctx = canvas.getContext('2d')
            if (ctx) {
              ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
              ctx.clearRect(0, 0, cssW, cssH)
              paintOverlay(ctx, cssW, cssH, {
                payload: payloadRef.current,
                selected: selectedRef.current,
                toggles: togglesRef.current,
                frame: frameRef.current,
                grid: gridRef.current,
                phases: phasesRef.current,
                dt,
                playbackRate: rateRef.current,
              })
            }
            needsDrawRef.current = false
          }
        }
      }
      raf = window.requestAnimationFrame(loop)
    }
    raf = window.requestAnimationFrame(loop)
    return () => window.cancelAnimationFrame(raf)
  }, [])

  const onLoadedMetadata = () => {
    setReady(true)
    const v = videoRef.current
    if (v) {
      v.playbackRate = rateRef.current
      try {
        v.currentTime = frameSeekTime(timesRef.current, frameRef.current)
      } catch {
        // ignore
      }
    }
  }

  const togglePlay = async () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      if (v.currentTime >= v.duration - 0.015) {
        seekToFrame(0, false)
      }
      try {
        await v.play()
      } catch {
        // browser may reject; UI reflects the pause event
      }
    } else {
      v.pause()
    }
  }

  const restart = () => {
    seekToFrame(0, true)
  }

  const fullscreen = () => {
    const el = stageRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen?.()
  }

  const launchWindow = useMemo(() => {
    const marks = payload.balls
      .map((b) => ({ id: b.id, frame: b.launch_frame, color: b.color, name: b.name, index: b.index }))
      .filter((m) => Number.isFinite(m.frame))
    return marks
  }, [payload.balls])

  const refFrame = alignmentReferenceFrame(alignment, payload.first_launch_frame, payload.last_launch_frame)
  const experimentTime = (frame - refFrame) / Math.max(1, payload.effective_fps)
  const rawExperimentTime = frame / Math.max(1, payload.effective_fps)
  const timeProgress = frameCount > 1 ? (frame / (frameCount - 1)) * 100 : 0
  const currentBallStates = payload.balls.filter((b) => selectedIds.has(b.id))
  const hasSpin = currentBallStates.some((b) => b.rotation_available)

  return (
    <div className="explore-stage-shell">
      <div className="video-stage" ref={stageRef}>
        <video
          ref={videoRef}
          className="explore-video"
          src={`${payload.video.proxy_url}?v=${encodeURIComponent(payload.video.updated_at)}`}
          muted
          playsInline
          preload="auto"
          onClick={() => void togglePlay()}
          onLoadedMetadata={onLoadedMetadata}
          onCanPlay={() => {
            setReady(true)
            setVideoLoading(false)
          }}
          onPlaying={() => setVideoLoading(false)}
          onError={() => {
            setFailed(true)
            setVideoLoading(false)
          }}
        />
        <canvas ref={canvasRef} className="explore-canvas" />
        {!failed ? (
          <div className="stage-hud">
            <div className="hud-time">
              <span className="hud-label">Experiment time</span>
              <strong>{experimentTime >= 0 ? '+' : '−'}{Math.abs(experimentTime).toFixed(3)} s</strong>
              <small>
                {alignment === 'all-fired' ? 'zero = all fired' : alignment === 'first-launch' ? 'zero = firing starts' : 'zero = video start'}
              </small>
            </div>
            <div className="hud-frame">
              <span>
                Frame {frame + 1} / {frameCount}
              </span>
              <span className="dot-sep">·</span>
              <span>raw {rawExperimentTime.toFixed(3)} s</span>
              {payload.shot.settings.blurry ? <span className="hud-tag">blur flagged</span> : null}
            </div>
          </div>
        ) : null}
        <div className="stage-topright">
          <span className="stage-video-name">{payload.video.filename}</span>
          <span className="stage-meta">
            {payload.video.width}×{payload.video.height} source · {payload.frame_count} frames
          </span>
        </div>
        {videoLoading && !failed ? (
          <div className="stage-loading">
            <Spinner size={20} label="Buffering…" />
          </div>
        ) : null}
        {failed ? (
          <div className="stage-error">
            <strong>Preview failed to load</strong>
            <p>The H.264 preview could not be played in this browser. Try reloading the page.</p>
          </div>
        ) : null}
        {ready && !playing && !videoLoading && !failed ? (
          <button type="button" className="stage-play-big" onClick={() => void togglePlay()} aria-label="Play">
            <Play size={24} fill="currentColor" />
          </button>
        ) : null}
      </div>

      <div className="timeline-block">
        <div className="timeline">
          <div className="timeline-rail">
            <div className="timeline-progress" style={{ width: `${timeProgress}%` }} />
          </div>
          <div className="timeline-marks">
            {launchWindow.map((m) => {
              const left = frameCount > 1 ? Math.max(0, Math.min(100, (m.frame / (frameCount - 1)) * 100)) : 0
              return (
                <button
                  key={`${m.id}-mark`}
                  type="button"
                  className={`timeline-mark ${selectedIds.has(m.id) ? 'active' : ''}`}
                  style={{ left: `${left}%`, color: ballColor(m.color) }}
                  title={`${m.name} launches at frame ${m.frame.toFixed(1)}`}
                  onClick={() => seekToFrame(m.frame, true)}
                  aria-label={`Jump to launch of ${m.name}`}
                />
              )
            })}
          </div>
          <input
            className="timeline-input"
            type="range"
            min={0}
            max={Math.max(0, frameCount - 1)}
            step={1}
            value={frame}
            aria-label="Scrub frame"
            onChange={(e) => seekToFrame(Number(e.target.value), true)}
          />
        </div>
        <div className="transport-row">
          <div className="transport-left">
            <button type="button" className="play-btn" onClick={() => void togglePlay()} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
            </button>
            <button type="button" className="icon-btn" onClick={() => seekToFrame(frame - 1, true)} title="Previous frame" aria-label="Previous frame">
              <ChevronLeft size={18} />
            </button>
            <button type="button" className="icon-btn" onClick={() => seekToFrame(frame + 1, true)} title="Next frame" aria-label="Next frame">
              <ChevronRight size={18} />
            </button>
            <button type="button" className="icon-btn" onClick={restart} title="Back to first frame" aria-label="Back to first frame">
              <RotateCcw size={16} />
            </button>
            <span className="transport-divider" />
            <div className="rate-control">
              <span>Playback</span>
              <Segmented
                size="sm"
                value={String(playbackRate)}
                onChange={(v) => setPlaybackRate(Number(v))}
                options={[
                  { value: '0.25', label: '0.25×' },
                  { value: '0.5', label: '0.5×' },
                  { value: '1', label: '1×', title: 'Play the slow-motion clip at its native rate' },
                ]}
                ariaLabel="Playback speed"
              />
            </div>
          </div>
          <div className="transport-right">
            <span className="transport-note">
              {hasSpin ? 'Spin rings follow the fitted slow-motion spin rate' : 'No spin data on the selected balls'}
            </span>
            <button type="button" className="icon-btn subtle" onClick={fullscreen} title="Fullscreen" aria-label="Fullscreen">
              <Maximize2 size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})

export default ExploreStage
