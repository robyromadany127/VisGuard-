import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { Activity, BarChart3, Cloud, Flame, Shield, ShieldCheck } from 'lucide-react'
import { fetchHealth } from './api'

// Frontend Route-Level Code Splitting (Lazy Loading)
const ScannerPage = lazy(() => import('./pages/ScannerPage'))
const AttackLabPage = lazy(() => import('./pages/AttackLabPage'))
const BenchmarkPage = lazy(() => import('./pages/BenchmarkPage'))
const TelemetryPage = lazy(() => import('./pages/TelemetryPage'))

type TabId = 'scanner' | 'attack-lab' | 'benchmark' | 'telemetry'

function PageSkeleton() {
  return (
    <div className="animate-pulse space-y-4 rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
      <div className="h-6 w-56 rounded bg-slate-800" />
      <div className="h-32 w-full rounded-xl bg-slate-800/70" />
      <div className="grid grid-cols-3 gap-4">
        <div className="h-24 rounded-xl bg-slate-800/60" />
        <div className="h-24 rounded-xl bg-slate-800/60" />
        <div className="h-24 rounded-xl bg-slate-800/60" />
      </div>
    </div>
  )
}

export default function App() {
  const [tab, setTab] = useState<TabId>('scanner')
  const [pendingAttackFile, setPendingAttackFile] = useState<{ url: string; filename: string } | null>(null)
  const [health, setHealth] = useState<{ mode: string; cloudflare_ray?: string; workerOk: boolean }>({
    mode: 'checking...',
    workerOk: false,
  })

  const refreshHealth = useCallback(async () => {
    try {
      const h = await fetchHealth()
      const workerOk = Boolean((h.worker_status as { reachable?: boolean } | undefined)?.reachable)
      setHealth({
        mode: h.mode,
        cloudflare_ray: h.cloudflare_ray || undefined,
        workerOk,
      })
    } catch {
      setHealth({ mode: 'offline', workerOk: false })
    }
  }, [])

  useEffect(() => {
    void refreshHealth()
  }, [refreshHealth])

  const navItems: { id: TabId; label: string; icon: typeof Shield }[] = [
    { id: 'scanner', label: 'Guardrail Scanner', icon: ShieldCheck },
    { id: 'attack-lab', label: 'Red-Team Attack Lab', icon: Flame },
    { id: 'benchmark', label: 'S2 Benchmark', icon: BarChart3 },
    { id: 'telemetry', label: 'Redis & Lazy Model', icon: Activity },
  ]

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white">
                VisGuard <span className="font-normal text-cyan-400">v1.0</span>
              </h1>
              <p className="text-[11px] text-slate-400">
                3-Layer Visual Prompt Injection & Image Security Guardrail
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`rounded-full px-2.5 py-1 font-mono ${
                health.mode === 'redis'
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                  : health.mode === 'memory'
                  ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                  : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
              }`}
            >
              Store: {health.mode}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 font-mono ${
                health.workerOk
                  ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                  : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
              }`}
            >
              CV Worker: {health.workerOk ? 'Online' : 'Offline'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-2.5 py-1 font-mono text-slate-300 ring-1 ring-slate-700">
              <Cloud className="h-3 w-3 text-orange-400" />
              {health.cloudflare_ray ? `CF-Ray: ${health.cloudflare_ray}` : 'Cloudflare-Ready'}
            </span>
          </div>
        </div>

        <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6">
          {navItems.map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? 'bg-cyan-500 text-slate-950 shadow-sm'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            )
          })}
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <Suspense fallback={<PageSkeleton />}>
          {tab === 'scanner' && (
            <ScannerPage
              pendingAttackFile={pendingAttackFile}
              onConsumedPendingFile={() => setPendingAttackFile(null)}
              onTelemetryRefresh={() => void refreshHealth()}
            />
          )}
          {tab === 'attack-lab' && (
            <AttackLabPage
              onSendToScanner={(sample) => {
                setPendingAttackFile(sample)
                setTab('scanner')
              }}
            />
          )}
          {tab === 'benchmark' && <BenchmarkPage />}
          {tab === 'telemetry' && <TelemetryPage />}
        </Suspense>
      </main>
    </div>
  )
}
