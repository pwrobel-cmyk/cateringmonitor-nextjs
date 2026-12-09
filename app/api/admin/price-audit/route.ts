/**
 * Odczyt wyników audytu cen dla panelu admina.
 *   GET                 → ostatnie runy
 *   GET ?run_id=<uuid>  → problemy danego runu
 */

import { getAdminUser, getService } from '@/lib/adminAuth'

export async function GET(request: Request) {
  const admin = await getAdminUser()
  if (!admin) return Response.json({ error: 'Forbidden' }, { status: 403 })

  const supabase = getService()
  const runId = new URL(request.url).searchParams.get('run_id')

  if (!runId) {
    const { data, error } = await supabase
      .from('price_audit_runs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(60)
    if (error) return Response.json({ error: error.message }, { status: 500 })
    return Response.json({ runs: data })
  }

  const issues: unknown[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('price_audit_issues')
      .select('id, brand_name, package_name, kcal_label, issue_type, db_price, sheet_price, db_date, details')
      .eq('run_id', runId)
      .order('brand_name')
      .order('package_name')
      .order('id')
      .range(from, from + 999)
    if (error) return Response.json({ error: error.message }, { status: 500 })
    issues.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return Response.json({ issues })
}
