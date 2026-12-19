export const BLUE = '#5b8cff'
export const YELLOW = '#ffc53d'
export const BLUE_DARK = '#243b7a'
export const YELLOW_DARK = '#7a5a12'

export function num(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  const abs = Math.abs(value)
  if (abs !== 0 && (abs >= 10000 || abs < 0.001)) return value.toExponential(2)
  return value.toFixed(digits)
}

export function signed(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}`
}

export function seconds(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)} s`
}

export function signedFixed(value: number, digits = 1): string {
  return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}`
}

export function pct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return `${(value * 100).toFixed(digits)}%`
}

export function fileSize(bytes: number): string {
  if (!bytes) return '—'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export function duration(sec: number): string {
  if (!sec) return '—'
  const s = Math.round(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function ballColor(color: string): string {
  return color === 'yellow' ? YELLOW : BLUE
}

export function ballColorSoft(color: string): string {
  return color === 'yellow' ? 'rgba(255,197,61,0.16)' : 'rgba(91,140,255,0.16)'
}

export function qualityLabel(confidence: number): string {
  if (confidence >= 0.72) return 'High'
  if (confidence >= 0.5) return 'Medium'
  return 'Low'
}

export function qualityClass(confidence: number): string {
  if (confidence >= 0.72) return 'good'
  if (confidence >= 0.5) return 'mid'
  return 'low'
}

export function rotationConfidenceLabel(value: number): string {
  if (value >= 0.65) return 'Good'
  if (value >= 0.4) return 'Fair'
  return 'Low'
}

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export function fps(value: number): string {
  if (!isFinite(value)) return '—'
  return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(2)
}

export function ballCountLabel(n: number): string {
  return `${n} ball${n === 1 ? '' : 's'}`
}

export function gravityVerdict(value: number | null | undefined): { label: string; tone: 'good' | 'warn' | 'bad' | 'muted' } {
  if (value === null || value === undefined) return { label: 'No gravity check', tone: 'muted' }
  const err = (value / 9.80665 - 1) * 100
  if (Math.abs(err) <= 2) return { label: `Gravity ${value.toFixed(2)} m/s²`, tone: 'good' }
  if (Math.abs(err) <= 5) return { label: `Gravity ${value.toFixed(2)} m/s²`, tone: 'warn' }
  return { label: `Gravity ${value.toFixed(2)} m/s²`, tone: 'bad' }
}
