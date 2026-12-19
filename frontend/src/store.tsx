import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage, type Batch, type Calibration, type SampleFile, type Video } from './api'

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
type ToastTone = 'info' | 'success' | 'error'
interface ToastItem {
  id: number
  message: string
  tone: ToastTone
}
interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void
}
const ToastContext = createContext<ToastContextValue>({ toast: () => {} })

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const counter = useRef(0)
  const toast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = ++counter.current
    setItems((old) => [...old, { id, message, tone }].slice(-5))
    window.setTimeout(() => setItems((old) => old.filter((t) => t.id !== id)), tone === 'error' ? 7000 : 4200)
  }, [])
  const value = useMemo(() => ({ toast }), [toast])
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span className="toast-dot" />
            <span>{t.message}</span>
            <button className="toast-close" onClick={() => setItems((old) => old.filter((x) => x.id !== t.id))} aria-label="Dismiss">
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  return useContext(ToastContext)
}

// ---------------------------------------------------------------------------
// Library data
// ---------------------------------------------------------------------------
interface DataContextValue {
  videos: Video[]
  calibrations: Calibration[]
  batches: Batch[]
  samples: SampleFile[]
  loading: boolean
  loadError: string | null
  refreshVideos: () => Promise<void>
  refreshCalibrations: () => Promise<void>
  refreshBatches: () => Promise<void>
  refreshSamples: () => Promise<void>
  refreshAll: () => Promise<void>
}
const DataContext = createContext<DataContextValue | null>(null)

export function DataProvider({ children }: { children: React.ReactNode }) {
  const [videos, setVideos] = useState<Video[]>([])
  const [calibrations, setCalibrations] = useState<Calibration[]>([])
  const [batches, setBatches] = useState<Batch[]>([])
  const [samples, setSamples] = useState<SampleFile[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const refreshVideos = useCallback(async () => {
    const r = await api.listVideos()
    setVideos(r.videos)
  }, [])
  const refreshCalibrations = useCallback(async () => {
    const r = await api.listCalibrations()
    setCalibrations(r.calibrations)
  }, [])
  const refreshBatches = useCallback(async () => {
    const r = await api.listBatches()
    setBatches(r.batches)
  }, [])
  const refreshSamples = useCallback(async () => {
    try {
      const r = await api.getSamples()
      setSamples(r.available)
    } catch {
      setSamples([])
    }
  }, [])
  const refreshAll = useCallback(async () => {
    try {
      await Promise.all([refreshVideos(), refreshCalibrations(), refreshBatches(), refreshSamples()])
      setLoadError(null)
    } catch (err) {
      setLoadError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [refreshVideos, refreshCalibrations, refreshBatches, refreshSamples])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const hasActiveBatch = batches.some((b) => b.status === 'queued' || b.status === 'processing')
  const hasPendingProxy = videos.some((v) => v.proxy_status === 'pending')

  useEffect(() => {
    if (!hasActiveBatch) return
    const t = window.setInterval(() => void refreshBatches().catch(() => undefined), 1300)
    return () => window.clearInterval(t)
  }, [hasActiveBatch, refreshBatches])

  useEffect(() => {
    if (!hasPendingProxy) return
    const t = window.setInterval(() => void refreshVideos().catch(() => undefined), 1500)
    return () => window.clearInterval(t)
  }, [hasPendingProxy, refreshVideos])

  // When a batch finishes, refresh library lists so proxy status and summaries stay in sync.
  const prevStatuses = useRef<Record<string, string>>({})
  useEffect(() => {
    let changed = false
    for (const b of batches) {
      const prev = prevStatuses.current[b.id]
      if (prev && prev !== b.status && (b.status === 'done' || b.status === 'failed')) changed = true
      prevStatuses.current[b.id] = b.status
    }
    if (changed) {
      void refreshVideos().catch(() => undefined)
    }
  }, [batches, refreshVideos])

  const value = useMemo<DataContextValue>(
    () => ({
      videos, calibrations, batches, samples, loading, loadError,
      refreshVideos, refreshCalibrations, refreshBatches, refreshSamples, refreshAll,
    }),
    [videos, calibrations, batches, samples, loading, loadError, refreshVideos, refreshCalibrations, refreshBatches, refreshSamples, refreshAll],
  )
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export function useData(): DataContextValue {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData must be used inside DataProvider')
  return ctx
}
