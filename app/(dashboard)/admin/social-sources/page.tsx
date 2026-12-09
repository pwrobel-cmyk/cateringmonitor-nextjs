'use client'

import React, { useEffect, useState, useCallback } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { useUserRole } from '@/hooks/useUserRole'
import { isAdmin } from '@/lib/isAdmin'
import { useRouter, usePathname } from 'next/navigation'
import Link from 'next/link'
import { supabase } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Plus, Pencil, Trash2, Loader2, ExternalLink, Radio, Play, CheckCircle2, XCircle, Clock } from 'lucide-react'

// ─── Admin Nav ────────────────────────────────────────────────────────────────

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
      {adminLinks.map((link) => {
        const isActive = pathname === link.href
        return (
          <Link key={link.href} href={link.href}>
            <Button variant={isActive ? 'default' : 'outline'} size="sm">{link.label}</Button>
          </Link>
        )
      })}
    </nav>
  )
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface SocialSource {
  id: string
  brand_id: string
  platform: string
  source_type: string
  source_name: string
  url: string
  is_official: boolean
  active: boolean
  created_at: string
  brands: { name: string; logo_url: string | null } | null
}

interface Brand {
  id: string
  name: string
  logo_url: string | null
}

interface FormData {
  brand_id: string
  platform: string
  source_type: string
  source_name: string
  url: string
  is_official: boolean
  active: boolean
}

const emptyForm: FormData = {
  brand_id: '',
  platform: 'facebook',
  source_type: 'profile',
  source_name: '',
  url: '',
  is_official: false,
  active: true,
}

const PLATFORM_OPTIONS = [
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
]

const TYPE_OPTIONS = [
  { value: 'profile', label: 'Profil' },
  { value: 'group', label: 'Grupa' },
  { value: 'page', label: 'Strona' },
  { value: 'channel', label: 'Kanał' },
]

// ─── Component ────────────────────────────────────────────────────────────────

export default function SocialSourcesPage() {
  const { user } = useAuth()
  const router = useRouter()
  const { data: userRole, isLoading: roleLoading } = useUserRole()
  const [sources, setSources] = useState<SocialSource[]>([])
  const [brands, setBrands] = useState<Brand[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  // Filters
  const [brandFilter, setBrandFilter] = useState('all')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [activeOnly, setActiveOnly] = useState(true)

  // Modal
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<FormData>(emptyForm)

  // Run state per source
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set())
  const [runResults, setRunResults] = useState<Record<string, any>>({})

  useEffect(() => {
    if (user && !roleLoading && !isAdmin(user.email, userRole)) {
      router.replace('/dashboard')
    }
  }, [user, router, roleLoading, userRole])

  const fetchData = useCallback(async () => {
    setLoading(true)
    // Sources via admin API (service_role), brands via anon (read-only, RLS allows)
    const [srcRes, { data: brandsData }] = await Promise.all([
      fetch('/api/admin/social-sources'),
      supabase
        .from('brands')
        .select('id, name, logo_url')
        .eq('is_active', true)
        .order('name'),
    ])
    if (srcRes.ok) {
      const { data } = await srcRes.json()
      setSources((data || []) as SocialSource[])
    }
    setBrands((brandsData || []) as Brand[])
    setLoading(false)
  }, [])

  useEffect(() => { fetchData() }, [fetchData])

  const filtered = sources.filter(s => {
    if (brandFilter !== 'all' && s.brand_id !== brandFilter) return false
    if (platformFilter !== 'all' && s.platform !== platformFilter) return false
    if (activeOnly && !s.active) return false
    return true
  })

  const openAdd = () => {
    setEditingId(null)
    setForm(emptyForm)
    setModalOpen(true)
  }

  const openEdit = (s: SocialSource) => {
    setEditingId(s.id)
    setForm({
      brand_id: s.brand_id,
      platform: s.platform,
      source_type: s.source_type,
      source_name: s.source_name,
      url: s.url,
      is_official: s.is_official,
      active: s.active,
    })
    setModalOpen(true)
  }

  const handleSave = async () => {
    if (!form.brand_id) { toast.error('Wybierz markę'); return }
    if (!form.source_name.trim()) { toast.error('Podaj nazwę źródła'); return }
    if (!form.url.trim()) { toast.error('Podaj URL'); return }
    try { new URL(form.url) } catch { toast.error('Nieprawidłowy URL'); return }

    setSaving(true)
    const payload = {
      brand_id: form.brand_id,
      platform: form.platform,
      source_type: form.source_type,
      source_name: form.source_name.trim(),
      url: form.url.trim(),
      is_official: form.is_official,
      active: form.active,
    }

    let res: Response
    if (editingId) {
      res = await fetch('/api/admin/social-sources', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editingId, ...payload }),
      })
    } else {
      res = await fetch('/api/admin/social-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    }

    setSaving(false)
    if (!res.ok) {
      const data = await res.json()
      toast.error(data.error || 'Błąd')
      return
    }
    toast.success(editingId ? 'Źródło zaktualizowane' : 'Źródło dodane')
    setModalOpen(false)
    fetchData()
  }

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/admin/social-sources?id=${id}`, { method: 'DELETE' })
    if (!res.ok) {
      const data = await res.json()
      toast.error(data.error || 'Błąd')
      return
    }
    toast.success('Źródło usunięte')
    setSources(prev => prev.filter(s => s.id !== id))
  }

  const toggleActive = async (id: string, active: boolean) => {
    const res = await fetch('/api/admin/social-sources', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, active }),
    })
    if (!res.ok) {
      toast.error('Błąd')
      return
    }
    setSources(prev => prev.map(s => s.id === id ? { ...s, active } : s))
  }

  const handleRun = async (sourceId: string, send: boolean = false) => {
    setRunningIds(prev => new Set(prev).add(sourceId))
    setRunResults(prev => ({ ...prev, [sourceId]: { status: 'starting' } }))

    try {
      const res = await fetch('/api/admin/social-sources/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId, send }),
      })
      const data = await res.json()
      if (!res.ok) {
        setRunResults(prev => ({ ...prev, [sourceId]: { status: 'error', error: data.error } }))
        toast.error(data.error || 'Błąd uruchomienia')
        setRunningIds(prev => { const n = new Set(prev); n.delete(sourceId); return n })
        return
      }

      const executionName = data.executionName
      setRunResults(prev => ({ ...prev, [sourceId]: { status: 'running', executionName } }))
      toast.success(`Uruchomiono: ${executionName}`)

      // Poll for completion
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 5000))
        const statusRes = await fetch(`/api/admin/social-sources/run?execution=${executionName}`)
        if (!statusRes.ok) continue
        const statusData = await statusRes.json()

        if (statusData.status === 'success' || statusData.status === 'failed') {
          setRunResults(prev => ({ ...prev, [sourceId]: { ...statusData, executionName } }))
          setRunningIds(prev => { const n = new Set(prev); n.delete(sourceId); return n })
          toast[statusData.status === 'success' ? 'success' : 'error'](
            statusData.status === 'success' ? 'Zakończono pomyślnie' : 'Zakończono z błędem'
          )
          return
        }
      }

      // Timeout after 5 min polling
      setRunResults(prev => ({ ...prev, [sourceId]: { status: 'timeout', executionName } }))
      setRunningIds(prev => { const n = new Set(prev); n.delete(sourceId); return n })
      toast.info('Timeout pollingu — sprawdź Cloud Run')
    } catch (err: any) {
      setRunResults(prev => ({ ...prev, [sourceId]: { status: 'error', error: err.message } }))
      setRunningIds(prev => { const n = new Set(prev); n.delete(sourceId); return n })
      toast.error('Błąd sieci')
    }
  }

  if (!user || roleLoading || !isAdmin(user.email, userRole)) return null

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <AdminNav />

      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Radio className="h-6 w-6" />Źródła social</h1>
          <p className="text-muted-foreground text-sm">Konfiguracja profili i grup do monitoringu rabatów</p>
        </div>
        <Button onClick={openAdd}><Plus className="h-4 w-4 mr-1" />Dodaj źródło</Button>
      </div>

      {/* Filters */}
      <div className="flex gap-3 mb-6 flex-wrap">
        <Select value={brandFilter} onValueChange={v => setBrandFilter(v || 'all')}>
          <SelectTrigger className="w-48"><SelectValue placeholder="Marka" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Wszystkie marki</SelectItem>
            {brands.map(b => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={platformFilter} onValueChange={v => setPlatformFilter(v || 'all')}>
          <SelectTrigger className="w-40"><SelectValue placeholder="Platforma" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Wszystkie</SelectItem>
            {PLATFORM_OPTIONS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={activeOnly} onChange={e => setActiveOnly(e.target.checked)} className="rounded" />
          Tylko aktywne
        </label>
      </div>

      {loading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {!loading && filtered.length === 0 && (
        <Card><CardContent className="py-12 text-center text-muted-foreground">Brak źródeł</CardContent></Card>
      )}

      {!loading && filtered.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 font-medium">Marka</th>
                <th className="pb-2 font-medium">Platforma</th>
                <th className="pb-2 font-medium">Typ</th>
                <th className="pb-2 font-medium">Nazwa</th>
                <th className="pb-2 font-medium">URL</th>
                <th className="pb-2 font-medium">Oficjalne</th>
                <th className="pb-2 font-medium">Aktywne</th>
                <th className="pb-2 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(s => {
                const rr = runResults[s.id]
                const isRunning = runningIds.has(s.id)
                const rrStatus = rr?.status || ''
                return (<React.Fragment key={s.id}>
                <tr className="border-b hover:bg-muted/20 transition">
                  <td className="py-3">
                    <div className="flex items-center gap-2">
                      {s.brands?.logo_url ? (
                        <img src={s.brands.logo_url} alt="" className="h-6 w-6 rounded object-contain" />
                      ) : (
                        <div className="h-6 w-6 rounded bg-muted flex items-center justify-center text-[10px] font-bold">
                          {(s.brands?.name || '?').charAt(0)}
                        </div>
                      )}
                      <span className="truncate max-w-[120px]">{s.brands?.name || '—'}</span>
                    </div>
                  </td>
                  <td className="py-3 capitalize">{s.platform}</td>
                  <td className="py-3">{TYPE_OPTIONS.find(t => t.value === s.source_type)?.label || s.source_type}</td>
                  <td className="py-3 font-medium">{s.source_name}</td>
                  <td className="py-3">
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline truncate max-w-[200px]">
                      {s.url.replace(/^https?:\/\//, '').slice(0, 40)}<ExternalLink className="h-3 w-3 flex-shrink-0" />
                    </a>
                  </td>
                  <td className="py-3">
                    {s.is_official ? (
                      <Badge variant="default" className="text-[10px]">Oficjalne</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px]">Nieoficjalne</Badge>
                    )}
                  </td>
                  <td className="py-3">
                    <input
                      type="checkbox"
                      checked={s.active}
                      onChange={e => toggleActive(s.id, e.target.checked)}
                      className="rounded cursor-pointer"
                    />
                  </td>
                  <td className="py-3">
                    <div className="flex gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={runningIds.has(s.id)}
                        onClick={() => handleRun(s.id, false)}
                        className="text-xs"
                      >
                        {runningIds.has(s.id) ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Play className="h-3 w-3 mr-1" />}
                        Sprawdź
                      </Button>
                      <Button variant="ghost" size="icon-sm" onClick={() => openEdit(s)}><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="icon-sm" className="text-destructive" onClick={() => handleDelete(s.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </div>
                  </td>
                </tr>
                {/* Run result row */}
                {rr && (
                  <tr className="border-b bg-muted/30">
                    <td colSpan={8} className="py-2 px-4">
                      <div className="text-xs space-y-1">
                        <div className="flex items-center gap-2">
                          {(rrStatus === 'running' || rrStatus === 'starting') && (
                            <><Loader2 className="h-3 w-3 animate-spin" /><span>Uruchamianie...</span></>
                          )}
                          {rrStatus === 'success' && (
                            <><CheckCircle2 className="h-3 w-3 text-green-500" /><span>Zakończono</span></>
                          )}
                          {(rrStatus === 'failed' || rrStatus === 'error') && (
                            <><XCircle className="h-3 w-3 text-red-500" /><span>Błąd: {rr.error || rr.message}</span></>
                          )}
                          {rrStatus === 'timeout' && (
                            <><Clock className="h-3 w-3 text-amber-500" /><span>Timeout — sprawdź Cloud Run</span></>
                          )}
                          {rr.executionName && (
                            <span className="text-muted-foreground font-mono">{rr.executionName}</span>
                          )}
                        </div>
                        {rr.result && (
                          <div className="grid grid-cols-4 gap-2 mt-1 text-[10px]">
                            <div>Posty: <strong>{rr.result.recent_posts ?? '—'}</strong></div>
                            <div>Kandydaci: <strong>{rr.result.promotion_candidates ?? '—'}</strong></div>
                            <div>Strict: <strong>{rr.result.strict_promotions ?? '—'}</strong></div>
                            <div>Staging: <strong>{rr.result.staging_inserted ?? 0}</strong> wst / <strong>{rr.result.staging_duplicates ?? 0}</strong> dup</div>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
                </React.Fragment>)
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Add/Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setModalOpen(false)} />
          <div className="relative bg-background rounded-lg shadow-xl w-full max-w-lg mx-4 p-6">
            <h2 className="text-lg font-bold mb-4">{editingId ? 'Edytuj źródło' : 'Dodaj źródło'}</h2>
            <div className="space-y-4">
              <div className="space-y-1">
                <Label>Marka *</Label>
                <Select value={form.brand_id || '_none'} onValueChange={v => setForm(f => ({ ...f, brand_id: (!v || v === '_none') ? '' : v }))}>
                  <SelectTrigger><SelectValue placeholder="Wybierz markę" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">— brak —</SelectItem>
                    {brands.map(b => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <Label>Platforma</Label>
                  <Select value={form.platform} onValueChange={v => v && setForm(f => ({ ...f, platform: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {PLATFORM_OPTIONS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Typ</Label>
                  <Select value={form.source_type} onValueChange={v => v && setForm(f => ({ ...f, source_type: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {TYPE_OPTIONS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label>Nazwa źródła *</Label>
                <Input value={form.source_name} onChange={e => setForm(f => ({ ...f, source_name: e.target.value }))} placeholder="np. MaczFit kody rabatowe" />
              </div>
              <div className="space-y-1">
                <Label>URL *</Label>
                <Input value={form.url} onChange={e => setForm(f => ({ ...f, url: e.target.value }))} placeholder="https://facebook.com/groups/..." />
              </div>
              <div className="flex gap-6">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={form.is_official} onChange={e => setForm(f => ({ ...f, is_official: e.target.checked }))} className="rounded" />
                  Oficjalne źródło marki
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={form.active} onChange={e => setForm(f => ({ ...f, active: e.target.checked }))} className="rounded" />
                  Aktywne
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <Button variant="outline" onClick={() => setModalOpen(false)}>Anuluj</Button>
              <Button onClick={handleSave} disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin mr-1" />Zapisywanie...</> : editingId ? 'Zapisz zmiany' : 'Dodaj'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
