'use client'

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Loader2, Play, RefreshCw, SearchCheck } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useUserRole } from '@/hooks/useUserRole'
import { isAdmin } from '@/lib/isAdmin'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

// ─── Types ──────────────────────────────────────────────────────────────────

type IssueType = 'mismatch' | 'missing_in_db' | 'stale_in_db' | 'orphan_in_db'

interface AuditRun {
  id: string
  run_date: string
  sheet_date: string | null
  brands_checked: number
  prices_checked: number
  mismatches: number
  missing_in_db: number
  stale_in_db: number
  orphans_in_db: number
  status: 'ok' | 'warning' | 'error'
  triggered_by: string | null
  notes: string | null
  created_at: string
}

interface AuditIssue {
  id: string
  brand_name: string
  package_name: string | null
  kcal_label: string | null
  issue_type: IssueType
  db_price: number | null
  sheet_price: number | null
  db_date: string | null
  details: string | null
}

const ISSUE_TYPES: { type: IssueType; label: string; hint: string }[] = [
  { type: 'mismatch', label: 'Rozbieżna cena', hint: 'cena w bazie ≠ cena ze strony' },
  { type: 'missing_in_db', label: 'Brak w bazie', hint: 'jest w arkuszu, nie ma w bazie' },
  { type: 'stale_in_db', label: 'Nieaktualne w bazie', hint: 'cena zgodna, ale rekord w bazie starszy niż arkusz' },
  { type: 'orphan_in_db', label: 'Tylko w bazie', hint: 'aktywne w bazie, brak w dzisiejszym arkuszu' },
]

// ─── Admin Nav ──────────────────────────────────────────────────────────────

const adminLinks = [
  { href: '/admin/discounts', label: 'Rabaty' },
  { href: '/admin/discounts-staging', label: 'Rabaty techniczne' },
  { href: '/admin/social-sources', label: 'Źródła social' },
  { href: '/admin/prices', label: 'Ceny' },
  { href: '/admin/price-audit', label: '🔍 Audyt cen' },
  { href: '/admin/reviews', label: 'Opinie' },
  { href: '/admin/scrapers', label: 'Scrapery' },
]

function AdminNav() {
  const pathname = usePathname()
  return (
    <nav className="flex gap-2 mb-6 flex-wrap">
      {adminLinks.map((link) => (
        <Link key={link.href} href={link.href}>
          <Button variant={pathname === link.href ? 'default' : 'outline'} size="sm">
            {link.label}
          </Button>
        </Link>
      ))}
    </nav>
  )
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const pln = (n: number | null) => (n == null ? '—' : Number(n).toFixed(2).replace('.', ','))

function StatusBadge({ status }: { status: AuditRun['status'] }) {
  const cls =
    status === 'ok'
      ? 'bg-green-100 text-green-800 border-green-200'
      : status === 'warning'
        ? 'bg-orange-100 text-orange-800 border-orange-200'
        : 'bg-red-100 text-red-800 border-red-200'
  const label = status === 'ok' ? 'OK' : status === 'warning' ? 'Rozbieżności' : 'Błąd'
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function PriceAuditPage() {
  const { user } = useAuth()
  const router = useRouter()
  const { data: userRole, isLoading: roleLoading } = useUserRole()

  const [runs, setRuns] = useState<AuditRun[]>([])
  const [loadingRuns, setLoadingRuns] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [issues, setIssues] = useState<AuditIssue[]>([])
  const [loadingIssues, setLoadingIssues] = useState(false)
  const [running, setRunning] = useState(false)
  const [typeFilter, setTypeFilter] = useState<IssueType | 'all'>('all')
  const [brandFilter, setBrandFilter] = useState<string>('all')

  useEffect(() => {
    if (user && !roleLoading && !isAdmin(user.email, userRole)) router.replace('/dashboard')
  }, [user, router, roleLoading, userRole])

  const fetchRuns = useCallback(async () => {
    setLoadingRuns(true)
    try {
      const res = await fetch('/api/admin/price-audit')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setRuns(json.runs ?? [])
      setSelectedRunId((cur) => cur ?? json.runs?.[0]?.id ?? null)
    } catch (err) {
      toast.error(`Nie udało się pobrać runów: ${err instanceof Error ? err.message : err}`)
    } finally {
      setLoadingRuns(false)
    }
  }, [])

  const fetchIssues = useCallback(async (runId: string) => {
    setLoadingIssues(true)
    try {
      const res = await fetch(`/api/admin/price-audit?run_id=${encodeURIComponent(runId)}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setIssues(json.issues ?? [])
    } catch (err) {
      toast.error(`Nie udało się pobrać problemów: ${err instanceof Error ? err.message : err}`)
      setIssues([])
    } finally {
      setLoadingIssues(false)
    }
  }, [])

  useEffect(() => {
    if (user && !roleLoading && isAdmin(user.email, userRole)) fetchRuns()
  }, [user, roleLoading, userRole, fetchRuns])

  useEffect(() => {
    setBrandFilter('all')
    setTypeFilter('all')
    if (selectedRunId) fetchIssues(selectedRunId)
    else setIssues([])
  }, [selectedRunId, fetchIssues])

  const runNow = async () => {
    setRunning(true)
    try {
      const res = await fetch('/api/cron/price-audit', { method: 'POST' })
      const json = await res.json()
      if (!res.ok && !json.run_id) throw new Error(json.error || json.notes || `HTTP ${res.status}`)
      if (json.status === 'error') toast.error(json.notes || 'Audyt zakończył się błędem')
      else
        toast.success(
          `Audyt gotowy: ${json.mismatches} rozbieżności, ${json.missing_in_db} braków, ${json.stale_in_db} nieaktualnych, ${json.orphans_in_db} tylko w bazie`,
        )
      setSelectedRunId(json.run_id ?? null)
      await fetchRuns()
    } catch (err) {
      toast.error(`Audyt nie powiódł się: ${err instanceof Error ? err.message : err}`)
    } finally {
      setRunning(false)
    }
  }

  const brands = useMemo(() => [...new Set(issues.map((i) => i.brand_name))].sort((a, b) => a.localeCompare(b)), [issues])

  const filtered = useMemo(
    () =>
      issues.filter(
        (i) => (typeFilter === 'all' || i.issue_type === typeFilter) && (brandFilter === 'all' || i.brand_name === brandFilter),
      ),
    [issues, typeFilter, brandFilter],
  )

  const grouped = useMemo(
    () =>
      ISSUE_TYPES.map((t) => ({
        ...t,
        rows: filtered
          .filter((i) => i.issue_type === t.type)
          .sort((a, b) => {
            if (t.type === 'mismatch') {
              const da = Math.abs((a.sheet_price ?? 0) - (a.db_price ?? 0))
              const db = Math.abs((b.sheet_price ?? 0) - (b.db_price ?? 0))
              if (db !== da) return db - da
            }
            return a.brand_name.localeCompare(b.brand_name) || (a.package_name ?? '').localeCompare(b.package_name ?? '')
          }),
      })).filter((g) => g.rows.length > 0),
    [filtered],
  )

  const countsByType = useMemo(() => {
    const m: Record<string, number> = {}
    for (const i of issues) if (brandFilter === 'all' || i.brand_name === brandFilter) m[i.issue_type] = (m[i.issue_type] ?? 0) + 1
    return m
  }, [issues, brandFilter])

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null

  if (!user || roleLoading || !isAdmin(user.email, userRole)) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="max-w-7xl mx-auto">
      <AdminNav />

      <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-primary/10 rounded-lg">
            <SearchCheck className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Audyt cen</h1>
            <p className="text-sm text-muted-foreground">
              Najnowsza cena w bazie vs. dzisiejszy scrape (arkusz EXT_DATA_PRICE_MONITORING, zakładka „new”). Cron codziennie.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={fetchRuns} disabled={loadingRuns}>
            <RefreshCw className={`h-4 w-4 mr-2 ${loadingRuns ? 'animate-spin' : ''}`} /> Odśwież
          </Button>
          <Button size="sm" onClick={runNow} disabled={running}>
            {running ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Play className="h-4 w-4 mr-2" />}
            Uruchom teraz
          </Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        {/* Runs */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Ostatnie uruchomienia</CardTitle>
            <CardDescription>Kliknij, aby zobaczyć szczegóły</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {runs.length === 0 && !loadingRuns && (
              <p className="px-6 pb-6 text-sm text-muted-foreground">Brak uruchomień. Kliknij „Uruchom teraz”.</p>
            )}
            <ul className="divide-y max-h-[70vh] overflow-y-auto">
              {runs.map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => setSelectedRunId(r.id)}
                    className={`w-full text-left px-4 py-3 hover:bg-muted/50 ${selectedRunId === r.id ? 'bg-muted' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm">
                        {new Date(r.created_at).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })}
                      </span>
                      <StatusBadge status={r.status} />
                    </div>
                    <div className="mt-1 grid grid-cols-4 gap-1 text-xs text-muted-foreground">
                      <span title="Rozbieżne ceny" className={r.mismatches ? 'text-orange-700 font-semibold' : ''}>≠ {r.mismatches}</span>
                      <span title="Brak w bazie" className={r.missing_in_db ? 'text-orange-700 font-semibold' : ''}>+ {r.missing_in_db}</span>
                      <span title="Nieaktualne w bazie">⏱ {r.stale_in_db}</span>
                      <span title="Tylko w bazie">− {r.orphans_in_db}</span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {r.brands_checked} marek · {r.prices_checked} cen · arkusz {r.sheet_date ?? '—'}
                      {r.triggered_by === 'manual' ? ' · ręcznie' : ''}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {/* Issues */}
        <div className="space-y-4 min-w-0">
          {selectedRun && (
            <Card>
              <CardContent className="py-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                  <StatusBadge status={selectedRun.status} />
                  <span>Data runu: <b>{selectedRun.run_date}</b></span>
                  <span>Arkusz z: <b>{selectedRun.sheet_date ?? '—'}</b></span>
                  <span>Marek: <b>{selectedRun.brands_checked}</b></span>
                  <span>Cen porównanych: <b>{selectedRun.prices_checked}</b></span>
                </div>
                {selectedRun.notes && <p className="mt-2 text-sm text-orange-700">{selectedRun.notes}</p>}
              </CardContent>
            </Card>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant={typeFilter === 'all' ? 'default' : 'outline'} onClick={() => setTypeFilter('all')}>
              Wszystkie ({Object.values(countsByType).reduce((a, b) => a + b, 0)})
            </Button>
            {ISSUE_TYPES.map((t) => (
              <Button
                key={t.type}
                size="sm"
                title={t.hint}
                variant={typeFilter === t.type ? 'default' : 'outline'}
                onClick={() => setTypeFilter(t.type)}
              >
                {t.label} ({countsByType[t.type] ?? 0})
              </Button>
            ))}
            <select
              className="ml-auto h-8 rounded-md border bg-background px-2 text-sm"
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
            >
              <option value="all">Wszystkie marki</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          {loadingIssues ? (
            <div className="flex justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : !selectedRunId ? null : grouped.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                Brak problemów dla wybranych filtrów. ✅
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Marka</th>
                      <th className="px-3 py-2">Pakiet</th>
                      <th className="px-3 py-2">Kcal</th>
                      <th className="px-3 py-2 text-right">Cena baza</th>
                      <th className="px-3 py-2 text-right">Cena strona</th>
                      <th className="px-3 py-2 text-right">Różnica</th>
                      <th className="px-3 py-2">Data bazy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouped.map((g) => (
                      <Fragment key={g.type}>
                        <tr className="bg-muted/30 border-t">
                          <td colSpan={7} className="px-3 py-2 font-semibold">
                            {g.label} <span className="font-normal text-muted-foreground">· {g.rows.length} · {g.hint}</span>
                          </td>
                        </tr>
                        {g.rows.map((i) => {
                          const diff = i.db_price != null && i.sheet_price != null ? Number(i.sheet_price) - Number(i.db_price) : null
                          return (
                            <tr key={i.id} className="border-t align-top" title={i.details ?? undefined}>
                              <td className="px-3 py-2 whitespace-nowrap">{i.brand_name}</td>
                              <td className="px-3 py-2">
                                {i.package_name ?? '—'}
                                {i.details && <div className="text-xs text-muted-foreground">{i.details}</div>}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{i.kcal_label ?? '—'}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{pln(i.db_price)}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{pln(i.sheet_price)}</td>
                              <td
                                className={`px-3 py-2 text-right tabular-nums ${
                                  diff == null ? '' : diff > 0 ? 'text-red-600' : diff < 0 ? 'text-green-700' : ''
                                }`}
                              >
                                {diff == null ? '—' : `${diff > 0 ? '+' : ''}${pln(diff)}`}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{i.db_date ?? '—'}</td>
                            </tr>
                          )
                        })}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}
