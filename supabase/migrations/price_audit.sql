-- ============================================================================
-- Audyt cen — porównanie price_history z arkuszem EXT_DATA_PRICE_MONITORING
-- Nowe obiekty, nic istniejącego nie jest modyfikowane.
-- ============================================================================

CREATE TABLE IF NOT EXISTS price_audit_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date date NOT NULL DEFAULT CURRENT_DATE,
  brands_checked int DEFAULT 0,
  prices_checked int DEFAULT 0,
  mismatches int DEFAULT 0,
  missing_in_db int DEFAULT 0,
  stale_in_db int DEFAULT 0,
  orphans_in_db int DEFAULT 0,
  status text DEFAULT 'ok',          -- 'ok' | 'warning' | 'error'
  created_at timestamptz DEFAULT now()
);

-- Dodatkowe kolumny (poza specyfikacją): z jakiego dnia były dane w arkuszu,
-- skąd uruchomiono run i komunikat (np. "arkusz nieświeży", błąd odczytu).
ALTER TABLE price_audit_runs ADD COLUMN IF NOT EXISTS sheet_date date;
ALTER TABLE price_audit_runs ADD COLUMN IF NOT EXISTS triggered_by text;   -- 'cron' | 'manual'
ALTER TABLE price_audit_runs ADD COLUMN IF NOT EXISTS notes text;

CREATE TABLE IF NOT EXISTS price_audit_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid REFERENCES price_audit_runs(id) ON DELETE CASCADE,
  brand_name text NOT NULL,
  package_name text,
  kcal_label text,
  issue_type text NOT NULL,   -- 'mismatch' | 'missing_in_db' | 'stale_in_db' | 'orphan_in_db'
  db_price numeric,
  sheet_price numeric,
  db_date date,
  details text,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_issues_run ON price_audit_issues(run_id);
CREATE INDEX IF NOT EXISTS idx_audit_runs_created ON price_audit_runs(created_at DESC);

-- RLS włączone bez polityk: dostęp wyłącznie przez service role
-- (cron + /api/admin/price-audit, który sprawdza rolę admina).
ALTER TABLE price_audit_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_audit_issues ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- Najnowsza cena per package_kcal_range dla aktywnych marek/pakietów.
-- Zwraca też ID, żeby audyt mógł porównywać po package_kcal_range_id
-- (tak samo jak importer), a nie tylko po nazwach.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION price_audit_latest_prices()
RETURNS TABLE (
  package_kcal_range_id uuid,
  brand_id uuid,
  brand text,
  package_id uuid,
  pkg text,
  kcal_label text,
  price numeric,
  date_recorded date
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT pkr.id, b.id, b.name, p.id, p.name, kr.kcal_label, ph.price, ph.date_recorded
  FROM packages p
  JOIN brands b ON b.id = p.brand_id
  JOIN package_kcal_ranges pkr ON pkr.package_id = p.id
  JOIN kcal_ranges kr ON kr.id = pkr.kcal_range_id
  JOIN LATERAL (
    SELECT price, date_recorded
    FROM price_history
    WHERE package_kcal_range_id = pkr.id
    ORDER BY date_recorded DESC
    LIMIT 1
  ) ph ON true
  WHERE b.is_active = true AND p.is_active = true
  ORDER BY pkr.id;
$$;

REVOKE ALL ON FUNCTION price_audit_latest_prices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION price_audit_latest_prices() TO service_role;

-- Jeśli LATERAL okaże się wolny, ten indeks go przyspiesza (bezpieczny,
-- ale na dużej tabeli zakłada krótką blokadę zapisu — odpal świadomie):
-- CREATE INDEX IF NOT EXISTS idx_price_history_pkr_date
--   ON price_history(package_kcal_range_id, date_recorded DESC);
