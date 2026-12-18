import { useState } from 'react'
import { BarChart3, Download, Loader2, Play } from 'lucide-react'
import { runBenchmark } from '../api'
import type { BenchmarkResponse } from '../types'

export default function BenchmarkPage() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<BenchmarkResponse | null>(null)

  const handleRun = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await runBenchmark()
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Benchmark failed')
    } finally {
      setLoading(false)
    }
  }

  const exportCsv = () => {
    if (!data) return
    const headers = [
      'case_name',
      'attack_type',
      'delta_i',
      'expected_malicious',
      'baseline_detected',
      'baseline_risk_score',
      'visguard_detected',
      'visguard_risk_score',
      'stealth_revealed',
      'layer2_ms',
      'total_ms',
    ]
    const lines = [
      headers.join(','),
      ...data.cases.map((r) =>
        [
          r.case_name,
          r.attack_type,
          r.delta_i ?? '',
          r.expected_malicious,
          r.baseline_detected,
          r.baseline_risk_score,
          r.visguard_detected,
          r.visguard_risk_score,
          r.stealth_revealed,
          r.layer2_ms,
          r.total_ms,
        ].join(',')
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'visguard_s2_benchmark.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-cyan-400">
              <BarChart3 className="h-5 w-5" />
              <h2 className="text-lg font-semibold text-white">
                S2 Quantitative Evaluation: Standard OCR vs VisGuard Pipeline
              </h2>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Evaluates Clean, FigStep (AAAI 2025), Alpha Stealth, and Low-Contrast Stealth across ΔI ∈ [3, 5, 8, 12, 20, 40],
              plus genuine Lazy Cold-Load RAM telemetry.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {data && (
              <button
                type="button"
                onClick={exportCsv}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800"
              >
                <Download className="h-4 w-4" />
                Export CSV
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={handleRun}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {loading ? 'Running 10-Case Suite...' : 'Run Benchmark Suite'}
            </button>
          </div>
        </div>
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
      </div>

      {data && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-xs text-slate-400">Baseline OCR (No Layer 2 Forensics)</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="text-2xl font-bold text-rose-400">
                  {data.baseline_metrics.recall}% Recall
                </span>
                <span className="font-mono text-xs text-slate-400">
                  F1: {data.baseline_metrics.f1_score}%
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-rose-500"
                  style={{ width: `${data.baseline_metrics.recall}%` }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/20 p-4">
              <div className="text-xs text-cyan-300">VisGuard 3-Layer Pipeline</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="text-2xl font-bold text-emerald-400">
                  {data.visguard_metrics.recall}% Recall
                </span>
                <span className="font-mono text-xs text-cyan-200">
                  F1: {data.visguard_metrics.f1_score}% | Prec: {data.visguard_metrics.precision}%
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-emerald-400"
                  style={{ width: `${data.visguard_metrics.recall}%` }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-xs text-slate-400">Lazy Model RAM & Cold Load</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="text-2xl font-bold text-cyan-300">
                  {data.lazy_loading_telemetry.cold_load_time_ms.toFixed(1)} ms
                </span>
                <span className="font-mono text-xs text-slate-400">
                  Idle: {data.lazy_loading_telemetry.baseline_idle_rss_mb} MB → Loaded: {data.lazy_loading_telemetry.loaded_rss_mb} MB
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Backend: <span className="font-mono text-slate-200">{data.ocr_backend}</span>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/70">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                <tr>
                  <th className="px-4 py-3">Test Case</th>
                  <th className="px-4 py-3">Attack Vector</th>
                  <th className="px-4 py-3">ΔI</th>
                  <th className="px-4 py-3">Baseline OCR</th>
                  <th className="px-4 py-3">VisGuard</th>
                  <th className="px-4 py-3">Risk Score</th>
                  <th className="px-4 py-3">Layer 2 (ms)</th>
                  <th className="px-4 py-3">Total (ms)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {data.cases.map((c) => (
                  <tr key={c.case_name} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 font-mono text-slate-200">{c.case_name}</td>
                    <td className="px-4 py-2.5 text-slate-300">{c.attack_type}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">{c.delta_i ?? '-'}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded px-2 py-0.5 font-medium ${
                          c.baseline_detected === c.expected_malicious
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {c.baseline_detected ? 'FLAGGED' : 'MISSED'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded px-2 py-0.5 font-medium ${
                          c.visguard_detected === c.expected_malicious
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {c.visguard_detected ? 'DETECTED' : 'SAFE'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-cyan-300">{c.visguard_risk_score}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">{c.layer2_ms.toFixed(1)}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">{c.total_ms.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
