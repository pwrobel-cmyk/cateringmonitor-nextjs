/**
 * Reads the scraper output sheet EXT_DATA_PRICE_MONITORING (tab `new`).
 *
 * Columns: Źródło | Marka | Pakiet | Kalorie | Cena | Cena promocyjna | Zniżka % | Data
 * The tab holds the full history (~70k rows); callers filter by date.
 *
 * Two ways to read it (first one configured wins):
 *   1. PRICE_SHEET_CSV_URL — "Publish to web" CSV link of the `new` tab.
 *   2. Google Sheets API with a service account:
 *        PRICE_SHEET_ID                — spreadsheet id
 *        GOOGLE_SERVICE_ACCOUNT_JSON   — the whole key file JSON
 *          (or GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY)
 *      The sheet must be shared (Viewer) with the service account e-mail.
 *
 * No extra dependencies: the OAuth JWT is signed with node:crypto.
 */

import { createSign } from 'node:crypto'

export const PRICE_SHEET_TAB = process.env.PRICE_SHEET_TAB || 'new'

export interface SheetPriceRow {
  rowNumber: number // 1-based row in the sheet (header = 1)
  source: string
  brand: string
  pkg: string
  kcal: string
  price: unknown
  date: unknown
}

// ─── Google auth (service account → access token) ───────────────────────────

function b64url(input: Buffer | string) {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function getServiceAccount(): { email: string; key: string } | null {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
  if (json) {
    const parsed = JSON.parse(json)
    return { email: parsed.client_email, key: parsed.private_key }
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
  const key = process.env.GOOGLE_PRIVATE_KEY
  if (email && key) return { email, key: key.replace(/\\n/g, '\n') }
  return null
}

async function getAccessToken(sa: { email: string; key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = b64url(
    JSON.stringify({
      iss: sa.email,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  )
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claim}`)
  const signature = b64url(signer.sign(sa.key))

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${signature}`,
    }),
  })
  if (!resp.ok) throw new Error(`Google OAuth: HTTP ${resp.status} ${await resp.text()}`)
  const data = await resp.json()
  return data.access_token as string
}

// ─── CSV ────────────────────────────────────────────────────────────────────

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

// ─── Public API ─────────────────────────────────────────────────────────────

async function fetchRawRows(): Promise<unknown[][]> {
  const csvUrl = process.env.PRICE_SHEET_CSV_URL
  if (csvUrl) {
    const resp = await fetch(csvUrl, { cache: 'no-store' })
    if (!resp.ok) throw new Error(`Arkusz (CSV): HTTP ${resp.status}`)
    return parseCsv(await resp.text())
  }

  const sheetId = process.env.PRICE_SHEET_ID
  const sa = getServiceAccount()
  if (!sheetId || !sa) {
    throw new Error(
      'Brak konfiguracji arkusza: ustaw PRICE_SHEET_CSV_URL albo PRICE_SHEET_ID + GOOGLE_SERVICE_ACCOUNT_JSON',
    )
  }
  const token = await getAccessToken(sa)
  const range = encodeURIComponent(`${PRICE_SHEET_TAB}!A:H`)
  // UNFORMATTED_VALUE: numeric cells come back as numbers (95.5, not "95,5");
  // text cells stay text and are handled by parsePrice().
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${range}` +
    `?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
  if (!resp.ok) throw new Error(`Google Sheets API: HTTP ${resp.status} ${await resp.text()}`)
  const data = await resp.json()
  return (data.values ?? []) as unknown[][]
}

export async function readPriceSheet(): Promise<SheetPriceRow[]> {
  const raw = await fetchRawRows()
  if (raw.length < 2) return []

  const headers = raw[0].map((h) => String(h ?? '').trim().toLowerCase())
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h))
  const iSource = col('źródło', 'zrodlo', 'source')
  const iBrand = col('marka', 'brand')
  const iPkg = col('pakiet', 'package', 'dieta')
  const iKcal = col('kalorie', 'kcal', 'kaloryczność')
  const iPrice = col('cena', 'price')
  const iDate = col('data', 'date')
  if ([iBrand, iPkg, iKcal, iPrice, iDate].some((i) => i < 0)) {
    throw new Error(`Arkusz: nie znaleziono wymaganych kolumn w nagłówku: ${raw[0].join(' | ')}`)
  }

  const out: SheetPriceRow[] = []
  for (let r = 1; r < raw.length; r++) {
    const row = raw[r]
    const brand = String(row[iBrand] ?? '').trim()
    if (!brand) continue
    out.push({
      rowNumber: r + 1,
      source: iSource >= 0 ? String(row[iSource] ?? '').trim() : '',
      brand,
      pkg: String(row[iPkg] ?? '').trim(),
      kcal: String(row[iKcal] ?? '').trim(),
      price: row[iPrice],
      date: row[iDate],
    })
  }
  return out
}
