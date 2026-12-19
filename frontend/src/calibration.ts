import type { CalibrationData, Gauge, PerspectiveAnchor } from './api'

export interface Pt {
  x: number
  y: number
}

export interface MetricPt {
  X: number
  Y: number
}

export interface GridLine {
  kind: 'h' | 'v'
  value: number
  points: [number, number][]
}

export function perspectiveActive(cal: CalibrationData): boolean {
  const p = cal.perspective
  return Boolean(p?.enabled && p.matrix && p.anchors?.length >= 4)
}

export function applyHomography(H: number[][], p: Pt): Pt {
  const w = H[2][0] * p.x + H[2][1] * p.y + H[2][2]
  const safe = Math.abs(w) < 1e-12 ? 1e-12 : w
  return {
    x: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / safe,
    y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / safe,
  }
}

export function invert3x3(m: number[][]): number[][] | null {
  const [a, b, c] = m[0]
  const [d, e, f] = m[1]
  const [g, h, i] = m[2]
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-12) return null
  return [
    [A / det, (-(b * i - c * h)) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (-(a * f - c * d)) / det],
    [C / det, (-(a * h - b * g)) / det, (a * e - b * d) / det],
  ]
}

export function defaultPerspectiveAnchor(): PerspectiveAnchor {
  return { wx: 0, wy: 0, x: 0, y: 0 }
}

export function sh(cal: CalibrationData, x: number): number {
  return cal.horizontal.px_per_cm_at_ref + cal.horizontal.slope_per_px * (x - cal.x_ref_px)
}

export function sv(cal: CalibrationData, x: number): number {
  return cal.vertical.px_per_cm_at_ref + cal.vertical.slope_per_px * (x - cal.x_ref_px)
}

export function worldXFromIdealX(cal: CalibrationData, x: number): number {
  const h0 = cal.horizontal.px_per_cm_at_ref
  const b = cal.horizontal.slope_per_px
  const dx = x - cal.x_ref_px
  if (Math.abs(b) < 1e-12) return dx / h0
  return Math.log1p((b * dx) / h0) / b
}

export function idealXFromWorldX(cal: CalibrationData, X: number): number {
  const h0 = cal.horizontal.px_per_cm_at_ref
  const b = cal.horizontal.slope_per_px
  if (Math.abs(b) < 1e-12) return cal.x_ref_px + X * h0
  return cal.x_ref_px + (Math.exp(b * X) - 1) * (h0 / b)
}

function distortNormalized(qx: number, qy: number, k1: number, k2: number): [number, number] {
  const r2 = qx * qx + qy * qy
  const f = 1 + k1 * r2 + k2 * r2 * r2
  return [qx * f, qy * f]
}

export function distortPoint(cal: CalibrationData, p: Pt): Pt {
  const k1 = cal.radial_k1 || 0
  const k2 = cal.radial_k2 || 0
  if (Math.abs(k1) < 1e-12 && Math.abs(k2) < 1e-12) return { x: p.x, y: p.y }
  const cx = cal.image_width / 2
  const cy = cal.image_height / 2
  const r0 = 0.5 * Math.hypot(cal.image_width, cal.image_height)
  const [qx, qy] = distortNormalized((p.x - cx) / r0, (p.y - cy) / r0, k1, k2)
  return { x: qx * r0 + cx, y: qy * r0 + cy }
}

export function undistortPoint(cal: CalibrationData, p: Pt): Pt {
  const k1 = cal.radial_k1 || 0
  const k2 = cal.radial_k2 || 0
  if (Math.abs(k1) < 1e-12 && Math.abs(k2) < 1e-12) return { x: p.x, y: p.y }
  const cx = cal.image_width / 2
  const cy = cal.image_height / 2
  const r0 = 0.5 * Math.hypot(cal.image_width, cal.image_height)
  const qdx = (p.x - cx) / r0
  const qdy = (p.y - cy) / r0
  const r = Math.hypot(qdx, qdy)
  if (r < 1e-12) return { x: p.x, y: p.y }
  let u = r
  for (let i = 0; i < 18; i++) {
    const r2 = u * u
    const f = u * (1 + k1 * r2 + k2 * r2 * r2) - r
    const df = 1 + 3 * k1 * r2 + 5 * k2 * r2 * r2
    const step = Math.abs(df) > 1e-8 ? f / df : 0
    u = Math.min(3, Math.max(0, u - step))
    if (Math.abs(step) < 1e-12) break
  }
  const s = u / r
  return { x: qdx * s * r0 + cx, y: qdy * s * r0 + cy }
}

export function pixelToMetric(cal: CalibrationData, p: Pt): MetricPt {
  const ideal = undistortPoint(cal, p)
  if (perspectiveActive(cal)) {
    const H = cal.perspective.matrix as number[][]
    const inv = invert3x3(H)
    if (inv) {
      const w = applyHomography(inv, ideal)
      return { X: w.x, Y: w.y }
    }
  }
  return {
    X: worldXFromIdealX(cal, ideal.x),
    Y: (cal.launch_y_px - ideal.y) / sv(cal, ideal.x),
  }
}

export function metricToPixel(cal: CalibrationData, m: MetricPt): Pt {
  if (perspectiveActive(cal)) {
    const H = cal.perspective.matrix as number[][]
    const ideal = applyHomography(H, { x: m.X, y: m.Y })
    return distortPoint(cal, ideal)
  }
  const xIdeal = idealXFromWorldX(cal, m.X)
  const yIdeal = cal.launch_y_px - m.Y * sv(cal, xIdeal)
  return distortPoint(cal, { x: xIdeal, y: yIdeal })
}

export function sampleGridLines(cal: CalibrationData, spacing = 10): GridLine[] {
  const w = cal.image_width
  const h = cal.image_height
  const corners = [
    pixelToMetric(cal, { x: 0, y: 0 }),
    pixelToMetric(cal, { x: w, y: 0 }),
    pixelToMetric(cal, { x: 0, y: h }),
    pixelToMetric(cal, { x: w, y: h }),
  ]
  const xs = corners.map((c) => c.X)
  const ys = corners.map((c) => c.Y)
  const xMin = Math.floor(Math.min(...xs) / spacing) * spacing
  const xMax = Math.ceil(Math.max(...xs) / spacing) * spacing
  const yMin = Math.floor(Math.min(...ys) / spacing) * spacing
  const yMax = Math.ceil(Math.max(...ys) / spacing) * spacing
  const lines: GridLine[] = []
  const inside = (p: Pt) => p.x >= -0.06 * w && p.x <= 1.06 * w && p.y >= -0.06 * h && p.y <= 1.06 * h
  for (let X = xMin; X <= xMax + 1e-6; X += spacing) {
    const pts: [number, number][] = []
    for (let i = 0; i <= 60; i++) {
      const Y = yMin + ((yMax - yMin) * i) / 60
      const p = metricToPixel(cal, { X, Y })
      if (inside(p)) pts.push([p.x, p.y])
    }
    if (pts.length >= 2) lines.push({ kind: 'v', value: X, points: pts })
  }
  for (let Y = yMin; Y <= yMax + 1e-6; Y += spacing) {
    const pts: [number, number][] = []
    for (let i = 0; i <= 100; i++) {
      const X = xMin + ((xMax - xMin) * i) / 100
      const p = metricToPixel(cal, { X, Y })
      if (inside(p)) pts.push([p.x, p.y])
    }
    if (pts.length >= 2) lines.push({ kind: 'h', value: Y, points: pts })
  }
  return lines
}

export function localScales(cal: CalibrationData, x: number): [number, number] {
  if (perspectiveActive(cal)) {
    const H = cal.perspective.matrix as number[][]
    const inv = invert3x3(H)
    if (inv) {
      const ideal = undistortPoint(cal, { x, y: cal.launch_y_px })
      const w = applyHomography(inv, ideal)
      const p0 = applyHomography(H, w)
      const pX = applyHomography(H, { x: w.x + 1, y: w.y })
      const pY = applyHomography(H, { x: w.x, y: w.y + 1 })
      return [Math.hypot(pX.x - p0.x, pX.y - p0.y), Math.hypot(pY.x - p0.x, pY.y - p0.y)]
    }
  }
  return [sh(cal, x), sv(cal, x)]
}

/** Client-side equivalent of backend gauge fitting (used for instant preview). */
export function fitGaugeScales(cal: CalibrationData, gauges: Gauge[]): Partial<CalibrationData> {
  const hEntries: [number, number][] = []
  const vEntries: [number, number][] = []
  for (const g of gauges) {
    const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1)
    const xm = (g.x1 + g.x2) / 2
    if (g.type === 'horizontal') hEntries.push([xm, len / g.length_cm])
    else vEntries.push([xm, len / g.length_cm])
  }
  const fit = (entries: [number, number][]) => {
    if (!entries.length) return null
    if (entries.length === 1) return { px_per_cm_at_ref: entries[0][1], slope_per_px: 0 }
    const n = entries.length
    let sx = 0
    let sy = 0
    let sxx = 0
    let sxy = 0
    for (const [x, s] of entries) {
      const dx = x - cal.x_ref_px
      sx += dx
      sy += s
      sxx += dx * dx
      sxy += dx * s
    }
    const denom = n * sxx - sx * sx
    if (Math.abs(denom) < 1e-9) return { px_per_cm_at_ref: sy / n, slope_per_px: 0 }
    const slope = (n * sxy - sx * sy) / denom
    return { px_per_cm_at_ref: (sy - slope * sx) / n, slope_per_px: slope }
  }
  const h = fit(hEntries)
  const v = fit(vEntries)
  const out: Partial<CalibrationData> = {}
  if (h) out.horizontal = h
  if (v) out.vertical = v
  else if (h) out.vertical = { ...h, slope_per_px: 0 }
  if (!h && v) out.horizontal = { ...v }
  return out
}

export function defaultGauge(cal: CalibrationData, type: 'horizontal' | 'vertical', index: number): Gauge {
  const hScale = sh(cal, cal.x_ref_px)
  const vScale = sv(cal, cal.x_ref_px)
  const cx = Math.max(120, cal.x_ref_px)
  const cy = Math.max(120, cal.launch_y_px - 160)
  const len = type === 'horizontal' ? hScale * 10 : vScale * 10
  return type === 'horizontal'
    ? {
        id: `g-${Date.now()}-${index}`,
        type,
        x1: cx, y1: cy, x2: cx + len, y2: cy,
        length_cm: 10,
      }
    : {
        id: `g-${Date.now()}-${index}`,
        type,
        x1: cx, y1: cy - len, x2: cx, y2: cy,
        length_cm: 10,
      }
}
