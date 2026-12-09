/**
 * Audyt cen — codzienny cron (vercel.json) + ręczne uruchomienie z panelu.
 *
 * GET  — wywołuje Vercel Cron; Vercel sam dokleja
 *        `Authorization: Bearer $CRON_SECRET`.
 * POST — "Uruchom teraz" w /admin/price-audit. Akceptuje ten sam Bearer
 *        LUB zalogowaną sesję admina (sekret nie trafia do przeglądarki).
 */

import { getAdminUser, getService } from '@/lib/adminAuth'
import { runPriceAudit } from '@/lib/priceAudit'

export const maxDuration = 60

function hasCronSecret(request: Request) {
  const secret = process.env.CRON_SECRET
  return !!secret && request.headers.get('authorization') === `Bearer ${secret}`
}

async function run(request: Request, triggeredBy: 'cron' | 'manual') {
  try {
    const summary = await runPriceAudit(getService(), {
      triggeredBy,
      siteUrl: process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin,
    })
    return Response.json(summary, { status: summary.status === 'error' ? 500 : 200 })
  } catch (err) {
    console.error('[price-audit]', err)
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 })
  }
}

export async function GET(request: Request) {
  if (!hasCronSecret(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  return run(request, 'cron')
}

export async function POST(request: Request) {
  if (!hasCronSecret(request)) {
    const admin = await getAdminUser()
    if (!admin) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return run(request, 'manual')
}
