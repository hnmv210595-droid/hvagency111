import { describe, expect, it } from 'vitest';
import { planAutopaySync, type AutopayEmployee } from '../worker/lib/autopay';

const emp = (code: string, fee: number, converted: number): AutopayEmployee => ({
  employeeCode: code,
  depositCount: 1,
  serviceFeeVnd: fee,
  convertedAmountVnd: converted,
  totalPaymentVnd: fee + converted,
  customers: [{ customerCode: `KH-${code}`, name: 'Shop', depositCount: 1, serviceFeeVnd: fee, convertedAmountVnd: converted, totalPaymentVnd: fee + converted }],
});

describe('planAutopaySync', () => {
  const employees = [
    { id: 'e1', employee_code: '001' },
    { id: 'e2', employee_code: 'Sale02' },
  ];

  it('khớp mã nhân viên không phân biệt hoa thường, lấy đúng số đã chọn', () => {
    const plan = planAutopaySync(employees, [emp('001', 52_000, 2_600_000), emp('SALE02', 10_000, 500_000)], 'SERVICE_FEE');
    expect(plan.items.map((i) => [i.employeeId, i.amount])).toEqual([
      ['e1', 52_000],
      ['e2', 10_000],
    ]);
    expect(plan.unmatched).toEqual([]);
    expect(JSON.parse(plan.items[0]!.detail)).toMatchObject({ metric: 'SERVICE_FEE', customers: [{ code: 'KH-001', amount: 52_000 }] });
  });

  it('tiền nạp quy đổi hoặc tổng khách trả khi chọn', () => {
    expect(planAutopaySync(employees, [emp('001', 52_000, 2_600_000)], 'CONVERTED').items[0]!.amount).toBe(2_600_000);
    expect(planAutopaySync(employees, [emp('001', 52_000, 2_600_000)], 'TOTAL_PAYMENT').items[0]!.amount).toBe(2_652_000);
  });

  it('mã chưa có bên web nhân sự trả về unmatched; hai mã khác hoa thường gộp vào một nhân viên', () => {
    const plan = planAutopaySync(employees, [emp('999', 1, 1), emp('sale02', 5, 5), emp('Sale02', 7, 7)], 'SERVICE_FEE');
    expect(plan.unmatched).toEqual(['999']);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]!.amount).toBe(12);
  });
});
