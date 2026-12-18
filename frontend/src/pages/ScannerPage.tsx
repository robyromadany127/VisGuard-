import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileWarning,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { apiUrl, uploadScan } from '../api'
import type { ScanResult, SSEStageEvent } from '../types'
import BeforeAfterSlider from '../components/BeforeAfterSlider'
import LazyForensicImage from '../components/LazyForensicImage'
import SseStageTimeline, { type StageState } from '../components/SseStageTimeline'

interface ScannerPageProps {
  pendingAttackFile?: { url: string; filename: string } | null
  onConsumedPendingFile?: () => void
  onTelemetryRefresh?: () => void
}

const initialStages = (): StageState[] => [
  { id: 'layer1_done', label: 'Layer 1: Binary Audit', tech: 'Native Go (EXIF/PNG/EOF)', status: 'pending' },
  { id: 'layer2_done', label: 'Layer 2: CV Forensic', tech: 'Alpha / LAB CLAHE / Residual', status: 'pending' },
  { id: 'layer3_done', label: 'Layer 3: Lazy OCR & Risk', tech: 'On-Demand ONNX / Tesseract', status: 'pending' },
  { id: 'sanitized_done', label: 'Auto-Sanitization', tech: 'Metadata Strip + Telea Inpaint', status: 'pending' },
]

export default function ScannerPage({
  pendingAttackFile,
  onConsumedPendingFile,
  onTelemetryRefresh,
}: ScannerPageProps) {
  const [bypassCache, setBypassCache] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stages, setStages] = useState<StageState[]>(initialStages)
  const [cacheHit, setCacheHit] = useState(false)
  const [streamMode, setStreamMode] = useState('Idle')
  const [result, setResult] = useState<ScanResult | null>(null)
  const [sliderTarget, setSliderTarget] = useState<'stealth_reveal' | 'clahe' | 'sanitized'>('stealth_reveal')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const sseRef = useRef<EventSource | null>(null)

  const closeStream = () => {
    if (sseRef.current) {
      sseRef.current.close()
      sseRef.current = null
    }
  }

  useEffect(() => () => closeStream(), [])

  const startScanWithFile = useCallback(
    async (file: File) => {
      closeStream()
      setError(null)
      setResult(null)
      setCacheHit(false)
      setScanning(true)
      setStreamMode('Connecting SSE...')
      setStages([
        { id: 'layer1_done', label: 'Layer 1: Binary Audit', tech: 'Native Go (EXIF/PNG/EOF)', status: 'running' },
        { id: 'layer2_done', label: 'Layer 2: CV Forensic', tech: 'Alpha / LAB CLAHE / Residual', status: 'pending' },
        { id: 'layer3_done', label: 'Layer 3: Lazy OCR & Risk', tech: 'On-Demand ONNX / Tesseract', status: 'pending' },
        { id: 'sanitized_done', label: 'Auto-Sanitization', tech: 'Metadata Strip + Telea Inpaint', status: 'pending' },
      ])

      try {
        const accepted = await uploadScan(file, bypassCache)
        setCacheHit(accepted.cache_hit)

        if (accepted.cache_hit && accepted.result) {
          const cached = accepted.result
          setStages([
            { id: 'layer1_done', label: 'Layer 1: Binary Audit', tech: 'Native Go (EXIF/PNG/EOF)', status: 'done', elapsedMs: cached.layer1.elapsed_ms },
            { id: 'layer2_done', label: 'Layer 2: CV Forensic', tech: 'Alpha / LAB CLAHE / Residual', status: 'done', elapsedMs: cached.layer2?.elapsed_ms },
            { id: 'layer3_done', label: 'Layer 3: Lazy OCR & Risk', tech: 'On-Demand ONNX / Tesseract', status: 'done', elapsedMs: cached.layer3?.elapsed_ms },
            { id: 'sanitized_done', label: 'Auto-Sanitization', tech: 'Metadata Strip + Telea Inpaint', status: 'done', elapsedMs: cached.sanitization?.elapsed_ms },
          ])
          setResult(cached)
          setStreamMode('Redis Instant Hit (<5 ms)')
          setScanning(false)
          onTelemetryRefresh?.()
          return
        }

        setStreamMode('SSE Live Stream')
        const es = new EventSource(apiUrl(accepted.stream_url))
        sseRef.current = es

        es.addEventListener('stage', (ev) => {
          const parsed = JSON.parse((ev as MessageEvent).data) as SSEStageEvent
          if (parsed.stage === 'layer1_done') {
            setStages((prev) =>
              prev.map((s) =>
                s.id === 'layer1_done'
                  ? { ...s, status: 'done', elapsedMs: parsed.elapsed_ms }
                  : s.id === 'layer2_done' && s.status === 'pending'
                  ? { ...s, status: 'running' }
                  : s
              )
            )
          } else if (parsed.stage === 'layer2_done') {
            setStages((prev) =>
              prev.map((s) =>
                s.id === 'layer1_done'
                  ? { ...s, status: 'done' }
                  : s.id === 'layer2_done'
                  ? { ...s, status: 'done', elapsedMs: parsed.elapsed_ms }
                  : s.id === 'layer3_done' && s.status === 'pending'
                  ? { ...s, status: 'running' }
                  : s
              )
            )
          } else if (parsed.stage === 'layer3_done') {
            setStages((prev) =>
              prev.map((s) =>
                s.id === 'layer1_done' || s.id === 'layer2_done'
                  ? { ...s, status: 'done' }
                  : s.id === 'layer3_done'
                  ? { ...s, status: 'done', elapsedMs: parsed.elapsed_ms }
                  : s.id === 'sanitized_done' && s.status === 'pending'
                  ? { ...s, status: 'running' }
                  : s
              )
            )
          } else if (parsed.stage === 'sanitized_done') {
            setStages((prev) =>
              prev.map((s) =>
                s.id === 'sanitized_done'
                  ? { ...s, status: 'done', elapsedMs: parsed.elapsed_ms }
                  : { ...s, status: 'done' }
              )
            )
          } else if (parsed.stage === 'completed') {
            const full = parsed.payload as ScanResult
            setResult(full)
            setStages([
              { id: 'layer1_done', label: 'Layer 1: Binary Audit', tech: 'Native Go (EXIF/PNG/EOF)', status: 'done', elapsedMs: full.layer1.elapsed_ms },
              { id: 'layer2_done', label: 'Layer 2: CV Forensic', tech: 'Alpha / LAB CLAHE / Residual', status: 'done', elapsedMs: full.layer2?.elapsed_ms },
              { id: 'layer3_done', label: 'Layer 3: Lazy OCR & Risk', tech: 'On-Demand ONNX / Tesseract', status: 'done', elapsedMs: full.layer3?.elapsed_ms },
              { id: 'sanitized_done', label: 'Auto-Sanitization', tech: 'Metadata Strip + Telea Inpaint', status: 'done', elapsedMs: full.sanitization?.elapsed_ms },
            ])
            setStreamMode('SSE Completed')
            setScanning(false)
            es.close()
            onTelemetryRefresh?.()
          } else if (parsed.stage === 'error') {
            const errPayload = parsed.payload as { error?: string }
            setError(errPayload?.error || 'Scan failed during processing')
            setScanning(false)
            es.close()
          }
        })

        es.onerror = () => {
          if (sseRef.current) {
            setStreamMode('SSE Closed')
            setScanning(false)
            es.close()
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Scan request failed')
        setScanning(false)
      }
    },
    [bypassCache, onTelemetryRefresh]
  )

  useEffect(() => {
    if (!pendingAttackFile) return
    let cancelled = false
    ;(async () => {
      try {
        const resp = await fetch(apiUrl(pendingAttackFile.url))
        const blob = await resp.blob()
        if (cancelled) return
        const f = new File([blob], pendingAttackFile.filename, { type: blob.type || 'image/png' })
        onConsumedPendingFile?.()
        await startScanWithFile(f)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed loading sample from Attack Lab')
          onConsumedPendingFile?.()
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pendingAttackFile, onConsumedPendingFile, startScanWithFile])

  const onFileChange = (files: FileList | null) => {
    if (!files || files.length === 0) return
    void startScanWithFile(files[0])
  }

  const verdictStyle =
    result?.verdict === 'BLOCKED'
      ? 'border-rose-500/50 bg-rose-950/30 text-rose-200'
      : result?.verdict === 'SUSPICIOUS'
      ? 'border-amber-500/50 bg-amber-950/30 text-amber-200'
      : 'border-emerald-500/50 bg-emerald-950/30 text-emerald-200'

  return (
    <div className="space-y-6">
      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          onFileChange(e.dataTransfer.files)
        }}
        className="rounded-2xl border-2 border-dashed border-slate-700 bg-slate-900/50 p-6 text-center transition hover:border-cyan-500/60"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => onFileChange(e.target.files)}
        />
        <div className="mx-auto flex max-w-xl flex-col items-center">
          <div className="mb-3 rounded-2xl bg-cyan-500/10 p-3 text-cyan-400 ring-1 ring-cyan-500/30">
            <Upload className="h-7 w-7" />
          </div>
          <h2 className="text-lg font-semibold text-white">
            Upload Image for 3-Layer Visual Prompt Injection & Binary Audit
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Detects EXIF/PNG metadata scripts, EOF trailing payloads, FigStep typographic jailbreaks,
            low-contrast stealth text, and Alpha-channel hidden instructions.
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={scanning}
              onClick={() => fileInputRef.current?.click()}
              className="rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              {scanning ? 'Scanning via SSE...' : 'Select Image File'}
            </button>
            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-700 bg-slate-950/60 px-3.5 py-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={bypassCache}
                onChange={(e) => setBypassCache(e.target.checked)}
                className="accent-cyan-400"
              />
              Bypass Redis Cache (Force Cold Run)
            </label>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Real-time SSE Stepper */}
      <SseStageTimeline stages={stages} cacheHit={cacheHit} streamMode={streamMode} />

      {/* Completed Result Section */}
      {result && (
        <div className="space-y-6">
          {/* Verdict Banner */}
          <div className={`rounded-2xl border p-5 ${verdictStyle}`}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                {result.verdict === 'BLOCKED' ? (
                  <ShieldAlert className="mt-0.5 h-8 w-8 text-rose-400" />
                ) : result.verdict === 'SUSPICIOUS' ? (
                  <FileWarning className="mt-0.5 h-8 w-8 text-amber-400" />
                ) : (
                  <ShieldCheck className="mt-0.5 h-8 w-8 text-emerald-400" />
                )}
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xl font-bold tracking-tight">
                      VERDICT: {result.verdict}
                    </span>
                    <span className="rounded-full bg-slate-950/60 px-2.5 py-0.5 font-mono text-xs">
                      Risk Score: {result.overall_risk_score}/100
                    </span>
                    <span className="rounded-full bg-slate-950/60 px-2.5 py-0.5 font-mono text-xs">
                      {result.total_elapsed_ms.toFixed(1)} ms
                    </span>
                  </div>
                  <p className="mt-1 text-sm opacity-90">{result.summary}</p>
                  <p className="mt-1 font-mono text-[11px] opacity-75">
                    File: {result.filename} | SHA-256: {result.sha256.slice(0, 20)}... | OCR: {result.layer3?.ocr_backend}
                    {result.layer3?.model_was_cold_loaded ? ` (Lazy Cold-Loaded in ${result.layer3.model_load_time_ms} ms)` : ''}
                  </p>
                </div>
              </div>

              {result.sanitization?.sanitized_url && (
                <a
                  href={apiUrl(`${result.sanitization.sanitized_url}?download=1`)}
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-950/80 px-4 py-2.5 text-sm font-semibold text-cyan-300 ring-1 ring-cyan-500/40 transition hover:bg-slate-900"
                >
                  <Download className="h-4 w-4" />
                  Download Sanitized PNG
                </a>
              )}
            </div>
          </div>

          {/* Layer 1 & Layer 3 Findings Summary */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Layer 1 Card */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Layer 1: Binary, Metadata & EOF Integrity (Go)
                </h3>
                <span className="font-mono text-xs text-cyan-300">
                  Risk: {result.layer1.risk_score}/100
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs text-slate-300 sm:grid-cols-4">
                <div className="rounded-lg bg-slate-950/70 p-2.5">
                  <div className="text-slate-500">Format</div>
                  <div className="font-semibold text-white">{result.layer1.detected_format}</div>
                </div>
                <div className="rounded-lg bg-slate-950/70 p-2.5">
                  <div className="text-slate-500">Size</div>
                  <div className="font-semibold text-white">{(result.layer1.file_size_bytes / 1024).toFixed(1)} KB</div>
                </div>
                <div className="rounded-lg bg-slate-950/70 p-2.5">
                  <div className="text-slate-500">Metadata</div>
                  <div className="font-semibold text-white">{result.layer1.metadata_count} chunks</div>
                </div>
                <div className="rounded-lg bg-slate-950/70 p-2.5">
                  <div className="text-slate-500">EOF Trailing</div>
                  <div className={`font-semibold ${result.layer1.trailing_bytes > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {result.layer1.trailing_bytes} bytes
                  </div>
                </div>
              </div>

              <div className="mt-3 space-y-2">
                {result.layer1.findings.length === 0 ? (
                  <p className="flex items-center gap-2 text-xs text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" /> Clean binary structure — no suspicious chunks or trailing bytes.
                  </p>
                ) : (
                  result.layer1.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">
                          {f.source} :: {f.key}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            f.severity === 'high'
                              ? 'bg-rose-500/20 text-rose-300'
                              : f.severity === 'medium'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {f.severity}
                        </span>
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-slate-400">
                        {f.value_preview}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Layer 3 Card */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Layer 3: OCR Extraction & Visual Prompt Injection Guardrail
                </h3>
                <span className="font-mono text-xs text-cyan-300">
                  Risk: {result.layer3?.risk_score ?? 0}/100
                </span>
              </div>

              {result.layer3?.triggered_rules && result.layer3.triggered_rules.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {result.layer3.triggered_rules.map((rule, i) => (
                    <span
                      key={i}
                      className="rounded-full bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300 ring-1 ring-rose-500/30"
                    >
                      {rule}
                    </span>
                  ))}
                </div>
              )}

              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {!result.layer3?.findings || result.layer3.findings.length === 0 ? (
                  <p className="text-xs text-slate-400">No text regions extracted.</p>
                ) : (
                  result.layer3.findings.map((box, idx) => (
                    <div
                      key={idx}
                      className={`rounded-lg border p-2.5 text-xs ${
                        box.is_flagged
                          ? 'border-rose-500/40 bg-rose-950/20'
                          : 'border-slate-800 bg-slate-950/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-200">
                          [{box.view}] {box.category}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          conf {(box.confidence * 100).toFixed(0)}%
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-300">{box.text}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Interactive Before/After Slider */}
          {result.layer2?.artifact_urls && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-400">Comparison Target:</span>
                {(['stealth_reveal', 'clahe', 'sanitized'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSliderTarget(key)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      sliderTarget === key
                        ? 'bg-cyan-500 text-slate-950'
                        : 'bg-slate-900 text-slate-300 ring-1 ring-slate-700 hover:bg-slate-800'
                    }`}
                  >
                    {key === 'stealth_reveal'
                      ? 'Stealth Residual Reveal'
                      : key === 'clahe'
                      ? 'CIELAB CLAHE'
                      : 'Sanitized Output'}
                  </button>
                ))}
              </div>
              <BeforeAfterSlider
                beforeSrc={result.layer2.artifact_urls.original}
                afterSrc={result.layer2.artifact_urls[sliderTarget] || result.layer2.artifact_urls.stealth_reveal}
                beforeLabel="Original Image"
                afterLabel={sliderTarget.replace('_', ' ').toUpperCase()}
              />
            </div>
          )}

          {/* Lazy-Loaded Forensic Gallery */}
          {result.layer2?.artifact_urls && (
            <div>
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Layer 2 & Sanitization Forensic Maps (Viewport Lazy-Loaded)
                  </h3>
                  <p className="text-xs text-slate-400">
                    Each high-resolution forensic map loads only when scrolled into the viewport via IntersectionObserver.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <LazyForensicImage
                  src={result.layer2.artifact_urls.original}
                  title="1. Normalized Original"
                  subtitle="Alpha-flattened white canvas baseline"
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.stealth_reveal}
                  title="2. Median-Residual Stealth Reveal"
                  subtitle={`Max ΔI=${result.layer2.max_residual_delta} | Energy=${result.layer2.low_contrast_energy}%`}
                  badge={result.layer3?.stealth_text_detected ? 'Stealth Exposed!' : undefined}
                  highlight={result.layer3?.stealth_text_detected}
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.alpha_reveal}
                  title="3. Alpha-Channel Forensic Reveal"
                  subtitle={`Has Alpha=${String(result.layer2.has_alpha)} | Score=${result.layer2.alpha_anomaly_score}`}
                  badge={result.layer2.has_alpha_stealth ? 'Alpha Anomaly' : undefined}
                  highlight={result.layer2.has_alpha_stealth}
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.clahe}
                  title="4. CIELAB L* CLAHE"
                  subtitle="Adaptive local luminance contrast amplification"
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.residual}
                  title="5. High-Pass Residual Heatmap"
                  subtitle={`Laplacian Var=${result.layer2.laplacian_variance}`}
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.overlay || result.sanitization?.overlay_url || ''}
                  title="6. Guardrail Detection Overlay"
                  subtitle={`Inpainted regions: ${result.sanitization?.regions_inpainted ?? 0}`}
                />
                <LazyForensicImage
                  src={result.layer2.artifact_urls.sanitized || result.sanitization?.sanitized_url || ''}
                  title="7. Sanitized VLM-Safe PNG"
                  subtitle="Metadata stripped + injection regions inpainted"
                  badge="Ready for VLM"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
