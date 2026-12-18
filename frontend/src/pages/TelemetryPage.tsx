import { useCallback, useEffect, useState } from 'react'
import { Cloud, Cpu, Database, RefreshCw, Trash2, Unplug } from 'lucide-react'
import { clearRedisCache, evictModel, fetchTelemetry } from '../api'
import type { TelemetryResponse } from '../types'

export default function TelemetryPage() {
  const [data, setData] = useState<TelemetryResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const res = await fetchTelemetry()
      setData(res)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed loading telemetry')
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => clearInterval(timer)
  }, [refresh])

  const handleEvict = async () => {
    setBusy(true)
    try {
      await evictModel()
      setMsg('Lazy OCR model evicted from RAM; next Layer 3 scan will trigger cold reload.')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleClearCache = async () => {
    setBusy(true)
    try {
      const res = await clearRedisCache()
      setMsg(`Cleared ${res.cleared_keys} cached scan keys (${res.mode}).`)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div>
          <h2 className="text-lg font-semibold text-white">
            Redis, Cloudflare Edge & Lazy Model Telemetry
          </h2>
          <p className="text-xs text-slate-400">
            Live introspection of Redis cache/queue metrics, Cloudflare proxy headers, and backend Lazy OCR memory lifecycle.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleEvict}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-3.5 py-2 text-xs font-semibold text-amber-300 ring-1 ring-amber-500/40 hover:bg-amber-500/30"
          >
            <Unplug className="h-3.5 w-3.5" />
            Evict Lazy Model
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleClearCache}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/20 px-3.5 py-2 text-xs font-semibold text-rose-300 ring-1 ring-rose-500/40 hover:bg-rose-500/30"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Redis Cache
          </button>
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 px-4 py-2.5 text-xs text-cyan-200">
          {msg}
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Redis Card */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="mb-3 flex items-center gap-2 text-rose-400">
              <Database className="h-4 w-4" />
              <h3 className="text-sm font-semibold text-white">Redis Store ({data.mode})</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-400">Connection</dt>
                <dd className="font-mono text-emerald-400">
                  {data.redis.connected ? 'Redis Connected' : 'Local Memory Fallback'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Active Cache Keys</dt>
                <dd className="font-mono text-white">{data.redis.cache_keys}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Queue Depth (visguard:jobs)</dt>
                <dd className="font-mono text-white">{data.redis.queue_depth}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Cache Hits / Misses</dt>
                <dd className="font-mono text-cyan-300">
                  {data.redis.cache_hits} / {data.redis.cache_misses} ({data.redis.cache_hit_rate.toFixed(1)}%)
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Total Scans</dt>
                <dd className="font-mono text-white">{data.redis.total_scans}</dd>
              </div>
            </dl>
          </div>

          {/* Worker Lazy Model Card */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="mb-3 flex items-center gap-2 text-cyan-400">
              <Cpu className="h-4 w-4" />
              <h3 className="text-sm font-semibold text-white">Python Worker Lazy OCR</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-400">Model State</dt>
                <dd className={`font-mono font-semibold ${data.worker.loaded ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {data.worker.loaded ? 'LOADED IN RAM' : 'UNLOADED (IDLE SAVED)'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Engine Backend</dt>
                <dd className="font-mono text-slate-200">{data.worker.backend}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">RSS Memory (Baseline / Now)</dt>
                <dd className="font-mono text-white">
                  {data.worker.baseline_rss_mb ?? '-'} / {data.worker.current_rss_mb ?? '-'} MB
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Cold Load Time</dt>
                <dd className="font-mono text-cyan-300">{data.worker.last_load_time_ms ?? 0} ms</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Auto-Evict Countdown</dt>
                <dd className="font-mono text-slate-300">
                  {data.worker.loaded ? `${data.worker.seconds_until_evict ?? 0}s` : 'Already Evicted'}
                </dd>
              </div>
            </dl>
          </div>

          {/* Cloudflare Card */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="mb-3 flex items-center gap-2 text-orange-400">
              <Cloud className="h-4 w-4" />
              <h3 className="text-sm font-semibold text-white">Cloudflare Proxy & SSE Headers</h3>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-400">CF-Ray</dt>
                <dd className="font-mono text-slate-200">{data.cloudflare.cf_ray || 'Direct Local (No CF Proxy)'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">CF-Connecting-IP</dt>
                <dd className="font-mono text-slate-200">{data.cloudflare.cf_connecting_ip || data.cloudflare.client_ip}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">CF-IPCountry</dt>
                <dd className="font-mono text-slate-200">{data.cloudflare.cf_ipcountry || '-'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">SSE Cache-Control</dt>
                <dd className="font-mono text-emerald-400">no-cache, no-transform</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">Heartbeat Interval</dt>
                <dd className="font-mono text-slate-200">15s (Prevents 100s timeout)</dd>
              </div>
            </dl>
          </div>
        </div>
      )}

      {/* Recent Scan History */}
      {data && (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/70">
          <div className="border-b border-slate-800 px-4 py-3 text-sm font-semibold text-white">
            Recent Audit History
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Job ID</th>
                <th className="px-4 py-2.5">Filename</th>
                <th className="px-4 py-2.5">Verdict</th>
                <th className="px-4 py-2.5">Risk</th>
                <th className="px-4 py-2.5">Cache</th>
                <th className="px-4 py-2.5">Elapsed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {data.history.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No scans recorded yet.
                  </td>
                </tr>
              ) : (
                data.history.map((item) => (
                  <tr key={item.job_id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2 font-mono text-slate-300">{item.job_id}</td>
                    <td className="px-4 py-2 text-slate-200">{item.filename}</td>
                    <td className="px-4 py-2 font-semibold">{item.verdict}</td>
                    <td className="px-4 py-2 font-mono text-cyan-300">{item.overall_risk_score}</td>
                    <td className="px-4 py-2 font-mono text-slate-400">{item.cache_hit ? 'HIT' : 'MISS'}</td>
                    <td className="px-4 py-2 font-mono text-slate-300">{item.total_elapsed_ms.toFixed(1)} ms</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
