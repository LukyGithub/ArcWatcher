import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  Info,
  Layers,
  PlayCircle,
  RefreshCw,
  Ruler,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { api, errorMessage, type Ball, type ExplorePayload } from '../api'
import { useData } from '../store'
import {
  ALIGNMENT_LABELS,
  DEFAULT_TOGGLES,
  alignmentReferenceFrame,
  clampFrame,
  formatExperimentTime,
  type Alignment,
  type OverlayToggles,
} from '../explore'
import { ballColor, num } from '../format'
import { EmptyState, Segmented, Spinner } from '../components/ui'
import ExploreStage, { type ExploreStageHandle } from '../components/ExploreStage'
import DataPanel from '../components/DataPanel'

type SidebarTab = 'balls' | 'data'

const LAYER_LABELS: { key: keyof OverlayToggles; label: string; title: string }[] = [
  { key: 'trail', label: 'Trail', title: 'Draw each selected ball’s arc up to the current frame' },
  { key: 'arc', label: 'Fitted arc', title: 'Show the complete fitted parabolic arc for the tracked span' },
  { key: 'spin', label: 'Spin rings', title: 'Rotating rings use the measured ball spin (blue balls with spin enabled)' },
  { key: 'grid', label: '10 cm grid', title: 'Perspective-aware metric grid using the batch calibration' },
  { key: 'detections', label: 'Raw detections', title: 'Show the per-frame detection centres used in the fit' },
  { key: 'labels', label: 'Labels', title: 'Show ball numbers and spin values next to the markers' },
]

function LayerChip({
  label,
  title,
  active,
  onClick,
}: {
  label: string
  title: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={`layer-chip ${active ? 'active' : ''}`} title={title} onClick={onClick} aria-pressed={active}>
      <span className="layer-indicator" />
      {label}
    </button>
  )
}

export default function ExplorePage() {
  const { batches, loading: dataLoading } = useData()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const initialParams = useRef({
    batch: searchParams.get('batch'),
    shot: searchParams.get('shot'),
    ball: searchParams.get('ball'),
  })
  const [batchId, setBatchId] = useState<string | null>(initialParams.current.batch)
  const [shotId, setShotId] = useState<string | null>(initialParams.current.shot)
  const pendingFocusBall = useRef<string | null>(initialParams.current.ball)
  const [payload, setPayload] = useState<ExplorePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedBallIds, setSelectedBallIds] = useState<Set<string>>(new Set())
  const [toggles, setToggles] = useState<OverlayToggles>({ ...DEFAULT_TOGGLES })
  const [alignment, setAlignment] = useState<Alignment>('all-fired')
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('balls')
  const [initialFrame, setInitialFrame] = useState(0)
  const stageRef = useRef<ExploreStageHandle | null>(null)

  const doneBatches = useMemo(
    () => batches.filter((b) => b.status === 'done' && (b.shots || []).some((s) => s.status === 'done')),
    [batches],
  )
  const selectedBatch = useMemo(() => doneBatches.find((b) => b.id === batchId) || null, [doneBatches, batchId])
  const doneShots = useMemo(
    () => (selectedBatch?.shots || []).filter((s) => s.status === 'done'),
    [selectedBatch],
  )

  // Pick a valid batch / shot from the available completed results.
  useEffect(() => {
    if (!doneBatches.length) return
    if (!batchId || !doneBatches.some((b) => b.id === batchId)) {
      const pick =
        doneBatches.find((b) => b.id === initialParams.current.batch) || doneBatches[0]
      const firstShot =
        pick.shots?.find((s) => s.id === initialParams.current.shot && s.status === 'done') ||
        pick.shots?.find((s) => s.status === 'done')
      setBatchId(pick.id)
      setShotId(firstShot?.id || null)
    }
  }, [doneBatches, batchId])

  useEffect(() => {
    if (!selectedBatch) return
    if (!shotId || !doneShots.some((s) => s.id === shotId)) {
      setShotId(doneShots[0]?.id || null)
    }
  }, [selectedBatch, doneShots, shotId])

  // Fetch the selected shot.
  useEffect(() => {
    if (!shotId) {
      setPayload(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .getExplore(shotId)
      .then((p) => {
        if (cancelled) return
        setPayload(p)
        const focusId = pendingFocusBall.current
        pendingFocusBall.current = null
        if (focusId && p.balls.some((b) => b.id === focusId)) {
          setSelectedBallIds(new Set([focusId]))
          const b = p.balls.find((x) => x.id === focusId)
          setInitialFrame(clampFrame(b ? Math.round(b.launch_frame) : Math.round(p.first_launch_frame), p.frame_count))
        } else {
          setSelectedBallIds(new Set(p.balls.map((b) => b.id)))
          setInitialFrame(clampFrame(Math.round(p.first_launch_frame), p.frame_count))
        }
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(errorMessage(err))
        setPayload(null)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [shotId])

  // Keep the URL shareable.
  useEffect(() => {
    if (!batchId || !shotId) return
    if (searchParams.get('batch') !== batchId || searchParams.get('shot') !== shotId) {
      const next = new URLSearchParams(searchParams)
      next.set('batch', batchId)
      next.set('shot', shotId)
      next.delete('ball')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, shotId])

  const handleBatchChange = (id: string) => {
    const batch = doneBatches.find((b) => b.id === id)
    setBatchId(id)
    setShotId(batch?.shots?.find((s) => s.status === 'done')?.id || null)
    pendingFocusBall.current = null
    setSidebarTab('balls')
  }

  const handleShotChange = (id: string) => {
    setShotId(id)
    pendingFocusBall.current = null
  }

  const toggleBall = (id: string) => {
    setSelectedBallIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const jumpTo = (frame: number) => {
    stageRef.current?.seekTo(frame)
  }

  const jumpToApex = (b: Ball) => {
    const target = b.apex_frame ?? b.end_frame
    jumpTo(Math.min(target, b.end_frame))
  }

  const refresh = () => {
    if (shotId) {
      const id = shotId
      setShotId(null)
      window.setTimeout(() => setShotId(id), 0)
    }
  }

  if (dataLoading) {
    return (
      <div className="page">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
      </div>
    )
  }

  if (!doneBatches.length) {
    return (
      <div className="page">
        <EmptyState
          icon={<PlayCircle size={30} />}
          title="No processed clips to explore yet"
          action={<button type="button" className="btn btn-primary" onClick={() => navigate('/setup')}>Go to Setup</button>}
        >
          Upload your slow-motion clips, check the effective FPS and RPM values, and press Process. The videos, fitted trajectories and
          spin overlays will appear here for scrubbing.
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="page explore-page">
      <div className="explore-topbar card">
        <div className="explore-selectors">
          <label className="selector-field">
            <span>Batch</span>
            <div className="select-wrap">
              <select value={batchId || ''} onChange={(e) => handleBatchChange(e.target.value)}>
                {doneBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.ball_count} balls
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
          </label>
          <label className="selector-field">
            <span>Video</span>
            <div className="select-wrap">
              <select value={shotId || ''} onChange={(e) => handleShotChange(e.target.value)}>
                {doneShots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.video_name} · {s.settings.rpm} rpm {s.settings.ball_type}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
          </label>
          <label className="selector-field align-field">
            <span>
              Time zero
              <Info size={12} />
            </span>
            <div className="select-wrap">
              <select value={alignment} onChange={(e) => setAlignment(e.target.value as Alignment)}>
                {(Object.keys(ALIGNMENT_LABELS) as Alignment[]).map((a) => (
                  <option key={a} value={a}>
                    {ALIGNMENT_LABELS[a]}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
          </label>
        </div>
        <div className="explore-topbar-side">
          {payload ? (
            <span className="cal-reference" title="Calibration snapshot this batch was processed with">
              <Ruler size={13} /> {payload.calibration.name}
            </span>
          ) : null}
          <button
            type="button"
            className={`btn btn-sm ${sidebarTab === 'data' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSidebarTab('data')}
          >
            <Layers size={15} /> Data panel
          </button>
          <a
            className="btn btn-ghost btn-sm"
            href={payload ? `/data?batch=${encodeURIComponent(payload.batch.id)}` : '/data'}
            target="_blank"
            rel="noreferrer"
            title="Open the full Data lab in a new browser window"
          >
            <ExternalLink size={14} /> New window
          </a>
        </div>
      </div>

      <div className="explore-layout">
        <div className="explore-main">
          {error ? (
            <div className="card explore-error">
              <AlertTriangle size={22} />
              <div>
                <strong>Could not load this clip</strong>
                <p>{error}</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={refresh}>
                <RefreshCw size={14} /> Retry
              </button>
            </div>
          ) : loading || !payload ? (
            <div className="card explore-loading">
              <Spinner size={22} label="Loading clip and fitted trajectories…" />
            </div>
          ) : (
            <>
              <ExploreStage
                key={`${payload.shot.id}-${payload.frame_count}`}
                ref={stageRef}
                payload={payload}
                selectedIds={selectedBallIds}
                toggles={toggles}
                alignment={alignment}
                initialFrame={initialFrame}
              />
              <div className="stage-legend card">
                <div className="stage-legend-items">
                  <span>
                    <i className="legend-line blue" /> blue ball path
                  </span>
                  <span>
                    <i className="legend-line yellow" /> yellow ball path
                  </span>
                  <span>
                    <i className="legend-ring" /> fitted spin ring
                  </span>
                  <span>
                    <i className="legend-tick" /> launch marker
                  </span>
                  <span title="Hollow rings are raw observations after the fitted launch arc ends. They are shown for context and never used in the fit.">
                    <i className="legend-ghost" /> ghost (after fit)
                  </span>
                </div>
                <span className="stage-legend-note">
                  {payload.balls.length} tracked ball{payload.balls.length === 1 ? '' : 's'} · {payload.frame_count} source frames ·{' '}
                  {num(payload.effective_fps, 0)} fps effective capture
                </span>
              </div>
            </>
          )}
        </div>

        <aside className="explore-side card">
          <div className="side-tabs">
            <button
              type="button"
              className={sidebarTab === 'balls' ? 'active' : ''}
              onClick={() => setSidebarTab('balls')}
            >
              Balls &amp; overlays
            </button>
            <button
              type="button"
              className={sidebarTab === 'data' ? 'active' : ''}
              onClick={() => setSidebarTab('data')}
            >
              Data lab
            </button>
          </div>
          {sidebarTab === 'balls' ? (
            <div className="side-balls">
              <div className="side-section">
                <div className="side-section-head">
                  <h3>Overlay layers</h3>
                  <span className="muted small">{LAYER_LABELS.filter((l) => toggles[l.key]).length} on</span>
                </div>
                <div className="layer-grid">
                  {LAYER_LABELS.map((l) => (
                    <LayerChip
                      key={l.key}
                      label={l.label}
                      title={l.title}
                      active={toggles[l.key]}
                      onClick={() => setToggles((t) => ({ ...t, [l.key]: !t[l.key] }))}
                    />
                  ))}
                </div>
              </div>

              <div className="side-section balls-section">
                <div className="side-section-head">
                  <h3>
                    Balls in this clip
                    <small>
                      {payload ? `${selectedBallIds.size} of ${payload.balls.length} shown` : ''}
                    </small>
                  </h3>
                  {payload ? (
                    <div className="side-mini-actions">
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setSelectedBallIds(new Set(payload.balls.map((b) => b.id)))}
                      >
                        All
                      </button>
                      <button type="button" className="text-btn" onClick={() => setSelectedBallIds(new Set())}>
                        None
                      </button>
                    </div>
                  ) : null}
                </div>
                {payload ? (
                  <>
                    {payload.failed_tracks > 0 ? (
                      <div className="inline-warning">
                        <AlertTriangle size={14} /> {payload.failed_tracks} extra track{payload.failed_tracks === 1 ? '' : 's'} could not be fitted and
                        {payload.failed_tracks === 1 ? ' is' : ' are'} hidden.
                      </div>
                    ) : null}
                    <div className="ball-list">
                      {payload.balls.map((b) => {
                        const refFrame = alignmentReferenceFrame(alignment, payload.first_launch_frame, payload.last_launch_frame)
                        const launchRel = (b.launch_frame - refFrame) / Math.max(1, payload.effective_fps)
                        const isOn = selectedBallIds.has(b.id)
                        const flags = b.flags || []
                        return (
                          <div key={b.id} className={`ball-item ${isOn ? 'is-on' : ''}`}>
                            <div className="ball-item-main">
                              <button
                                type="button"
                                className="ball-item-toggle"
                                onClick={() => toggleBall(b.id)}
                                aria-pressed={isOn}
                                title={isOn ? 'Hide this ball’s overlay' : 'Show this ball’s overlay'}
                              >
                                <span className={`custom-check ${isOn ? 'checked' : ''}`}>{isOn ? <Check size={12} /> : null}</span>
                                <span className="ball-dot" style={{ background: ballColor(b.color) }} />
                                <span className="ball-item-name">{b.name}</span>
                              </button>
                              <span className="ball-launch-rel" title={`Launch time relative to the chosen zero (${ALIGNMENT_LABELS[alignment]}). Raw offset: ${num(b.launch_offset_s, 3)} s`}>
                                {formatExperimentTime(launchRel)}
                              </span>
                            </div>
                            <div className="ball-item-stats">
                              <span>
                                <strong>{b.speed_m_s === null ? '—' : num(b.speed_m_s, 2)}</strong> m/s
                              </span>
                              <span>
                                <strong>{b.angle_deg === null ? '—' : num(b.angle_deg, 1)}</strong>°
                              </span>
                              {b.initial_rotation_rpm !== null ? (
                                <span title={`Spin at launch ${num(b.initial_rotation_rpm, 1)} rpm, at apex ${num(b.peak_rotation_rpm, 1)} rpm · confidence ${Math.round(b.rotation_confidence * 100)}%`}>
                                  <strong>{num(b.initial_rotation_rpm, 0)}</strong> rpm spin
                                </span>
                              ) : (
                                <span className="muted">{b.rotation_available ? 'spin n/a' : 'no spin'}</span>
                              )}
                            </div>
                            <div className="ball-item-foot">
                              <div className="ball-jump">
                                <button type="button" className="text-btn" onClick={() => jumpTo(b.launch_frame)} title="Jump to this ball’s launch">
                                  Launch
                                </button>
                                <button type="button" className="text-btn" onClick={() => jumpToApex(b)} title="Jump to the fitted apex">
                                  Apex
                                </button>
                              </div>
                              {flags.length ? (
                                <span className="ball-flags" title={flags.join('\n')}>
                                  <AlertTriangle size={13} /> {flags.length}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                    {payload.balls.length > 0 && selectedBallIds.size === 0 ? (
                      <div className="inline-note">
                        <EyeOff size={14} /> All overlays are hidden. Select a ball above to bring its path and marker back.
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="side-placeholder">
                    <Film size={20} />
                    <span>Pick a clip to see its balls.</span>
                  </div>
                )}
              </div>

              <div className="side-section side-tips">
                <h3>How to read this</h3>
                <ul>
                  <li>
                    <strong>Time zero</strong> can be moved between “all fired”, “firing starts” and the raw video start. Launch offsets
                    on every ball update with it.
                  </li>
                  <li>
                    <strong>Trails</strong> fill in as you scrub; the dashed fitted arc shows the whole tracked span. At any frame with a
                    real detection, the marker ring is placed on that detection rather than on the fitted curve.
                  </li>
                  <li>
                    Balls from one clip are fitted through a <strong>fixed shared launch position</strong> taken from the earliest detected
                    positions of the tracked balls.
                  </li>
                  <li>
                    <strong>Spin rings</strong> rotate at the fitted ball spin in slow-motion time. Only blue balls with spin enabled are
                    measured.
                  </li>
                  <li>
                    Tracks stop at the ground or at a merge/interaction gap, so a fitted arc may end before the ball leaves the picture.
                    Hollow rings and dotted lines are raw observations after that point — context only, never part of the fit.
                  </li>
                </ul>
              </div>
            </div>
          ) : (
            <div className="side-data">
              {payload ? (
                <>
                  <div className="side-data-intro">
                    <div>
                      <h3>Compare while you scrub</h3>
                      <p>The Data lab is live beside the video. It opens on this batch; switch to “All data” to pool every finished batch.</p>
                    </div>
                    <button type="button" className="icon-btn subtle" onClick={() => setSidebarTab('balls')} title="Back to ball selection">
                      <X size={16} />
                    </button>
                  </div>
                  <DataPanel initialBatchId={payload.batch.id} compact />
                </>
              ) : (
                <div className="side-placeholder">
                  <Film size={20} />
                  <span>Load a clip to see its data.</span>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
