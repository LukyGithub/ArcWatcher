import React, { useMemo, useState } from 'react'
import { ArrowLeftRight, BarChart3, TrendingUp } from 'lucide-react'
import type { Ball } from '../api'
import { BLUE, YELLOW, num } from '../format'

type FitKind = 'auto' | 'none' | 'linear' | 'quadratic' | 'cubic' | 'power' | 'exponential' | 'logarithmic'

interface AxisDef {
  key: string
  label: string
  unit: string
  short: string
}

const AXES: AxisDef[] = [
  { key: 'rpm', label: 'RPM (nominal)', unit: 'rpm', short: 'RPM' },
  { key: 'speed_m_s', label: 'Launch speed', unit: 'm/s', short: 'Speed' },
  { key: 'angle_deg', label: 'Launch angle', unit: '°', short: 'Angle' },
  { key: 'initial_rotation_rpm', label: 'Initial spin', unit: 'rpm', short: 'Spin start' },
  { key: 'peak_rotation_rpm', label: 'Spin at apex', unit: 'rpm', short: 'Spin apex' },
  { key: 'launch_time_s', label: 'Launch time', unit: 's', short: 'Launch time' },
  { key: 'apex_height_cm', label: 'Apex height', unit: 'cm', short: 'Apex' },
  { key: 'flight_time_s', label: 'Tracked flight time', unit: 's', short: 'Flight time' },
  { key: 'fit_rms_cm', label: 'Fit RMS', unit: 'cm', short: 'Fit RMS' },
]

const FIT_OPTIONS: { value: FitKind; label: string }[] = [
  { value: 'auto', label: 'Auto (best fit)' },
  { value: 'linear', label: 'Linear' },
  { value: 'quadratic', label: 'Quadratic' },
  { value: 'cubic', label: 'Cubic' },
  { value: 'power', label: 'Power' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'logarithmic', label: 'Logarithmic' },
  { value: 'none', label: 'No curve' },
]

function getValue(ball: Ball, key: string): number | null {
  const v = (ball as unknown as Record<string, unknown>)[key]
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = A.length
  if (n === 0) return null
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r
    if (Math.abs(M[pivot][col]) < 1e-12) return null
    if (pivot !== col) {
      const tmp = M[col]
      M[col] = M[pivot]
      M[pivot] = tmp
    }
    const pv = M[col][col]
    for (let c = col; c <= n; c++) M[col][c] /= pv
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = M[r][col]
      if (Math.abs(factor) < 1e-15) continue
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c]
    }
  }
  return M.map((row) => row[n])
}

function leastSquares(X: number[][], y: number[]): number[] | null {
  if (!X.length) return null
  const p = X[0].length
  const A = Array.from({ length: p }, () => Array(p).fill(0))
  const b = Array(p).fill(0)
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < p; j++) {
      b[j] += X[i][j] * y[i]
      for (let k = 0; k < p; k++) A[j][k] += X[i][j] * X[i][k]
    }
  }
  return solveLinear(A, b)
}

interface Fit {
  kind: string
  label: string
  coefs: number[]
  r2: number
  adjR2: number
  rmse: number
  n: number
  predict: (x: number) => number
  equation: string
}

interface FitInput {
  x: number
  y: number
}

function fitData(points: FitInput[], kind: Exclude<FitKind, 'none' | 'auto'>): Fit | null {
  let data = points
  if (kind === 'power') data = points.filter((p) => p.x > 0 && p.y > 0)
  if (kind === 'logarithmic') data = points.filter((p) => p.x > 0)
  if (kind === 'exponential') data = points.filter((p) => p.y > 0)
  if (data.length < 2) return null
  const xs = data.map((p) => p.x)
  const ys = data.map((p) => p.y)
  if (new Set(xs).size < 2) return null
  let predict: ((x: number) => number) | null = null
  let rank = 0
  let equation = ''
  let label = 'Linear'
  let coefs: number[] = []
  if (kind === 'linear' || kind === 'quadratic' || kind === 'cubic') {
    const powers = kind === 'linear' ? [1, 0] : kind === 'quadratic' ? [2, 1, 0] : [3, 2, 1, 0]
    const X = xs.map((x) => powers.map((p) => Math.pow(x, p)))
    const c = leastSquares(X, ys)
    if (!c) return null
    coefs = c
    rank = powers.length
    predict = (x) => powers.reduce((sum, p, i) => sum + c[i] * Math.pow(x, p), 0)
    label = kind === 'linear' ? 'Linear' : kind === 'quadratic' ? 'Quadratic' : 'Cubic'
    const terms: string[] = []
    powers.forEach((p, i) => {
      const coef = c[i]
      const sign = coef < 0 ? '−' : terms.length ? '+' : ''
      const mag = Math.abs(coef)
      const formatted = mag >= 1000 || mag < 0.001 ? mag.toExponential(2) : mag.toFixed(3)
      if (p === 0) terms.push(`${sign} ${formatted}`)
      else if (p === 1) terms.push(`${sign} ${formatted}x`)
      else terms.push(`${sign} ${formatted}x${p === 2 ? '²' : '³'}`)
    })
    equation = `y = ${terms.join(' ').replace(/^\+ /, '')}`
  } else if (kind === 'power' || kind === 'exponential') {
    const X = kind === 'power' ? xs.map((x) => [Math.log(x), 1]) : xs.map((x) => [x, 1])
    const c = leastSquares(X, ys.map((y) => Math.log(y)))
    if (!c) return null
    coefs = c
    rank = 2
    const a = Math.exp(c[1])
    const b = c[0]
    predict = kind === 'power' ? (x) => a * Math.pow(x, b) : (x) => a * Math.exp(b * x)
    label = kind === 'power' ? 'Power' : 'Exponential'
    equation = kind === 'power' ? `y = ${num(a, 3)} · x^${num(b, 3)}` : `y = ${num(a, 3)} · e^(${num(b, 3)}x)`
  } else {
    const X = xs.map((x) => [Math.log(x), 1])
    const c = leastSquares(X, ys)
    if (!c) return null
    coefs = c
    rank = 2
    predict = (x) => c[0] * Math.log(x) + c[1]
    label = 'Logarithmic'
    equation = `y = ${num(c[0], 3)} · ln(x) ${c[1] >= 0 ? '+' : '−'} ${num(Math.abs(c[1]), 3)}`
  }
  if (!predict) return null
  const preds = xs.map(predict)
  if (preds.some((v) => !Number.isFinite(v))) return null
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length
  const ssRes = ys.reduce((sum, y, i) => sum + (y - preds[i]) ** 2, 0)
  const ssTot = ys.reduce((sum, y) => sum + (y - meanY) ** 2, 0)
  const r2 = ssTot < 1e-12 ? (ssRes < 1e-9 ? 1 : 0) : 1 - ssRes / ssTot
  const adjR2 = data.length > rank ? 1 - (1 - r2) * ((data.length - 1) / (data.length - rank)) : r2
  return { kind, label, coefs, r2, adjR2, rmse: Math.sqrt(ssRes / data.length), n: data.length, predict, equation }
}

function computeFit(points: FitInput[], kind: FitKind): Fit | null {
  if (kind === 'none') return null
  if (kind !== 'auto') return fitData(points, kind)
  const candidates: Fit[] = []
  for (const k of ['linear', 'quadratic', 'cubic', 'power', 'exponential', 'logarithmic'] as const) {
    if ((k === 'quadratic' || k === 'cubic') && points.length < 4) continue
    const f = fitData(points, k)
    if (f) candidates.push(f)
  }
  if (!candidates.length) return null
  // Prefer flexible polynomials only when they clearly beat the simpler models.
  const linear = candidates.find((c) => c.kind === 'linear')
  const best = [...candidates].sort((a, b) => b.adjR2 - a.adjR2)[0]
  if (linear && best.kind !== 'linear' && best.adjR2 - linear.adjR2 < 0.01) return { ...linear, label: 'Linear (auto)' }
  return { ...best, label: `${best.label} (auto)` }
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min]
  const span = max - min
  const rough = span / Math.max(1, count)
  const mag = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / mag
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag
  const start = Math.ceil(min / step) * step
  const ticks: number[] = []
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)))
  return ticks
}

function prettyTick(v: number): string {
  if (v === 0) return '0'
  const abs = Math.abs(v)
  if (abs >= 10000 || abs < 0.001) return v.toExponential(1)
  return Number.isInteger(v) ? String(v) : v.toFixed(abs < 1 ? 3 : abs < 10 ? 2 : 1).replace(/\.?0+$/, '')
}

function shortAxis(axis: AxisDef): string {
  return `${axis.short} (${axis.unit})`
}

export default function GraphBuilder({
  balls,
  totalCount,
  excludedCount = 0,
  onIncludeAll,
  selectedBallId,
  onSelectBall,
}: {
  balls: Ball[]
  totalCount?: number
  excludedCount?: number
  onIncludeAll?: () => void
  selectedBallId: string | null
  onSelectBall: (ball: Ball) => void
}) {
  const [xKey, setXKey] = useState('rpm')
  const [yKey, setYKey] = useState('speed_m_s')
  const [fitKind, setFitKind] = useState<FitKind>('linear')
  const xAxis = AXES.find((a) => a.key === xKey) || AXES[0]
  const yAxis = AXES.find((a) => a.key === yKey) || AXES[1]

  const allPoints = useMemo(() => {
    const out: { ball: Ball; x: number; y: number }[] = []
    for (const b of balls) {
      const x = getValue(b, xKey)
      const y = getValue(b, yKey)
      if (x !== null && y !== null) out.push({ ball: b, x, y })
    }
    return out
  }, [balls, xKey, yKey])

  const fit = useMemo(() => computeFit(allPoints.map((p) => ({ x: p.x, y: p.y })), fitKind), [allPoints, fitKind])
  const effectiveKind = fitKind === 'auto' ? (fit?.kind ?? 'auto') : fitKind
  const fitPoints = useMemo(() => {
    if (effectiveKind === 'auto' || effectiveKind === 'none') return allPoints
    if (effectiveKind === 'power') return allPoints.filter((p) => p.x > 0 && p.y > 0)
    if (effectiveKind === 'logarithmic') return allPoints.filter((p) => p.x > 0)
    if (effectiveKind === 'exponential') return allPoints.filter((p) => p.y > 0)
    return allPoints
  }, [allPoints, effectiveKind])

  const chart = useMemo(() => {
    const W = 680
    const H = 430
    const m = { l: 64, r: 22, t: 18, b: 56 }
    const plotW = W - m.l - m.r
    const plotH = H - m.t - m.b
    if (fitPoints.length === 0) return null
    let xMin = Math.min(...fitPoints.map((p) => p.x))
    let xMax = Math.max(...fitPoints.map((p) => p.x))
    let yMin = Math.min(...fitPoints.map((p) => p.y))
    let yMax = Math.max(...fitPoints.map((p) => p.y))
    if (xMax - xMin < 1e-12) {
      const pad = Math.abs(xMax) * 0.1 || 1
      xMin -= pad
      xMax += pad
    }
    if (yMax - yMin < 1e-12) {
      const pad = Math.abs(yMax) * 0.1 || 1
      yMin -= pad
      yMax += pad
    }
    const xPad = (xMax - xMin) * 0.06
    const yPad = (yMax - yMin) * 0.1
    xMin -= xPad
    xMax += xPad
    yMin -= yPad
    yMax += yPad
    if (yMin > 0 && yMin < (yMax - yMin) * 0.5) yMin = 0
    const sx = (x: number) => m.l + ((x - xMin) / (xMax - xMin)) * plotW
    const sy = (y: number) => m.t + (1 - (y - yMin) / (yMax - yMin)) * plotH
    const xTicks = niceTicks(xMin, xMax, 5)
    const yTicks = niceTicks(yMin, yMax, 5)
    let curve = ''
    let curveD = ''
    let curveBroken = false
    if (fit) {
      const steps = 140
      const lo = Math.max(xMin, Math.min(...fitPoints.map((p) => p.x)))
      const hi = Math.min(xMax, Math.max(...fitPoints.map((p) => p.x)))
      const useLo = ['power', 'logarithmic'].includes(fit.kind) ? Math.max(lo, 1e-6) : lo
      const pts: string[] = []
      for (let i = 0; i <= steps; i++) {
        const x = useLo + ((hi - useLo) * i) / steps
        const y = fit.predict(x)
        if (!Number.isFinite(y)) continue
        const px = sx(x)
        const py = sy(Math.max(yMin - (yMax - yMin), Math.min(yMax + (yMax - yMin), y)))
        if (y < yMin - (yMax - yMin) * 0.5 || y > yMax + (yMax - yMin) * 0.5) {
          curveBroken = true
          continue
        }
        pts.push(`${px.toFixed(2)},${py.toFixed(2)}`)
      }
      curveD = pts.join(' L ')
      if (curveD) curve = `M ${curveD}`
    }
    return { W, H, m, plotW, plotH, sx, sy, xTicks, yTicks, xMin, xMax, yMin, yMax, curve, curveBroken }
  }, [fitPoints, fit, fitKind])

  const pointsInChart = useMemo(() => {
    // points outside the fit-domain (e.g. non-positive values for log fits) are not plotted
    return fitPoints
  }, [fitPoints])

  const excluded = allPoints.length - fitPoints.length
  const selected = pointsInChart.find((p) => p.ball.id === selectedBallId) || null
  const blueCount = fitPoints.filter((p) => p.ball.color === 'blue').length
  const yellowCount = fitPoints.filter((p) => p.ball.color === 'yellow').length

  const doSwap = () => {
    setXKey(yKey)
    setYKey(xKey)
  }

  return (
    <section className="card graph-card">
      <div className="graph-head">
        <div>
          <div className="graph-title-row">
            <div className="card-icon violet">
              <TrendingUp size={18} />
            </div>
            <div>
              <h2>Graph builder</h2>
              <p>Plot any measured value against any other and fit the trend.</p>
            </div>
          </div>
        </div>
        <div className="graph-legend">
          <span className="plot-status" title="Only checked balls are included in the KPIs, comparison cards and this graph">
            Plotted <strong>{balls.length}</strong>
            {typeof totalCount === 'number' && totalCount !== balls.length ? <span> of {totalCount}</span> : null}
          </span>
          {excludedCount > 0 && onIncludeAll ? (
            <button type="button" className="link-btn" onClick={onIncludeAll}>
              Include all
            </button>
          ) : null}
          {blueCount > 0 ? (
            <span>
              <i className="legend-dot" style={{ background: BLUE }} /> Blue {blueCount}
            </span>
          ) : null}
          {yellowCount > 0 ? (
            <span>
              <i className="legend-dot" style={{ background: YELLOW }} /> Yellow {yellowCount}
            </span>
          ) : null}
          {chart?.curve ? (
            <span>
              <i className="legend-line" /> Fit
            </span>
          ) : null}
        </div>
      </div>

      <div className="graph-controls">
        <label className="field">
          <span>Y axis</span>
          <select value={yKey} onChange={(e) => setYKey(e.target.value)}>
            {AXES.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label} ({a.unit})
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="icon-btn swap-btn" onClick={doSwap} title="Swap axes" aria-label="Swap axes">
          <ArrowLeftRight size={16} />
        </button>
        <label className="field">
          <span>X axis</span>
          <select value={xKey} onChange={(e) => setXKey(e.target.value)}>
            {AXES.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label} ({a.unit})
              </option>
            ))}
          </select>
        </label>
        <label className="field fit-field">
          <span>Curve fit</span>
          <select value={fitKind} onChange={(e) => setFitKind(e.target.value as FitKind)}>
            {FIT_OPTIONS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {fitPoints.length < 2 || !chart ? (
        <div className="graph-empty">
          <div className="graph-empty-icon">
            <BarChart3 size={26} />
          </div>
          <strong>Not enough paired values</strong>
          <p>
            {allPoints.length === 0
              ? 'No video in this selection has both values. Try “All data”, another axis, or clear the RPM / colour filters.'
              : 'At least two balls need finite values on both axes. Logarithmic and power fits also require positive values.'}
          </p>
        </div>
      ) : (
        <div className="graph-wrap">
          <svg className="graph-svg" viewBox={`0 0 ${chart.W} ${chart.H}`} role="img" aria-label={`Scatter plot of ${yAxis.label} against ${xAxis.label}`}>
            {/* grid */}
            {chart.xTicks.map((t) => (
              <line
                key={`gx-${t}`} x1={chart.sx(t)} x2={chart.sx(t)} y1={chart.m.t} y2={chart.m.t + chart.plotH}
                stroke="rgba(154,174,214,0.12)" strokeWidth={1}
              />
            ))}
            {chart.yTicks.map((t) => (
              <line
                key={`gy-${t}`} x1={chart.m.l} x2={chart.m.l + chart.plotW} y1={chart.sy(t)} y2={chart.sy(t)}
                stroke="rgba(154,174,214,0.12)" strokeWidth={1}
              />
            ))}
            {/* axes */}
            <line x1={chart.m.l} x2={chart.m.l + chart.plotW} y1={chart.m.t + chart.plotH} y2={chart.m.t + chart.plotH} stroke="rgba(173,193,231,0.35)" />
            <line x1={chart.m.l} x2={chart.m.l} y1={chart.m.t} y2={chart.m.t + chart.plotH} stroke="rgba(173,193,231,0.35)" />
            {chart.xTicks.map((t) => (
              <g key={`xt-${t}`}>
                <line x1={chart.sx(t)} x2={chart.sx(t)} y1={chart.m.t + chart.plotH} y2={chart.m.t + chart.plotH + 5} stroke="rgba(173,193,231,0.5)" />
                <text x={chart.sx(t)} y={chart.m.t + chart.plotH + 20} textAnchor="middle" className="axis-tick">
                  {prettyTick(t)}
                </text>
              </g>
            ))}
            {chart.yTicks.map((t) => (
              <g key={`yt-${t}`}>
                <line x1={chart.m.l - 5} x2={chart.m.l} y1={chart.sy(t)} y2={chart.sy(t)} stroke="rgba(173,193,231,0.5)" />
                <text x={chart.m.l - 10} y={chart.sy(t) + 4} textAnchor="end" className="axis-tick">
                  {prettyTick(t)}
                </text>
              </g>
            ))}
            <text x={chart.m.l + chart.plotW / 2} y={chart.H - 12} textAnchor="middle" className="axis-label">
              {shortAxis(xAxis)}
            </text>
            <text
              x={16} y={chart.m.t + chart.plotH / 2} textAnchor="middle" className="axis-label"
              transform={`rotate(-90 16 ${chart.m.t + chart.plotH / 2})`}
            >
              {shortAxis(yAxis)}
            </text>
            {/* fit curve */}
            {chart.curve ? (
              <path
                d={chart.curve} fill="none" stroke="#f0b35c" strokeWidth={2.4} strokeLinecap="round"
                strokeLinejoin="round" opacity={0.95} pointerEvents="none"
              />
            ) : null}
            {/* points */}
            {pointsInChart.map((p) => {
              const color = p.ball.color === 'yellow' ? YELLOW : BLUE
              const isSelected = p.ball.id === selectedBallId
              return (
                <g key={p.ball.id} className="graph-point" onClick={() => onSelectBall(p.ball)} style={{ cursor: 'pointer' }}>
                  {isSelected ? (
                    <circle cx={chart.sx(p.x)} cy={chart.sy(p.y)} r={12} fill="none" stroke={color} strokeWidth={2} opacity={0.55} />
                  ) : null}
                  <circle
                    cx={chart.sx(p.x)} cy={chart.sy(p.y)} r={isSelected ? 7 : 5.8}
                    fill={color} fillOpacity={0.9} stroke="#0b1326" strokeWidth={1.6}
                  />
                  <title>
                    {p.ball.name} · {p.ball.video_name}
                    {`\n${xAxis.label}: ${num(p.x, 4)} ${xAxis.unit}`}
                    {`\n${yAxis.label}: ${num(p.y, 4)} ${yAxis.unit}`}
                  </title>
                </g>
              )
            })}
          </svg>
          {selected ? (
            <div className="graph-picked">
              <span>
                Selected: <strong>{selected.ball.name}</strong> · {selected.ball.video_name}
              </span>
              <span className="muted">
                {xAxis.short} {num(selected.x, 4)} {xAxis.unit} · {yAxis.short} {num(selected.y, 4)} {yAxis.unit}
              </span>
            </div>
          ) : null}
        </div>
      )}

      <div className="graph-fit-box">
        {fitKind === 'none' ? (
          <p className="graph-fit-note">Curve fit is off. Pick a fit type above to see the trend, equation and R².</p>
        ) : fit ? (
          <>
            <div className="fit-equation-row">
              <span className="fit-pill">{fit.label.replace(' (auto)', '')}</span>
              <code>{fit.equation}</code>
            </div>
            <div className="fit-stats">
              <span>
                R² <strong>{num(fit.r2, 4)}</strong>
              </span>
              <span>
                Adj. R² <strong>{num(fit.adjR2, 4)}</strong>
              </span>
              <span>
                RMSE <strong>{num(fit.rmse, 4)}</strong> {yAxis.unit}
              </span>
              <span>
                n <strong>{fit.n}</strong>
              </span>
              {excluded > 0 ? <span className="warn-text">{excluded} excluded</span> : null}
            </div>
            {allPoints.length > 2 && fit.r2 > 0.995 ? <p className="graph-fit-note">Very high R² with few points — treat this as a descriptive fit, not proof of a physical law.</p> : null}
          </>
        ) : (
          <p className="graph-fit-note">No valid fit for this selection. Try another curve type or include more data.</p>
        )}
      </div>
    </section>
  )
}
