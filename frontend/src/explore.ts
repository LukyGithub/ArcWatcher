import type { Ball, CalibrationData } from './api'

export type Alignment = 'all-fired' | 'first-launch' | 'video-start'

export const ALIGNMENT_LABELS: Record<Alignment, string> = {
  'all-fired': 'All fired (last launch)',
  'first-launch': 'Firing starts (first launch)',
  'video-start': 'Video start',
}

export interface OverlayToggles {
  trail: boolean
  arc: boolean
  spin: boolean
  grid: boolean
  detections: boolean
  labels: boolean
}

export const DEFAULT_TOGGLES: OverlayToggles = {
  trail: true,
  arc: true,
  spin: true,
  grid: false,
  detections: false,
  labels: true,
}

export const BLUE_RADIUS_SRC = 43
export const YELLOW_RADIUS_SRC = 32.5

export function alignmentReferenceFrame(alignment: Alignment, firstLaunch: number, lastLaunch: number): number {
  if (alignment === 'first-launch') return firstLaunch
  if (alignment === 'all-fired') return lastLaunch
  return 0
}

/** Largest frame index whose presentation time is <= t. */
export function frameFromTime(times: number[], t: number): number {
  if (!times.length) return 0
  let lo = 0
  let hi = times.length - 1
  if (t <= times[0]) return 0
  if (t >= times[hi]) return hi
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (times[mid] <= t + 1e-6) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Midpoint in seconds of the presentation interval of a frame (robust for seeking). */
export function frameSeekTime(times: number[], frame: number): number {
  if (!times.length) return 0
  const f = Math.max(0, Math.min(times.length - 1, Math.round(frame)))
  const start = times[f]
  const next = f + 1 < times.length ? times[f + 1] : start + (f > 0 ? times[f] - times[f - 1] : 0.033)
  return (start + next) / 2
}

export interface SamplePoint {
  frame: number
  x: number
  y: number
}

/** Interpolate a ball's fitted path at a (possibly fractional) frame. */
export function samplePath(path: [number, number, number][], frame: number): SamplePoint | null {
  if (!path.length) return null
  if (frame < path[0][0] - 1e-9 || frame > path[path.length - 1][0] + 1e-9) return null
  let lo = 0
  let hi = path.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2)
    if (path[mid][0] <= frame) lo = mid
    else hi = mid - 1
  }
  const a = path[lo]
  const b = path[Math.min(path.length - 1, lo + 1)]
  if (b[0] === a[0]) return { frame, x: a[1], y: a[2] }
  const u = (frame - a[0]) / (b[0] - a[0])
  return { frame, x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u }
}

/** RPM at a frame from the fitted spin trend (nearest outside the fitted range). */
export function spinRpmAt(ball: Ball, frame: number): number | null {
  if (!ball.rotation_series || !ball.rotation_series.length) return null
  const s = ball.rotation_series
  if (frame <= s[0][0]) return s[0][1]
  if (frame >= s[s.length - 1][0]) return s[s.length - 1][1]
  let lo = 0
  let hi = s.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (s[mid][0] <= frame) lo = mid
    else hi = mid - 1
  }
  const a = s[lo]
  const b = s[Math.min(s.length - 1, lo + 1)]
  if (b[0] === a[0]) return b[1]
  return a[1] + ((b[1] - a[1]) * (frame - a[0])) / (b[0] - a[0])
}

export function formatExperimentTime(secondsValue: number): string {
  const sign = secondsValue > 1e-9 ? '+' : secondsValue < -1e-9 ? '−' : ''
  return `${sign}${Math.abs(secondsValue).toFixed(3)} s`
}

export function clampFrame(frame: number, frameCount: number): number {
  return Math.max(0, Math.min(Math.max(0, frameCount - 1), Math.round(frame)))
}

export type { CalibrationData }
