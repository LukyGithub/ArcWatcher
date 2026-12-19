export type BallColor = 'blue' | 'yellow'

export interface Video {
  id: string
  filename: string
  width: number
  height: number
  container_fps: number
  frame_count: number
  duration: number
  file_size: number
  rpm: number
  ball_type: 'blue' | 'yellow' | 'mixed'
  effective_fps: number
  process_trajectory: boolean
  process_rotation: boolean
  blurry: boolean
  selected: boolean
  calibration_id: number | null
  proxy_status: 'pending' | 'ready' | 'failed'
  proxy_error: string | null
  source_kind: string
  created_at: string
  updated_at: string
  thumbnail_url: string
  proxy_url: string
  frame_url: string
}

export interface ScaleModel {
  px_per_cm_at_ref: number
  slope_per_px: number
}

export interface Gauge {
  id: string
  type: 'horizontal' | 'vertical'
  x1: number
  y1: number
  x2: number
  y2: number
  length_cm: number
}

export interface PerspectiveAnchor {
  wx: number
  wy: number
  x: number
  y: number
}

export interface PerspectiveModel {
  enabled: boolean
  anchors: PerspectiveAnchor[]
  matrix: number[][] | null
  rms_px: number | null
}

export interface CalibrationData {
  name: string
  image_width: number
  image_height: number
  x_ref_px: number
  horizontal: ScaleModel
  vertical: ScaleModel
  radial_k1: number
  radial_k2: number
  launch_x_px: number
  launch_y_px: number
  ground_y_px: number
  gauges: Gauge[]
  lens_reference_points: number[][]
  perspective: PerspectiveModel
  reference_video_id: string | null
  reference_media_id?: string | null
  reference_frame: number
  notes: string
}

export interface CalibrationSummary {
  mode: 'scales' | 'perspective'
  horizontal_px_per_10cm: number
  vertical_px_per_10cm: number
  horizontal_slope_per_1000px: number
  vertical_slope_per_1000px: number
  x_ref_px: number
  launch_x_px: number
  launch_y_px: number
  perspective_anchors: number
  perspective_rms_px: number | null
}

export interface CalibrationMedia {
  id: string
  filename: string
  kind: 'image' | 'video'
  width: number
  height: number
  frame_count: number
  fps: number
  created_at: string
  frame_url: string
}

export interface Calibration {
  id: number
  name: string
  data: CalibrationData
  is_default: boolean
  created_at: string
  updated_at: string
  summary: CalibrationSummary
}

export interface ShotSettings {
  rpm: number
  ball_type: 'blue' | 'yellow' | 'mixed'
  effective_fps: number
  process_trajectory: boolean
  process_rotation: boolean
  blurry: boolean
}

export interface Shot {
  id: string
  batch_id: string
  video_id: string | null
  shot_index: number
  video_name: string
  settings: ShotSettings
  width: number
  height: number
  frame_count: number
  container_fps: number
  status: string
  progress: number
  stage: string
  error: string | null
  created_at: string
  processing_meta?: { analysis_source?: string; [k: string]: unknown }
}

export interface BatchSummary {
  balls: number
  balls_total_created: number
  videos_done: number
  videos_failed: number
  blue_balls: number
  yellow_balls: number
  rotation_balls: number
  gravity_mean_m_s2: number | null
  gravity_std_m_s2: number | null
  gravity_relative_error_pct: number | null
}

export interface Batch {
  id: string
  name: string
  calibration_id: number | null
  calibration: CalibrationData
  status: string
  progress: number
  stage: string
  message: string | null
  error: string | null
  video_count: number
  ball_count: number
  summary: BatchSummary | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  shots?: Shot[]
  // Only included by /api/balls batch summaries
  created?: string
  status_label?: string
}

export interface RotationSample {
  frame: number
  rpm: number
}

export interface Ball {
  id: string
  shot_id: string
  batch_id: string
  batch_name: string
  video_id: string
  video_name: string
  index: number
  name: string
  color: BallColor
  rpm: number
  track_index: number
  fit_ok: boolean
  fit_error?: string
  effective_fps: number
  blurry: boolean
  trajectory_processed: boolean
  rotation_processed: boolean
  rotation_available: boolean
  launch_frame: number
  launch_offset_s: number
  launch_time_s: number | null
  apex_frame: number | null
  end_frame: number
  cut_frame: number | null
  observed_first_frame: number
  observed_last_frame: number
  launch_x_px: number
  launch_y_px: number
  launch_x_world_cm: number
  launch_y_world_cm: number
  launch_point_method: 'common' | 'detected' | 'prior'
  launch_point_n_balls: number
  launch_detection_spread_px: number | null
  vx_m_s: number
  vy_m_s: number
  apex_height_cm: number | null
  flight_time_s: number
  speed_m_s: number | null
  angle_deg: number | null
  gravity_measured_m_s2: number | null
  fit_rms_cm: number
  fit_rms_x_cm: number
  fit_rms_y_cm: number
  n_inliers: number
  n_observations: number
  confidence: number
  flags: string[]
  path_px: [number, number, number][]
  observations_px: [number, number, number][]
  continuation_px?: [number, number, number][]
  initial_rotation_rpm: number | null
  peak_rotation_rpm: number | null
  rotation_confidence: number
  rotation_uncertainty_rpm: number | null
  rotation_series: [number, number][]
  rotation_method: string | null
  rotation_flags: string[]
  first_launch_frame: number
  last_launch_frame: number
}

export interface BatchBrief {
  id: string
  name: string
  summary: BatchSummary | null
  created_at: string
  calibration?: string | null
  status?: string
}

export interface ExplorePayload {
  shot: Shot
  batch: Batch
  video: Video
  calibration: CalibrationData
  balls: Ball[]
  failed_tracks: number
  first_launch_frame: number
  last_launch_frame: number
  frame_count: number
  container_fps: number
  effective_fps: number
  frame_times: number[]
}

export interface SampleFile {
  filename: string
  imported: boolean
}

export interface LensSolution {
  k1: number
  residual_before: number
  residual_after: number
  relative_improvement: number
  confident: boolean
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  let response: Response
  try {
    response = await fetch(path, { ...options, headers })
  } catch (err) {
    throw new Error('Cannot reach the ArcWatcher backend. Is the server running?')
  }
  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`
    try {
      const data = await response.json()
      if (data?.detail) detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)
    } catch {
      // keep the status fallback
    }
    throw new Error(detail)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const api = {
  health: () => request<{ ok: boolean; version: string }>('/api/health'),
  // videos
  listVideos: () => request<{ videos: Video[] }>('/api/videos'),
  uploadVideos: (files: File[]) => {
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f, f.name))
    return request<{ uploaded: Video[]; errors: { filename: string; error: string }[] }>('/api/videos/upload', {
      method: 'POST',
      body: fd,
    })
  },
  patchVideo: (id: string, changes: Record<string, unknown>) =>
    request<{ video: Video }>(`/api/videos/${id}`, { method: 'PATCH', body: JSON.stringify(changes) }),
  bulkUpdateVideos: (ids: string[], changes: Record<string, unknown>) =>
    request<{ videos: Video[] }>('/api/videos/bulk-update', {
      method: 'POST',
      body: JSON.stringify({ ids, changes }),
    }),
  deleteVideo: (id: string) => request<{ ok: boolean }>(`/api/videos/${id}`, { method: 'DELETE' }),
  // samples
  getSamples: () => request<{ sample_dir: string; available: SampleFile[]; new_count: number }>('/api/samples'),
  importSamples: () =>
    request<{ imported: Video[]; skipped: string[]; errors: { filename: string; error: string }[] }>(
      '/api/samples/import',
      { method: 'POST' },
    ),
  // calibrations
  listCalibrations: () => request<{ calibrations: Calibration[] }>('/api/calibrations'),
  createCalibration: (payload: { name?: string; data?: CalibrationData }) =>
    request<{ calibration: Calibration }>('/api/calibrations', { method: 'POST', body: JSON.stringify(payload) }),
  updateCalibration: (id: number, payload: { name?: string; data?: CalibrationData; is_default?: boolean }) =>
    request<{ calibration: Calibration }>(`/api/calibrations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteCalibration: (id: number) => request<{ ok: boolean }>(`/api/calibrations/${id}`, { method: 'DELETE' }),
  solveGauges: (calibration: CalibrationData, gauges: Gauge[]) =>
    request<{ data: CalibrationData; summary: CalibrationSummary }>('/api/calibrations/solve-gauges', {
      method: 'POST',
      body: JSON.stringify({ calibration, gauges }),
    }),
  solveLens: (calibration: CalibrationData, points: number[][]) =>
    request<LensSolution>('/api/calibrations/solve-lens', {
      method: 'POST',
      body: JSON.stringify({ calibration, points }),
    }),
  solvePerspective: (calibration: CalibrationData, anchors: PerspectiveAnchor[]) =>
    request<{ data: CalibrationData; summary: CalibrationSummary }>('/api/calibrations/solve-perspective', {
      method: 'POST',
      body: JSON.stringify({ calibration, anchors }),
    }),
  // calibration reference media
  listCalibrationMedia: () => request<{ media: CalibrationMedia[] }>('/api/calibration-media'),
  uploadCalibrationMedia: (file: File) => {
    const fd = new FormData()
    fd.append('file', file, file.name)
    return request<{ media: CalibrationMedia }>('/api/calibration-media', { method: 'POST', body: fd })
  },
  deleteCalibrationMedia: (id: string) => request<{ ok: boolean }>(`/api/calibration-media/${id}`, { method: 'DELETE' }),
  // batches
  listBatches: () => request<{ batches: Batch[] }>('/api/batches'),
  getBatch: (id: string) => request<{ batch: Batch }>(`/api/batches/${id}`),
  createBatch: (payload: { name?: string; video_ids: string[]; calibration_id?: number | null }) =>
    request<{ batch: Batch }>('/api/batches', { method: 'POST', body: JSON.stringify(payload) }),
  deleteBatch: (id: string) => request<{ ok: boolean }>(`/api/batches/${id}`, { method: 'DELETE' }),
  // results
  getBalls: (batchId?: string) =>
    request<{ balls: Ball[]; batches: BatchBrief[] }>(
      batchId ? `/api/balls?batch_id=${encodeURIComponent(batchId)}` : '/api/balls',
    ),
  getExplore: (shotId: string) => request<ExplorePayload>(`/api/explore/${shotId}`),
  getBatchBalls: (batchId: string) =>
    request<{ batch: Batch; balls: Ball[] }>(`/api/batches/${batchId}/balls`),
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
