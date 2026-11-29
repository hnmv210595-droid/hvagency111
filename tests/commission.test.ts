import { describe, expect, it } from 'vitest';
import {
  applyRate,
  calculateIncome,
  calculateMonthlyCommission,
  determineKpi,
  determineTier,
  validatePolicy,
  type PolicyDef,
  type RevenueGroup,
} from '../shared/CommissionCalculationService';

const SRC = {
  SELF: { sourceId: 'src_self', sourceCode: 'SELF', sourceName: 'CTV tự tìm kiếm' },
  ADS: { sourceId: 'src_company_ads', sourceCode: 'COMPANY_ADS', sourceName: 'Ads công ty' },
  DATA: { sourceId: 'src_company_data', sourceCode: 'COMPANY_DATA', sourceName: 'Công ty cấp data' },
  REF: { sourceId: 'src_referral', sourceCode: 'REFERRAL', sourceName: 'Chỉ giới thiệu' },
};

// Same numbers as the default policy seeded by migration 0002
const policy: PolicyDef = {
  tiers: [
    { tierNo: 1, name: 'Bậc 1', minAmount: 0 },
    { tierNo: 2, name: 'Bậc 2', minAmount: 100_000_001 },
    { tierNo: 3, name: 'Bậc 3', minAmount: 300_000_001 },
  ],
  rates: {
    1: { src_self: 1500, src_company_ads: 1000, src_company_data: 500, src_referral: 500 },
    2: { src_self: 2000, src_company_ads: 1500, src_company_data: 750, src_referral: 750 },
    3: { src_self: 2500, src_company_ads: 2000, src_company_data: 1000, src_referral: 1000 },
  },
  kpiTiers: [
    { level: 1, name: 'KPI 1', minAmount: 50_000_000, bonusAmount: 500_000 },
    { level: 2, name: 'KPI 2', minAmount: 100_000_001, bonusAmount: 1_000_000 },
    { level: 3, name: 'KPI 3', minAmount: 300_000_001, bonusAmount: 1_500_000 },
  ],
  renewalMode: 'NOT_SET',
  renewalPercentBp: 10000,
};

function g(
  src: (typeof SRC)[keyof typeof SRC],
  collected: number,
  extra: Partial<RevenueGroup> = {},
): RevenueGroup {
  return {
    ...src,
    transactionType: 'NEW',
    collected,
    adsPassThrough: 0,
    expenses: 0,
    refunds: 0,
    ...extra,
  };
}

describe('applyRate', () => {
  it('uses integer basis points with half-up rounding', () => {
    expect(applyRate(80_000_000, 1500)).toBe(12_000_000);
    expect(applyRate(50_000_000, 750)).toBe(3_750_000);
    expect(applyRate(3, 750)).toBe(0); // 0.225 → 0
    expect(applyRate(7, 750)).toBe(1); // 0.525 → 1
    expect(applyRate(-10, 1500)).toBe(0);
  });

  it('keeps precision for very large amounts', () => {
    expect(applyRate(999_999_999_999, 2500)).toBe(250_000_000_000);
  });
});

describe('Spec example 1', () => {
  it('SELF 80.000.000 → 12.000.000 commission + 500.000 KPI = 12.500.000', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 80_000_000)], policy);
    expect(r.tierNo).toBe(1);
    expect(r.commissionAmount).toBe(12_000_000);
    expect(r.kpiBonus).toBe(500_000);
    expect(r.totalIncome).toBe(12_500_000);
  });
});

describe('Spec example 2', () => {
  it('multi-source 350.000.000 → tier 3, 67.500.000 + 1.500.000 = 69.000.000', () => {
    const r = calculateMonthlyCommission(
      [
        g(SRC.SELF, 150_000_000),
        g(SRC.ADS, 100_000_000),
        g(SRC.DATA, 50_000_000),
        g(SRC.REF, 50_000_000),
      ],
      policy,
    );
    expect(r.eligibleRevenue).toBe(350_000_000);
    expect(r.tierNo).toBe(3);
    const by = Object.fromEntries(r.details.map((d) => [d.sourceCode, d.commissionAmount]));
    expect(by).toEqual({
      SELF: 37_500_000,
      COMPANY_ADS: 20_000_000,
      COMPANY_DATA: 5_000_000,
      REFERRAL: 5_000_000,
    });
    expect(r.commissionAmount).toBe(67_500_000);
    expect(r.kpiBonus).toBe(1_500_000);
    expect(r.totalIncome).toBe(69_000_000);
  });
});

describe('Tier + KPI boundaries', () => {
  const cases: Array<[number, number, number, number]> = [
    // revenue, tier, kpiBonus, SELF commission
    [0, 1, 0, 0],
    [49_999_999, 1, 0, 7_500_000],
    [50_000_000, 1, 500_000, 7_500_000],
    [100_000_000, 1, 500_000, 15_000_000],
    [100_000_001, 2, 1_000_000, 20_000_000],
    [300_000_000, 2, 1_000_000, 60_000_000],
    [300_000_001, 3, 1_500_000, 75_000_000],
  ];
  for (const [rev, tier, kpi, comm] of cases) {
    it(`${rev.toLocaleString('vi-VN')} VNĐ → bậc ${tier}, KPI ${kpi}`, () => {
      const r = calculateMonthlyCommission(rev ? [g(SRC.SELF, rev)] : [], policy);
      expect(r.tierNo).toBe(tier);
      expect(r.kpiBonus).toBe(kpi);
      expect(r.commissionAmount).toBe(comm);
    });
  }

  it('applies tier rate to the whole revenue (not progressive)', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 200_000_000)], policy);
    // progressive would be 100M×15% + 100M×20% = 35M; spec requires 200M×20% = 40M
    expect(r.commissionAmount).toBe(40_000_000);
  });

  it('KPI only pays the single highest level', () => {
    expect(determineKpi(400_000_000, policy.kpiTiers)?.bonusAmount).toBe(1_500_000);
    expect(determineTier(0, policy.tiers).tierNo).toBe(1);
  });

  it('reports what is missing for the next tier / KPI', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 80_000_000)], policy);
    expect(r.nextTier).toMatchObject({ tierNo: 2, missing: 20_000_001 });
    expect(r.nextKpi).toMatchObject({ level: 2, missing: 20_000_001 });
  });
});

describe('Eligible revenue formula', () => {
  it('subtracts ads pass-through, direct cost and refunds', () => {
    const r = calculateMonthlyCommission(
      [g(SRC.SELF, 120_000_000, { adsPassThrough: 10_000_000, expenses: 5_000_000, refunds: 5_000_000 })],
      policy,
    );
    expect(r.eligibleRevenue).toBe(100_000_000);
    expect(r.tierNo).toBe(1);
    expect(r.commissionAmount).toBe(15_000_000);
  });

  it('negative eligible revenue never produces negative commission', () => {
    const r = calculateMonthlyCommission(
      [g(SRC.SELF, 10_000_000, { refunds: 30_000_000 }), g(SRC.ADS, 100_000_000)],
      policy,
    );
    expect(r.negativeEligible).toBe(-20_000_000);
    expect(r.eligibleRevenue).toBe(80_000_000); // tier uses net total
    expect(r.commissionAmount).toBe(10_000_000); // ADS 100M × 10%, SELF 0
    expect(r.details.every((d) => d.commissionAmount >= 0)).toBe(true);
    expect(r.warnings.join(' ')).toContain('âm');
  });

  it('total of only negative groups clamps to 0', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 0, { refunds: 5_000_000 })], policy);
    expect(r.eligibleRevenue).toBe(0);
    expect(r.commissionAmount).toBe(0);
    expect(r.kpiBonus).toBe(0);
  });

  it('merges duplicated groups instead of double counting', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 40_000_000), g(SRC.SELF, 40_000_000)], policy);
    expect(r.details).toHaveLength(1);
    expect(r.commissionAmount).toBe(12_000_000);
  });

  it('ads deduction is applied only once and only when passed in', () => {
    const r = calculateMonthlyCommission([g(SRC.ADS, 100_000_000, { adsDeduction: 5_000_000 })], policy);
    expect(r.eligibleRevenue).toBe(95_000_000);
    expect(r.totalAdsDeduction).toBe(5_000_000);
  });
});

describe('Renewal policy', () => {
  const renewal = (collected: number): RevenueGroup => ({
    ...g(SRC.SELF, collected),
    transactionType: 'RENEWAL',
  });

  it('NOT_SET excludes renewal revenue and warns', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 50_000_000), renewal(200_000_000)], policy);
    expect(r.eligibleRevenue).toBe(50_000_000);
    expect(r.commissionAmount).toBe(7_500_000);
    expect(r.warnings.join(' ')).toContain('tái ký');
  });

  it('SAME_AS_NEW counts renewal for tier and rate', () => {
    const r = calculateMonthlyCommission([g(SRC.SELF, 50_000_000), renewal(60_000_000)], {
      ...policy,
      renewalMode: 'SAME_AS_NEW',
    });
    expect(r.tierNo).toBe(2);
    expect(r.commissionAmount).toBe(22_000_000);
  });

  it('PERCENT_OF_NEW scales the rate', () => {
    const r = calculateMonthlyCommission([renewal(80_000_000)], {
      ...policy,
      renewalMode: 'PERCENT_OF_NEW',
      renewalPercentBp: 5000,
    });
    expect(r.details[0]!.rateBp).toBe(750);
    expect(r.commissionAmount).toBe(6_000_000);
  });
});

describe('Policy change', () => {
  it('a different policy gives a different result (history kept by snapshot)', () => {
    const newer: PolicyDef = {
      ...policy,
      rates: { ...policy.rates, 1: { ...policy.rates[1]!, src_self: 1800 } },
    };
    expect(calculateMonthlyCommission([g(SRC.SELF, 80_000_000)], policy).commissionAmount).toBe(12_000_000);
    expect(calculateMonthlyCommission([g(SRC.SELF, 80_000_000)], newer).commissionAmount).toBe(14_400_000);
  });

  it('validatePolicy rejects broken configs', () => {
    expect(validatePolicy(policy)).toEqual([]);
    expect(validatePolicy({ ...policy, tiers: [{ tierNo: 1, name: 'x', minAmount: 5 }] })).not.toEqual([]);
    expect(
      validatePolicy({ ...policy, rates: { 1: { src_self: 20000 } } }).join(' '),
    ).toContain('0–100%');
  });

  it('missing rate for a source warns and uses 0%', () => {
    const r = calculateMonthlyCommission(
      [{ ...g(SRC.SELF, 10_000_000), sourceId: 'src_new', sourceName: 'Nguồn mới' }],
      policy,
    );
    expect(r.commissionAmount).toBe(0);
    expect(r.warnings.join(' ')).toContain('Nguồn mới');
  });
});

describe('calculateIncome (payroll integration)', () => {
  const base = {
    baseSalaryPaid: 10_000_000,
    legacyCommission: 1_000_000,
    socialInsurance: 500_000,
    otherDeductions: 0,
    allowance: 0,
    salesCommission: 12_000_000,
    kpiBonus: 500_000,
    otherBonus: 0,
    commissionAdjustment: 0,
    advancePayment: 0,
  };

  it('SALARY keeps the old formula exactly', () => {
    const r = calculateIncome({ ...base, incomeType: 'SALARY' });
    expect(r.grossIncome).toBe(11_000_000);
    expect(r.netSalary).toBe(10_500_000);
    expect(r.salesCommission).toBe(0);
  });

  it('SALARY_COMMISSION adds module commission + KPI, ignores legacy %', () => {
    const r = calculateIncome({ ...base, incomeType: 'SALARY_COMMISSION', allowance: 1_000_000 });
    expect(r.grossIncome).toBe(10_000_000 + 1_000_000 + 12_000_000 + 500_000);
    expect(r.legacyCommission).toBe(0);
  });

  it('COMMISSION_ONLY (CTV): commission + KPI + bonus − advance; ads budget never added', () => {
    const r = calculateIncome({
      ...base,
      incomeType: 'COMMISSION_ONLY',
      socialInsurance: 0,
      otherBonus: 200_000,
      advancePayment: 2_000_000,
    });
    expect(r.baseSalaryPaid).toBe(0);
    expect(r.grossIncome).toBe(12_700_000);
    expect(r.netSalary).toBe(10_700_000);
  });

  it('negative adjustment reduces income', () => {
    const r = calculateIncome({
      ...base,
      incomeType: 'COMMISSION_ONLY',
      socialInsurance: 0,
      commissionAdjustment: -3_000_000,
    });
    expect(r.grossIncome).toBe(9_500_000);
  });
});
