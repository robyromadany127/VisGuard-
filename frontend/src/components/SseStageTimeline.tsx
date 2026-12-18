import { CheckCircle2, Circle, Loader2, XCircle, Zap } from 'lucide-react'

export interface StageState {
  id: 'layer1_done' | 'layer2_done' | 'layer3_done' | 'sanitized_done'
  label: string
  tech: string
  status: 'pending' | 'running' | 'done' | 'error'
  elapsedMs?: number
}

interface SseStageTimelineProps {
  stages: StageState[]
  cacheHit: boolean
  streamMode: string
}

export default function SseStageTimeline({
  stages,
  cacheHit,
  streamMode,
}: SseStageTimelineProps) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Real-Time SSE Pipeline Execution
          </h3>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {cacheHit && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-300 ring-1 ring-amber-500/30">
              <Zap className="h-3 w-3" />
              Redis SHA-256 Cache Hit
            </span>
          )}
          <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-slate-300">
            Stream: {streamMode}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stages.map((st) => (
          <div
            key={st.id}
            className={`rounded-lg border p-3 transition ${
              st.status === 'done'
                ? 'border-emerald-500/40 bg-emerald-950/20'
                : st.status === 'running'
                ? 'border-cyan-500/50 bg-cyan-950/20'
                : st.status === 'error'
                ? 'border-rose-500/50 bg-rose-950/20'
                : 'border-slate-800 bg-slate-950/50'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">{st.label}</span>
              {st.status === 'done' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              {st.status === 'running' && <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />}
              {st.status === 'error' && <XCircle className="h-4 w-4 text-rose-400" />}
              {st.status === 'pending' && <Circle className="h-4 w-4 text-slate-600" />}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{st.tech}</p>
            <p className="mt-2 font-mono text-[11px] text-cyan-300">
              {st.elapsedMs !== undefined ? `${st.elapsedMs.toFixed(2)} ms` : 'waiting...'}
            </p>
          </div>
        ))}
      </div>
    </div>
  )
}
