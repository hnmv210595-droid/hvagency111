/**
 * Hoa hồng theo mốc doanh thu (xác nhận của người dùng 2026-12-02):
 * - Doanh thu tính hoa hồng = phí dịch vụ − chi phí (ads...), tổng trong tháng của mỗi người.
 * - Mốc: đến 100tr / 100–300tr / trên 300tr. Đạt mốc nào thì áp % mốc đó cho toàn bộ doanh thu (không lũy tiến).
 * - Nhân viên offline: 5% / 10% / 15%.
 * - CTV: % theo nguồn khách (bảng chính sách). Doanh thu chia theo tỷ lệ phí dịch vụ của từng nguồn.
 * - Thưởng KPI theo mốc, chỉ nhận một mức cao nhất.
 * Các số trên là mặc định; Admin sửa được trong Cài đặt.
 */
export const CUSTOMER_SOURCES = ['SELF', 'COMPANY_ADS', 'COMPANY_DATA', 'REFERRAL'] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];
export const SOURCE_LABELS: Record<CustomerSource, string> = {
  SELF: 'CTV tự tìm kiếm',
  COMPANY_ADS: 'Khách từ Ads công ty',
  COMPANY_DATA: 'Công ty cấp data',
  REFERRAL: 'CTV chỉ giới thiệu',
};

export const SALES_TYPES = ['NONE', 'OFFLINE', 'CTV'] as const;
export type SalesType = (typeof SALES_TYPES)[number];
export const SALES_TYPE_LABELS: Record<SalesType, string> = {
  NONE: '% cố định (như cũ)',
  OFFLINE: 'Nhân viên offline (% theo mốc)',
  CTV: 'CTV (% theo mốc và nguồn khách)',
};

type Three = [number, number, number];

export interface CommissionPolicy {
  /** Mốc trên của bậc 1 và bậc 2 (VNĐ, tính cả mốc): ≤ t1 → bậc 1, ≤ t2 → bậc 2, còn lại bậc 3. */
  thresholds: [number, number];
  /** % cho nhân viên offline theo bậc. */
  offline_rates: Three;
  /** % cho CTV theo nguồn khách và bậc. */
  ctv_rates: Record<CustomerSource, Three>;
  /** Nguồn dùng khi khách chưa chọn nguồn. */
  ctv_unknown_source: CustomerSource;
  /** Doanh thu tối thiểu để có KPI (VNĐ). */
  kpi_min: number;
  /** Thưởng KPI theo bậc (VNĐ), khi doanh thu ≥ kpi_min. */
  kpi_bonuses: Three;
  /** Loại nhân sự được thưởng KPI. */
  kpi_applies_to: Array<'OFFLINE' | 'CTV'>;
}

export const DEFAULT_COMMISSION_POLICY: CommissionPolicy = {
  thresholds: [100_000_000, 300_000_000],
  offline_rates: [5, 10, 15],
  ctv_rates: {
    SELF: [15, 20, 25],
    COMPANY_ADS: [10, 15, 20],
    COMPANY_DATA: [5, 7.5, 10],
    REFERRAL: [5, 7.5, 10],
  },
  ctv_unknown_source: 'COMPANY_DATA',
  kpi_min: 50_000_000,
  kpi_bonuses: [500_000, 1_000_000, 1_500_000],
  kpi_applies_to: ['OFFLINE', 'CTV'],
};

export function isSource(v: unknown): v is CustomerSource {
  return typeof v === 'string' && (CUSTOMER_SOURCES as readonly string[]).includes(v);
}

/** Bậc 0, 1, 2 theo doanh thu tính hoa hồng. */
export function tierIndex(revenue: number, policy: CommissionPolicy): 0 | 1 | 2 {
  if (revenue <= policy.thresholds[0]) return 0;
  if (revenue <= policy.thresholds[1]) return 1;
  return 2;
}

export interface TierInput {
  salesType: SalesType;
  /** Doanh thu tính hoa hồng sau khi trừ chi phí (≥ 0). */
  revenue: number;
  /** Phí dịch vụ (trước chi phí) theo nguồn; null = chưa chọn nguồn. Chỉ dùng cho CTV. */
  grossBySource?: Array<{ source: string | null; amount: number }>;
}

export interface TierResult {
  tier: 0 | 1 | 2;
  commission: number;
  /** % trung bình thực tế = hoa hồng / doanh thu × 100 (để hiện và lưu vào bảng lương). */
  effectiveRate: number;
  kpiBonus: number;
  breakdown: Array<{ source: CustomerSource | 'ALL'; revenue: number; rate: number; commission: number }>;
  /** Có khách CTV chưa chọn nguồn (tính theo ctv_unknown_source). */
  hasUnknownSource: boolean;
}

const round = (n: number) => Math.round(n);

export function calculateTieredCommission(input: TierInput, policy: CommissionPolicy): TierResult {
  const revenue = Math.max(0, input.revenue);
  const tier = tierIndex(revenue, policy);
  const kpiEligible = input.salesType !== 'NONE' && policy.kpi_applies_to.includes(input.salesType);
  const kpiBonus = kpiEligible && revenue >= policy.kpi_min ? policy.kpi_bonuses[tier] : 0;

  if (input.salesType === 'OFFLINE' || input.salesType === 'NONE') {
    const rate = input.salesType === 'OFFLINE' ? policy.offline_rates[tier] : 0;
    const commission = round((revenue * rate) / 100);
    return {
      tier,
      commission,
      effectiveRate: rate,
      kpiBonus,
      breakdown: [{ source: 'ALL', revenue, rate, commission }],
      hasUnknownSource: false,
    };
  }

  // CTV: gom phí dịch vụ theo nguồn rồi chia doanh thu (đã trừ chi phí) theo tỷ lệ đó.
  const gross = new Map<CustomerSource, number>();
  let hasUnknownSource = false;
  for (const g of input.grossBySource ?? []) {
    if (!(g.amount > 0)) continue;
    let src: CustomerSource;
    if (isSource(g.source)) src = g.source;
    else {
      src = policy.ctv_unknown_source;
      hasUnknownSource = true;
    }
    gross.set(src, (gross.get(src) ?? 0) + g.amount);
  }
  const totalGross = [...gross.values()].reduce((a, b) => a + b, 0);
  if (totalGross <= 0) {
    if (revenue > 0) hasUnknownSource = true;
    gross.clear();
    gross.set(policy.ctv_unknown_source, 1);
  }
  const total = [...gross.values()].reduce((a, b) => a + b, 0);

  const breakdown: TierResult['breakdown'] = [];
  let allocated = 0;
  const entries = [...gross.entries()];
  entries.forEach(([source, amount], i) => {
    // Phần cuối nhận phần dư để tổng khớp đúng doanh thu.
    const part = i === entries.length - 1 ? revenue - allocated : round((revenue * amount) / total);
    allocated += part;
    const rate = policy.ctv_rates[source][tier];
    breakdown.push({ source, revenue: part, rate, commission: round((part * rate) / 100) });
  });
  const commission = breakdown.reduce((a, b) => a + b.commission, 0);
  return {
    tier,
    commission,
    effectiveRate: revenue > 0 ? Math.round((commission / revenue) * 10000) / 100 : policy.ctv_rates[entries[0]![0]][tier],
    kpiBonus,
    breakdown,
    hasUnknownSource,
  };
}

/** Kiểm tra và chuẩn hóa chính sách lưu trong cài đặt; sai thì trả mặc định. */
export function parsePolicy(raw: unknown): CommissionPolicy {
  const d = DEFAULT_COMMISSION_POLICY;
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<CommissionPolicy>;
  const three = (v: unknown, fb: Three): Three =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && x >= 0) ? (v as Three) : fb;
  const thresholds =
    Array.isArray(r.thresholds) && r.thresholds.length === 2 && r.thresholds.every((x) => typeof x === 'number' && x > 0) && r.thresholds[0] < r.thresholds[1]
      ? (r.thresholds as [number, number])
      : d.thresholds;
  const ctv = {} as Record<CustomerSource, Three>;
  for (const s of CUSTOMER_SOURCES) ctv[s] = three(r.ctv_rates?.[s], d.ctv_rates[s]);
  return {
    thresholds,
    offline_rates: three(r.offline_rates, d.offline_rates),
    ctv_rates: ctv,
    ctv_unknown_source: isSource(r.ctv_unknown_source) ? r.ctv_unknown_source : d.ctv_unknown_source,
    kpi_min: typeof r.kpi_min === 'number' && r.kpi_min >= 0 ? r.kpi_min : d.kpi_min,
    kpi_bonuses: three(r.kpi_bonuses, d.kpi_bonuses),
    kpi_applies_to: Array.isArray(r.kpi_applies_to)
      ? (r.kpi_applies_to.filter((x) => x === 'OFFLINE' || x === 'CTV') as Array<'OFFLINE' | 'CTV'>)
      : d.kpi_applies_to,
  };
}

/** Phí dịch vụ theo nguồn từ một dòng doanh thu: phần nhập tay (manual_source) + từng khách AutoPay. */
export function grossBySourceFromRevenue(row: {
  manual_amount?: number | null;
  manual_source?: string | null;
  autopay_detail?: string | null;
}): Array<{ source: string | null; amount: number }> {
  const out: Array<{ source: string | null; amount: number }> = [];
  if ((row.manual_amount ?? 0) > 0) out.push({ source: row.manual_source ?? null, amount: row.manual_amount ?? 0 });
  if (row.autopay_detail) {
    try {
      const d = JSON.parse(row.autopay_detail) as { customers?: Array<{ source?: string | null; amount?: number }> };
      for (const c of d.customers ?? []) out.push({ source: c.source ?? null, amount: Number(c.amount) || 0 });
    } catch {
      /* chi tiết hỏng: coi như chưa rõ nguồn */
    }
  }
  return out;
}
