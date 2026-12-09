/**
 * Audyt cen: porównuje najnowsze ceny w price_history z dzisiejszym
 * scrapem w arkuszu EXT_DATA_PRICE_MONITORING (zakładka `new`).
 *
 * Wiersze arkusza są mapowane na package_kcal_ranges TĄ SAMĄ logiką co
 * importer (/admin/prices → lib/priceMatching), więc porównanie idzie po
 * package_kcal_range_id, a nie po luźnym dopasowaniu nazw.
 *
 * Typy problemów:
 *   mismatch       — zakres jest w obu, cena w bazie ≠ cena w arkuszu (>0,01 zł)
 *   missing_in_db  — wiersz z arkusza nie ma odpowiednika w bazie
 *                    (marka/pakiet/kcal/zakres/cena nie istnieje)
 *   stale_in_db    — cena się zgadza, ale ostatni rekord w bazie jest starszy
 *                    niż data arkusza (import nie odświeżył rekordu)
 *   orphan_in_db   — aktywny zakres w bazie, którego nie ma w dzisiejszym arkuszu
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import {
  matchBrand,
  matchKcal,
  matchPackage,
  parseDate,
  parsePrice,
  type MatchBrand,
  type MatchKcalRange,
  type MatchPackage,
} from '@/lib/priceMatching'
import { readPriceSheet } from '@/lib/priceSheet'

export const PRICE_TOLERANCE = 0.01

export type IssueType = 'mismatch' | 'missing_in_db' | 'stale_in_db' | 'orphan_in_db'

export interface AuditIssue {
  brand_name: string
  package_name: string | null
  kcal_label: string | null
  issue_type: IssueType
  db_price: number | null
  sheet_price: number | null
  db_date: string | null
  details: string | null
}

export interface AuditSummary {
  run_id: string | null
  run_date: string
  sheet_date: string | null
  status: 'ok' | 'warning' | 'error'
  brands_checked: number
  prices_checked: number
  mismatches: number
  missing_in_db: number
  stale_in_db: number
  orphans_in_db: number
  notes: string | null
  email_sent: boolean
}

interface LatestPrice {
  package_kcal_range_id: string
  brand_id: string
  brand: string
  package_id: string
  pkg: string
  kcal_label: string
  price: number
  date_recorded: string
}

// ─── helpers ────────────────────────────────────────────────────────────────

export function todayInPoland(): string {
  // en-CA → YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date())
}

/** lowercase, bez prefiksu marki ("MaczFit - Keto" → "keto"), zwinięte spacje */
export function normalizeName(name: string, brand?: string): string {
  let s = name.toLowerCase().replace(/\s+/g, ' ').trim()
  if (brand) {
    const b = brand.toLowerCase().trim()
    if (s.startsWith(b)) s = s.slice(b.length).replace(/^\s*[-–—:|]\s*/, '').trim()
  }
  return s
}

function normalizeKcal(kcal: string): string {
  return kcal.toLowerCase().replace(/kcal/g, '').replace(/\s+/g, '').trim()
}

export function auditKey(brand: string, pkg: string, kcal: string): string {
  return `${brand.toLowerCase().trim()}|${normalizeName(pkg, brand)}|${normalizeKcal(kcal)}`
}

const fmt = (n: number) => n.toFixed(2).replace('.', ',')

async function fetchAll<T>(
  supabase: SupabaseClient,
  table: string,
  columns: string,
): Promise<T[]> {
  const out: T[] = []
  const page = 1000
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase.from(table).select(columns).order('id').range(from, from + page - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < page) break
  }
  return out
}

async function fetchLatestPrices(supabase: SupabaseClient): Promise<LatestPrice[]> {
  const out: LatestPrice[] = []
  const page = 1000
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase.rpc('price_audit_latest_prices').range(from, from + page - 1)
    if (error) throw new Error(`price_audit_latest_prices: ${error.message}`)
    out.push(...((data ?? []) as LatestPrice[]).map((r) => ({ ...r, price: Number(r.price) })))
    if (!data || data.length < page) break
  }
  return out
}

// ─── core comparison (pure — no I/O) ────────────────────────────────────────

export interface CompareInput {
  sheetRows: { brand: string; pkg: string; kcal: string; price: unknown }[]
  sheetDate: string
  brands: (MatchBrand & { is_active: boolean | null })[]
  packages: (MatchPackage & { is_active: boolean | null })[]
  kcalRanges: MatchKcalRange[]
  pkrs: { id: string; package_id: string; kcal_range_id: string }[]
  latest: LatestPrice[]
}

export function comparePrices(input: CompareInput) {
  const { sheetRows, sheetDate, brands, packages, kcalRanges, pkrs, latest } = input

  const latestByPkr = new Map(latest.map((l) => [l.package_kcal_range_id, l]))
  const pkrByPair = new Map(pkrs.map((p) => [`${p.package_id}|${p.kcal_range_id}`, p.id]))
  const packagesByBrand = new Map<string, MatchPackage[]>()
  for (const p of packages) {
    const list = packagesByBrand.get(p.brand_id) ?? []
    list.push(p)
    packagesByBrand.set(p.brand_id, list)
  }
  const activePackage = new Map(packages.map((p) => [p.id, p.is_active !== false]))
  const activeBrand = new Map(brands.map((b) => [b.id, b.is_active !== false]))

  const issues: AuditIssue[] = []
  const missingSeen = new Set<string>()
  const brandsInSheet = new Set<string>() // brand ids
  let skippedInactive = 0
  let invalidPrice = 0

  // pkr id → prices seen in the sheet for it
  const sheetByPkr = new Map<string, { prices: number[]; last: number; sheetPkg: string; sheetKcal: string }>()

  const addMissing = (brand: string, pkg: string, kcal: string, price: number, details: string) => {
    const key = auditKey(brand, pkg, kcal)
    if (missingSeen.has(key)) return
    missingSeen.add(key)
    issues.push({
      brand_name: brand,
      package_name: pkg || null,
      kcal_label: kcal || null,
      issue_type: 'missing_in_db',
      db_price: null,
      sheet_price: isNaN(price) ? null : price,
      db_date: null,
      details,
    })
  }

  for (const row of sheetRows) {
    const price = parsePrice(row.price)
    if (isNaN(price)) {
      invalidPrice++
      continue
    }

    const { brand } = matchBrand(row.brand, brands)
    if (!brand) {
      addMissing(row.brand, row.pkg, row.kcal, price, `nie znaleziono marki "${row.brand}" w bazie`)
      continue
    }
    if (!activeBrand.get(brand.id)) {
      skippedInactive++
      continue
    }
    brandsInSheet.add(brand.id)

    const { pkg } = matchPackage(row.pkg, packagesByBrand.get(brand.id) ?? [])
    if (!pkg) {
      addMissing(brand.name, row.pkg, row.kcal, price, 'brak pakietu w bazie')
      continue
    }
    if (!activePackage.get(pkg.id)) {
      skippedInactive++
      continue
    }

    const kr = matchKcal(row.kcal, kcalRanges)
    if (!kr) {
      addMissing(brand.name, pkg.name, row.kcal, price, `nie rozpoznano kaloryczności "${row.kcal}"`)
      continue
    }

    const pkrId = pkrByPair.get(`${pkg.id}|${kr.id}`)
    if (!pkrId) {
      addMissing(brand.name, pkg.name, kr.kcal_label, price, `pakiet nie ma zakresu ${kr.kcal_label} (arkusz: "${row.kcal}")`)
      continue
    }
    if (!latestByPkr.has(pkrId)) {
      addMissing(brand.name, pkg.name, kr.kcal_label, price, 'zakres istnieje, ale brak jakiejkolwiek ceny w price_history')
      continue
    }

    const agg = sheetByPkr.get(pkrId) ?? { prices: [], last: price, sheetPkg: row.pkg, sheetKcal: row.kcal }
    agg.prices.push(price)
    agg.last = price // importer: last row for the same range/date wins
    sheetByPkr.set(pkrId, agg)
  }

  let mismatches = 0
  let stale = 0
  for (const [pkrId, agg] of sheetByPkr) {
    const db = latestByPkr.get(pkrId)!
    const isStale = db.date_recorded < sheetDate
    const matchesAny = agg.prices.some((p) => Math.abs(p - db.price) <= PRICE_TOLERANCE)
    const distinct = [...new Set(agg.prices)]
    const multi =
      distinct.length > 1 ? ` | ${agg.prices.length} wierszy arkusza → ten zakres (ceny: ${distinct.map(fmt).join(', ')})` : ''

    if (!matchesAny) {
      mismatches++
      const diff = agg.last - db.price
      issues.push({
        brand_name: db.brand,
        package_name: db.pkg,
        kcal_label: db.kcal_label,
        issue_type: 'mismatch',
        db_price: db.price,
        sheet_price: agg.last,
        db_date: db.date_recorded,
        details:
          `różnica ${diff > 0 ? '+' : ''}${fmt(diff)} zł` +
          (isStale ? ` | baza nieaktualna (ostatni rekord ${db.date_recorded})` : ' | rekord z dzisiaj ma inną cenę niż arkusz') +
          ` | arkusz: "${agg.sheetPkg}" / ${agg.sheetKcal}` +
          multi,
      })
    } else if (isStale) {
      stale++
      issues.push({
        brand_name: db.brand,
        package_name: db.pkg,
        kcal_label: db.kcal_label,
        issue_type: 'stale_in_db',
        db_price: db.price,
        sheet_price: agg.last,
        db_date: db.date_recorded,
        details: `cena zgodna, ale brak rekordu z ${sheetDate}` + multi,
      })
    }
  }

  // Orphans — aktywne zakresy z ceną w bazie, których nie ma w arkuszu.
  // Marki całkowicie nieobecne w arkuszu raportujemy jednym wierszem na markę.
  let orphans = 0
  const absentBrands = new Map<string, { name: string; count: number; lastDate: string }>()
  for (const l of latest) {
    if (sheetByPkr.has(l.package_kcal_range_id)) continue
    if (brandsInSheet.has(l.brand_id)) {
      orphans++
      issues.push({
        brand_name: l.brand,
        package_name: l.pkg,
        kcal_label: l.kcal_label,
        issue_type: 'orphan_in_db',
        db_price: l.price,
        sheet_price: null,
        db_date: l.date_recorded,
        details: 'zakres aktywny w bazie, brak w dzisiejszym arkuszu',
      })
    } else {
      const a = absentBrands.get(l.brand_id) ?? { name: l.brand, count: 0, lastDate: l.date_recorded }
      a.count++
      if (l.date_recorded > a.lastDate) a.lastDate = l.date_recorded
      absentBrands.set(l.brand_id, a)
    }
  }
  for (const a of absentBrands.values()) {
    orphans++
    issues.push({
      brand_name: a.name,
      package_name: null,
      kcal_label: null,
      issue_type: 'orphan_in_db',
      db_price: null,
      sheet_price: null,
      db_date: a.lastDate,
      details: `marka aktywna w bazie (${a.count} zakresów z ceną), ale nie występuje w arkuszu z ${sheetDate}`,
    })
  }

  return {
    issues,
    brandsChecked: brandsInSheet.size,
    pricesChecked: sheetByPkr.size,
    mismatches,
    missing: missingSeen.size,
    stale,
    orphans,
    skippedInactive,
    invalidPrice,
  }
}

// ─── e-mail ─────────────────────────────────────────────────────────────────

const ISSUE_ORDER: IssueType[] = ['mismatch', 'missing_in_db', 'stale_in_db', 'orphan_in_db']
export const ISSUE_LABELS: Record<IssueType, string> = {
  mismatch: 'Rozbieżna cena',
  missing_in_db: 'Brak w bazie',
  stale_in_db: 'Nieaktualne w bazie',
  orphan_in_db: 'Tylko w bazie',
}

function esc(s: unknown) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

function sortIssues(issues: AuditIssue[]) {
  return [...issues].sort((a, b) => {
    const t = ISSUE_ORDER.indexOf(a.issue_type) - ISSUE_ORDER.indexOf(b.issue_type)
    if (t) return t
    const da = a.db_price != null && a.sheet_price != null ? Math.abs(a.sheet_price - a.db_price) : 0
    const dbb = b.db_price != null && b.sheet_price != null ? Math.abs(b.sheet_price - b.db_price) : 0
    return dbb - da || a.brand_name.localeCompare(b.brand_name)
  })
}

async function sendAuditEmail(summary: AuditSummary, issues: AuditIssue[], siteUrl: string | null) {
  const apiKey = process.env.RESEND_API_KEY
  const to = process.env.ADMIN_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL
  if (!apiKey || !to) return false

  const top = sortIssues(issues).slice(0, 50)
  const rows = top
    .map((i) => {
      const diff = i.db_price != null && i.sheet_price != null ? fmt(i.sheet_price - i.db_price) : ''
      return `<tr>
        <td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(ISSUE_LABELS[i.issue_type])}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.brand_name)}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.package_name)}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.kcal_label)}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${i.db_price != null ? fmt(i.db_price) : '—'}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${i.sheet_price != null ? fmt(i.sheet_price) : '—'}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${diff}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.db_date ?? '')}</td>
      </tr>`
    })
    .join('')

  const link = siteUrl ? `<p><a href="${esc(siteUrl)}/admin/price-audit">Otwórz audyt w panelu admina →</a></p>` : ''
  const html = `<div style="font-family:Arial,sans-serif;font-size:13px;color:#222">
    <h2 style="margin:0 0 8px">Audyt cen — ${esc(summary.run_date)}</h2>
    <p>Arkusz z dnia <b>${esc(summary.sheet_date)}</b> · marek: ${summary.brands_checked} · cen: ${summary.prices_checked}</p>
    <ul>
      <li>Rozbieżne ceny: <b>${summary.mismatches}</b></li>
      <li>Brak w bazie: <b>${summary.missing_in_db}</b></li>
      <li>Nieaktualne w bazie: ${summary.stale_in_db}</li>
      <li>Tylko w bazie: ${summary.orphans_in_db}</li>
    </ul>
    ${summary.notes ? `<p style="color:#b45309">${esc(summary.notes)}</p>` : ''}
    ${link}
    <table style="border-collapse:collapse;font-size:12px">
      <thead><tr style="background:#f5f5f5;text-align:left">
        <th style="padding:4px 8px">Typ</th><th style="padding:4px 8px">Marka</th><th style="padding:4px 8px">Pakiet</th>
        <th style="padding:4px 8px">Kcal</th><th style="padding:4px 8px">Baza</th><th style="padding:4px 8px">Strona</th>
        <th style="padding:4px 8px">Różnica</th><th style="padding:4px 8px">Data bazy</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${issues.length > top.length ? `<p>…i ${issues.length - top.length} kolejnych w panelu.</p>` : ''}
  </div>`

  const resend = new Resend(apiKey)
  const { error } = await resend.emails.send({
    from: 'raporty@cateringmonitor.pl',
    to,
    subject: `⚠️ Audyt cen ${summary.run_date}: ${summary.mismatches} rozbieżności, ${summary.missing_in_db} braków`,
    html,
  })
  if (error) throw new Error(`Resend: ${error.message}`)
  return true
}

// ─── run ────────────────────────────────────────────────────────────────────

export async function runPriceAudit(
  supabase: SupabaseClient,
  opts: { triggeredBy: 'cron' | 'manual'; siteUrl?: string | null },
): Promise<AuditSummary> {
  const runDate = todayInPoland()
  const notes: string[] = []

  const summary: AuditSummary = {
    run_id: null,
    run_date: runDate,
    sheet_date: null,
    status: 'ok',
    brands_checked: 0,
    prices_checked: 0,
    mismatches: 0,
    missing_in_db: 0,
    stale_in_db: 0,
    orphans_in_db: 0,
    notes: null,
    email_sent: false,
  }

  let issues: AuditIssue[] = []

  try {
    const [sheet, brands, packages, kcalRanges, pkrs, latest] = await Promise.all([
      readPriceSheet(),
      fetchAll<CompareInput['brands'][number]>(supabase, 'brands', 'id, name, is_active'),
      fetchAll<CompareInput['packages'][number]>(supabase, 'packages', 'id, name, brand_id, is_active'),
      fetchAll<MatchKcalRange>(supabase, 'kcal_ranges', 'id, kcal_from, kcal_to, kcal_label'),
      fetchAll<CompareInput['pkrs'][number]>(supabase, 'package_kcal_ranges', 'id, package_id, kcal_range_id'),
      fetchLatestPrices(supabase),
    ])

    // Najświeższa data w arkuszu = "dzisiejszy" scrape.
    const dated = sheet.map((r) => ({ ...r, iso: parseDate(r.date) }))
    const sheetDate = dated.reduce<string | null>((max, r) => (r.iso && (!max || r.iso > max) ? r.iso : max), null)
    if (!sheetDate) throw new Error('Arkusz nie zawiera żadnych wierszy z poprawną datą')
    summary.sheet_date = sheetDate
    if (sheetDate < runDate) {
      notes.push(`Arkusz nieświeży: najnowsze dane z ${sheetDate} (dziś ${runDate}) — scraper mógł się nie wykonać.`)
    }

    const result = comparePrices({
      sheetRows: dated.filter((r) => r.iso === sheetDate),
      sheetDate,
      brands,
      packages,
      kcalRanges,
      pkrs,
      latest,
    })
    issues = result.issues
    summary.brands_checked = result.brandsChecked
    summary.prices_checked = result.pricesChecked
    summary.mismatches = result.mismatches
    summary.missing_in_db = result.missing
    summary.stale_in_db = result.stale
    summary.orphans_in_db = result.orphans
    if (result.invalidPrice) notes.push(`${result.invalidPrice} wierszy arkusza z nieczytelną ceną pominięto.`)
    if (result.skippedInactive) notes.push(`${result.skippedInactive} wierszy dotyczy nieaktywnych marek/pakietów — pominięto.`)

    summary.status =
      summary.mismatches > 0 || summary.missing_in_db > 0 || sheetDate < runDate ? 'warning' : 'ok'
  } catch (err) {
    summary.status = 'error'
    notes.push(`Błąd audytu: ${err instanceof Error ? err.message : String(err)}`)
  }

  summary.notes = notes.length ? notes.join(' ') : null

  // Zapis runu + problemów (service role omija RLS)
  const { data: run, error: runErr } = await supabase
    .from('price_audit_runs')
    .insert({
      run_date: runDate,
      brands_checked: summary.brands_checked,
      prices_checked: summary.prices_checked,
      mismatches: summary.mismatches,
      missing_in_db: summary.missing_in_db,
      stale_in_db: summary.stale_in_db,
      orphans_in_db: summary.orphans_in_db,
      status: summary.status,
      sheet_date: summary.sheet_date,
      triggered_by: opts.triggeredBy,
      notes: summary.notes,
    })
    .select('id')
    .single()
  if (runErr || !run) throw new Error(`Zapis price_audit_runs: ${runErr?.message}`)
  summary.run_id = run.id

  for (let i = 0; i < issues.length; i += 500) {
    const chunk = issues.slice(i, i + 500).map((iss) => ({ ...iss, run_id: run.id }))
    const { error } = await supabase.from('price_audit_issues').insert(chunk)
    if (error) throw new Error(`Zapis price_audit_issues: ${error.message}`)
  }

  if (summary.mismatches > 0 || summary.missing_in_db > 0 || summary.status === 'error') {
    try {
      summary.email_sent = await sendAuditEmail(summary, issues, opts.siteUrl ?? null)
    } catch (err) {
      console.error('[price-audit] e-mail failed', err)
    }
  }

  return summary
}
