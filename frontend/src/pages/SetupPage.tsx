import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Eye,
  Film,
  FolderOpen,
  Loader2,
  Play,
  RotateCw,
  Ruler,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react'
import { api, errorMessage, type Batch, type Calibration, type Video } from '../api'
import { useData, useToast } from '../store'
import { EmptyState, Modal, PageTitle, Pill, Segmented, Spinner, Toggle } from '../components/ui'
import {
  ballColor,
  ballCountLabel,
  duration,
  fileSize,
  fps as fmtFps,
  gravityVerdict,
  num,
  qualityLabel,
  shortTime,
  signedFixed,
} from '../format'

function defaultBatchName(): string {
  const now = new Date()
  return `${now.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} run`
}

function calibrationSummaryText(cal: Calibration): string {
  const d = cal.data
  if (d.perspective?.enabled) {
    const rms = d.perspective.rms_px
    const rmsLabel = rms === null || rms === undefined ? '' : ` · RMS ${rms < 0.005 ? '0.00' : rms.toFixed(2)} px`
    return `Planar perspective · ${d.perspective.anchors.length} anchors${rmsLabel}`
  }
  return `${num(d.horizontal.px_per_cm_at_ref * 10, 1)} px / 10 cm at x=${Math.round(d.x_ref_px)} · ${num(
    d.vertical.px_per_cm_at_ref * 10,
    1,
  )} px / 10 cm vertical`
}

function VideoMetaLine({ video }: { video: Video }) {
  return (
    <div className="video-meta-line">
      <span>
        {video.width}×{video.height}
      </span>
      <span className="dot-sep">·</span>
      <span>{fmtFps(video.container_fps)} fps playback</span>
      <span className="dot-sep">·</span>
      <span>{video.frame_count} frames</span>
      <span className="dot-sep">·</span>
      <span>{fileSize(video.file_size)}</span>
    </div>
  )
}

function PreviewModal({ video, onClose }: { video: Video | null; onClose: () => void }) {
  if (!video) return null
  const factor = video.effective_fps > 0 ? video.effective_fps / Math.max(1, video.container_fps) : null
  return (
    <Modal
      open={Boolean(video)}
      title={video.filename}
      subtitle={<VideoMetaLine video={video} />}
      onClose={onClose}
      width={1020}
    >
      <div className="preview-player">
        {video.proxy_status === 'ready' ? (
          <video
            key={`${video.id}-${video.updated_at}`}
            src={`${video.proxy_url}?v=${encodeURIComponent(video.updated_at)}`}
            controls
            playsInline
            preload="metadata"
          />
        ) : video.proxy_status === 'failed' ? (
          <div className="preview-failed">
            <AlertTriangle size={22} />
            <div>
              <strong>Preview could not be prepared.</strong>
              <p>{video.proxy_error || 'The original file may use a codec the browser cannot play.'}</p>
            </div>
          </div>
        ) : (
          <div className="preview-loading">
            <Spinner size={22} />
            <span>Preparing a browser-friendly preview…</span>
          </div>
        )}
      </div>
      <div className="preview-facts">
        <div>
          <span>Effective capture FPS</span>
          <strong>{fmtFps(video.effective_fps)} fps</strong>
        </div>
        <div>
          <span>Slow-motion factor</span>
          <strong>{factor ? `×${factor.toFixed(2)}` : '—'}</strong>
        </div>
        <div>
          <span>RPM</span>
          <strong>{num(video.rpm, 0)}</strong>
        </div>
        <div>
          <span>Ball type</span>
          <strong style={{ textTransform: 'capitalize' }}>{video.ball_type}</strong>
        </div>
        <div>
          <span>Process</span>
          <strong>
            {video.process_trajectory ? 'Trajectory' : 'No trajectory'}
            {video.process_rotation && video.ball_type !== 'yellow' ? ' + spin' : ''}
          </strong>
        </div>
      </div>
      <p className="preview-note">
        Effective FPS is the real frame rate at which the slow-motion clip was captured; analysis uses it for time. The
        playback rate above is only what the container reports.
      </p>
    </Modal>
  )
}

interface VideoRowProps {
  video: Video
  processedBatch?: string | null
  onPatch: (id: string, changes: Record<string, unknown>) => Promise<void>
  onPreview: (v: Video) => void
  onDelete: (v: Video) => void
  deleteBlocked?: boolean
  busy: boolean
}

function VideoRow({ video, processedBatch, onPatch, onPreview, onDelete, deleteBlocked, busy }: VideoRowProps) {
  const [fpsText, setFpsText] = useState(String(video.effective_fps ?? ''))
  const [rpmText, setRpmText] = useState(video.rpm ? String(video.rpm) : '')
  useEffect(() => setFpsText(String(video.effective_fps ?? '')), [video.effective_fps])
  useEffect(() => setRpmText(video.rpm ? String(video.rpm) : ''), [video.rpm])

  const commitFps = () => {
    const value = Number(fpsText)
    if (!Number.isFinite(value) || value <= 0 || value > 5000) {
      setFpsText(String(video.effective_fps))
      return
    }
    if (value !== video.effective_fps) void onPatch(video.id, { effective_fps: value })
  }
  const commitRpm = () => {
    const value = rpmText === '' ? 0 : Number(rpmText)
    if (!Number.isFinite(value) || value < 0) {
      setRpmText(video.rpm ? String(video.rpm) : '')
      return
    }
    if (value !== video.rpm) void onPatch(video.id, { rpm: value })
  }
  const ballType = video.ball_type
  const spinDisabled = ballType === 'yellow'

  return (
    <tr className={`video-row ${video.selected ? 'is-selected' : ''} ${busy ? 'is-busy' : ''}`}>
      <td className="col-check">
        <label className="check-wrap" title="Include this video in the next batch">
          <input
            type="checkbox"
            checked={video.selected}
            onChange={(e) => void onPatch(video.id, { selected: e.target.checked })}
          />
          <span className="custom-check">
            <Check size={12} />
          </span>
        </label>
      </td>
      <td className="col-video">
        <div className="video-cell">
          <button type="button" className="thumb-btn" onClick={() => onPreview(video)} title="Preview video">
            <img src={video.thumbnail_url} alt="" loading="lazy" />
            <span className="thumb-play">
              <Play size={16} fill="currentColor" />
            </span>
            {video.proxy_status === 'pending' ? <span className="thumb-pending" title="Preparing preview" /> : null}
          </button>
          <div className="video-info">
            <div className="video-name-row">
              <button type="button" className="linklike video-name" onClick={() => onPreview(video)} title="Preview video">
                {video.filename}
              </button>
              {processedBatch ? (
                <Pill tone="good" title={`Processed in ${processedBatch}`}>
                  Processed
                </Pill>
              ) : null}
              {video.blurry ? <Pill tone="warn">Blur flagged</Pill> : null}
            </div>
            <VideoMetaLine video={video} />
            {video.proxy_status === 'failed' ? (
              <div className="row-warning" title={video.proxy_error || undefined}>
                <AlertTriangle size={12} /> Preview unavailable — analysis still uses the original file
              </div>
            ) : null}
          </div>
        </div>
      </td>
      <td className="col-fps">
        <div className="input-with-suffix" title="Effective capture FPS — the real frame rate of the slow-motion recording, not playback">
          <input
            type="number"
            min={1}
            max={5000}
            step={1}
            value={fpsText}
            onChange={(e) => setFpsText(e.target.value)}
            onBlur={commitFps}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label={`Effective FPS for ${video.filename}`}
          />
          <span>fps</span>
        </div>
      </td>
      <td className="col-rpm">
        <div className="input-with-suffix" title="RPM associated with this clip">
          <input
            type="number"
            min={0}
            step={1}
            value={rpmText}
            placeholder="—"
            onChange={(e) => setRpmText(e.target.value)}
            onBlur={commitRpm}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label={`RPM for ${video.filename}`}
          />
          <span>rpm</span>
        </div>
      </td>
      <td className="col-type">
        <select
          value={ballType}
          onChange={(e) => void onPatch(video.id, { ball_type: e.target.value })}
          aria-label={`Ball type for ${video.filename}`}
        >
          <option value="blue">Blue</option>
          <option value="yellow">Yellow</option>
          <option value="mixed">Mixed</option>
        </select>
      </td>
      <td className="col-toggle" title="Fit the parabolic trajectory and launch data">
        <Toggle
          checked={video.process_trajectory}
          onChange={(v) => void onPatch(video.id, { process_trajectory: v })}
          label={`Process trajectory for ${video.filename}`}
        />
      </td>
      <td
        className="col-toggle"
        title={spinDisabled ? 'Ball spin is only measured for blue balls' : 'Measure spin with translation-compensated optical flow (blue only)'}
      >
        <Toggle
          checked={video.process_rotation && !spinDisabled}
          disabled={spinDisabled}
          onChange={(v) => void onPatch(video.id, { process_rotation: v })}
          label={`Process spin for ${video.filename}`}
        />
      </td>
      <td className="col-toggle" title="Marks the clip as blurry. Processing adapts automatically; this flag is kept with the results.">
        <Toggle
          checked={video.blurry}
          onChange={(v) => void onPatch(video.id, { blurry: v })}
          label={`Blurred for ${video.filename}`}
        />
      </td>
      <td className="col-actions">
        <div className="video-row-actions">
          <button type="button" className="icon-btn" title="Preview video" onClick={() => onPreview(video)}>
            <Eye size={17} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm danger video-remove"
            title={
              deleteBlocked
                ? 'Wait for the active batch using this clip to finish before removing it'
                : `Remove ${video.filename} from the library`
            }
            aria-label={`Remove ${video.filename} from the library`}
            onClick={() => onDelete(video)}
            disabled={busy || deleteBlocked}
          >
            <Trash2 size={14} /> Remove
          </button>
        </div>
      </td>
    </tr>
  )
}

function StatusIcon({ status }: { status: string }) {
  if (status === 'done') return <CheckCircle2 size={15} className="status-icon done" />
  if (status === 'failed') return <AlertTriangle size={15} className="status-icon failed" />
  if (status === 'processing') return <Loader2 size={15} className="spin status-icon working" />
  return <span className="status-queued-dot" />
}

function BatchProgressCard({
  batch,
  onDelete,
}: {
  batch: Batch
  onDelete: (b: Batch) => void
}) {
  const navigate = useNavigate()
  const [expanded, setExpanded] = useState(batch.status !== 'done')
  const done = batch.status === 'done'
  const failed = batch.status === 'failed'
  const active = batch.status === 'queued' || batch.status === 'processing'
  const summary = batch.summary
  const g = gravityVerdict(summary?.gravity_mean_m_s2)
  useEffect(() => {
    if (active) setExpanded(true)
    if (done) setExpanded(false)
  }, [active, done])
  const firstShot = batch.shots?.find((s) => s.status === 'done')
  const exploreUrl = firstShot ? `/explore?batch=${batch.id}&shot=${firstShot.id}` : `/explore?batch=${batch.id}`
  return (
    <section className={`card batch-card ${active ? 'is-active' : ''} ${failed ? 'is-failed' : ''}`}>
      <div className="batch-card-head">
        <div className="batch-card-title">
          <div className={`batch-state-icon ${active ? 'working' : done ? 'done' : 'failed'}`}>
            {active ? <Loader2 size={20} className="spin" /> : failed ? <AlertTriangle size={20} /> : <CheckCircle2 size={20} />}
          </div>
          <div>
            <div className="batch-kicker">
              {active ? 'Processing batch' : done ? 'Latest batch' : 'Batch failed'}
              <span className="dot-sep">·</span>
              {shortTime(batch.created_at)}
            </div>
            <h3>{batch.name}</h3>
          </div>
        </div>
        <div className="batch-card-actions">
          {active ? <Pill tone="blue">{Math.round((batch.progress || 0) * 100)}%</Pill> : null}
          {done && summary ? <Pill tone={g.tone === 'muted' ? 'neutral' : g.tone}>{g.label}</Pill> : null}
          {batch.shots?.length ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded((e) => !e)}>
              {expanded ? 'Hide clips' : 'Show clips'}
              <ChevronRight size={14} className={expanded ? 'rotate-90' : ''} />
            </button>
          ) : null}
          {!active ? (
            <button
              type="button"
              className="icon-btn subtle"
              title="Delete this batch"
              onClick={() => {
                if (window.confirm(`Delete batch “${batch.name}”? Its results will disappear from Explore and Data lab.`)) {
                  onDelete(batch)
                }
              }}
            >
              <Trash2 size={16} />
            </button>
          ) : null}
        </div>
      </div>
      <div className="progress-track" aria-hidden="true">
        <div
          className={`progress-fill ${failed ? 'failed' : ''}`}
          style={{ width: `${Math.max(3, Math.min(100, (batch.progress || 0) * 100))}%` }}
        />
      </div>
      <div className="batch-card-meta">
        <span>
          {active ? `${batch.stage || 'Working'}` : done ? `${summary?.videos_done ?? batch.video_count}/${batch.video_count} clips · ${ballCountLabel(summary?.balls ?? batch.ball_count ?? 0)}` : batch.error || 'Processing failed'}
        </span>
        {active && batch.message ? <span className="muted">{batch.message}</span> : null}
        {done && summary?.videos_failed ? <span className="warn-text">{summary.videos_failed} failed</span> : null}
      </div>
      {done ? (
        <div className="batch-result-row">
          <div className="batch-stats">
            <div>
              <span>Balls fitted</span>
              <strong>{summary?.balls ?? batch.ball_count ?? 0}</strong>
            </div>
            <div>
              <span>Blue / yellow</span>
              <strong>
                {summary?.blue_balls ?? 0} / {summary?.yellow_balls ?? 0}
              </strong>
            </div>
            <div>
              <span>Spin measured</span>
              <strong>{summary?.rotation_balls ?? 0}</strong>
            </div>
            <div>
              <span>Gravity check</span>
              <strong>
                {summary?.gravity_mean_m_s2 ? `${num(summary.gravity_mean_m_s2, 2)} m/s²` : '—'}
                {summary?.gravity_relative_error_pct !== null && summary?.gravity_relative_error_pct !== undefined ? (
                  <small> ({signedFixed(summary.gravity_relative_error_pct, 1)}%)</small>
                ) : null}
              </strong>
            </div>
          </div>
          <div className="batch-links">
            <button type="button" className="btn btn-primary" onClick={() => navigate(exploreUrl)}>
              Explore <ArrowRight size={15} />
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => navigate(`/data?batch=${batch.id}`)}>
              Data lab
            </button>
          </div>
        </div>
      ) : null}
      {expanded && batch.shots?.length ? (
        <div className="shot-list">
          {batch.shots.map((s) => (
            <div key={s.id} className="shot-row">
              <StatusIcon status={s.status} />
              <span className="shot-name">{s.video_name}</span>
              <span className="shot-settings">
                {num(s.settings.rpm, 0)} rpm · {s.settings.ball_type}
                {s.settings.process_rotation ? ' · spin' : ''}
              </span>
              <span className="shot-stage">{s.error || s.stage || s.status}</span>
              <div className="shot-progress">
                <div style={{ width: `${Math.round((s.progress || 0) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function BatchHistoryCard({ batches, onDelete }: { batches: Batch[]; onDelete: (b: Batch) => void }) {
  const navigate = useNavigate()
  if (!batches.length) return null
  const confirmDelete = (b: Batch) => {
    if (window.confirm(`Delete batch “${b.name}”? Its results will disappear from Explore and Data lab. Videos and calibration profiles stay.`)) {
      onDelete(b)
    }
  }
  return (
    <section className="card batch-history-card">
      <div className="section-head">
        <div>
          <h2>Batch history</h2>
          <p>Every processed batch, newest first. Open one again for comparison, or delete runs you no longer need.</p>
        </div>
        <span className="muted">
          {batches.length} batch{batches.length === 1 ? '' : 'es'}
        </span>
      </div>
      <div className="batch-history-list">
        {batches.map((b) => {
          const active = b.status === 'queued' || b.status === 'processing'
          const done = b.status === 'done'
          const failed = b.status === 'failed'
          const firstShot = b.shots?.find((s) => s.status === 'done') || b.shots?.[0]
          const exploreUrl = firstShot ? `/explore?batch=${b.id}&shot=${firstShot.id}` : `/explore?batch=${b.id}`
          const summary = b.summary
          return (
            <div key={b.id} className={`batch-history-row ${active ? 'is-active' : ''} ${failed ? 'is-failed' : ''}`}>
              <div className="batch-history-main">
                <span className={`batch-history-status ${active ? 'working' : done ? 'done' : 'failed'}`}>
                  {active ? <Loader2 size={15} className="spin" /> : failed ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                </span>
                <div>
                  <strong>{b.name}</strong>
                  <span>
                    {shortTime(b.created_at)} ·{' '}
                    {active
                      ? `${Math.round((b.progress || 0) * 100)}% · ${b.stage || 'queued'}`
                      : done
                        ? `${summary?.videos_done ?? b.video_count}/${b.video_count} clips · ${ballCountLabel(summary?.balls ?? b.ball_count ?? 0)}`
                        : b.error || 'Processing failed'}
                  </span>
                </div>
              </div>
              <div className="batch-history-actions">
                {done ? (
                  <>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(exploreUrl)}>
                      Explore
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(`/data?batch=${b.id}`)}>
                      Data lab
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm danger" onClick={() => confirmDelete(b)}>
                      <Trash2 size={14} /> Delete
                    </button>
                  </>
                ) : !active ? (
                  <button type="button" className="btn btn-ghost btn-sm danger" onClick={() => confirmDelete(b)}>
                    <Trash2 size={14} /> Delete
                  </button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default function SetupPage() {
  const { videos, calibrations, batches, samples, loading, refreshVideos, refreshBatches, refreshSamples } = useData()
  const { toast } = useToast()
  const navigate = useNavigate()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [batchName, setBatchName] = useState(defaultBatchName)
  const [calibrationId, setCalibrationId] = useState<number | null>(null)
  const [previewVideo, setPreviewVideo] = useState<Video | null>(null)
  const [uploading, setUploading] = useState<{ done: number; total: number; current: string } | null>(null)
  const [importing, setImporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const [starting, setStarting] = useState(false)
  const [showIssueList, setShowIssueList] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    if (calibrationId === null && calibrations.length) {
      const def = calibrations.find((c) => c.is_default) || calibrations[0]
      setCalibrationId(def.id)
    }
    if (calibrationId !== null && !calibrations.some((c) => c.id === calibrationId)) {
      const def = calibrations.find((c) => c.is_default) || calibrations[0]
      setCalibrationId(def ? def.id : null)
    }
  }, [calibrations, calibrationId])
  useEffect(() => {
    if (previewVideo) {
      const fresh = videos.find((v) => v.id === previewVideo.id)
      if (fresh) setPreviewVideo(fresh)
    }
  }, [videos, previewVideo])

  const selectedCalibration = calibrations.find((c) => c.id === calibrationId) || calibrations[0] || null
  const newSamples = samples.filter((s) => !s.imported)
  const selectedVideos = useMemo(() => videos.filter((v) => v.selected), [videos])
  const latestBatch = batches[0] || null

  const issues = useMemo(() => {
    const list: string[] = []
    for (const v of selectedVideos) {
      if (!(v.rpm > 0)) list.push(`${v.filename}: RPM is missing`)
      if (!(v.effective_fps > 0)) list.push(`${v.filename}: effective FPS is missing`)
      if (!v.process_trajectory && !(v.process_rotation && v.ball_type !== 'yellow')) {
        list.push(`${v.filename}: enable trajectory or spin`)
      }
    }
    return list
  }, [selectedVideos])

  const processedMap = useMemo(() => {
    const map: Record<string, string> = {}
    const done = batches.filter((b) => b.status === 'done')
    for (const b of done) {
      for (const s of b.shots || []) {
        if (s.status === 'done' && s.video_id) map[s.video_id] = map[s.video_id] || b.name
      }
    }
    return map
  }, [batches])

  const activeVideoIds = useMemo(() => {
    const ids = new Set<string>()
    for (const b of batches) {
      if (b.status !== 'queued' && b.status !== 'processing') continue
      for (const s of b.shots || []) {
        if (s.video_id) ids.add(s.video_id)
      }
    }
    return ids
  }, [batches])

  const patchVideo = useCallback(
    async (id: string, changes: Record<string, unknown>) => {
      setBusyIds((prev) => new Set(prev).add(id))
      try {
        await api.patchVideo(id, changes)
        await refreshVideos()
      } catch (err) {
        toast(errorMessage(err), 'error')
        await refreshVideos().catch(() => undefined)
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }
    },
    [refreshVideos, toast],
  )

  const bulkUpdate = useCallback(
    async (changes: Record<string, unknown>, ids: string[]) => {
      if (!ids.length) return
      try {
        await api.bulkUpdateVideos(ids, changes)
        await refreshVideos()
      } catch (err) {
        toast(errorMessage(err), 'error')
        await refreshVideos().catch(() => undefined)
      }
    },
    [refreshVideos, toast],
  )

  const handleFiles = useCallback(
    async (files: File[]) => {
      const list = files.filter((f) => /\.(mp4|m4v|mov|webm|mkv)$/i.test(f.name) || f.type.startsWith('video/'))
      if (!list.length) {
        toast('Choose MP4 or other video files to upload', 'error')
        return
      }
      setUploading({ done: 0, total: list.length, current: list[0].name })
      let ok = 0
      const errors: string[] = []
      for (let i = 0; i < list.length; i++) {
        setUploading({ done: i, total: list.length, current: list[i].name })
        try {
          const res = await api.uploadVideos([list[i]])
          ok += res.uploaded.length
          for (const e of res.errors) errors.push(`${e.filename}: ${e.error}`)
        } catch (err) {
          errors.push(`${list[i].name}: ${errorMessage(err)}`)
        }
      }
      setUploading(null)
      await Promise.all([refreshVideos().catch(() => undefined), refreshSamples().catch(() => undefined)])
      if (ok) toast(`Added ${ok} video${ok === 1 ? '' : 's'} to the library`, 'success')
      if (errors.length) toast(errors.slice(0, 2).join(' · '), 'error')
    },
    [refreshSamples, refreshVideos, toast],
  )

  const handleImportSamples = useCallback(async () => {
    setImporting(true)
    try {
      const res = await api.importSamples()
      await Promise.all([refreshVideos(), refreshSamples(), refreshBatches()])
      if (res.imported.length) toast(`Imported ${res.imported.length} sample clip${res.imported.length === 1 ? '' : 's'}`, 'success')
      else if (res.skipped.length) toast('All sample clips are already in the library', 'info')
      if (res.errors.length) toast(res.errors[0].filename + ': ' + res.errors[0].error, 'error')
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setImporting(false)
    }
  }, [refreshBatches, refreshSamples, refreshVideos, toast])

  const handleProcess = useCallback(async () => {
    if (issues.length) {
      setShowIssueList(true)
      toast(issues[0], 'error')
      return
    }
    if (!selectedVideos.length) {
      toast('Select at least one video to process', 'error')
      return
    }
    setStarting(true)
    try {
      const res = await api.createBatch({
        name: batchName.trim() || undefined,
        video_ids: selectedVideos.map((v) => v.id),
        calibration_id: selectedCalibration?.id ?? null,
      })
      await refreshBatches()
      toast(`Batch “${res.batch.name}” is processing`, 'success')
      setBatchName(defaultBatchName())
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setStarting(false)
    }
  }, [batchName, issues, refreshBatches, selectedCalibration, selectedVideos, toast])

  const handleDeleteBatch = useCallback(
    async (b: Batch) => {
      try {
        await api.deleteBatch(b.id)
        await refreshBatches()
        toast('Batch deleted', 'success')
      } catch (err) {
        toast(errorMessage(err), 'error')
      }
    },
    [refreshBatches, toast],
  )

  const handleDeleteVideo = useCallback(
    async (video: Video) => {
      if (activeVideoIds.has(video.id)) {
        toast('Wait for the active batch using this clip to finish before removing it', 'error')
        return
      }
      const referencing = calibrations.filter((c) => c.data.reference_video_id === video.id).map((c) => c.name)
      const cleanup =
        video.source_kind === 'sample'
          ? 'The sample file stays in the project folder and can be re-imported.'
          : 'The uploaded original and its generated previews will be deleted.'
      const referenceNote = referencing.length
        ? ` It is the reference clip for calibration ${referencing.length === 1 ? 'profile' : 'profiles'} ${referencing
            .map((name) => `“${name}”`)
            .join(', ')}; choose a new reference there.`
        : ''
      if (
        !window.confirm(
          `Remove “${video.filename}” from the library? Existing batch results are kept. ${cleanup}${referenceNote}`,
        )
      ) {
        return
      }
      setBusyIds((prev) => new Set(prev).add(video.id))
      try {
        await api.deleteVideo(video.id)
        if (previewVideo?.id === video.id) setPreviewVideo(null)
        await Promise.all([refreshVideos(), refreshSamples()])
        toast('Video removed from the library', 'success')
      } catch (err) {
        toast(errorMessage(err), 'error')
        await Promise.all([refreshVideos().catch(() => undefined), refreshSamples().catch(() => undefined)])
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev)
          next.delete(video.id)
          return next
        })
      }
    },
    [activeVideoIds, calibrations, previewVideo, refreshSamples, refreshVideos, toast],
  )

  if (loading) {
    return (
      <div className="page">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
      </div>
    )
  }

  return (
    <div className="page">
      <PageTitle
        eyebrow="Setup"
        title="From clips to curves."
        subtitle="Drop in slow-motion launches, tell ArcWatcher how each clip was captured, then run a batch. Ball tracking, launch speed and angle, and blue-ball spin are handled automatically."
        actions={
          selectedCalibration ? (
            <button type="button" className="cal-chip" onClick={() => navigate('/calibration')} title="Open calibration">
              <span className="cal-chip-icon">
                <Ruler size={17} />
              </span>
              <span>
                <small>Calibration</small>
                <strong>{selectedCalibration.name}</strong>
              </span>
              <ChevronRight size={16} />
            </button>
          ) : null
        }
      />

      <div className="setup-grid">
        <section className="card upload-card">
          <div className="card-heading">
            <div className="card-icon blue">
              <UploadCloud size={19} />
            </div>
            <div>
              <h2>1 · Add videos</h2>
              <p>MP4 clips recorded with the same camera rig work best.</p>
            </div>
          </div>
          <div
            className={`dropzone ${dragOver ? 'is-drag' : ''} ${uploading ? 'is-busy' : ''}`}
            onDragEnter={(e) => {
              e.preventDefault()
              dragDepth.current += 1
              setDragOver(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              dragDepth.current -= 1
              if (dragDepth.current <= 0) {
                dragDepth.current = 0
                setDragOver(false)
              }
            }}
            onDrop={(e) => {
              e.preventDefault()
              dragDepth.current = 0
              setDragOver(false)
              if (uploading) return
              void handleFiles(Array.from(e.dataTransfer.files || []))
            }}
          >
            {uploading ? (
              <>
                <div className="dropzone-icon working">
                  <Loader2 size={25} className="spin" />
                </div>
                <strong>
                  Uploading {uploading.done + 1} of {uploading.total}…
                </strong>
                <span className="dropzone-hint truncate">{uploading.current}</span>
                <div className="upload-bar">
                  <div style={{ width: `${(uploading.done / uploading.total) * 100}%` }} />
                </div>
              </>
            ) : (
              <>
                <div className="dropzone-icon">
                  <UploadCloud size={25} />
                </div>
                <strong>
                  Drop videos here <span className="muted">or</span>
                </strong>
                <button type="button" className="btn btn-secondary" onClick={() => fileInputRef.current?.click()}>
                  <FolderOpen size={16} /> Browse files
                </button>
                <span className="dropzone-hint">MP4, MOV, M4V or WebM · multiple files welcome · previews are generated locally</span>
              </>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm,.mkv"
              multiple
              hidden
              onChange={(e) => {
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                void handleFiles(files)
              }}
            />
          </div>
          {samples.length > 0 ? (
            <div className="sample-import-row">
              <div className="sample-import-copy">
                <Sparkles size={15} />
                <span>
                  {newSamples.length > 0
                    ? `${newSamples.length} sample clip${newSamples.length === 1 ? '' : 's'} found in the project folder`
                    : 'All sample clips are in your library'}
                </span>
              </div>
              {newSamples.length > 0 ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleImportSamples()} disabled={importing}>
                  {importing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {importing ? 'Importing…' : 'Import samples'}
                </button>
              ) : (
                <CheckCircle2 size={16} className="sample-done" />
              )}
            </div>
          ) : null}
          <div className="upload-footnote">
            <Zap size={13} />
            <span>
              Your files stay on this machine. Browser previews are H.264 proxies generated automatically, so even HEVC phone clips
              are easy to scrub.
            </span>
          </div>
        </section>

        <section className="card run-card">
          <div className="card-heading">
            <div className="card-icon yellow">
              <Activity size={19} />
            </div>
            <div>
              <h2>2 · Run the batch</h2>
              <p>Every selected clip is tracked independently. Up to four balls are followed per clip.</p>
            </div>
          </div>
          <div className="run-form">
            <label className="field">
              <span>Batch name</span>
              <input
                type="text"
                value={batchName}
                onChange={(e) => setBatchName(e.target.value)}
                placeholder="e.g. 130–210 rpm comparison"
                maxLength={80}
              />
            </label>
            <label className="field">
              <span>Calibration</span>
              <select
                value={calibrationId ?? ''}
                onChange={(e) => setCalibrationId(Number(e.target.value))}
                disabled={!calibrations.length}
              >
                {calibrations.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.is_default ? ' · default' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selectedCalibration ? (
            <div className="cal-summary-line">
              <Ruler size={14} />
              <span>{calibrationSummaryText(selectedCalibration)}</span>
            </div>
          ) : (
            <div className="inline-warning">
              <AlertTriangle size={14} />
              <span>No calibration profile exists yet.</span>
            </div>
          )}
          <div className="run-summary">
            <div className="run-count">
              <strong>{selectedVideos.length}</strong>
              <span>of {videos.length} videos selected</span>
            </div>
            <div className="run-modes">
              {(() => {
                const fit = selectedVideos.filter((v) => v.process_trajectory).length
                const spin = selectedVideos.filter((v) => v.process_trajectory === true || v.process_rotation).filter((v) => v.process_rotation && v.ball_type !== 'yellow').length
                return (
                  <>
                    <Pill tone={fit ? 'blue' : 'neutral'}>{fit} trajectory</Pill>
                    <Pill tone={spin ? 'violet' : 'neutral'}>{spin} spin</Pill>
                  </>
                )
              })()}
            </div>
          </div>
          {issues.length > 0 && selectedVideos.length > 0 ? (
            <div className="issue-box">
              <button type="button" className="issue-head" onClick={() => setShowIssueList((s) => !s)}>
                <AlertTriangle size={15} />
                <span>
                  {issues.length} thing{issues.length === 1 ? '' : 's'} need attention before processing
                </span>
                <ChevronRight size={15} className={showIssueList ? 'rotate-90' : ''} />
              </button>
              {showIssueList ? (
                <ul>
                  {issues.slice(0, 6).map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-primary btn-run"
            disabled={!selectedVideos.length || Boolean(uploading) || starting || issues.length > 0 || !selectedCalibration}
            onClick={() => void handleProcess()}
          >
            {starting ? <Loader2 size={18} className="spin" /> : <Play size={18} fill="currentColor" />}
            {starting ? 'Starting batch…' : `Process ${selectedVideos.length} video${selectedVideos.length === 1 ? '' : 's'}`}
            {!starting && selectedVideos.length > 0 ? <ArrowRight size={17} /> : null}
          </button>
          <p className="run-hint">
            <CircleHelp size={13} /> Processing runs in the background. You can switch to Explore or Data lab while it works; results appear
            as soon as the batch finishes.
          </p>
        </section>
      </div>

      {latestBatch ? <BatchProgressCard batch={latestBatch} onDelete={(b) => void handleDeleteBatch(b)} /> : null}
      <BatchHistoryCard batches={batches} onDelete={(b) => void handleDeleteBatch(b)} />

      <section className="card library-card">
        <div className="library-head">
          <div>
            <h2>Videos</h2>
            <p>
              {videos.length === 0
                ? 'Nothing here yet — upload clips or import the samples above.'
                : `${videos.length} clip${videos.length === 1 ? '' : 's'} in your library. Edit the capture settings directly in the table. Removing a clip keeps its finished batch results.`}
            </p>
          </div>
          <div className="library-tools">
            {videos.length > 0 ? (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void bulkUpdate({ effective_fps: 120 }, selectedVideos.map((v) => v.id))}
                  disabled={!selectedVideos.length}
                  title="Set effective capture FPS to 120 for all selected videos"
                >
                  <RotateCw size={14} /> Set 120 fps
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void bulkUpdate({ selected: false }, selectedVideos.map((v) => v.id))}
                  disabled={!selectedVideos.length}
                  title="Deselect all videos"
                >
                  <X size={14} /> Deselect
                </button>
              </>
            ) : null}
          </div>
        </div>

        {videos.length === 0 ? (
          <EmptyState icon={<Film size={28} />} title="Your library is empty">
            Upload your slow-motion MP4s above. If the clips live in the project folder, use “Import samples” to add them instantly.
          </EmptyState>
        ) : (
          <div className="library-scroll">
            <table className="video-table">
              <thead>
                <tr>
                  <th className="col-check">
                    <label className="check-wrap" title="Select or deselect all videos">
                      <input
                        type="checkbox"
                        checked={videos.every((v) => v.selected)}
                        ref={(el) => {
                          if (el) el.indeterminate = videos.some((v) => v.selected) && !videos.every((v) => v.selected)
                        }}
                        onChange={(e) => void bulkUpdate({ selected: e.target.checked }, videos.map((v) => v.id))}
                      />
                      <span className="custom-check">
                        <Check size={12} />
                      </span>
                    </label>
                  </th>
                  <th>Video</th>
                  <th title="Effective capture FPS — real frame rate, not playback">FPS</th>
                  <th>RPM</th>
                  <th>Ball type</th>
                  <th title="Fit parabolic trajectory and launch data">Fit</th>
                  <th title="Optical-flow ball spin (blue balls only)">Spin</th>
                  <th title="Mark clip as blurry">Blur</th>
                  <th className="col-actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {videos.map((v) => (
                  <VideoRow
                    key={v.id}
                    video={v}
                    processedBatch={processedMap[v.id]}
                    onPatch={patchVideo}
                    onPreview={setPreviewVideo}
                    onDelete={(video) => void handleDeleteVideo(video)}
                    deleteBlocked={activeVideoIds.has(v.id)}
                    busy={busyIds.has(v.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <PreviewModal video={previewVideo} onClose={() => setPreviewVideo(null)} />
    </div>
  )
}
