import { useEffect, useRef, useState } from 'react'
import { Eye, Maximize2, X } from 'lucide-react'
import { apiUrl } from '../api'

interface LazyForensicImageProps {
  src: string
  title: string
  subtitle: string
  badge?: string
  highlight?: boolean
}

export default function LazyForensicImage({
  src,
  title,
  subtitle,
  badge,
  highlight = false,
}: LazyForensicImageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [inViewport, setInViewport] = useState(false)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [zoomed, setZoomed] = useState(false)

  useEffect(() => {
    setImgLoaded(false)
  }, [src])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInViewport(true)
            observer.disconnect()
          }
        }
      },
      { rootMargin: '120px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const resolvedSrc = apiUrl(src)

  return (
    <>
      <div
        ref={containerRef}
        className={`group relative flex flex-col overflow-hidden rounded-xl border bg-slate-900/70 transition ${
          highlight
            ? 'border-cyan-500/60 shadow-lg shadow-cyan-950/30'
            : 'border-slate-800 hover:border-slate-700'
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
          <div>
            <h4 className="text-sm font-semibold text-slate-100">{title}</h4>
            <p className="text-xs text-slate-400">{subtitle}</p>
          </div>
          <div className="flex items-center gap-1.5">
            {badge && (
              <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-medium text-cyan-300 ring-1 ring-cyan-500/30">
                {badge}
              </span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                imgLoaded
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                  : 'bg-slate-800 text-slate-400'
              }`}
              title="Frontend IntersectionObserver Lazy Loading"
            >
              {imgLoaded ? 'Lazy Loaded' : inViewport ? 'Loading...' : 'Queued'}
            </span>
          </div>
        </div>

        <div className="relative aspect-[16/10] w-full bg-slate-950">
          {!imgLoaded && (
            <div className="absolute inset-0 flex animate-pulse flex-col items-center justify-center gap-2 bg-slate-900/80 text-xs text-slate-500">
              <Eye className="h-5 w-5 text-slate-600" />
              <span>{inViewport ? 'Decoding forensic raster...' : 'Waiting for viewport...'}</span>
            </div>
          )}
          {inViewport && (
            <img
              src={resolvedSrc}
              alt={title}
              loading="lazy"
              onLoad={() => setImgLoaded(true)}
              className={`h-full w-full object-contain transition-opacity duration-300 ${
                imgLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}
          {imgLoaded && (
            <button
              type="button"
              onClick={() => setZoomed(true)}
              className="absolute bottom-2 right-2 flex items-center gap-1 rounded-lg bg-slate-900/90 px-2.5 py-1 text-xs font-medium text-slate-200 opacity-0 ring-1 ring-slate-700 transition group-hover:opacity-100 hover:bg-slate-800"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Inspect
            </button>
          )}
        </div>
      </div>

      {zoomed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={() => setZoomed(false)}
        >
          <div
            className="relative max-h-[90vh] max-w-5xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-white">{title}</h3>
                <p className="text-xs text-slate-400">{subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomed(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <img
              src={resolvedSrc}
              alt={title}
              className="max-h-[78vh] w-auto rounded-lg bg-slate-950 object-contain"
            />
          </div>
        </div>
      )}
    </>
  )
}
