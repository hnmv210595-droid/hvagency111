/**
 * Pure commission / KPI / income calculation engine for the sales module.
 *
 * Conventions
 *  - Every money value is an integer number of VNĐ.
 *  - Every rate is an integer number of basis points (1% = 100, 7.5% = 750).
 *  - Multiplication uses BigInt so large amounts never lose precision.
 *  - No rate / threshold is hard-coded: everything comes from the policy passed in.
 *
 * Business rules (TWO DIGITAL spec)
 *  - Eligible revenue = collected − ads pass-through − approved direct costs − refunds (− ads
 *    deduction when the policy enables it).
 *  - The tier is chosen from the employee's TOTAL eligible revenue of the month (all sources).
 *  - The rate of the reached tier applies to the whole eligible revenue of every source
 *    (NOT progressive / marginal).
 *  - Negative eligible revenue never produces negative commission. It is reported as
 *    `negativeEligible` so that a separate adjustment can be created.
 *  - KPI: only the single highest reached level is paid (never cumulative).
 *  - Renewal transactions are only auto-calculated when the policy has a renewal mode set.
 */

export interface TierDef {
  tierNo: number;
  name: string;
  /** Inclusive lower bound (VNĐ). Tier 1 should start at 0. */
  minAmount: number;
}

export interface KpiTierDef {
  level: number;
  name: string;
  /** Inclusive lower bound (VNĐ). */
  minAmount: number;
  bonusAmount: number;
}

export interface PolicyDef {
  tiers: TierDef[];
  /** rates[tierNo][sourceId] = basis points */
  rates: Record<number, Record<string, number>>;
  kpiTiers: KpiTierDef[];
  renewalMode: 'NOT_SET' | 'SAME_AS_NEW' | 'PERCENT_OF_NEW';
  /** Multiplier applied to the new-customer rate for renewals (10000 = 100%). */
  renewalPercentBp: number;
}

export interface RevenueGroup {
  sourceId: string;
  sourceCode: string;
  sourceName: string;
  transactionType: 'NEW' | 'RENEWAL';
  collected: number;
  adsPassThrough: number;
  expenses: number;
  refunds: number;
  adsDeduction?: number;
  paymentCount?: number;
}

export interface CommissionDetailResult {
  sourceId: string;
  sourceCode: string;
  sourceName: string;
  transactionType: 'NEW' | 'RENEWAL';
  collected: number;
  adsPassThrough: number;
  expenses: number;
  refunds: number;
  adsDeduction: number;
  eligibleRevenue: number;
  rateBp: number;
  commissionAmount: number;
  excluded: boolean;
}

export interface CommissionResult {
  tierNo: number;
  tierName: string;
  totalCollected: number;
  totalAdsPassThrough: number;
  totalExpenses: number;
  totalRefunds: number;
  totalAdsDeduction: number;
  /** Total eligible revenue used for tier + KPI (never negative). */
  eligibleRevenue: number;
  /** Sum of negative eligible amounts (≤ 0) that produced no commission. */
  negativeEligible: number;
  commissionAmount: number;
  kpiLevel: number;
  kpiName: string | null;
  kpiBonus: number;
  /** commission + KPI (ads budget is NEVER included). */
  totalIncome: number;
  details: CommissionDetailResult[];
  nextTier: { tierNo: number; name: string; minAmount: number; missing: number } | null;
  nextKpi: { level: number; name: string; minAmount: number; bonusAmount: number; missing: number } | null;
  warnings: string[];
}

function toInt(n: number): number {
  if (!Number.isFinite(n)) throw new Error('Amount must be a finite number');
  return Math.trunc(n);
}

/** amount × bp / 10000, rounded half-up, computed with BigInt. Amount must be ≥ 0. */
export function applyRate(amount: number, rateBp: number): number {
  const a = BigInt(toInt(amount));
  const r = BigInt(toInt(rateBp));
  if (a <= 0n || r <= 0n) return 0;
  return Number((a * r + 5000n) / 10000n);
}

export function eligibleRevenueOf(g: {
  collected: number;
  adsPassThrough: number;
  expenses: number;
  refunds: number;
  adsDeduction?: number;
}): number {
  return (
    toInt(g.collected) -
    toInt(g.adsPassThrough) -
    toInt(g.expenses) -
    toInt(g.refunds) -
    toInt(g.adsDeduction ?? 0)
  );
}

export function sortTiers<T extends { minAmount: number }>(tiers: T[]): T[] {
  return [...tiers].sort((a, b) => a.minAmount - b.minAmount);
}

/** Highest tier whose minAmount ≤ total. Falls back to the lowest tier. */
export function determineTier(total: number, tiers: TierDef[]): TierDef {
  const sorted = sortTiers(tiers);
  if (sorted.length === 0) throw new Error('Policy has no commission tiers');
  let found = sorted[0]!;
  for (const t of sorted) {
    if (total >= t.minAmount) found = t;
  }
  return found;
}

/** Highest KPI level reached (single level, not cumulative), or null. */
export function determineKpi(total: number, kpiTiers: KpiTierDef[]): KpiTierDef | null {
  let found: KpiTierDef | null = null;
  for (const t of sortTiers(kpiTiers)) {
    if (total >= t.minAmount) found = t;
  }
  return found;
}

export function validatePolicy(policy: PolicyDef): string[] {
  const errors: string[] = [];
  const tiers = sortTiers(policy.tiers);
  if (tiers.length === 0) errors.push('Cần ít nhất 1 bậc hoa hồng');
  if (tiers[0] && tiers[0].minAmount !== 0) errors.push('Bậc thấp nhất phải bắt đầu từ 0 VNĐ');
  const seen = new Set<number>();
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i]!;
    if (!Number.isInteger(t.minAmount) || t.minAmount < 0) errors.push(`Ngưỡng bậc ${t.tierNo} không hợp lệ`);
    if (seen.has(t.minAmount)) errors.push('Ngưỡng các bậc không được trùng nhau');
    seen.add(t.minAmount);
  }
  const tierNos = new Set(policy.tiers.map((t) => t.tierNo));
  if (tierNos.size !== policy.tiers.length) errors.push('Số thứ tự bậc bị trùng');
  for (const [tierNo, bySource] of Object.entries(policy.rates)) {
    if (!tierNos.has(Number(tierNo))) errors.push(`Tỷ lệ cho bậc ${tierNo} không tồn tại`);
    for (const bp of Object.values(bySource)) {
      if (!Number.isInteger(bp) || bp < 0 || bp > 10000) errors.push('Tỷ lệ phải trong khoảng 0–100%');
    }
  }
  const kpiMins = new Set<number>();
  for (const k of policy.kpiTiers) {
    if (!Number.isInteger(k.minAmount) || k.minAmount < 0) errors.push(`Mốc KPI ${k.level} không hợp lệ`);
    if (!Number.isInteger(k.bonusAmount) || k.bonusAmount < 0) errors.push(`Thưởng KPI ${k.level} không hợp lệ`);
    if (kpiMins.has(k.minAmount)) errors.push('Mốc KPI không được trùng nhau');
    kpiMins.add(k.minAmount);
  }
  if (policy.renewalPercentBp < 0 || policy.renewalPercentBp > 10000) {
    errors.push('Tỷ lệ tái ký phải trong khoảng 0–100%');
  }
  return errors;
}

export function calculateMonthlyCommission(
  groups: RevenueGroup[],
  policy: PolicyDef,
): CommissionResult {
  const warnings: string[] = [];
  const renewalAllowed = policy.renewalMode !== 'NOT_SET';

  // Merge duplicate groups (same source + type)
  const merged = new Map<string, RevenueGroup>();
  for (const g of groups) {
    const key = `${g.sourceId}|${g.transactionType}`;
    const prev = merged.get(key);
    if (prev) {
      prev.collected += toInt(g.collected);
      prev.adsPassThrough += toInt(g.adsPassThrough);
      prev.expenses += toInt(g.expenses);
      prev.refunds += toInt(g.refunds);
      prev.adsDeduction = (prev.adsDeduction ?? 0) + toInt(g.adsDeduction ?? 0);
      prev.paymentCount = (prev.paymentCount ?? 0) + (g.paymentCount ?? 0);
    } else {
      merged.set(key, { ...g, adsDeduction: g.adsDeduction ?? 0 });
    }
  }

  const prepared = [...merged.values()].map((g) => {
    const eligible = eligibleRevenueOf(g);
    const excluded = g.transactionType === 'RENEWAL' && !renewalAllowed;
    return { g, eligible, excluded };
  });

  if (prepared.some((p) => p.excluded && p.eligible !== 0)) {
    warnings.push(
      'Có doanh thu khách tái ký nhưng chính sách tái ký chưa được thiết lập — phần này chưa được tính hoa hồng.',
    );
  }

  const included = prepared.filter((p) => !p.excluded);
  const rawTotal = included.reduce((s, p) => s + p.eligible, 0);
  const eligibleRevenue = Math.max(0, rawTotal);
  const negativeEligible = included.reduce((s, p) => s + Math.min(0, p.eligible), 0);
  if (negativeEligible < 0) {
    warnings.push(
      'Có nguồn doanh thu âm (hoàn tiền/chi phí lớn hơn thực thu). Không phát sinh hoa hồng âm — cần lập phiếu điều chỉnh nếu đã chi trả hoa hồng trước đó.',
    );
  }

  const tier = determineTier(eligibleRevenue, policy.tiers);
  const tierRates = policy.rates[tier.tierNo] ?? {};

  const details: CommissionDetailResult[] = prepared.map(({ g, eligible, excluded }) => {
    let rateBp = tierRates[g.sourceId];
    if (rateBp == null) {
      rateBp = 0;
      if (!excluded && eligible > 0) {
        warnings.push(`Nguồn "${g.sourceName}" chưa có tỷ lệ hoa hồng cho ${tier.name} — tạm tính 0%.`);
      }
    }
    if (g.transactionType === 'RENEWAL' && policy.renewalMode === 'PERCENT_OF_NEW') {
      rateBp = applyRate(rateBp, policy.renewalPercentBp);
    }
    const commissionAmount = excluded || eligible <= 0 ? 0 : applyRate(eligible, rateBp);
    return {
      sourceId: g.sourceId,
      sourceCode: g.sourceCode,
      sourceName: g.sourceName,
      transactionType: g.transactionType,
      collected: toInt(g.collected),
      adsPassThrough: toInt(g.adsPassThrough),
      expenses: toInt(g.expenses),
      refunds: toInt(g.refunds),
      adsDeduction: toInt(g.adsDeduction ?? 0),
      eligibleRevenue: eligible,
      rateBp: excluded ? 0 : rateBp,
      commissionAmount,
      excluded,
    };
  });

  const commissionAmount = details.reduce((s, d) => s + d.commissionAmount, 0);
  const kpi = determineKpi(eligibleRevenue, policy.kpiTiers);
  const kpiBonus = kpi?.bonusAmount ?? 0;

  const sortedTiers = sortTiers(policy.tiers);
  const nextTierDef = sortedTiers.find((t) => t.minAmount > eligibleRevenue) ?? null;
  const nextKpiDef = sortTiers(policy.kpiTiers).find((t) => t.minAmount > eligibleRevenue) ?? null;

  const sum = (k: keyof CommissionDetailResult) =>
    details.filter((d) => !d.excluded).reduce((s, d) => s + (d[k] as number), 0);

  return {
    tierNo: tier.tierNo,
    tierName: tier.name,
    totalCollected: sum('collected'),
    totalAdsPassThrough: sum('adsPassThrough'),
    totalExpenses: sum('expenses'),
    totalRefunds: sum('refunds'),
    totalAdsDeduction: sum('adsDeduction'),
    eligibleRevenue,
    negativeEligible,
    commissionAmount,
    kpiLevel: kpi?.level ?? 0,
    kpiName: kpi?.name ?? null,
    kpiBonus,
    totalIncome: commissionAmount + kpiBonus,
    details,
    nextTier: nextTierDef
      ? {
          tierNo: nextTierDef.tierNo,
          name: nextTierDef.name,
          minAmount: nextTierDef.minAmount,
          missing: nextTierDef.minAmount - eligibleRevenue,
        }
      : null,
    nextKpi: nextKpiDef
      ? {
          level: nextKpiDef.level,
          name: nextKpiDef.name,
          minAmount: nextKpiDef.minAmount,
          bonusAmount: nextKpiDef.bonusAmount,
          missing: nextKpiDef.minAmount - eligibleRevenue,
        }
      : null,
    warnings: [...new Set(warnings)],
  };
}

/** Payroll extension (applied on top of the existing PayrollCalculationService result). */
export interface IncomeExtensionInput {
  incomeType: 'SALARY' | 'SALARY_COMMISSION' | 'COMMISSION_ONLY' | 'CUSTOM';
  /** From existing PayrollCalculationService */
  baseSalaryPaid: number;
  legacyCommission: number;
  socialInsurance: number;
  otherDeductions: number;
  /** New components */
  allowance: number;
  salesCommission: number;
  kpiBonus: number;
  otherBonus: number;
  commissionAdjustment: number;
  advancePayment: number;
}

export interface IncomeExtensionResult {
  baseSalaryPaid: number;
  legacyCommission: number;
  allowance: number;
  salesCommission: number;
  kpiBonus: number;
  otherBonus: number;
  commissionAdjustment: number;
  grossIncome: number;
  socialInsurance: number;
  otherDeductions: number;
  advancePayment: number;
  netSalary: number;
}

/**
 * Tổng thu nhập = Lương theo chấm công + Phụ cấp + Hoa hồng + Thưởng KPI + Thưởng khác (+ điều chỉnh)
 * Thực nhận    = Tổng thu nhập − BHXH − Khấu trừ − Tạm ứng
 *
 * SALARY:            existing formula untouched (module commission/KPI not added).
 * SALARY_COMMISSION: base salary + module commission + KPI (legacy % revenue ignored to avoid double count).
 * COMMISSION_ONLY:   no base salary; module commission + KPI + other bonus.
 * CUSTOM:            like SALARY_COMMISSION (uses the employee-specific policy when one exists).
 * Ads budget is never part of income.
 */
export function calculateIncome(input: IncomeExtensionInput): IncomeExtensionResult {
  const i = (n: number) => Math.round(n);
  const isSalaryOnly = input.incomeType === 'SALARY';
  const baseSalaryPaid = input.incomeType === 'COMMISSION_ONLY' ? 0 : i(input.baseSalaryPaid);
  const legacyCommission = isSalaryOnly ? i(input.legacyCommission) : 0;
  const salesCommission = isSalaryOnly ? 0 : i(input.salesCommission);
  const kpiBonus = isSalaryOnly ? 0 : i(input.kpiBonus);
  const commissionAdjustment = isSalaryOnly ? 0 : i(input.commissionAdjustment);
  const allowance = Math.max(0, i(input.allowance));
  const otherBonus = Math.max(0, i(input.otherBonus));
  const advancePayment = Math.max(0, i(input.advancePayment));
  const socialInsurance = i(input.socialInsurance);
  const otherDeductions = Math.max(0, i(input.otherDeductions));

  const grossIncome =
    baseSalaryPaid +
    legacyCommission +
    allowance +
    salesCommission +
    kpiBonus +
    otherBonus +
    commissionAdjustment;
  const netSalary = grossIncome - socialInsurance - otherDeductions - advancePayment;

  return {
    baseSalaryPaid,
    legacyCommission,
    allowance,
    salesCommission,
    kpiBonus,
    otherBonus,
    commissionAdjustment,
    grossIncome,
    socialInsurance,
    otherDeductions,
    advancePayment,
    netSalary,
  };
}
