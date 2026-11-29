/**
 * Shared constants/types for the "Kinh doanh & Hoa hồng" module.
 * Money values are integer VNĐ. Rates are basis points (1% = 100).
 * Labels only — no commission rates or KPI thresholds are hard-coded here;
 * those live in the database (commission_policies / tiers / rates / kpi_tiers).
 */

export type BizRole = 'ADMIN' | 'ACCOUNTANT' | 'LEADER' | 'STAFF';
export type IncomeType = 'SALARY' | 'SALARY_COMMISSION' | 'COMMISSION_ONLY' | 'CUSTOM';
export type EmployeeBizRole = 'STAFF' | 'LEADER' | 'ACCOUNTANT';
export type Platform = 'FACEBOOK' | 'GOOGLE' | 'TIKTOK' | 'ZALO' | 'OTHER';
export type CustomerStatus =
  | 'NEW'
  | 'CONSULTING'
  | 'QUOTING'
  | 'CLOSED'
  | 'IMPLEMENTING'
  | 'CARING'
  | 'COMPLETED'
  | 'FAILED';
export type TransactionStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'REFUNDED' | 'CANCELLED';
export type TransactionType = 'NEW' | 'RENEWAL';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type PaymentStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED';
export type CommissionStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'LOCKED'
  | 'PAID'
  | 'CANCELLED';
export type RenewalMode = 'NOT_SET' | 'SAME_AS_NEW' | 'PERCENT_OF_NEW';
export type AdsDeductionMode = 'NONE' | 'DEDUCT_APPROVED';
export type AdsBudgetStatus = 'ACTIVE' | 'PAUSED' | 'REVOKED';
export type PayrollItemType = 'ALLOWANCE' | 'OTHER_BONUS' | 'ADVANCE' | 'DEDUCTION';

export const PLATFORMS: Platform[] = ['FACEBOOK', 'GOOGLE', 'TIKTOK', 'ZALO', 'OTHER'];
export const CUSTOMER_STATUSES: CustomerStatus[] = [
  'NEW',
  'CONSULTING',
  'QUOTING',
  'CLOSED',
  'IMPLEMENTING',
  'CARING',
  'COMPLETED',
  'FAILED',
];
export const TRANSACTION_STATUSES: TransactionStatus[] = [
  'UNPAID',
  'PARTIAL',
  'PAID',
  'REFUNDED',
  'CANCELLED',
];
export const INCOME_TYPES: IncomeType[] = ['SALARY', 'SALARY_COMMISSION', 'COMMISSION_ONLY', 'CUSTOM'];
export const EMPLOYEE_BIZ_ROLES: EmployeeBizRole[] = ['STAFF', 'LEADER', 'ACCOUNTANT'];
export const PAYROLL_ITEM_TYPES: PayrollItemType[] = ['ALLOWANCE', 'OTHER_BONUS', 'ADVANCE', 'DEDUCTION'];

export const LABELS = {
  platform: {
    FACEBOOK: 'Facebook',
    GOOGLE: 'Google',
    TIKTOK: 'TikTok',
    ZALO: 'Zalo',
    OTHER: 'Khác',
  } as Record<Platform, string>,
  customerStatus: {
    NEW: 'Khách hàng mới',
    CONSULTING: 'Đang tư vấn',
    QUOTING: 'Đang báo giá',
    CLOSED: 'Đã chốt',
    IMPLEMENTING: 'Đang triển khai',
    CARING: 'Đang chăm sóc',
    COMPLETED: 'Đã hoàn thành',
    FAILED: 'Không thành công',
  } as Record<CustomerStatus, string>,
  transactionStatus: {
    UNPAID: 'Chưa thanh toán',
    PARTIAL: 'Thanh toán một phần',
    PAID: 'Đã thanh toán',
    REFUNDED: 'Hoàn tiền',
    CANCELLED: 'Đã hủy',
  } as Record<TransactionStatus, string>,
  transactionType: { NEW: 'Khách mới', RENEWAL: 'Tái ký' } as Record<TransactionType, string>,
  approval: { PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối' } as Record<
    ApprovalStatus,
    string
  >,
  payment: { PENDING: 'Chờ xác nhận', CONFIRMED: 'Đã xác nhận', REJECTED: 'Từ chối' } as Record<
    PaymentStatus,
    string
  >,
  commission: {
    DRAFT: 'Tạm tính',
    PENDING_APPROVAL: 'Chờ duyệt',
    APPROVED: 'Đã duyệt',
    LOCKED: 'Đã chốt kỳ',
    PAID: 'Đã thanh toán',
    CANCELLED: 'Điều chỉnh / hủy',
  } as Record<CommissionStatus, string>,
  incomeType: {
    SALARY: 'Lương theo chấm công',
    SALARY_COMMISSION: 'Lương + hoa hồng',
    COMMISSION_ONLY: 'CTV (chỉ hoa hồng + thưởng)',
    CUSTOM: 'Chính sách tùy chỉnh',
  } as Record<IncomeType, string>,
  bizRole: {
    ADMIN: 'Admin',
    ACCOUNTANT: 'Kế toán',
    LEADER: 'Leader',
    STAFF: 'Nhân viên / CTV',
  } as Record<BizRole, string>,
  renewalMode: {
    NOT_SET: 'Chưa thiết lập (không tự tính)',
    SAME_AS_NEW: 'Bằng tỷ lệ khách mới',
    PERCENT_OF_NEW: 'Theo % tỷ lệ khách mới',
  } as Record<RenewalMode, string>,
  adsDeduction: {
    NONE: 'Không khấu trừ (mặc định)',
    DEDUCT_APPROVED: 'Khấu trừ chi Ads đã duyệt',
  } as Record<AdsDeductionMode, string>,
  adsBudgetStatus: { ACTIVE: 'Đang cấp', PAUSED: 'Tạm dừng', REVOKED: 'Thu hồi' } as Record<
    AdsBudgetStatus,
    string
  >,
  payrollItem: {
    ALLOWANCE: 'Phụ cấp',
    OTHER_BONUS: 'Thưởng khác',
    ADVANCE: 'Tạm ứng',
    DEDUCTION: 'Khấu trừ',
  } as Record<PayrollItemType, string>,
};

/** 'YYYY-MM' from 'YYYY-MM-DD' (or passthrough). */
export function periodOf(date: string): string {
  return date.slice(0, 7);
}

export function isValidPeriod(p: unknown): p is string {
  if (typeof p !== 'string' || !/^\d{4}-\d{2}$/.test(p)) return false;
  const m = Number(p.slice(5, 7));
  const y = Number(p.slice(0, 4));
  return m >= 1 && m <= 12 && y >= 2000 && y <= 2100;
}

export function periodFromYearMonth(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function previousPeriod(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  return m === 1 ? periodFromYearMonth(y - 1, 12) : periodFromYearMonth(y, m - 1);
}

export function nextPeriod(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  return m === 12 ? periodFromYearMonth(y + 1, 1) : periodFromYearMonth(y, m + 1);
}
