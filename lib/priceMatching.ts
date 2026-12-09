/**
 * Price-row matching shared by the manual price importer (/admin/prices)
 * and the daily price audit (/api/cron/price-audit).
 *
 * Keep the logic in ONE place: the audit must map sheet rows to
 * package_kcal_ranges exactly the way the importer does, otherwise it
 * reports false "missing" / "orphan" issues.
 */

export interface MatchBrand {
  id: string;
  name: string;
}

export interface MatchPackage {
  id: string;
  name: string;
  brand_id: string;
}

export interface MatchKcalRange {
  id: string;
  kcal_from: number;
  kcal_to: number;
  kcal_label: string;
}

type Brand = MatchBrand;
type Package = MatchPackage;
type KcalRange = MatchKcalRange;

export function excelSerialToISO(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  return new Date(ms).toISOString().split('T')[0];
}

export function parseDate(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;

  if (val instanceof Date) {
    if (isNaN(val.getTime())) return null;
    return val.toISOString().split('T')[0];
  }

  if (typeof val === 'number') {
    return excelSerialToISO(val);
  }

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(trimmed)) {
      const [d, m, y] = trimmed.split('.');
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
      const [d, m, y] = trimmed.split('/');
      return `${y}-${m}-${d}`;
    }
    // serial number as string, e.g. "45678"
    if (/^\d{4,6}$/.test(trimmed)) {
      const serial = Number(trimmed);
      if (serial > 1 && serial < 2958466) return excelSerialToISO(serial);
    }
  }

  return null;
}

export function normalize(s: string): string {
  return s.replace(/[\s\-]/g, '').toLowerCase();
}

export function matchBrand(cell: string, brands: Brand[]): { brand: Brand | null; score: number } {
  const cellLower = cell.toLowerCase().trim();
  let best: Brand | null = null;
  let bestScore = 0;

  for (const brand of brands) {
    const nameLower = brand.name.toLowerCase();
    let score = 0;
    if (nameLower === cellLower) {
      score = 3;
    } else if (cellLower.includes(nameLower)) {
      score = 2;
    } else if (nameLower.includes(cellLower)) {
      score = 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = brand;
    } else if (score > 0 && score === bestScore && best !== null) {
      // tie — ambiguous
      best = null;
      bestScore = -1;
    }
  }

  return { brand: bestScore > 0 ? best : null, score: bestScore };
}

export const PACKAGE_ALIASES: Record<string, string> = {
  // Zdrowa Szama
  'active - 5 posiłków': 'Zdrowa Szama - ACTIVE',
  'fit&slim - 5 posiłków': 'Zdrowa Szama - FIT & SLIM',
  'fit slim - 5 posiłków': 'Zdrowa Szama - FIT & SLIM',
  'fodmap - 5 posiłków': 'Zdrowa Szama - FODMAP',
  'hashi - 5 posiłków': 'Zdrowa Szama - HASHI',
  'intermittent fasting - 3 posiłki': 'Zdrowa Szama - INTERMITTENT FASTING',
  'keto - 4 posiłki': 'Zdrowa Szama - KETO',
  'klasyczna - 3 posiłki': 'Zdrowa Szama - KLASYCZNA',
  'klasyczna - 5 posiłków': 'Zdrowa Szama - KLASYCZNA',
  'low carb - 5 posiłków': 'Zdrowa Szama - LOW CARB',
  'sokowa - 6 soków': 'Zdrowa Szama - SOKOWA',
  'vege - 5 posiłków': 'Zdrowa Szama - VEGE',
  // SuperMenu WM
  'supermenu - wm fit 30': 'SM NEW Wybór menu 30',
  'supermenu - wm fit 40': 'SM NEW Wybór menu 40',
  'supermenu - wm keto 40': 'SM NEW Wybór menu 40',
  'supermenu - wm niski ig 30': 'SM NEW Wybór menu 30',
  'supermenu - wm niski ig 40': 'SM NEW Wybór menu 40',
  'supermenu - wm no gluten & no lactose 30': 'SM NEW Wybór menu 30',
  'supermenu - wm no gluten & no lactose 40': 'SM NEW Wybór menu 40',
  'supermenu - wm super smart 10': 'SM NEW Wybór menu 10',
  'supermenu - wm vege 30': 'SM NEW Wybór menu 30',
  'supermenu - wm vege 40': 'SM NEW Wybór menu 40',
  'supermenu - wm wegańska 30': 'SM NEW Wybór menu 30',
  'supermenu - wm wegańska 40': 'SM NEW Wybór menu 40',
  'supermenu - wm wrażliwe jelita 40': 'SM NEW Wybór menu 40',
  'supermenu - wm wzmocnienie odporności 10': 'SM NEW Wybór menu 10',
  'supermenu - wm wzmocnienie odporności 30': 'SM NEW Wybór menu 30',
  'supermenu - wm wzmocnienie odporności 40': 'SM NEW Wybór menu 40',
  // FitApetit
  'fitapetit - signature': 'FitApetit - Standard - wybór menu 10',
  // Pomelo
  'pomelo - wegeteriańska': 'Pomelo - Wegetariańska',
};

export function matchPackage(cell: string, packages: Package[]): { pkg: Package | null; score: number } {
  const cellLower = cell.toLowerCase().trim();

  // Alias lookup
  const aliasTarget = PACKAGE_ALIASES[cellLower];
  if (aliasTarget) {
    const found = packages.find((p) => p.name.toLowerCase() === aliasTarget.toLowerCase());
    if (found) return { pkg: found, score: 4 };
  }
  const cellNorm = normalize(cell);
  let best: Package | null = null;
  let bestScore = 0;

  for (const pkg of packages) {
    const nameLower = pkg.name.toLowerCase();
    const nameNorm = normalize(pkg.name);
    let score = 0;
    if (nameLower === cellLower) {
      score = 3;
    } else if (nameNorm === cellNorm) {
      score = 2;
    } else if (nameLower.includes(cellLower) || cellLower.includes(nameLower)) {
      score = 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = pkg;
    }
  }

  return { pkg: bestScore > 0 ? best : null, score: bestScore };
}

export function matchKcal(cell: unknown, kcalRanges: KcalRange[]): KcalRange | null {
  if (cell === null || cell === undefined || cell === '') return null;
  const raw = String(cell).replace(/kcal/gi, '').trim();
  const num = parseFloat(raw);

  // 1. Exact label match
  for (const kr of kcalRanges) {
    if (kr.kcal_label.replace(/kcal/gi, '').trim() === raw) return kr;
  }

  if (isNaN(num)) return null;

  // 2. Punktowy exact (kcal_from === kcal_to === num) — PRIORYTET
  for (const kr of kcalRanges) {
    if (kr.kcal_from === num && kr.kcal_to === num) return kr;
  }

  // 3. Przedziałowy — preferuj najwęższy przedział
  const rangeMatches = kcalRanges.filter(kr => num >= kr.kcal_from && num <= kr.kcal_to);
  if (rangeMatches.length > 0) {
    rangeMatches.sort((a, b) => (a.kcal_to - a.kcal_from) - (b.kcal_to - b.kcal_from));
    return rangeMatches[0];
  }

  // 4. Najbliższy (tolerancja ±100) — preferuj punktowy
  const closeMatches = kcalRanges
    .filter(kr => Math.abs(kr.kcal_from - num) <= 100)
    .sort((a, b) => {
      const aIsPoint = a.kcal_from === a.kcal_to ? 0 : 1;
      const bIsPoint = b.kcal_from === b.kcal_to ? 0 : 1;
      if (aIsPoint !== bIsPoint) return aIsPoint - bIsPoint;
      return Math.abs(a.kcal_from - num) - Math.abs(b.kcal_from - num);
    });
  return closeMatches[0] || null;
}

/**
 * Parse a price cell: numbers pass through, strings accept the Polish
 * decimal comma and thousands spaces ("1 234,50" → 1234.5, "68,99" → 68.99).
 */
export function parsePrice(val: unknown): number {
  if (typeof val === 'number') return val;
  if (val === null || val === undefined) return NaN;
  const s = String(val).replace(/[\s ]/g, '').replace(/zł|pln/gi, '');
  if (!s) return NaN;
  // "1.234,50" → "1234.50"; "68,99" → "68.99"
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  return /^-?\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}
