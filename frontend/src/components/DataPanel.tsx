import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Check,
  ChevronDown,
  ExternalLink,
  Flag,
  Info,
  RefreshCw,
  Square,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { api, errorMessage, type Ball, type BatchBrief } from '../api'
import { useData, useToast } from '../store'
import { BLUE, YELLOW, ballColor, gravityVerdict, num, qualityClass, qualityLabel, rotationConfidenceLabel } from '../format'
import { EmptyState, Segmented, Spinner, Toggle } from './ui'
import GraphBuilder from './GraphBuilder'

type Scope = 'batch' | 'all'
type ColorFilter = 'all' | 'blue' | 'yellow'
type SortKey = 'rpm' | 'launch_time_s' | 'speed_m_s' | 'angle_deg' | 'initial_rotation_rpm' | 'confidence'

function mean(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  if (!v.length) return null
  return v.reduce((a, b) => a + b, 0) / v.length
}

function std(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  if (v.length < 2) return null
  const m = v.reduce((a, b) => a + b, 0) / v.length
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length)
}

function meanStd(values: (number | null | undefined)[], digits = 2): string {
  const m = mean(values)
  const s = std(values)
  if (m === null) return '—'
  return s === null ? num(m, digits) : `${num(m, digits)} ± ${num(s, digits)}`
}

function FlagCell({ ball }: { ball: Ball }) {
  const flags = [...(ball.flags || []), ...(ball.rotation_flags || []).filter((f) => !(ball.flags || []).includes(f))]
  if (!flags.length) return <span className="muted">—</span>
  return (
    <span className="flag-cell" title={flags.join('\n')}>
      <Flag size={14} /> {flags.length}
    </span>
  )
}

function SortHeader({
  label,
  k,
  sort,
  onSort,
  align,
}: {
  label: string
  k: SortKey
  sort: { key: SortKey; dir: 'asc' | 'desc' } | null
  onSort: (k: SortKey) => void
  align?: 'right'
}) {
  const active = sort?.key === k
  return (
    <button type="button" className={`sort-header ${active ? 'active' : ''} ${align === 'right' ? 'right' : ''}`} onClick={() => onSort(k)}>
      {label}
      {active ? sort!.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : <ArrowUpDown size={12} />}
    </button>
  )
}

export default function DataPanel({
  initialBatchId,
  compact = false,
}: {
  initialBatchId?: string | null
  compact?: boolean
}) {
  const { batches } = useData()
  const { toast } = useToast()
  const navigate = useNavigate()
  const [balls, setBalls] = useState<Ball[]>([])
  const [briefs, setBriefs] = useState<BatchBrief[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<Scope>(initialBatchId ? 'batch' : compact ? 'batch' : 'all')
  const [batchId, setBatchId] = useState<string>(initialBatchId || '')
  const [color, setColor] = useState<ColorFilter>('all')
  const [rpmFilter, setRpmFilter] = useState<number[] | null>(null)
  const [hideFlagged, setHideFlagged] = useState(false)
  const [selectedBallId, setSelectedBallId] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [plotExcluded, setPlotExcluded] = useState<Set<string>>(() => new Set())

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    else setRefreshing(true)
    try {
      const res = await api.getBalls()
      setBalls(res.balls)
      setBriefs(res.batches)
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (initialBatchId) {
      setScope('batch')
      setBatchId(initialBatchId)
    }
  }, [initialBatchId])

  // Reload when a new batch finishes while this panel is mounted.
  const doneKey = batches
    .filter((b) => b.status === 'done')
    .map((b) => `${b.id}:${b.finished_at || ''}`)
    .join('|')
  const previousDoneKey = useRef(doneKey)
  useEffect(() => {
    if (previousDoneKey.current && previousDoneKey.current !== doneKey) {
      void load(true)
    }
    previousDoneKey.current = doneKey
  }, [doneKey, load])

  useEffect(() => {
    if (!briefs.length) return
    if (!batchId || !briefs.some((b) => b.id === batchId)) {
      const fallback = (initialBatchId && briefs.find((b) => b.id === initialBatchId)?.id) || briefs[0].id
      setBatchId(fallback)
    }
  }, [briefs, batchId, initialBatchId])

  useEffect(() => {
    setRpmFilter(null)
  }, [scope, batchId])

  const activeBrief = briefs.find((b) => b.id === batchId) || null
  const scoped = useMemo(
    () => (scope === 'all' ? balls : balls.filter((b) => b.batch_id === batchId)),
    [balls, scope, batchId],
  )
  const rpmValues = useMemo(() => Array.from(new Set(scoped.map((b) => b.rpm))).sort((a, b) => a - b), [scoped])
  const colorCounts = useMemo(
    () => ({
      all: scoped.length,
      blue: scoped.filter((b) => b.color === 'blue').length,
      yellow: scoped.filter((b) => b.color === 'yellow').length,
    }),
    [scoped],
  )
  const afterRpm = useMemo(
    () => (rpmFilter === null ? scoped : scoped.filter((b) => rpmFilter.includes(b.rpm))),
    [scoped, rpmFilter],
  )
  const afterColor = useMemo(() => (color === 'all' ? afterRpm : afterRpm.filter((b) => b.color === color)), [afterRpm, color])
  const filtered = useMemo(() => (hideFlagged ? afterColor.filter((b) => !(b.flags || []).length) : afterColor), [afterColor, hideFlagged])
  const analysisBalls = useMemo(() => filtered.filter((b) => !plotExcluded.has(b.id)), [filtered, plotExcluded])
  const plotExcludedCount = filtered.length - analysisBalls.length

  const togglePlotBall = (id: string) => {
    setPlotExcluded((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const sorted = useMemo(() => {
    if (!sort) return filtered
    const dir = sort.dir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      const av = (a as unknown as Record<string, unknown>)[sort.key]
      const bv = (b as unknown as Record<string, unknown>)[sort.key]
      if (av === null || av === undefined) return 1
      if (bv === null || bv === undefined) return -1
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
      return String(av).localeCompare(String(bv)) * dir
    })
  }, [filtered, sort])

  const onSort = (key: SortKey) => {
    setSort((old) => (old?.key === key ? { key, dir: old.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }

  const toggleRpm = (value: number) => {
    setRpmFilter((old) => {
      if (old === null) return [value]
      if (old.includes(value)) {
        const next = old.filter((v) => v !== value)
        return next.length ? next : null
      }
      return [...old, value]
    })
  }

  const speeds = analysisBalls.map((b) => b.speed_m_s)
  const angles = analysisBalls.map((b) => b.angle_deg)
  const spins = analysisBalls.map((b) => b.initial_rotation_rpm)
  const gravities = analysisBalls.map((b) => b.gravity_measured_m_s2)
  const meanSpeed = mean(speeds)
  const meanAngle = mean(angles)
  const meanSpin = mean(spins)
  const meanGravity = mean(gravities)
  const spinCount = spins.filter((v) => v !== null && v !== undefined).length
  const gravity = gravityVerdict(meanGravity)
  const selectedBall = filtered.find((b) => b.id === selectedBallId) || null

  const groups = useMemo(() => {
    const map = new Map<string, Ball[]>()
    for (const b of analysisBalls) {
      const key = `${b.rpm}|${b.color}`
      const arr = map.get(key) || []
      arr.push(b)
      map.set(key, arr)
    }
    return Array.from(map.entries())
      .map(([key, arr]) => {
        const [rpm, col] = key.split('|')
        return {
          key,
          rpm: Number(rpm),
          color: col,
          balls: arr,
          speed: meanStd(arr.map((b) => b.speed_m_s), 2),
          angle: meanStd(arr.map((b) => b.angle_deg), 1),
          spin: meanStd(arr.map((b) => b.initial_rotation_rpm), 1),
        }
      })
      .sort((a, b) => a.rpm - b.rpm || a.color.localeCompare(b.color))
  }, [analysisBalls])

  if (loading) {
    return (
      <div className="data-panel">
        <div className="skeleton skeleton-bar" />
        <div className="skeleton skeleton-block" />
      </div>
    )
  }
  if (error) {
    return (
      <EmptyState
        icon={<BarChart3 size={28} />}
        title="Could not load the data"
        action={<button type="button" className="btn btn-primary" onClick={() => void load()}>Retry</button>}
      >
        {error}
      </EmptyState>
    )
  }
  if (!briefs.length) {
    return (
      <EmptyState
        icon={<BarChart3 size={28} />}
        title="No fitted data yet"
        action={<button type="button" className="btn btn-primary" onClick={() => navigate('/setup')}>Process videos</button>}
      >
        Finish a batch in Setup and its balls will show up here with launch speed, angle and spin, ready to compare and graph.
      </EmptyState>
    )
  }

  return (
    <div className={`data-panel ${compact ? 'compact' : ''}`}>
      <section className="card data-controls">
        <div className="data-controls-top">
          <div className="data-scope-row">
            <Segmented<Scope>
              value={scope}
              onChange={setScope}
              options={[
                { value: 'batch', label: 'This batch' },
                { value: 'all', label: 'All data' },
              ]}
            />
            {scope === 'batch' ? (
              <label className="inline-select">
                <span className="sr-only">Batch</span>
                <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                  {briefs.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {b.summary?.balls ?? 0} balls
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
            ) : (
              <span className="dataset-note">
                <Info size={14} /> Pooled across all completed batches
              </span>
            )}
            <span className="data-count">
              <strong>{filtered.length}</strong> ball{filtered.length === 1 ? '' : 's'} in view
              {filtered.length !== (scope === 'all' ? balls.length : scoped.length) ? (
                <span className="muted"> of {scope === 'all' ? balls.length : scoped.length}</span>
              ) : null}
              {plotExcludedCount > 0 ? <span className="muted"> · {analysisBalls.length} plotted</span> : null}
            </span>
          </div>
          <div className="data-actions">
            <button type="button" className="icon-btn subtle" title="Refresh data" onClick={() => void load(true)} disabled={refreshing}>
              <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
            </button>
          </div>
        </div>

        <div className="filter-row">
          <div className="filter-group">
            <span className="filter-label">Colour</span>
            <div className="filter-chips">
              {(['all', 'blue', 'yellow'] as ColorFilter[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`filter-chip ${color === c ? 'active' : ''}`}
                  onClick={() => setColor(c)}
                >
                  {c !== 'all' ? <i className="color-dot" style={{ background: c === 'blue' ? BLUE : YELLOW }} /> : null}
                  {c === 'all' ? 'All' : c === 'blue' ? 'Blue' : 'Yellow'}
                  <small>{colorCounts[c]}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="filter-group rpm-filter-group">
            <span className="filter-label">RPM</span>
            <div className="filter-chips rpm-chips">
              <button type="button" className={`filter-chip ${rpmFilter === null ? 'active' : ''}`} onClick={() => setRpmFilter(null)}>
                All
              </button>
              {rpmValues.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`filter-chip ${rpmFilter !== null && rpmFilter.includes(v) ? 'active' : ''}`}
                  onClick={() => toggleRpm(v)}
                >
                  {num(v, 0)}
                </button>
              ))}
            </div>
          </div>
          <label className="filter-flag-toggle" title="Hide balls with warnings such as trimmed arcs or a gravity check deviation">
            <Toggle small checked={hideFlagged} onChange={setHideFlagged} label="Hide flagged" />
            <span>Hide flagged</span>
          </label>
        </div>
      </section>

      <div className="kpi-row">
        <div className="kpi-card">
          <span className="kpi-label">Balls analysed</span>
          <strong>{analysisBalls.length}</strong>
          <small>
            {plotExcludedCount > 0 ? `${plotExcludedCount} of ${filtered.length} excluded` : scope === 'batch' ? activeBrief?.name || 'batch' : 'all batches'}
          </small>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Mean launch speed</span>
          <strong>{meanSpeed === null ? '—' : `${num(meanSpeed, 2)}`}<em> m/s</em></strong>
          <small>
            {speedRange(speeds)}
          </small>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Mean launch angle</span>
          <strong>{meanAngle === null ? '—' : `${num(meanAngle, 1)}`}<em>°</em></strong>
          <small>{angleRange(angles)}</small>
        </div>
        {!compact ? (
          <>
            <div className="kpi-card">
              <span className="kpi-label">Mean initial spin</span>
              <strong>{meanSpin === null ? '—' : `${num(meanSpin, 1)}`}<em> rpm</em></strong>
              <small>{spinCount ? `${spinCount} ball${spinCount === 1 ? '' : 's'} with spin` : 'blue balls only'}</small>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Gravity check</span>
              <strong>{meanGravity === null ? '—' : `${num(meanGravity, 2)}`}<em> m/s²</em></strong>
              <small className={`kpi-${gravity.tone}`}>
                {meanGravity === null ? 'no trajectory fits' : `${num((meanGravity / 9.80665 - 1) * 100, 1)}% from 9.81`}
              </small>
            </div>
          </>
        ) : null}
      </div>

      {selectedBall ? (
        <section className="card selected-ball-card">
          <div className="selected-ball-head">
            <div>
              <span className="eyebrow small">Selected ball</span>
              <h3>
                <i className="color-dot" style={{ background: ballColor(selectedBall.color) }} /> {selectedBall.name}
                <small>
                  {selectedBall.video_name} · {selectedBall.batch_name}
                </small>
              </h3>
            </div>
            <div className="selected-ball-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => navigate(`/explore?batch=${selectedBall.batch_id}&shot=${selectedBall.shot_id}&ball=${selectedBall.id}`)}
              >
                <ExternalLink size={14} /> Open in Explore
              </button>
              <button type="button" className="icon-btn subtle" onClick={() => setSelectedBallId(null)} aria-label="Clear selection">
                <X size={15} />
              </button>
            </div>
          </div>
          <div className="selected-ball-stats">
            <div><span>Speed</span><strong>{num(selectedBall.speed_m_s, 2)} m/s</strong></div>
            <div><span>Angle</span><strong>{num(selectedBall.angle_deg, 1)}°</strong></div>
            <div><span>Launch</span><strong>{selectedBall.launch_time_s === null ? '—' : `${num(selectedBall.launch_time_s, 3)} s`}</strong></div>
            <div><span>Initial spin</span><strong>{selectedBall.initial_rotation_rpm === null ? '—' : `${num(selectedBall.initial_rotation_rpm, 1)} rpm`}</strong></div>
            <div><span>Spin at apex</span><strong>{selectedBall.peak_rotation_rpm === null ? '—' : `${num(selectedBall.peak_rotation_rpm, 1)} rpm`}</strong></div>
            <div><span>Fit quality</span><strong>{qualityLabel(selectedBall.confidence)}</strong></div>
          </div>
          {selectedBall.flags?.length ? (
            <ul className="selected-flags">
              {selectedBall.flags.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {!compact && scope === 'batch' && groups.length > 0 ? (
        <section className="compare-section">
          <div className="compare-head">
            <div>
              <h2>Batch comparison</h2>
              <p>
                Grouped by RPM and ball colour. Mean ± standard deviation across the plotted balls in each group
                {plotExcludedCount > 0 ? ` (${plotExcludedCount} excluded below)` : ''}.
              </p>
            </div>
            {activeBrief?.summary ? (
              <div className="compare-summary-chips">
                <span className="mini-stat">
                  <strong>{activeBrief.summary.videos_done}</strong> clips
                </span>
                <span className="mini-stat">
                  <strong>{activeBrief.summary.balls}</strong> balls
                </span>
                <span className="mini-stat">
                  <strong>{activeBrief.summary.rotation_balls}</strong> with spin
                </span>
              </div>
            ) : null}
          </div>
          <div className="compare-grid">
            {groups.map((g) => (
              <div key={g.key} className="compare-card">
                <div className="compare-card-head">
                  <span className="compare-title">
                    <i className="color-dot" style={{ background: ballColor(g.color) }} />
                    {num(g.rpm, 0)} rpm
                    <small>{g.color}</small>
                  </span>
                  <span className="compare-n">
                    {g.balls.length} ball{g.balls.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="compare-metric">
                  <span>Speed</span>
                  <strong>{g.speed} <em>m/s</em></strong>
                </div>
                <div className="compare-metric">
                  <span>Angle</span>
                  <strong>{g.angle}<em>°</em></strong>
                </div>
                <div className="compare-metric">
                  <span>Initial spin</span>
                  <strong>{g.spin === '—' ? '—' : g.spin} {g.spin !== '—' ? <em>rpm</em> : null}</strong>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div className="data-columns">
        <div className="data-col-left">
          <section className="card data-table-card">
            <div className="section-head">
              <div>
                <h2>Ball data</h2>
                <p>
                  Use <strong>Plot</strong> to include or exclude a ball from the KPIs, comparison cards and graphs. Click a row to inspect it.
                </p>
              </div>
              <div className="section-head-actions">
                {plotExcludedCount > 0 ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPlotExcluded(new Set())}>
                    Include all ({plotExcludedCount})
                  </button>
                ) : null}
                {plotExcludedCount > 0 ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPlotExcluded(new Set(filtered.map((b) => b.id)))}>
                    Exclude all
                  </button>
                ) : null}
              </div>
            </div>
            {filtered.length === 0 ? (
              <div className="table-empty">
                <SlidersHorizontal size={24} />
                <strong>No balls match these filters</strong>
                <p>Try clearing the RPM or colour selection, or switch between “This batch” and “All data”.</p>
              </div>
            ) : (
              <div className="data-table-scroll">
                <table className="ball-table">
                  <thead>
                    <tr>
                      <th className="plot-col" title="Include this ball in the KPIs, comparison cards and graphs">Plot</th>
                      <th>Ball</th>
                      <th className="num">
                        <SortHeader label="RPM" k="rpm" sort={sort} onSort={onSort} align="right" />
                      </th>
                      <th className="num">
                        <SortHeader label="Launch" k="launch_time_s" sort={sort} onSort={onSort} align="right" />
                      </th>
                      <th className="num">
                        <SortHeader label="Speed" k="speed_m_s" sort={sort} onSort={onSort} align="right" />
                      </th>
                      <th className="num">
                        <SortHeader label="Angle" k="angle_deg" sort={sort} onSort={onSort} align="right" />
                      </th>
                      <th className="num">
                        <SortHeader label="Spin start" k="initial_rotation_rpm" sort={sort} onSort={onSort} align="right" />
                      </th>
                      <th className="num col-opt">Spin apex</th>
                      <th>
                        <SortHeader label="Quality" k="confidence" sort={sort} onSort={onSort} />
                      </th>
                      <th className="col-opt">Flags</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((b) => (
                      <tr
                        key={b.id}
                        className={`${selectedBallId === b.id ? 'selected' : ''} ${plotExcluded.has(b.id) ? 'unplotted' : ''}`}
                        onClick={() => setSelectedBallId(selectedBallId === b.id ? null : b.id)}
                        title="Click to highlight this ball"
                      >
                        <td className="plot-col">
                          <button
                            type="button"
                            className={`plot-toggle ${plotExcluded.has(b.id) ? '' : 'on'}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              togglePlotBall(b.id)
                            }}
                            aria-pressed={!plotExcluded.has(b.id)}
                            aria-label={plotExcluded.has(b.id) ? `Include ${b.name} in plots` : `Exclude ${b.name} from plots`}
                            title={plotExcluded.has(b.id) ? 'Excluded from KPIs, comparison and graphs' : 'Included in KPIs, comparison and graphs'}
                          >
                            {plotExcluded.has(b.id) ? <Square size={14} /> : <Check size={14} />}
                          </button>
                        </td>
                        <td>
                          <div className="ball-cell">
                            <i className="color-dot" style={{ background: ballColor(b.color) }} />
                            <div>
                              <strong>{b.name}</strong>
                              <span>
                                {b.video_name}
                                {scope === 'all' ? ` · ${b.batch_name}` : ''}
                                {b.blurry ? ' · blurry' : ''}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="num">{num(b.rpm, 0)}</td>
                        <td className="num" title={`Original video offset: ${num(b.launch_offset_s, 3)} s (experiment time)`}>
                          {b.launch_time_s === null ? '—' : `${num(b.launch_time_s, 3)} s`}
                        </td>
                        <td className="num">
                          {b.speed_m_s === null ? '—' : `${num(b.speed_m_s, 2)}`}
                          <small> m/s</small>
                        </td>
                        <td className="num">
                          {b.angle_deg === null ? '—' : `${num(b.angle_deg, 1)}`}
                          <small>°</small>
                        </td>
                        <td className="num" title={b.initial_rotation_rpm === null ? 'Spin is only measured on blue balls with spin enabled' : `Rotation confidence: ${rotationConfidenceLabel(b.rotation_confidence)}`}>
                          {b.initial_rotation_rpm === null ? '—' : `${num(b.initial_rotation_rpm, 1)}`}
                          {b.initial_rotation_rpm !== null ? <small> rpm</small> : null}
                          {b.initial_rotation_rpm !== null && b.rotation_confidence < 0.4 ? <span className="low-conf-dot" title="Low spin confidence" /> : null}
                        </td>
                        <td className="num col-opt">
                          {b.peak_rotation_rpm === null ? '—' : `${num(b.peak_rotation_rpm, 1)}`}
                          {b.peak_rotation_rpm !== null ? <small> rpm</small> : null}
                        </td>
                        <td>
                          <span className={`quality-badge ${qualityClass(b.confidence)}`} title={`Confidence ${Math.round(b.confidence * 100)}%`}>
                            {qualityLabel(b.confidence)}
                          </span>
                        </td>
                        <td className="col-opt">
                          <FlagCell ball={b} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        <div className="data-col-right">
          <GraphBuilder
            balls={analysisBalls}
            totalCount={filtered.length}
            excludedCount={plotExcludedCount}
            onIncludeAll={() => setPlotExcluded(new Set())}
            selectedBallId={selectedBallId}
            onSelectBall={(b) => setSelectedBallId(b.id)}
          />
        </div>
      </div>
    </div>
  )
}

function speedRange(values: (number | null | undefined)[]): string {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return 'no launch speeds yet'
  return `${num(Math.min(...nums), 2)}–${num(Math.max(...nums), 2)} m/s range`
}

function angleRange(values: (number | null | undefined)[]): string {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return 'no launch angles yet'
  return `${num(Math.min(...nums), 1)}–${num(Math.max(...nums), 1)}° range`
}
