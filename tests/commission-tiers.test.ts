import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMISSION_POLICY as P,
  calculateTieredCommission,
  grossBySourceFromRevenue,
  parsePolicy,
  tierIndex,
} from '../shared/CommissionTierService';
import { PayrollCalculationService } from '../shared/PayrollCalculationService';

const tr = (n: number) => n * 1_000_000;

describe('mốc hoa hồng', () => {
  it('đến 100tr là mốc 1 (tính cả 100tr), 100–300tr mốc 2, trên 300tr mốc 3', () => {
    expect(tierIndex(tr(100), P)).toBe(0);
    expect(tierIndex(tr(100) + 1, P)).toBe(1);
    expect(tierIndex(tr(300), P)).toBe(1);
    expect(tierIndex(tr(300) + 1, P)).toBe(2);
  });

  it('nhân viên offline: 5/10/15% áp cho toàn bộ doanh thu, không lũy tiến', () => {
    expect(calculateTieredCommission({ salesType: 'OFFLINE', revenue: tr(80) }, P).commission).toBe(tr(4));
    expect(calculateTieredCommission({ salesType: 'OFFLINE', revenue: tr(150) }, P).commission).toBe(tr(15));
    expect(calculateTieredCommission({ salesType: 'OFFLINE', revenue: tr(400) }, P).commission).toBe(tr(60));
  });

  it('thưởng KPI: dưới 50tr = 0; 50–100tr 500k; 100–300tr 1tr; trên 300tr 1,5tr', () => {
    const kpi = (r: number) => calculateTieredCommission({ salesType: 'OFFLINE', revenue: r }, P).kpiBonus;
    expect(kpi(tr(50) - 1)).toBe(0);
    expect(kpi(tr(50))).toBe(500_000);
    expect(kpi(tr(100))).toBe(500_000);
    expect(kpi(tr(150))).toBe(1_000_000);
    expect(kpi(tr(301))).toBe(1_500_000);
    const noCtvKpi = { ...P, kpi_applies_to: ['OFFLINE' as const] };
    expect(calculateTieredCommission({ salesType: 'CTV', revenue: tr(150), grossBySource: [{ source: 'SELF', amount: tr(150) }] }, noCtvKpi).kpiBonus).toBe(0);
  });

  it('CTV: % theo nguồn ở mốc đạt được, doanh thu sau chi phí chia theo tỷ lệ phí dịch vụ từng nguồn', () => {
    // Phí dịch vụ 120tr tự tìm + 80tr Ads công ty = 200tr, chi phí 50tr → doanh thu 150tr (mốc 2).
    const r = calculateTieredCommission(
      {
        salesType: 'CTV',
        revenue: tr(150),
        grossBySource: [
          { source: 'SELF', amount: tr(120) },
          { source: 'COMPANY_ADS', amount: tr(80) },
        ],
      },
      P,
    );
    expect(r.tier).toBe(1);
    // 90tr × 20% + 60tr × 15% = 18tr + 9tr
    expect(r.commission).toBe(tr(27));
    expect(r.effectiveRate).toBe(18);
    expect(r.kpiBonus).toBe(1_000_000);
    expect(r.hasUnknownSource).toBe(false);
  });

  it('CTV: khách chưa chọn nguồn tính theo nguồn mặc định và báo thiếu nguồn', () => {
    const r = calculateTieredCommission({ salesType: 'CTV', revenue: tr(10), grossBySource: [{ source: null, amount: tr(10) }] }, P);
    expect(r.hasUnknownSource).toBe(true);
    expect(r.commission).toBe(500_000); // công ty cấp data mốc 1 = 5%
  });

  it('lấy phí dịch vụ theo nguồn từ dòng doanh thu (nhập tay + từng khách AutoPay)', () => {
    const g = grossBySourceFromRevenue({
      manual_amount: 100,
      manual_source: 'REFERRAL',
      autopay_detail: JSON.stringify({ customers: [{ source: 'SELF', amount: 300 }, { source: null, amount: 50 }] }),
    });
    expect(g).toEqual([
      { source: 'REFERRAL', amount: 100 },
      { source: 'SELF', amount: 300 },
      { source: null, amount: 50 },
    ]);
  });

  it('chính sách lưu sai thì dùng mặc định', () => {
    expect(parsePolicy({ thresholds: [300, 100] }).thresholds).toEqual(P.thresholds);
    expect(parsePolicy('x')).toEqual(P);
  });
});

describe('bảng lương với hoa hồng theo mốc', () => {
  it('dùng hoa hồng đã tính và cộng thưởng KPI vào tổng thu nhập', () => {
    const r = PayrollCalculationService.calculate({
      baseSalary: 10_000_000,
      standardWorkDays: 26,
      presentDays: 26,
      paidLeaveDays: 0,
      unpaidLeaveDays: 0,
      absentDays: 0,
      revenue: tr(150),
      commissionRate: 10,
      commissionOverride: tr(15),
      kpiBonus: 1_000_000,
      insuranceBase: 0,
      insuranceRate: 0,
    });
    expect(r.commission).toBe(tr(15));
    expect(r.kpiBonus).toBe(1_000_000);
    expect(r.grossIncome).toBe(10_000_000 + tr(15) + 1_000_000);
    expect(r.netSalary).toBe(r.grossIncome);
  });
});
