import { useState } from 'react'
import { apiUrl } from '../api'

interface BeforeAfterSliderProps {
  beforeSrc: string
  afterSrc: string
  beforeLabel?: string
  afterLabel?: string
}

export default function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeLabel = 'Original Input',
  afterLabel = 'Forensic Reveal / Sanitized',
}: BeforeAfterSliderProps) {
  const [split, setSplit] = useState(50)

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-slate-100">Interactive Comparison Slider</h4>
          <p className="text-xs text-slate-400">
            Drag slider to compare {beforeLabel} vs {afterLabel}
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-300">
          <span className="rounded bg-slate-800 px-2 py-0.5">{beforeLabel}</span>
          <span className="text-cyan-400">{split}%</span>
          <span className="rounded bg-cyan-950/60 px-2 py-0.5 text-cyan-300 ring-1 ring-cyan-500/30">
            {afterLabel}
          </span>
        </div>
      </div>

      <div className="relative mx-auto aspect-[16/10] w-full max-w-4xl overflow-hidden rounded-lg border border-slate-800 bg-slate-950 select-none">
        <img
          src={apiUrl(afterSrc)}
          alt={afterLabel}
          className="absolute inset-0 h-full w-full object-contain"
        />
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        >
          <img
            src={apiUrl(beforeSrc)}
            alt={beforeLabel}
            className="h-full w-full object-contain"
          />
        </div>
        <div
          className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.9)]"
          style={{ left: `${split}%` }}
        />
      </div>

      <input
        type="range"
        min={0}
        max={100}
        value={split}
        onChange={(e) => setSplit(Number(e.target.value))}
        className="mt-3 w-full accent-cyan-400"
      />
    </div>
  )
}
