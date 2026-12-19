import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Hand,
  Info,
  Maximize,
  Pencil,
  Plus,
  RefreshCw,
  Ruler,
  Save,
  ScanLine,
  SlidersHorizontal,
  Star,
  Target,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  api,
  errorMessage,
  type Calibration,
  type CalibrationData,
  type CalibrationMedia,
  type Gauge,
  type LensSolution,
  type PerspectiveAnchor,
  type Video,
} from '../api'
import { useData, useToast } from '../store'
import { PageTitle, Pill, Spinner, Toggle } from '../components/ui'
import { defaultGauge, localScales, metricToPixel, perspectiveActive, pixelToMetric, sampleGridLines, type Pt } from '../calibration'
import { num } from '../format'

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

type ToolMode = 'gauges' | 'lens' | 'perspective' | 'rectangle' | 'pan'
type DragState =
  | { kind: 'endpoint'; gaugeId: string; endpoint: 'x1' | 'y1' | 'x2' | 'y2' }
  | { kind: 'move'; gaugeId: string; start: Pt; origin: Gauge }
  | { kind: 'anchor'; index: number; start: Pt; origin: Pt }
  | null

interface EnhanceSettings {
  contrast: number
  saturation: number
  sharpness: number
  definition: number
}

const DEFAULT_ENHANCE: EnhanceSettings = { contrast: 100, saturation: 100, sharpness: 0, definition: 0 }

function rmsText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value < 0.005 ? '0.00' : value.toFixed(2)
}

function nextProfileName(baseName: string, calibrations: Calibration[]): string {
  const root = (baseName || 'Calibration').replace(/\s+copy(?:\s+\d+)?$/i, '').trim() || 'Calibration'
  const taken = new Set(calibrations.map((c) => c.name.trim().toLowerCase()))
  let candidate = `${root} copy`
  let n = 2
  while (taken.has(candidate.toLowerCase())) candidate = `${root} copy ${n++}`
  return candidate
}

function unsharpKernel(size: number, amount: number): number[] {
  const n = size * size
  const center = Math.floor(n / 2)
  const out = Array.from({ length: n }, (_, i) => (i === center ? 1 + (n - 1) * amount : -amount))
  return out
}

function NumField({
  value,
  onChange,
  step = 1,
  min,
  max,
  suffix,
  label,
  disabled,
  hint,
}: {
  value: number
  onChange: (value: number) => void
  step?: number
  min?: number
  max?: number
  suffix?: string
  label: string
  disabled?: boolean
  hint?: string
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => {
    setText(Number.isFinite(value) ? String(Math.round(value * 1e6) / 1e6) : '')
  }, [value])
  const commit = () => {
    const parsed = Number(text)
    if (!Number.isFinite(parsed)) {
      setText(String(value))
      return
    }
    let next = parsed
    if (min !== undefined) next = Math.max(min, next)
    if (max !== undefined) next = Math.min(max, next)
    if (next !== value) onChange(next)
    else setText(String(value))
  }
  return (
    <label className="field" title={hint}>
      <span>{label}</span>
      <div className="input-with-suffix">
        <input
          type="number"
          value={text}
          step={step}
          min={min}
          max={max}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {suffix ? <span>{suffix}</span> : null}
      </div>
    </label>
  )
}

function CompactNumInput({
  value,
  onChange,
  step = 0.1,
  ariaLabel,
}: {
  value: number
  onChange: (value: number) => void
  step?: number
  ariaLabel?: string
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => {
    setText(Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '')
  }, [value])
  const commit = () => {
    const parsed = Number(text)
    if (!Number.isFinite(parsed)) {
      setText(String(value))
      return
    }
    if (parsed !== value) onChange(parsed)
  }
  return (
    <input
      type="number"
      step={step}
      value={text}
      aria-label={ariaLabel}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

function GaugeSummary({ gauge }: { gauge: Gauge }) {
  const lengthPx = Math.hypot(gauge.x2 - gauge.x1, gauge.y2 - gauge.y1)
  const pxPerCm = gauge.length_cm > 0 ? lengthPx / gauge.length_cm : NaN
  return (
    <span className="gauge-summary">
      {num(lengthPx, 1)} px · {num(pxPerCm, 2)} px/cm
    </span>
  )
}

function ProfileBar({
  active,
  draft,
  dirty,
  saving,
  isNew,
  onNameChange,
  onSave,
  onNew,
  onMakeDefault,
  onDelete,
  onSelect,
  onReset,
  calibrations,
  selectResetKey,
}: {
  active: Calibration
  draft: CalibrationData
  dirty: boolean
  saving: boolean
  isNew: boolean
  onNameChange: (name: string) => void
  onSave: () => void
  onNew: () => void
  onMakeDefault: () => void
  onDelete: () => void
  onSelect: (id: number) => void
  onReset: () => void
  calibrations: Calibration[]
  selectResetKey: number
}) {
  const renaming = !isNew && draft.name.trim() !== '' && draft.name.trim() !== active.name
  return (
    <section className={`card profile-bar ${isNew ? 'is-new-profile' : ''}`}>
      <div className="profile-bar-left">
        <div className="card-icon blue">
          <Ruler size={19} />
        </div>
        <label className="field profile-select-field">
          <span>Calibration profile</span>
          <select
            key={selectResetKey}
            value={isNew ? '__new__' : String(active.id)}
            onChange={(e) => {
              if (e.target.value === '__new__') return
              onSelect(Number(e.target.value))
            }}
          >
            {isNew ? (
              <option value="__new__" disabled>
                New profile (unsaved)
              </option>
            ) : null}
            {calibrations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.is_default ? ' · default' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field profile-name-field">
          <span>Profile name</span>
          <input type="text" value={draft.name} onChange={(e) => onNameChange(e.target.value)} maxLength={80} />
        </label>
        <div className="profile-flags">
          {!isNew && active.is_default ? <Pill tone="blue">Default</Pill> : null}
          {isNew ? (
            <Pill tone="warn">Not saved</Pill>
          ) : dirty ? (
            <Pill tone="warn">Unsaved changes</Pill>
          ) : (
            <Pill tone="good">Saved</Pill>
          )}
        </div>
      </div>
      <div className="profile-bar-actions">
        {!isNew ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onNew}
            title="Start a new profile using the current settings. Existing profiles stay untouched until you press Create profile."
          >
            <Plus size={14} /> New profile
          </button>
        ) : null}
        {!isNew && !active.is_default ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onMakeDefault} title="Use this profile by default for new batches">
            <Star size={14} /> Make default
          </button>
        ) : null}
        {!isNew && !active.is_default ? (
          <button type="button" className="btn btn-ghost btn-sm danger" onClick={onDelete} title="Delete this profile">
            <Trash2 size={14} /> Delete
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onReset}
          disabled={!dirty}
          title={isNew ? 'Discard this new profile' : 'Discard unsaved changes'}
        >
          <RefreshCw size={14} /> {isNew ? 'Discard new' : 'Reset'}
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={onSave}
          disabled={!dirty || saving}
          title={isNew ? 'Create this new profile' : 'Save changes to this profile'}
        >
          {saving ? <Spinner size={14} /> : <Save size={14} />}
          {isNew ? 'Create profile' : 'Save profile'}
        </button>
      </div>
      <div className={`profile-mode ${isNew ? 'is-new' : ''}`}>
        {isNew ? <Plus size={14} /> : <Pencil size={14} />}
        <span>
          {isNew ? (
            <>
              New profile — <strong>Create profile</strong> adds it separately; existing profiles are untouched.
            </>
          ) : renaming ? (
            <>
              Editing existing profile — <strong>Save profile</strong> renames this profile. Use <strong>New profile</strong> to
              create a separate one.
            </>
          ) : (
            <>
              Editing existing profile — <strong>Save profile</strong> updates this profile.
            </>
          )}
        </span>
      </div>
    </section>
  )
}

function GaugeToolbarButton({
  children,
  active,
  onClick,
  title,
  disabled,
}: {
  children: React.ReactNode
  active?: boolean
  onClick: () => void
  title?: string
  disabled?: boolean
}) {
  return (
    <button type="button" className={`tool-btn ${active ? 'active' : ''}`} onClick={onClick} title={title} disabled={disabled}>
      {children}
    </button>
  )
}

export default function CalibrationPage() {
  const { calibrations, videos, refreshCalibrations } = useData()
  const { toast } = useToast()
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [draft, setDraft] = useState<CalibrationData | null>(null)
  const [source, setSource] = useState<Calibration | null>(null)
  const [dirty, setDirty] = useState(false)
  const [isNewProfile, setIsNewProfile] = useState(false)
  const [profileSelectKey, setProfileSelectKey] = useState(0)
  const [gaugeDirty, setGaugeDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [toolMode, setToolMode] = useState<ToolMode>('gauges')
  const [selectedGauge, setSelectedGauge] = useState<string | null>(null)
  const [selectedAnchor, setSelectedAnchor] = useState<number | null>(null)
  const [refVideoId, setRefVideoId] = useState<string | null>(null)
  const [refMediaId, setRefMediaId] = useState<string | null>(null)
  const [refFrame, setRefFrame] = useState(0)
  const [lensPoints, setLensPoints] = useState<number[][]>([])
  const [lensSolution, setLensSolution] = useState<LensSolution | null>(null)
  const [lensBusy, setLensBusy] = useState(false)
  const [perspectiveBusy, setPerspectiveBusy] = useState(false)
  const [perspectiveDirty, setPerspectiveDirty] = useState(false)
  const [showWarpGrid, setShowWarpGrid] = useState(true)
  const [rectWidth, setRectWidth] = useState(100)
  const [rectHeight, setRectHeight] = useState(50)
  const [mediaList, setMediaList] = useState<CalibrationMedia[]>([])
  const [mediaBusy, setMediaBusy] = useState(false)
  const [frameError, setFrameError] = useState(false)
  const [stageWidth, setStageWidth] = useState(900)
  const [dragging, setDragging] = useState(false)
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
  const [enhance, setEnhance] = useState<EnhanceSettings>(DEFAULT_ENHANCE)
  const [showEnhance, setShowEnhance] = useState(false)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragRef = useRef<DragState>(null)
  const panDragRef = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(null)
  const mediaInputRef = useRef<HTMLInputElement | null>(null)

  const loadDraft = useCallback((cal: Calibration) => {
    const copy = clone(cal.data)
    if (!copy.perspective) {
      copy.perspective = { enabled: false, anchors: [], matrix: null, rms_px: null }
    }
    if (copy.perspective.anchors == null) copy.perspective.anchors = []
    copy.reference_media_id = copy.reference_media_id ?? null
    setDraft(copy)
    setSource(cal)
    setDirty(false)
    setIsNewProfile(false)
    setGaugeDirty(false)
    setSelectedGauge(null)
    setSelectedAnchor(null)
    setPerspectiveDirty(false)
    setShowWarpGrid(true)
    setToolMode('gauges')
    setLensSolution(null)
    setLensPoints(copy.lens_reference_points || [])
    setView({ zoom: 1, x: 0, y: 0 })
    setEnhance(DEFAULT_ENHANCE)
    setShowEnhance(false)
  }, [])

  const loadMedia = useCallback(async () => {
    try {
      const res = await api.listCalibrationMedia()
      setMediaList(res.media)
      return res.media
    } catch (err) {
      toast(errorMessage(err), 'error')
      return []
    }
  }, [toast])

  useEffect(() => {
    void loadMedia()
  }, [loadMedia])

  useEffect(() => {
    if (selectedId === null && calibrations.length) {
      const def = calibrations.find((c) => c.is_default) || calibrations[0]
      setSelectedId(def.id)
    }
  }, [calibrations, selectedId])

  useEffect(() => {
    if (selectedId === null) return
    const cal = calibrations.find((c) => c.id === selectedId)
    if (!cal) return
    loadDraft(cal)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  const active = selectedId !== null ? calibrations.find((c) => c.id === selectedId) || null : null
  const displaySource = source || active

  // Choose a reference frame whenever the profile, source library or media list changes.
  useEffect(() => {
    if (!draft) return
    const pick = (vid: string | null) => videos.find((v) => v.id === vid) || null
    let vid: Video | null = pick(draft.reference_video_id)
    let media: CalibrationMedia | null = draft.reference_media_id
      ? mediaList.find((m) => m.id === draft.reference_media_id) || null
      : null
    if (!vid && !media) {
      vid = videos.find((v) => v.width === draft.image_width && v.height === draft.image_height) || videos[0] || null
      if (!vid) media = mediaList[0] || null
    }
    setRefVideoId(vid ? vid.id : null)
    setRefMediaId(media ? media.id : null)
    const count = media?.frame_count ?? vid?.frame_count ?? 1
    setRefFrame(Math.min(Math.max(0, draft.reference_frame || 0), Math.max(0, count - 1)))
    setFrameError(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.name, draft?.reference_video_id, draft?.reference_media_id, selectedId, videos, mediaList])

  const refVideo = videos.find((v) => v.id === refVideoId) || null
  const refMedia = mediaList.find((m) => m.id === refMediaId) || null
  const refIsImage = refMedia?.kind === 'image'
  const refFrameCount = refMedia?.frame_count ?? refVideo?.frame_count ?? 1
  const refWidth = refMedia?.width ?? refVideo?.width ?? draft?.image_width ?? 3840
  const refHeight = refMedia?.height ?? refVideo?.height ?? draft?.image_height ?? 2160
  const refName = refMedia?.filename ?? refVideo?.filename ?? 'Reference frame'
  const frameSrc = refMedia
    ? `${refMedia.frame_url}${refMedia.kind === 'video' ? `?frame=${refFrame}` : ''}`
    : refVideo
      ? `${refVideo.frame_url}?frame=${refFrame}`
      : null
  const imageW = draft?.image_width ?? 3840
  const imageH = draft?.image_height ?? 2160

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w) setStageWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [draft !== null])

  const pxPerCssPx = draft && stageWidth > 0 ? imageW / stageWidth : 1
  const dimsMismatch = Boolean(frameSrc && draft && (refWidth !== draft.image_width || refHeight !== draft.image_height))

  // Vector previews of the solved homography.  These are memoised so zooming and
  // panning do not regenerate the world grid on every pointer move.
  const warpGrid = useMemo(
    () => (draft && showWarpGrid && perspectiveActive(draft) ? sampleGridLines(draft, 10) : []),
    [draft, showWarpGrid],
  )
  const axisArrows = useMemo(() => {
    if (!draft || !perspectiveActive(draft)) return null
    const start = { x: draft.image_width / 2, y: draft.image_height / 2 }
    const base = pixelToMetric(draft, start)
    const xEnd = metricToPixel(draft, { X: base.X + 10, Y: base.Y })
    const yEnd = metricToPixel(draft, { X: base.X, Y: base.Y + 10 })
    return { start, xEnd, yEnd }
  }, [draft])

  const markDirty = () => setDirty(true)

  const zoomAtClient = useCallback((factor: number, clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    setView((v) => {
      const zoom = Math.max(1, Math.min(12, v.zoom * factor))
      if (Math.abs(zoom - v.zoom) < 1e-6) return v
      const ux = (sx - v.x) / v.zoom
      const uy = (sy - v.y) / v.zoom
      return { zoom, x: sx - ux * zoom, y: sy - uy * zoom }
    })
  }, [])

  const zoomBy = (factor: number) => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (rect) zoomAtClient(factor, rect.left + rect.width / 2, rect.top + rect.height / 2)
  }

  useEffect(() => {
    const el = stageRef.current
    if (!el || !frameSrc) return
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      zoomAtClient(event.deltaY < 0 ? 1.16 : 1 / 1.16, event.clientX, event.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [frameSrc, zoomAtClient])

  const updateGauge = (id: string, patch: Partial<Gauge>) => {
    setDraft((d) => (d ? { ...d, gauges: d.gauges.map((g) => (g.id === id ? { ...g, ...patch } : g)) } : d))
    setDirty(true)
    setGaugeDirty(true)
  }

  const addGauge = (type: 'horizontal' | 'vertical') => {
    if (!draft) return
    const g = defaultGauge(draft, type, draft.gauges.length)
    setDraft({ ...draft, gauges: [...draft.gauges, g] })
    setSelectedGauge(g.id)
    setDirty(true)
    setGaugeDirty(true)
    setToolMode('gauges')
  }

  const removeGauge = (id: string) => {
    setDraft((d) => (d ? { ...d, gauges: d.gauges.filter((g) => g.id !== id) } : d))
    if (selectedGauge === id) setSelectedGauge(null)
    setDirty(true)
    setGaugeDirty(true)
  }

  const toDraftPoint = useCallback((clientX: number, clientY: number): Pt => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || !draft) return { x: 0, y: 0 }
    const scale = draft.image_width / rect.width
    const baseX = (clientX - rect.left) * scale
    const baseY = (clientY - rect.top) * (draft.image_height / rect.height)
    return {
      x: (baseX - view.x * scale) / view.zoom,
      y: (baseY - view.y * (draft.image_height / rect.height)) / view.zoom,
    }
  }, [draft, view.x, view.y, view.zoom])

  const addAnchorAt = (p: Pt, worldOverride?: { wx: number; wy: number }): number | null => {
    if (!draft) return null
    if (draft.perspective.anchors.length >= 24) {
      toast('A maximum of 24 perspective anchors is enough for one plane', 'error')
      return null
    }
    const world = worldOverride ?? (() => {
      const metric = pixelToMetric(draft, p)
      return { wx: metric.X, wy: metric.Y }
    })()
    const anchor: PerspectiveAnchor = { wx: world.wx, wy: world.wy, x: p.x, y: p.y }
    setDraft({
      ...draft,
      perspective: { ...draft.perspective, anchors: [...draft.perspective.anchors, anchor] },
    })
    setSelectedAnchor(draft.perspective.anchors.length)
    setSelectedGauge(null)
    setPerspectiveDirty(true)
    setDirty(true)
    return draft.perspective.anchors.length
  }

  const updateAnchor = (index: number, patch: Partial<PerspectiveAnchor>) => {
    setDraft((d) => {
      if (!d) return d
      return {
        ...d,
        perspective: {
          ...d.perspective,
          anchors: d.perspective.anchors.map((a, i) => (i === index ? { ...a, ...patch } : a)),
        },
      }
    })
    setPerspectiveDirty(true)
    setDirty(true)
  }

  const removeAnchor = (index: number) => {
    setDraft((d) => {
      if (!d) return d
      return {
        ...d,
        perspective: { ...d.perspective, anchors: d.perspective.anchors.filter((_, i) => i !== index) },
      }
    })
    setSelectedAnchor((cur) => (cur === index ? null : cur !== null && cur > index ? cur - 1 : cur))
    setPerspectiveDirty(true)
    setDirty(true)
  }

  const clearAnchors = () => {
    if (!draft) return
    if (draft.perspective.anchors.length && !window.confirm('Remove all perspective anchors and disable the solved perspective?')) return
    setDraft({
      ...draft,
      perspective: { ...draft.perspective, anchors: [], enabled: false, matrix: null, rms_px: null },
    })
    setSelectedAnchor(null)
    setPerspectiveDirty(false)
    setDirty(true)
    setToolMode('perspective')
  }

  const startRectangle = () => {
    if (!draft) return
    if (!(rectWidth > 0) || !(rectHeight > 0)) {
      toast('Enter a positive rectangle width and height', 'error')
      return
    }
    if (draft.perspective.anchors.length && !window.confirm('Replace the current perspective anchors with four new rectangle corners?')) return
    setDraft({
      ...draft,
      perspective: { ...draft.perspective, anchors: [], enabled: false, matrix: null, rms_px: null },
    })
    setSelectedAnchor(null)
    setPerspectiveDirty(false)
    setDirty(true)
    setToolMode('rectangle')
    setLensSolution(null)
  }

  const updateRectDimensions = (patch: { width?: number; height?: number }) => {
    const w = patch.width ?? rectWidth
    const h = patch.height ?? rectHeight
    if (patch.width !== undefined) setRectWidth(patch.width)
    if (patch.height !== undefined) setRectHeight(patch.height)
    if (draft && toolMode === 'rectangle' && draft.perspective.anchors.length > 0 && w > 0 && h > 0) {
      const corners = [
        { wx: 0, wy: 0 },
        { wx: w, wy: 0 },
        { wx: w, wy: h },
        { wx: 0, wy: h },
      ]
      setDraft({
        ...draft,
        perspective: {
          ...draft.perspective,
          anchors: draft.perspective.anchors.map((a, i) => (i < 4 ? { ...a, ...corners[i] } : a)),
        },
      })
      setPerspectiveDirty(true)
      setDirty(true)
    }
  }

  const onSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return
    if (toolMode === 'pan') {
      panDragRef.current = { clientX: e.clientX, clientY: e.clientY, x: view.x, y: view.y }
      setDragging(true)
      try {
        svgRef.current?.setPointerCapture(e.pointerId)
      } catch {
        // ignore
      }
      return
    }
    if (toolMode === 'lens') {
      if (lensPoints.length >= 14) return
      const p = toDraftPoint(e.clientX, e.clientY)
      setLensPoints((pts) => [...pts, [p.x, p.y]])
      setLensSolution(null)
      return
    }
    if (toolMode === 'rectangle') {
      const idx = draft.perspective.anchors.length
      const corners = [
        { wx: 0, wy: 0 },
        { wx: rectWidth, wy: 0 },
        { wx: rectWidth, wy: rectHeight },
        { wx: 0, wy: rectHeight },
      ]
      if (idx >= 4) {
        setToolMode('perspective')
        return
      }
      const added = addAnchorAt(toDraftPoint(e.clientX, e.clientY), corners[idx])
      if (added !== null && idx === 3) {
        setToolMode('perspective')
        toast('Rectangle corners placed — press Solve perspective', 'info')
      }
      return
    }
    if (toolMode === 'perspective') {
      addAnchorAt(toDraftPoint(e.clientX, e.clientY))
      return
    }
    if (!(e.target as Element).closest('[data-gauge]')) setSelectedGauge(null)
  }

  const onSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return
    if (panDragRef.current) {
      const ref = panDragRef.current
      setView((v) => ({ ...v, x: ref.x + (e.clientX - ref.clientX), y: ref.y + (e.clientY - ref.clientY) }))
      return
    }
    if (!dragRef.current) return
    const p = toDraftPoint(e.clientX, e.clientY)
    const drag = dragRef.current
    if (drag.kind === 'anchor') {
      const dx = p.x - drag.start.x
      const dy = p.y - drag.start.y
      updateAnchor(drag.index, { x: drag.origin.x + dx, y: drag.origin.y + dy })
    } else if (drag.kind === 'endpoint') {
      const g = draft.gauges.find((x) => x.id === drag.gaugeId)
      if (!g) return
      let patch: Partial<Gauge> = {}
      if (drag.endpoint === 'x1') patch = { x1: p.x, ...(g.type === 'horizontal' ? { y1: g.y2 } : {}) }
      if (drag.endpoint === 'x2') patch = { x2: p.x, ...(g.type === 'horizontal' ? { y2: g.y1 } : {}) }
      if (drag.endpoint === 'y1') patch = { y1: p.y, ...(g.type === 'vertical' ? { x1: g.x2 } : {}) }
      if (drag.endpoint === 'y2') patch = { y2: p.y, ...(g.type === 'vertical' ? { x2: g.x1 } : {}) }
      if (g.type === 'horizontal') {
        if (drag.endpoint === 'x1') patch.y1 = g.y2
        if (drag.endpoint === 'x2') patch.y2 = g.y1
      } else {
        if (drag.endpoint === 'y1') patch.x1 = g.x2
        if (drag.endpoint === 'y2') patch.x2 = g.x1
      }
      updateGauge(g.id, patch)
    } else {
      const dx = p.x - drag.start.x
      const dy = p.y - drag.start.y
      updateGauge(drag.gaugeId, {
        x1: drag.origin.x1 + dx, x2: drag.origin.x2 + dx, y1: drag.origin.y1 + dy, y2: drag.origin.y2 + dy,
      })
    }
  }

  const beginDrag = (e: React.PointerEvent<SVGElement>, drag: Exclude<DragState, null>) => {
    e.stopPropagation()
    dragRef.current = drag
    setDragging(true)
    try {
      svgRef.current?.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }
  }

  const endDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current && !panDragRef.current) return
    dragRef.current = null
    panDragRef.current = null
    setDragging(false)
    try {
      svgRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
  }

  const onGaugePointer = (e: React.PointerEvent<SVGGElement>, g: Gauge, part: 'p1' | 'p2' | 'line') => {
    e.stopPropagation()
    setSelectedGauge(g.id)
    if (toolMode !== 'gauges') return
    if (part === 'p1') beginDrag(e, { kind: 'endpoint', gaugeId: g.id, endpoint: g.type === 'horizontal' ? 'x1' : 'y1' })
    else if (part === 'p2') beginDrag(e, { kind: 'endpoint', gaugeId: g.id, endpoint: g.type === 'horizontal' ? 'x2' : 'y2' })
    else beginDrag(e, { kind: 'move', gaugeId: g.id, start: toDraftPoint(e.clientX, e.clientY), origin: g })
  }

  const onAnchorPointer = (e: React.PointerEvent<SVGGElement>, index: number) => {
    e.stopPropagation()
    setSelectedAnchor(index)
    if (toolMode !== 'perspective' && toolMode !== 'rectangle') return
    const a = draft?.perspective.anchors[index]
    if (!a) return
    beginDrag(e, {
      kind: 'anchor',
      index,
      start: toDraftPoint(e.clientX, e.clientY),
      origin: { x: a.x, y: a.y },
    })
  }

  const handleFitGauges = async () => {
    if (!draft) return
    if (!draft.gauges.length) {
      toast('Add at least one horizontal or vertical gauge first', 'error')
      return
    }
    try {
      const res = await api.solveGauges(draft, draft.gauges)
      setDraft({
        ...res.data,
        name: draft.name,
        reference_video_id: draft.reference_video_id,
        reference_media_id: draft.reference_media_id,
        reference_frame: draft.reference_frame,
        notes: draft.notes,
        lens_reference_points: draft.lens_reference_points,
      })
      setDirty(true)
      setGaugeDirty(false)
      toast('Scale models fitted from gauges', 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    }
  }

  const handleSolveLens = async () => {
    if (!draft) return
    if (lensPoints.length < 3) {
      toast('Click at least three points along a known straight edge', 'error')
      return
    }
    setLensBusy(true)
    try {
      const res = await api.solveLens({ ...draft, radial_k1: 0 }, lensPoints)
      setLensSolution(res)
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setLensBusy(false)
    }
  }

  const applyLensSolution = async () => {
    if (!draft || !lensSolution) return
    const k1 = lensSolution.k1
    let next: CalibrationData = { ...draft, radial_k1: k1, lens_reference_points: lensPoints }
    if (perspectiveActive(draft) && draft.perspective.anchors.length >= 4) {
      try {
        const res = await api.solvePerspective(next, next.perspective.anchors)
        next = {
          ...res.data,
          name: draft.name,
          notes: draft.notes,
          reference_video_id: draft.reference_video_id,
          reference_media_id: draft.reference_media_id,
          reference_frame: draft.reference_frame,
          lens_reference_points: lensPoints,
        }
        setPerspectiveDirty(false)
      } catch (err) {
        toast(`Lens k1 changed, but perspective could not be re-solved: ${errorMessage(err)}`, 'error')
      }
    } else if (perspectiveActive(draft)) {
      setPerspectiveDirty(true)
    }
    setDraft(next)
    setDirty(true)
    setLensSolution(null)
    setToolMode('gauges')
    toast(`Lens correction applied (k1 = ${num(k1, 4)})`, 'success')
  }

  const handleSolvePerspective = async () => {
    if (!draft) return
    if (draft.perspective.anchors.length < 4) {
      toast('Mark at least four anchor points on the image', 'error')
      return
    }
    setPerspectiveBusy(true)
    try {
      const res = await api.solvePerspective(draft, draft.perspective.anchors)
      setDraft({
        ...res.data,
        name: draft.name,
        notes: draft.notes,
        reference_video_id: draft.reference_video_id,
        reference_media_id: draft.reference_media_id,
        reference_frame: draft.reference_frame,
        lens_reference_points: draft.lens_reference_points,
      })
      setPerspectiveDirty(false)
      setDirty(true)
      setToolMode('perspective')
      toast(`Planar perspective solved · RMS ${rmsText(res.data.perspective.rms_px)} px`, 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setPerspectiveBusy(false)
    }
  }

  const disablePerspective = () => {
    if (!draft) return
    setDraft({
      ...draft,
      perspective: { ...draft.perspective, enabled: false, matrix: null, rms_px: null },
    })
    setPerspectiveDirty(false)
    setDirty(true)
    setToolMode('gauges')
    toast('Planar perspective disabled; scale model is active again', 'info')
  }

  const handleSave = async () => {
    if (!draft || !active) return
    if (!isNewProfile && source && source.id !== selectedId) {
      // The selector moved but the draft for the new selection has not loaded yet.
      // Refuse rather than writing one profile's data over another.
      toast('That profile is still loading — wait a moment and press Save again', 'error')
      return
    }
    const invalid = validateDraft(draft)
    if (invalid) {
      toast(invalid, 'error')
      return
    }
    const wasNew = isNewProfile
    const name = draft.name.trim() || (wasNew ? 'New calibration' : active.name)
    const editingId = source?.id ?? active.id
    const duplicateName = calibrations.some(
      (c) => (wasNew || c.id !== editingId) && c.name.trim().toLowerCase() === name.toLowerCase(),
    )
    if (duplicateName) {
      toast('Another calibration profile already uses that name. Choose a unique name.', 'error')
      return
    }
    setSaving(true)
    try {
      const dataToSave: CalibrationData = {
        ...draft,
        name,
        reference_video_id: refVideoId ?? null,
        reference_media_id: refMediaId ?? null,
        reference_frame: refFrame,
      }
      const res = wasNew
        ? await api.createCalibration({ name, data: dataToSave })
        : await api.updateCalibration(source?.id ?? active.id, { name, data: dataToSave })
      const saved = res.calibration
      setDraft(clone(saved.data))
      setSource(saved)
      setDirty(false)
      setIsNewProfile(false)
      setGaugeDirty(false)
      setPerspectiveDirty(false)
      await refreshCalibrations()
      if (wasNew) setSelectedId(saved.id)
      toast(wasNew ? 'New calibration profile created' : 'Calibration profile saved', 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleNewProfile = () => {
    if (!draft || !active || isNewProfile) return
    if (dirty && !window.confirm('Start a new profile from the current settings? The existing profile stays at its last saved state.')) {
      return
    }
    setDraft({ ...clone(draft), name: nextProfileName(draft.name || active.name, calibrations) })
    setIsNewProfile(true)
    setDirty(true)
  }

  const handleSelectProfile = (id: number) => {
    const cal = calibrations.find((c) => c.id === id)
    if (!cal) return
    if (isNewProfile || dirty) {
      const message = isNewProfile
        ? 'Discard this new profile and switch to the selected profile?'
        : 'Discard unsaved changes and switch to the selected profile?'
      if (!window.confirm(message)) {
        // The native select already changed its visible value; remount it with the current one.
        setProfileSelectKey((value) => value + 1)
        return
      }
    }
    setIsNewProfile(false)
    setSelectedId(id)
    loadDraft(cal)
  }

  const handleMakeDefault = async () => {
    if (!active || isNewProfile) return
    try {
      const res = await api.updateCalibration(active.id, { is_default: true })
      setSource(res.calibration)
      await refreshCalibrations()
      toast(`${res.calibration.name} is now the default profile`, 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    }
  }

  const handleDelete = async () => {
    if (!active || active.is_default || isNewProfile) return
    if (!window.confirm(`Delete calibration profile “${active.name}”? Existing batches keep their own snapshot.`)) return
    try {
      await api.deleteCalibration(active.id)
      await refreshCalibrations()
      setSelectedId(null)
      toast('Profile deleted', 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    }
  }

  const handleReset = () => {
    if (isNewProfile) {
      if (active || displaySource) {
        loadDraft(active || displaySource!)
        toast('New profile discarded', 'info')
      }
      return
    }
    if (displaySource) {
      loadDraft(displaySource)
      toast('Unsaved changes discarded', 'info')
    }
  }

  const handleRefVideo = (id: string) => {
    const v = videos.find((x) => x.id === id)
    if (!v || !draft) return
    setRefVideoId(id)
    setRefMediaId(null)
    const nextFrame = Math.min(refFrame, Math.max(0, v.frame_count - 1))
    setRefFrame(nextFrame)
    setDraft({ ...draft, reference_video_id: id, reference_media_id: null, reference_frame: nextFrame })
    setDirty(true)
    setFrameError(false)
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const handleRefMedia = (id: string) => {
    const m = mediaList.find((x) => x.id === id)
    if (!m || !draft) return
    setRefMediaId(id)
    setRefVideoId(null)
    const nextFrame = Math.min(refFrame, Math.max(0, m.frame_count - 1))
    setRefFrame(nextFrame)
    setDraft({ ...draft, reference_media_id: id, reference_video_id: null, reference_frame: nextFrame })
    setDirty(true)
    setFrameError(false)
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const handleRefSource = (value: string) => {
    const [kind, id] = value.split(':')
    if (!id) return
    if (kind === 'm') handleRefMedia(id)
    else handleRefVideo(id)
  }

  const handleRefFrame = (frame: number) => {
    if (!draft) return
    const maxFrame = Math.max(0, refFrameCount - 1)
    const next = Math.max(0, Math.min(maxFrame, Math.round(frame)))
    setRefFrame(next)
    setDraft({ ...draft, reference_frame: next })
    setDirty(true)
    setFrameError(false)
  }

  const handleMediaUpload = async (file: File) => {
    if (!draft) return
    setMediaBusy(true)
    try {
      const res = await api.uploadCalibrationMedia(file)
      setMediaList((old) => [...old, res.media])
      setRefMediaId(res.media.id)
      setRefVideoId(null)
      setRefFrame(0)
      setDraft({
        ...draft,
        reference_media_id: res.media.id,
        reference_video_id: null,
        reference_frame: 0,
      })
      setDirty(true)
      setFrameError(false)
      setView({ zoom: 1, x: 0, y: 0 })
      toast(`Reference ${res.media.kind} added: ${res.media.filename}`, 'success')
    } catch (err) {
      toast(errorMessage(err), 'error')
    } finally {
      setMediaBusy(false)
    }
  }

  const handleMediaFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) void handleMediaUpload(file)
    event.target.value = ''
  }

  const rescaleToReference = async () => {
    if (!draft || !frameSrc) return
    const kx = refWidth / draft.image_width
    const ky = refHeight / draft.image_height
    const wasPerspective = perspectiveActive(draft)
    let next: CalibrationData = {
      ...draft,
      image_width: refWidth,
      image_height: refHeight,
      x_ref_px: draft.x_ref_px * kx,
      launch_x_px: draft.launch_x_px * kx,
      launch_y_px: draft.launch_y_px * ky,
      ground_y_px: draft.ground_y_px * ky,
      horizontal: { ...draft.horizontal, px_per_cm_at_ref: draft.horizontal.px_per_cm_at_ref * kx },
      vertical: { ...draft.vertical, px_per_cm_at_ref: draft.vertical.px_per_cm_at_ref * ky },
      gauges: draft.gauges.map((g) => ({ ...g, x1: g.x1 * kx, x2: g.x2 * kx, y1: g.y1 * ky, y2: g.y2 * ky })),
      lens_reference_points: draft.lens_reference_points.map(([x, y]) => [x * kx, y * ky]),
      perspective: {
        ...draft.perspective,
        anchors: draft.perspective.anchors.map((a) => ({ ...a, x: a.x * kx, y: a.y * ky })),
        matrix: wasPerspective ? null : draft.perspective.matrix,
        rms_px: wasPerspective ? null : draft.perspective.rms_px,
        enabled: wasPerspective,
      },
    }
    if (wasPerspective && next.perspective.anchors.length >= 4) {
      try {
        const res = await api.solvePerspective(next, next.perspective.anchors)
        next = {
          ...res.data,
          name: draft.name,
          notes: draft.notes,
          reference_video_id: draft.reference_video_id,
          reference_media_id: draft.reference_media_id,
          reference_frame: draft.reference_frame,
          lens_reference_points: draft.lens_reference_points,
        }
      } catch (err) {
        toast(`Profile was rescaled, but perspective could not be re-solved: ${errorMessage(err)}`, 'error')
      }
    }
    setDraft(next)
    setLensPoints(next.lens_reference_points)
    setDirty(true)
    setGaugeDirty(draft.gauges.length > 0)
    setView({ zoom: 1, x: 0, y: 0 })
    toast('Profile rescaled to the reference resolution', 'success')
  }

  const invalid = draft ? validateDraft(draft) : null

  const refW = draft?.image_width ?? 3840
  const refH = draft?.image_height ?? 2160
  const unit = pxPerCssPx / Math.max(1, view.zoom)
  const handleR = 8 * unit
  const stroke = 2.4 * unit

  if (!draft || !active || !displaySource) {
    return (
      <div className="page">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-block" />
      </div>
    )
  }

  const perspActive = perspectiveActive(draft)
  const [hAtRef, vAtRef] = localScales(draft, draft.x_ref_px)
  const [hAtRight, vAtRight] = localScales(draft, draft.image_width)
  const [localH, localV] = localScales(draft, draft.x_ref_px)

  const lensOverlayPoints = lensPoints.length ? lensPoints : draft.lens_reference_points
  const sharpKernel = enhance.sharpness > 0 ? unsharpKernel(3, (enhance.sharpness / 100) * 0.3) : null
  const definitionKernel = enhance.definition > 0 ? unsharpKernel(5, (enhance.definition / 100) * 0.08) : null
  const filterParts: string[] = []
  if (enhance.saturation !== 100) filterParts.push(`saturate(${enhance.saturation}%)`)
  if (enhance.contrast !== 100) filterParts.push(`contrast(${enhance.contrast}%)`)
  if (sharpKernel || definitionKernel) filterParts.push('url(#calib-enhance)')
  const imageFilter = filterParts.length ? filterParts.join(' ') : 'none'
  const anchorCount = draft.perspective.anchors.length

  return (
    <div className="page">
      <PageTitle
        eyebrow="Calibration"
        title="Calibrate the view."
        subtitle="Tell ArcWatcher what a pixel is worth. Measure with gauges or solve a planar perspective from known anchors, on any analysed frame or a separate reference image/video. Zoom in, improve visibility, and optionally correct lens distortion."
      />

      <ProfileBar
        active={active}
        draft={draft}
        dirty={dirty}
        saving={saving}
        isNew={isNewProfile}
        calibrations={calibrations}
        selectResetKey={profileSelectKey}
        onNameChange={(name) => {
          setDraft({ ...draft, name })
          markDirty()
        }}
        onSave={() => void handleSave()}
        onNew={handleNewProfile}
        onMakeDefault={() => void handleMakeDefault()}
        onDelete={() => void handleDelete()}
        onSelect={handleSelectProfile}
        onReset={handleReset}
      />

      <div className="calib-grid">
        <div className="calib-main">
          <section className="card calib-frame-card">
            <div className="calib-frame-head">
              <div>
                <h2>Reference frame</h2>
                <p>
                  Use a frame from an analysed clip, or upload a separate calibration image/video. Ctrl+wheel (or the zoom buttons)
                  magnifies the frame; use the Hand tool to pan.
                </p>
              </div>
              <div className="frame-controls">
                <label className="mini-field reference-source-field">
                  <span>Reference source</span>
                  <select
                    value={refMediaId ? `m:${refMediaId}` : refVideoId ? `v:${refVideoId}` : ''}
                    onChange={(e) => handleRefSource(e.target.value)}
                  >
                    {!videos.length && !mediaList.length ? <option value="">No source available</option> : null}
                    {videos.length ? (
                      <optgroup label="Analysed videos">
                        {videos.map((v) => (
                          <option key={v.id} value={`v:${v.id}`}>
                            {v.filename} · {v.width}×{v.height}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {mediaList.length ? (
                      <optgroup label="Calibration media">
                        {mediaList.map((m) => (
                          <option key={m.id} value={`m:${m.id}`}>
                            {m.kind === 'image' ? 'Image' : 'Video'} · {m.filename} · {m.width}×{m.height}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </label>
                <input
                  ref={mediaInputRef}
                  type="file"
                  className="hidden-input"
                  accept="image/*,video/*"
                  onChange={handleMediaFile}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => mediaInputRef.current?.click()}
                  disabled={mediaBusy}
                  title="Upload a separate picture or video to use only as a calibration reference"
                >
                  {mediaBusy ? <Spinner size={14} /> : <Upload size={14} />} Upload reference
                </button>
                {frameSrc && !refIsImage ? (
                  <div className="frame-stepper">
                    <button type="button" className="icon-btn" onClick={() => handleRefFrame(refFrame - 1)} disabled={refFrame <= 0} title="Previous frame">
                      <ChevronLeft size={16} />
                    </button>
                    <label>
                      <span>Frame</span>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, refFrameCount - 1)}
                        value={refFrame}
                        onChange={(e) => handleRefFrame(Number(e.target.value))}
                      />
                      <small>/ {Math.max(0, refFrameCount - 1)}</small>
                    </label>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => handleRefFrame(refFrame + 1)}
                      disabled={refFrame >= Math.max(0, refFrameCount - 1)}
                      title="Next frame"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                ) : refIsImage ? (
                  <span className="still-badge">Still image</span>
                ) : null}
              </div>
            </div>

            <div className="calib-toolbar">
              <div className="toolbar-group tool-group">
                <span className="toolbar-label">Tool</span>
                <GaugeToolbarButton
                  active={toolMode === 'gauges'}
                  onClick={() => {
                    setToolMode('gauges')
                    setLensSolution(null)
                  }}
                  title="Drag gauge endpoints on the frame"
                >
                  <Ruler size={15} /> Gauges
                </GaugeToolbarButton>
                <GaugeToolbarButton
                  active={toolMode === 'perspective' || toolMode === 'rectangle'}
                  onClick={() => {
                    setToolMode('perspective')
                    setLensSolution(null)
                    setSelectedGauge(null)
                  }}
                  title="Click image points with known horizontal/vertical spacing to solve planar perspective"
                >
                  <Target size={15} /> Perspective anchors
                </GaugeToolbarButton>
                <GaugeToolbarButton
                  active={toolMode === 'lens'}
                  onClick={() => {
                    setToolMode('lens')
                    setLensPoints([])
                    setLensSolution(null)
                    setSelectedGauge(null)
                  }}
                  title="Mark points along a known straight edge to solve lens distortion"
                >
                  <ScanLine size={15} /> Straight edge
                </GaugeToolbarButton>
                <GaugeToolbarButton
                  active={toolMode === 'pan'}
                  onClick={() => {
                    setToolMode('pan')
                    setLensSolution(null)
                    setSelectedGauge(null)
                  }}
                  title="Drag to pan the zoomed frame"
                >
                  <Hand size={15} /> Pan
                </GaugeToolbarButton>
              </div>
              <div className="toolbar-group">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => addGauge('horizontal')}>
                  + Horizontal gauge
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => addGauge('vertical')}>
                  + Vertical gauge
                </button>
              </div>
              <div className="toolbar-group zoom-group">
                <span className="toolbar-label">Zoom</span>
                <button type="button" className="icon-btn" onClick={() => zoomBy(1 / 1.25)} disabled={view.zoom <= 1} title="Zoom out">
                  <ZoomOut size={16} />
                </button>
                <span className="zoom-value">{Math.round(view.zoom * 100)}%</span>
                <button type="button" className="icon-btn" onClick={() => zoomBy(1.25)} disabled={view.zoom >= 12} title="Zoom in">
                  <ZoomIn size={16} />
                </button>
                <button type="button" className="icon-btn" onClick={() => setView({ zoom: 1, x: 0, y: 0 })} title="Fit frame">
                  <Maximize size={15} />
                </button>
              </div>
              <div className="toolbar-group">
                <button
                  type="button"
                  className={`tool-btn ${showEnhance ? 'active' : ''}`}
                  onClick={() => setShowEnhance((v) => !v)}
                  title="Adjust display contrast, saturation, sharpness and definition"
                >
                  <SlidersHorizontal size={15} /> Enhance
                </button>
              </div>
            </div>

            {showEnhance ? (
              <div className="enhance-panel">
                <div className="enhance-head">
                  <strong>Display adjustments</strong>
                  <span>Viewing only — measurements and analysis use the original pixels.</span>
                  <button type="button" className="link-btn" onClick={() => setEnhance(DEFAULT_ENHANCE)}>
                    Reset
                  </button>
                </div>
                <div className="enhance-grid">
                  <label className="enhance-field">
                    <span>Contrast</span>
                    <input type="range" min={50} max={200} step={1} value={enhance.contrast} onChange={(e) => setEnhance({ ...enhance, contrast: Number(e.target.value) })} />
                    <em>{enhance.contrast}%</em>
                  </label>
                  <label className="enhance-field">
                    <span>Saturation</span>
                    <input type="range" min={0} max={200} step={1} value={enhance.saturation} onChange={(e) => setEnhance({ ...enhance, saturation: Number(e.target.value) })} />
                    <em>{enhance.saturation}%</em>
                  </label>
                  <label className="enhance-field">
                    <span>Sharpness</span>
                    <input type="range" min={0} max={200} step={1} value={enhance.sharpness} onChange={(e) => setEnhance({ ...enhance, sharpness: Number(e.target.value) })} />
                    <em>{enhance.sharpness}</em>
                  </label>
                  <label className="enhance-field">
                    <span>Definition</span>
                    <input type="range" min={0} max={200} step={1} value={enhance.definition} onChange={(e) => setEnhance({ ...enhance, definition: Number(e.target.value) })} />
                    <em>{enhance.definition}</em>
                  </label>
                </div>
              </div>
            ) : null}

            <svg className="calib-filter-defs" width="0" height="0" aria-hidden="true" focusable="false">
              <defs>
                <filter id="calib-enhance" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
                  {sharpKernel ? (
                    <feConvolveMatrix
                      order="3 3"
                      kernelMatrix={sharpKernel.map((v) => v.toFixed(4)).join(' ')}
                      edgeMode="duplicate"
                      preserveAlpha="true"
                    />
                  ) : null}
                  {definitionKernel ? (
                    <feConvolveMatrix
                      order="5 5"
                      kernelMatrix={definitionKernel.map((v) => v.toFixed(4)).join(' ')}
                      edgeMode="duplicate"
                      preserveAlpha="true"
                    />
                  ) : null}
                </filter>
              </defs>
            </svg>

            <div className="calib-stage-wrap">
              {frameSrc ? (
                <div className={`calib-stage tool-${toolMode}`} ref={stageRef}>
                  <div
                    className="calib-zoom-layer"
                    style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
                  >
                    <img
                      key={frameSrc}
                      ref={imgRef}
                      src={frameSrc}
                      alt={`Calibration reference ${refIsImage ? '' : `frame ${refFrame} of `}${refName}`}
                      draggable={false}
                      style={{ filter: imageFilter }}
                      onError={() => setFrameError(true)}
                      onLoad={() => setFrameError(false)}
                    />
                  </div>
                  <svg
                    ref={svgRef}
                    className={`calib-overlay ${toolMode === 'lens' ? 'is-lens' : ''} ${dragging ? 'is-dragging' : ''}`}
                    viewBox={`0 0 ${refW} ${refH}`}
                    preserveAspectRatio="none"
                    onPointerDown={onSvgPointerDown}
                    onPointerMove={onSvgPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                  >
                    <g transform={`translate(${view.x * pxPerCssPx} ${view.y * pxPerCssPx}) scale(${view.zoom})`}>
                    {/* reference guides */}
                    <g pointerEvents="none">
                      <line
                        x1={draft.x_ref_px} x2={draft.x_ref_px} y1={0} y2={refH}
                        stroke="rgba(171,198,255,0.55)" strokeWidth={1.4 * unit} strokeDasharray={`${7 * unit} ${7 * unit}`}
                      />
                      <text x={draft.x_ref_px + 8 * unit} y={26 * unit} fill="rgba(207,222,255,0.9)" fontSize={13 * unit} fontWeight={600}>
                        x_ref {Math.round(draft.x_ref_px)} px
                      </text>
                      <line
                        x1={0} x2={refW} y1={draft.ground_y_px} y2={draft.ground_y_px}
                        stroke="rgba(255,255,255,0.4)" strokeWidth={1.4 * unit} strokeDasharray={`${3 * unit} ${6 * unit}`}
                      />
                      <text x={12 * unit} y={draft.ground_y_px - 8 * unit} fill="rgba(235,240,255,0.72)" fontSize={12.5 * unit}>
                        ground line {Math.round(draft.ground_y_px)} px
                      </text>
                      {/* launch point crosshair */}
                      <g>
                        <circle cx={draft.launch_x_px} cy={draft.launch_y_px} r={13 * unit} fill="none" stroke="#7ee6a8" strokeWidth={2 * unit} />
                        <line x1={draft.launch_x_px - 22 * unit} x2={draft.launch_x_px + 22 * unit} y1={draft.launch_y_px} y2={draft.launch_y_px} stroke="#7ee6a8" strokeWidth={1.6 * unit} />
                        <line x1={draft.launch_x_px} x2={draft.launch_x_px} y1={draft.launch_y_px - 22 * unit} y2={draft.launch_y_px + 22 * unit} stroke="#7ee6a8" strokeWidth={1.6 * unit} />
                        <rect x={draft.launch_x_px + 20 * unit} y={draft.launch_y_px - 38 * unit} width={330 * unit} height={22 * unit} rx={5 * unit} fill="rgba(8,23,16,0.82)" />
                        <text x={draft.launch_x_px + 28 * unit} y={draft.launch_y_px - 22 * unit} fill="#a8f3c5" fontSize={12.5 * unit} fontWeight={600}>
                          reference launch marker ({Math.round(draft.launch_x_px)}, {Math.round(draft.launch_y_px)})
                        </text>
                      </g>
                    </g>

                    {/* warped world coordinate grid */}
                    {showWarpGrid && warpGrid.length > 0 ? (
                      <g pointerEvents="none" opacity={perspectiveDirty ? 0.35 : 0.8}>
                        {warpGrid.map((line, index) => (
                          <polyline
                            key={`${line.kind}-${line.value}-${index}`}
                            points={line.points.map(([x, y]) => `${x},${y}`).join(' ')}
                            fill="none"
                            stroke="#b9a6ff"
                            strokeWidth={1.05 * unit}
                            strokeDasharray={perspectiveDirty ? `${4 * unit} ${5 * unit}` : undefined}
                          />
                        ))}
                      </g>
                    ) : null}

                    {/* world-axis gizmo */}
                    {axisArrows ? (
                      <g pointerEvents="none">
                        {[
                          { end: axisArrows.xEnd, color: '#6fe4ff', label: '+X' },
                          { end: axisArrows.yEnd, color: '#ffd166', label: '+Y' },
                        ].map(({ end, color, label }) => {
                          const dx = end.x - axisArrows.start.x
                          const dy = end.y - axisArrows.start.y
                          const len = Math.hypot(dx, dy)
                          if (len < 1e-6) return null
                          const ux = dx / len
                          const uy = dy / len
                          const size = 10 * unit
                          const baseX = end.x - ux * size
                          const baseY = end.y - uy * size
                          const perpX = -uy
                          const perpY = ux
                          return (
                            <g key={label}>
                              <line
                                x1={axisArrows.start.x} y1={axisArrows.start.y} x2={end.x} y2={end.y}
                                stroke={color} strokeWidth={1.8 * unit} strokeLinecap="round"
                              />
                              <polygon
                                points={`${end.x},${end.y} ${baseX + perpX * size * 0.42},${baseY + perpY * size * 0.42} ${baseX - perpX * size * 0.42},${baseY - perpY * size * 0.42}`}
                                fill={color}
                              />
                              <text
                                x={end.x + ux * 13 * unit} y={end.y + uy * 13 * unit + 4 * unit}
                                fill={color} fontSize={11.5 * unit} fontWeight={700}
                              >
                                {label}
                              </text>
                            </g>
                          )
                        })}
                      </g>
                    ) : null}

                    {/* gauges */}
                    {draft.gauges.map((g) => {
                      const color = g.type === 'horizontal' ? '#6fe4ff' : '#ffd166'
                      const sel = selectedGauge === g.id
                      const mx = (g.x1 + g.x2) / 2
                      const my = (g.y1 + g.y2) / 2
                      const lengthPx = Math.hypot(g.x2 - g.x1, g.y2 - g.y1)
                      const pxPerCm = g.length_cm > 0 ? lengthPx / g.length_cm : 0
                      const label = `${num(g.length_cm, 1)} cm  ·  ${num(pxPerCm, 2)} px/cm`
                      const labelW = Math.max(170, label.length * 7.2) * unit
                      return (
                        <g key={g.id} data-gauge="true" pointerEvents={toolMode === 'gauges' ? 'auto' : 'none'}>
                          <line
                            x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2}
                            stroke="transparent" strokeWidth={26 * unit} style={{ cursor: toolMode === 'gauges' ? 'move' : 'default' }}
                            onPointerDown={(e) => onGaugePointer(e, g, 'line')}
                          />
                          {sel ? (
                            <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} stroke="rgba(255,255,255,0.35)" strokeWidth={7 * unit} pointerEvents="none" />
                          ) : null}
                          <line
                            x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2}
                            stroke={color} strokeWidth={stroke} strokeLinecap="round" pointerEvents="none"
                          />
                          {(['p1', 'p2'] as const).map((part) => {
                            const cx = part === 'p1' ? g.x1 : g.x2
                            const cy = part === 'p1' ? g.y1 : g.y2
                            return (
                              <circle
                                key={part}
                                cx={cx} cy={cy} r={handleR}
                                fill="#0b1326" stroke={color} strokeWidth={2.5 * unit}
                                style={{ cursor: toolMode === 'gauges' ? 'grab' : 'default' }}
                                onPointerDown={(e) => onGaugePointer(e, g, part)}
                              />
                            )
                          })}
                          <g pointerEvents="none">
                            <rect
                              x={mx - labelW / 2} y={my - 27 * unit} width={labelW} height={22 * unit} rx={5 * unit}
                              fill="rgba(8,13,24,0.78)" stroke="rgba(255,255,255,0.1)" strokeWidth={unit}
                            />
                            <text x={mx} y={my - 12 * unit} textAnchor="middle" fontSize={12.5 * unit} fontWeight={650} fill={color}>
                              {label}
                            </text>
                          </g>
                        </g>
                      )
                    })}

                    {/* planar-perspective anchors */}
                    {draft.perspective.anchors.length > 0 ? (
                      <g pointerEvents={toolMode === 'perspective' || toolMode === 'rectangle' ? 'auto' : 'none'}>
                        {draft.perspective.anchors.map((a, i) => {
                          const sel = selectedAnchor === i
                          const color = '#b9a6ff'
                          const label = `X ${num(a.wx, 1)} · Y ${num(a.wy, 1)} cm`
                          const labelW = Math.max(120, label.length * 6.8) * unit
                          return (
                            <g
                              key={i}
                              data-anchor="true"
                              style={{ cursor: toolMode === 'perspective' || toolMode === 'rectangle' ? 'grab' : 'default' }}
                              onPointerDown={(e) => onAnchorPointer(e, i)}
                            >
                              <circle
                                cx={a.x} cy={a.y} r={handleR * 1.35}
                                fill={sel ? 'rgba(185,166,255,0.35)' : 'rgba(8,13,24,0.72)'}
                                stroke={sel ? '#ffffff' : color} strokeWidth={2.2 * unit}
                              />
                              <line x1={a.x - 13 * unit} x2={a.x + 13 * unit} y1={a.y} y2={a.y} stroke={color} strokeWidth={1.5 * unit} pointerEvents="none" />
                              <line x1={a.x} x2={a.x} y1={a.y - 13 * unit} y2={a.y + 13 * unit} stroke={color} strokeWidth={1.5 * unit} pointerEvents="none" />
                              <text x={a.x + 12 * unit} y={a.y - 10 * unit} fill="#e5deff" fontSize={11.5 * unit} fontWeight={700} pointerEvents="none">
                                {i + 1}
                              </text>
                              <g pointerEvents="none">
                                <rect
                                  x={a.x + 22 * unit} y={a.y - 24 * unit} width={labelW} height={20 * unit} rx={4 * unit}
                                  fill="rgba(8,13,24,0.8)"
                                />
                                <text x={a.x + 28 * unit} y={a.y - 10 * unit} fill="#e5deff" fontSize={11 * unit} fontWeight={600}>
                                  {label}
                                </text>
                              </g>
                            </g>
                          )
                        })}
                      </g>
                    ) : null}

                    {/* lens points */}
                    {lensOverlayPoints.length > 0 && (toolMode === 'lens' || lensSolution) ? (
                      <g pointerEvents="none">
                        <polyline
                          points={lensOverlayPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                          fill="none" stroke="#ff8bd1" strokeWidth={1.6 * unit} strokeDasharray={`${4 * unit} ${5 * unit}`} opacity={0.85}
                        />
                        {lensOverlayPoints.map(([x, y], i) => (
                          <g key={i}>
                            <circle cx={x} cy={y} r={5.5 * unit} fill="#ff8bd1" stroke="#1b0b17" strokeWidth={1.5 * unit} />
                            <text x={x + 9 * unit} y={y - 8 * unit} fill="#ffc2e5" fontSize={11.5 * unit} fontWeight={700}>
                              {i + 1}
                            </text>
                          </g>
                        ))}
                      </g>
                    ) : null}
                    </g>
                  </svg>
                  {toolMode === 'lens' ? (
                    <div className="stage-hint">
                      <Crosshair size={14} /> Click 3–8 points along a straight edge that does not pass through the image centre. Currently {lensPoints.length} point{lensPoints.length === 1 ? '' : 's'}.
                    </div>
                  ) : null}
                  {toolMode === 'rectangle' ? (
                    <div className="stage-hint">
                      <Target size={14} /> Click the rectangle corners in order: bottom-left → bottom-right → top-right → top-left. {Math.min(4, draft.perspective.anchors.length)}/4 placed.
                    </div>
                  ) : null}
                  {toolMode === 'perspective' ? (
                    <div className="stage-hint">
                      <Target size={14} /> Click to add an anchor, drag anchors to move them, then enter real-world X/Y (cm) below. {anchorCount} anchor{anchorCount === 1 ? '' : 's'}.
                    </div>
                  ) : null}
                  {toolMode === 'pan' ? (
                    <div className="stage-hint">
                      <Hand size={14} /> Drag to pan the zoomed frame. Ctrl+wheel zooms; Fit resets the view.
                    </div>
                  ) : null}
                  {frameError ? (
                    <div className="frame-error">
                      <AlertTriangle size={20} />
                      <div>
                        <strong>Could not load this reference frame</strong>
                        <p>Try another frame or reference source.</p>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="calib-empty-frame">
                  <Ruler size={30} />
                  <p>Choose an analysed clip or upload a separate reference image/video to load a frame.</p>
                </div>
              )}
              {dimsMismatch ? (
                <div className="dims-warning">
                  <AlertTriangle size={15} />
                  <span>
                    The reference frame is {refWidth}×{refHeight}, but this profile is written for {draft.image_width}×{draft.image_height} px.
                  </span>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => void rescaleToReference()}>
                    Rescale profile to this frame
                  </button>
                </div>
              ) : null}
            </div>

            <div className="calib-legend">
              <span><i className="legend-swatch cyan" /> Horizontal gauge</span>
              <span><i className="legend-swatch gold" /> Vertical gauge</span>
              <span><i className="legend-swatch violet" /> Perspective anchor</span>
              {perspActive ? <span><i className="legend-swatch warp" /> Warped 10 cm world grid</span> : null}
              <span><i className="legend-swatch mint" /> Reference launch marker</span>
              <span><i className="legend-swatch pink" /> Lens reference points</span>
              {toolMode === 'gauges' ? <em>Drag an endpoint or the line itself. New gauges snap to horizontal / vertical.</em> : null}
              {toolMode === 'perspective' ? <em>Anchors define a single flat plane. World X points right and world Y points up.</em> : null}
            </div>
          </section>

          <section className="card gauges-card">
            <div className="section-head">
              <div>
                <h2>Measured gauges</h2>
                <p>Each gauge is a known real-world length. Horizontal gauges define horizontal px/cm at their midpoint x; vertical gauges define vertical px/cm.</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleFitGauges()} disabled={!draft.gauges.length || perspActive} title={perspActive ? 'Disabled while planar perspective is active' : 'Fit the scale model from the gauges'}>
                <Ruler size={14} /> Fit scales from gauges
              </button>
            </div>
            {draft.gauges.length === 0 ? (
              <div className="gauges-empty">
                <p>
                  No gauges yet. Add a horizontal or vertical gauge above, drag its endpoints onto something you know the length of (for example a
                  10 cm span on the rig), then click <strong>Fit scales from gauges</strong>.
                </p>
              </div>
            ) : (
              <div className="gauge-list">
                {draft.gauges.map((g) => (
                  <div
                    key={g.id}
                    className={`gauge-row ${selectedGauge === g.id ? 'selected' : ''}`}
                    onClick={() => setSelectedGauge(g.id)}
                  >
                    <span className={`gauge-type ${g.type}`}>{g.type === 'horizontal' ? 'H' : 'V'}</span>
                    <span className="gauge-kind">{g.type === 'horizontal' ? 'Horizontal' : 'Vertical'} gauge</span>
                    <label className="gauge-len" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="number"
                        min={0.01}
                        step={0.1}
                        value={g.length_cm}
                        onChange={(e) => updateGauge(g.id, { length_cm: Math.max(0.01, Number(e.target.value) || 0.01) })}
                      />
                      <span>cm</span>
                    </label>
                    <GaugeSummary gauge={g} />
                    <span className="gauge-x">x ≈ {Math.round((g.x1 + g.x2) / 2)} px</span>
                    <button
                      type="button"
                      className="icon-btn subtle"
                      title="Remove gauge"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeGauge(g.id)
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {draft.gauges.length > 0 && !draft.gauges.some((g) => g.type === 'vertical') ? (
              <div className="inline-note gauge-note">
                <Info size={14} /> No vertical gauge yet — fitting with only horizontal gauges copies the horizontal scale into the vertical axis.
              </div>
            ) : null}
            {draft.gauges.length > 0 && !draft.gauges.some((g) => g.type === 'horizontal') ? (
              <div className="inline-note gauge-note">
                <Info size={14} /> No horizontal gauge yet — fitting with only vertical gauges copies the vertical scale into the horizontal axis.
              </div>
            ) : null}
            {gaugeDirty ? (
              <div className="gauge-dirty-note">
                <Info size={14} /> Gauge positions changed after the last fit — press “Fit scales from gauges” to apply them.
              </div>
            ) : null}
            {perspActive ? (
              <div className="inline-note gauge-note">
                <Info size={14} /> Planar perspective is active, so these scale-model values are ignored until you switch back.
              </div>
            ) : null}
          </section>

          {toolMode === 'perspective' || toolMode === 'rectangle' || draft.perspective.anchors.length > 0 ? (
            <section className="card anchors-card">
              <div className="section-head">
                <div>
                  <h2>Planar perspective anchors</h2>
                  <p>
                    Anchor points lie on one flat plane. World X points right and world Y points up; the origin is arbitrary and only
                    differences in X and Y matter. Use the rectangle helper for a quick setup, or click individual anchors.
                  </p>
                </div>
                <div className="section-head-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setToolMode('perspective')}
                    title="Click points on the reference frame to add anchors"
                  >
                    <Target size={14} /> Manual anchors
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleSolvePerspective()}
                    disabled={anchorCount < 4 || perspectiveBusy}
                    title="Solve the planar perspective from these anchors"
                  >
                    {perspectiveBusy ? <Spinner size={14} /> : <Check size={14} />} Solve perspective
                  </button>
                  {anchorCount > 0 ? (
                    <button type="button" className="btn btn-ghost btn-sm danger" onClick={clearAnchors} title="Remove all perspective anchors">
                      <Trash2 size={14} /> Clear
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="rect-helper">
                  <strong>Quick setup from a known rectangle</strong>
                  <p>
                    Enter the rectangle's real width and height, then mark its corners in order:{' '}
                    <b>bottom-left → bottom-right → top-right → top-left</b>. World X runs along the width and world Y along the height.
                  </p>
                  <div className="rect-helper-row">
                    <label>
                      <span>Width</span>
                      <CompactNumInput
                        value={rectWidth}
                        onChange={(v) => updateRectDimensions({ width: v })}
                        step={0.5}
                        ariaLabel="Rectangle width in centimetres"
                      />
                      <em>cm</em>
                    </label>
                    <label>
                      <span>Height</span>
                      <CompactNumInput
                        value={rectHeight}
                        onChange={(v) => updateRectDimensions({ height: v })}
                        step={0.5}
                        ariaLabel="Rectangle height in centimetres"
                      />
                      <em>cm</em>
                    </label>
                    <button
                      type="button"
                      className={`btn btn-sm ${toolMode === 'rectangle' ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={startRectangle}
                    >
                      {toolMode === 'rectangle'
                        ? `Restart rectangle (${Math.min(4, anchorCount)}/4)`
                        : 'Mark rectangle'}
                    </button>
                  </div>
                </div>
              {draft.perspective.anchors.length === 0 ? (
                <div className="gauges-empty">
                  <p>
                    No anchors yet. Select <strong>Perspective anchors</strong> above and click at least four points whose horizontal
                    and vertical separations you know (for example corners measured on a reference board).
                  </p>
                </div>
              ) : (
                <div className="anchor-list">
                  {draft.perspective.anchors.map((a, i) => (
                    <div
                      key={i}
                      className={`anchor-row ${selectedAnchor === i ? 'selected' : ''}`}
                      onClick={() => setSelectedAnchor(i)}
                    >
                      <span className="anchor-index">{i + 1}</span>
                      <label className="anchor-world-field">
                        <span>X</span>
                        <CompactNumInput value={a.wx} onChange={(v) => updateAnchor(i, { wx: v })} ariaLabel={`Anchor ${i + 1} world X in cm`} />
                        <em>cm</em>
                      </label>
                      <label className="anchor-world-field">
                        <span>Y</span>
                        <CompactNumInput value={a.wy} onChange={(v) => updateAnchor(i, { wy: v })} ariaLabel={`Anchor ${i + 1} world Y in cm`} />
                        <em>cm</em>
                      </label>
                      <span className="anchor-px">px {Math.round(a.x)}, {Math.round(a.y)}</span>
                      <button
                        type="button"
                        className="icon-btn subtle"
                        title="Remove anchor"
                        onClick={(e) => {
                          e.stopPropagation()
                          removeAnchor(i)
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {perspActive && !perspectiveDirty ? (
                <div className="perspective-status good">
                  <Check size={14} /> Planar perspective active · anchor RMS {rmsText(draft.perspective.rms_px)} px
                </div>
              ) : null}
              {perspectiveDirty && anchorCount >= 4 ? (
                <div className="perspective-status warn">
                  <AlertTriangle size={14} /> Anchors or lens distortion changed — press <strong>Solve perspective</strong> to update the grid and analysis mapping.
                </div>
              ) : null}
              {!perspActive && anchorCount > 0 && !perspectiveDirty ? (
                <div className="perspective-status">
                  <Info size={14} /> Perspective is not active. Press <strong>Solve perspective</strong> to enable it.
                </div>
              ) : null}
              <div className="warp-visual-row">
                <label>
                  <Toggle small checked={showWarpGrid} onChange={setShowWarpGrid} label="Show warped world grid" />
                  <span>Show warped 10 cm world grid</span>
                </label>
                {perspActive ? (
                  <span className="muted">+X / +Y arrows at the frame centre show the world axes.</span>
                ) : (
                  <span className="muted">The grid and axis arrows appear after a perspective is solved.</span>
                )}
              </div>
              <div className="inline-note gauge-note">
                <Info size={14} /> Four anchors give a solution; more, well-spread points improve stability. Saving an active perspective also
                re-solves it with the current lens k1 and the frame dimensions.
              </div>
            </section>
          ) : null}
        </div>

        <aside className="calib-side">
          <section className="card settings-card">
            <div className="section-head">
              <div>
                <h2>Geometry &amp; anchors</h2>
                <p>One of two metric models drives the analysis. Choose scales + drift, or a solved planar perspective.</p>
              </div>
            </div>

            <div className="model-switch">
              <button
                type="button"
                className={`model-btn ${!perspActive ? 'active' : ''}`}
                onClick={() => {
                  if (perspActive) disablePerspective()
                }}
              >
                Scales + drift
              </button>
              <button
                type="button"
                className={`model-btn ${perspActive ? 'active' : ''}`}
                onClick={() => {
                  setToolMode('perspective')
                  if (draft.perspective.anchors.length >= 4) void handleSolvePerspective()
                }}
                disabled={perspActive || perspectiveBusy}
              >
                {perspectiveBusy ? <Spinner size={13} /> : null} Planar perspective
              </button>
            </div>
            <p className="model-note">
              {perspActive
                ? `Planar perspective is active with ${anchorCount} anchor${anchorCount === 1 ? '' : 's'}${perspectiveDirty ? ' (anchors changed — solve again)' : ''}.`
                : 'Scale model is active. Switch to planar perspective and mark at least four known anchors to model converging axes.'}
            </p>

            <div className="settings-summary">
              <div>
                <span>Horizontal at x_ref</span>
                <strong>{num(hAtRef * 10, 1)} px / 10 cm</strong>
                <small>
                  at right edge: {num(hAtRight * 10, 1)} px / 10 cm
                </small>
              </div>
              <div>
                <span>Vertical at x_ref</span>
                <strong>{num(vAtRef * 10, 1)} px / 10 cm</strong>
                <small>
                  at right edge: {num(vAtRight * 10, 1)} px / 10 cm
                </small>
              </div>
            </div>

            <h3 className="settings-subtitle">Perspective scales</h3>
            <div className="field-grid two">
              <NumField label="Reference x" value={draft.x_ref_px} onChange={(v) => { setDraft({ ...draft, x_ref_px: v }); markDirty() }} step={10} suffix="px" />
              <NumField label="Reference launch x" value={draft.launch_x_px} onChange={(v) => { setDraft({ ...draft, launch_x_px: v }); markDirty() }} step={1} suffix="px" />
              <NumField
                label="Horizontal scale at x_ref"
                value={draft.horizontal.px_per_cm_at_ref * 10}
                onChange={(v) => { setDraft({ ...draft, horizontal: { ...draft.horizontal, px_per_cm_at_ref: v / 10 } }); markDirty() }}
                step={0.5}
                min={0.1}
                suffix="px / 10 cm"
                hint="Measured horizontal pixels per 10 cm at reference x. Use gauges to fit this automatically."
                disabled={perspActive}
              />
              <NumField
                label="Horizontal drift"
                value={draft.horizontal.slope_per_px}
                onChange={(v) => { setDraft({ ...draft, horizontal: { ...draft.horizontal, slope_per_px: v } }); markDirty() }}
                step={0.0002}
                suffix="(px/cm) / px"
                hint="Perspective change: how much local horizontal px/cm changes per pixel to the right. Fitting gauges at two x positions sets this."
                disabled={perspActive}
              />
              <NumField
                label="Vertical scale at x_ref"
                value={draft.vertical.px_per_cm_at_ref * 10}
                onChange={(v) => { setDraft({ ...draft, vertical: { ...draft.vertical, px_per_cm_at_ref: v / 10 } }); markDirty() }}
                step={0.5}
                min={0.1}
                suffix="px / 10 cm"
                hint="Measured vertical pixels per 10 cm at reference x. The default profile's vertical scale was tuned so free-fall measures 9.81 m/s²."
                disabled={perspActive}
              />
              <NumField
                label="Vertical drift"
                value={draft.vertical.slope_per_px}
                onChange={(v) => { setDraft({ ...draft, vertical: { ...draft.vertical, slope_per_px: v } }); markDirty() }}
                step={0.0002}
                suffix="(px/cm) / px"
                hint="Usually zero: vertical scale is assumed constant with x. Fit vertical gauges at different x positions to measure it."
                disabled={perspActive}
              />
            </div>
            <div className="scale-preview">
              <span>Local px/cm at x_ref:</span>
              <strong>
                {num(localH, 2)} / {num(localV, 2)}
              </strong>
            </div>

            <h3 className="settings-subtitle">Reference launch marker &amp; ground line</h3>
            <div className="field-grid two">
              <NumField
                label="Reference launch height"
                value={draft.launch_y_px}
                onChange={(v) => { setDraft({ ...draft, launch_y_px: v }); markDirty() }}
                step={1}
                suffix="px from top"
                hint="Image y of the calibration reference marker. The ballistic fit itself is anchored to the shared launch position detected at the start of each ball track."
              />
              <NumField
                label="Ground line"
                value={draft.ground_y_px}
                onChange={(v) => { setDraft({ ...draft, ground_y_px: v }); markDirty() }}
                step={1}
                suffix="px from top"
                hint="Floor reference. Bounces are detected automatically; this line is also used as a defensive trim and shown on the frame."
              />
            </div>
            <p className="setting-help">
              The ballistic fit for each clip is fixed to the shared launch position detected at the start of the ball tracks (the robust
              median of the first detections). The reference launch marker above is only for visual orientation while calibrating.
            </p>

            <h3 className="settings-subtitle">Lens distortion</h3>
            <div className="lens-row">
              <div className="field">
                <span>Radial k1</span>
                <input
                  type="range"
                  min={-0.5}
                  max={0.5}
                  step={0.005}
                  value={draft.radial_k1}
                  onChange={(e) => {
                    setDraft({ ...draft, radial_k1: Number(e.target.value) })
                    if (perspActive) setPerspectiveDirty(true)
                    markDirty()
                  }}
                />
              </div>
              <NumField
                label="k1 value"
                value={draft.radial_k1}
                onChange={(v) => {
                  setDraft({ ...draft, radial_k1: v })
                  if (perspActive) setPerspectiveDirty(true)
                  markDirty()
                }}
                step={0.005}
                suffix=""
              />
            </div>
            <p className="setting-help">
              k1 = 0 means no correction. Use the <strong>Straight-edge tool</strong> on a known straight line (off-centre) to estimate it from the footage.
              {perspActive ? ' If you change k1 while planar perspective is active, re-solve perspective.' : ''}
            </p>

            {toolMode === 'lens' || lensSolution ? (
              <div className="lens-panel">
                <div className="lens-panel-head">
                  <div>
                    <h3>Straight-edge fit</h3>
                    <p>{lensPoints.length} point{lensPoints.length === 1 ? '' : 's'} marked{lensPoints.length >= 3 ? ' · ready to solve' : ' · need at least 3'}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleSolveLens()}
                    disabled={lensPoints.length < 3 || lensBusy}
                  >
                    {lensBusy ? <Spinner size={14} /> : <ScanLine size={14} />}
                    Solve k1
                  </button>
                </div>
                {lensSolution ? (
                  <div className={`lens-result ${lensSolution.confident ? 'good' : 'warn'}`}>
                    <strong>k1 = {num(lensSolution.k1, 4)}</strong>
                    <span>
                      Residual {num(lensSolution.residual_before, 4)} → {num(lensSolution.residual_after, 4)} ({Math.round(lensSolution.relative_improvement * 100)}% better)
                    </span>
                    {!lensSolution.confident ? (
                      <p>
                        The improvement is small or the marked line is close to the optical centre, so this estimate is not reliable. Try a longer edge further from the centre.
                      </p>
                    ) : null}
                    <div className="lens-result-actions">
                      <button type="button" className="btn btn-primary btn-sm" onClick={applyLensSolution} disabled={!lensSolution.confident}>
                        <Check size={14} /> Apply correction
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLensSolution(null)}>
                        Discard
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="lens-panel-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setLensPoints([])
                      setLensSolution(null)
                    }}
                  >
                    <X size={14} /> Clear points
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setToolMode('gauges')
                      setLensPoints(draft.lens_reference_points)
                      setLensSolution(null)
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : null}

            {draft.notes ? (
              <div className="settings-note">
                <Info size={14} />
                <p>{draft.notes}</p>
              </div>
            ) : null}

            {invalid ? (
              <div className="calib-invalid">
                <AlertTriangle size={15} /> {invalid}
              </div>
            ) : null}
            <div className="settings-actions">
              <button type="button" className="btn btn-secondary" onClick={handleReset} disabled={!dirty}>
                <RefreshCw size={15} /> {isNewProfile ? 'Discard new' : 'Reset'}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={!dirty || saving || Boolean(invalid)}>
                {saving ? <Spinner size={15} /> : <Save size={15} />} {isNewProfile ? 'Create profile' : 'Save profile'}
              </button>
            </div>
            <p className="settings-footnote">
              Batches keep a snapshot of the calibration they were processed with. Re-measure here, save, and run a new batch to update results.
            </p>
          </section>
        </aside>
      </div>
    </div>
  )
}

function validateDraft(d: CalibrationData): string | null {
  if (!(d.image_width > 0 && d.image_height > 0)) return 'Frame dimensions must be positive.'
  if (!(d.launch_y_px > 0)) return 'Reference launch marker height must be above the frame top.'
  if (!(d.x_ref_px >= 0 && d.x_ref_px <= d.image_width)) return 'Reference x must lie inside the frame.'
  if (d.perspective?.enabled) {
    if (d.perspective.anchors.length < 4 || !d.perspective.matrix) {
      return 'Planar perspective needs at least four solved anchor points.'
    }
    for (const a of d.perspective.anchors) {
      if (![a.wx, a.wy, a.x, a.y].every(Number.isFinite)) return 'Every perspective anchor needs finite world and image coordinates.'
    }
    return null
  }
  if (!(d.horizontal.px_per_cm_at_ref > 0) || !(d.vertical.px_per_cm_at_ref > 0)) return 'px/cm scales must be positive.'
  for (const [name, model] of [['Horizontal', d.horizontal], ['Vertical', d.vertical]] as const) {
    for (const x of [0, d.image_width]) {
      const s = model.px_per_cm_at_ref + model.slope_per_px * (x - d.x_ref_px)
      if (s <= 0.05) return `${name} scale becomes non-positive inside the frame. Reduce the drift.`
    }
  }
  return null
}
