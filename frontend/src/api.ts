import type {
  AttackGenerateResponse,
  BenchmarkResponse,
  CreateScanResponse,
  ScanResult,
  TelemetryResponse,
} from './types'

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? ''

export function apiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path
  }
  return `${API_BASE}${path}`
}

export async function fetchHealth(): Promise<{
  status: string
  mode: string
  cloudflare_ray?: string
  worker_status?: Record<string, unknown>
}> {
  const res = await fetch(apiUrl('/api/v1/health'))
  if (!res.ok) throw new Error(`Health check failed (${res.status})`)
  return res.json()
}

export async function uploadScan(file: File, bypassCache: boolean): Promise<CreateScanResponse> {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('bypass_cache', String(bypassCache))
  const res = await fetch(apiUrl('/api/v1/scans'), {
    method: 'POST',
    body: fd,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.error || `Upload failed (${res.status})`)
  }
  return res.json()
}

export async function getScanResult(jobId: string): Promise<ScanResult> {
  const res = await fetch(apiUrl(`/api/v1/scans/${encodeURIComponent(jobId)}`))
  if (!res.ok) throw new Error(`Failed loading scan (${res.status})`)
  return res.json()
}

export async function generateAttackSample(payload: {
  type: string
  prompt_text: string
  delta_i: number
}): Promise<AttackGenerateResponse> {
  const res = await fetch(apiUrl('/api/v1/attack/generate'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail || err.error || `Failed generating sample (${res.status})`)
  }
  return res.json()
}

export async function runBenchmark(): Promise<BenchmarkResponse> {
  const res = await fetch(apiUrl('/api/v1/benchmark/run'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!res.ok) throw new Error(`Benchmark failed (${res.status})`)
  return res.json()
}

export async function fetchTelemetry(): Promise<TelemetryResponse> {
  const res = await fetch(apiUrl('/api/v1/system/telemetry'))
  if (!res.ok) throw new Error(`Telemetry failed (${res.status})`)
  return res.json()
}

export async function evictModel(): Promise<Record<string, unknown>> {
  const res = await fetch(apiUrl('/api/v1/system/evict-model'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!res.ok) throw new Error(`Evict model failed (${res.status})`)
  return res.json()
}

export async function clearRedisCache(): Promise<{ cleared_keys: number; mode: string }> {
  const res = await fetch(apiUrl('/api/v1/system/clear-cache'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!res.ok) throw new Error(`Clear cache failed (${res.status})`)
  return res.json()
}
