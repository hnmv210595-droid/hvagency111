-- 0002: Module Kinh doanh & Hoa hồng (doanh thu, hoa hồng bậc, KPI, ngân sách Ads)
--
-- Nguyên tắc:
--   * Chỉ THÊM bảng/cột mới. Không xóa, không đổi tên bảng/cột hiện có.
--   * Tiền tệ lưu bằng INTEGER (VNĐ, không có phần thập phân).
--   * Tỷ lệ lưu bằng basis point INTEGER (1% = 100, 7,5% = 750, 100% = 10000).
--   * Kỳ (period) lưu dạng TEXT 'YYYY-MM'.
--   * Rollback: xem docs/rollback/0002_sales_commission_module_down.sql

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Mở rộng hồ sơ nhân sự (giá trị mặc định giữ nguyên hành vi lương hiện tại)
-- ---------------------------------------------------------------------------
ALTER TABLE employees ADD COLUMN income_type TEXT NOT NULL DEFAULT 'SALARY'
  CHECK (income_type IN ('SALARY', 'SALARY_COMMISSION', 'COMMISSION_ONLY', 'CUSTOM'));
ALTER TABLE employees ADD COLUMN biz_role TEXT NOT NULL DEFAULT 'STAFF'
  CHECK (biz_role IN ('STAFF', 'LEADER', 'ACCOUNTANT'));
ALTER TABLE employees ADD COLUMN leader_id TEXT REFERENCES employees(id) ON DELETE SET NULL;
ALTER TABLE employees ADD COLUMN allowance INTEGER NOT NULL DEFAULT 0 CHECK (allowance >= 0);

CREATE INDEX idx_employees_leader ON employees(leader_id);
CREATE INDEX idx_employees_income_type ON employees(income_type);

-- ---------------------------------------------------------------------------
-- Mở rộng bảng lương (cột mới mặc định 0 → bảng lương cũ không đổi)
-- ---------------------------------------------------------------------------
ALTER TABLE payrolls ADD COLUMN income_type TEXT NOT NULL DEFAULT 'SALARY';
ALTER TABLE payrolls ADD COLUMN allowance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN sales_commission INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN kpi_bonus INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN other_bonus INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN commission_adjustment INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN advance_payment INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payrolls ADD COLUMN monthly_commission_id TEXT;

-- ---------------------------------------------------------------------------
-- Nguồn khách hàng
-- ---------------------------------------------------------------------------
CREATE TABLE customer_sources (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO customer_sources (id, code, name, description, is_active, sort_order, created_at, updated_at) VALUES
  ('src_self', 'SELF', 'CTV tự tìm kiếm', 'CTV tự tìm khách, không dùng ngân sách quảng cáo công ty', 1, 1, datetime('now'), datetime('now')),
  ('src_company_ads', 'COMPANY_ADS', 'Khách từ Ads công ty', 'Khách đến từ ngân sách quảng cáo của công ty', 1, 2, datetime('now'), datetime('now')),
  ('src_company_data', 'COMPANY_DATA', 'Công ty cấp data', 'Công ty cung cấp data, CTV tư vấn và chốt', 1, 3, datetime('now'), datetime('now')),
  ('src_referral', 'REFERRAL', 'CTV chỉ giới thiệu', 'CTV giới thiệu, công ty tư vấn và chốt hợp đồng', 1, 4, datetime('now'), datetime('now'));

-- ---------------------------------------------------------------------------
-- Chính sách hoa hồng + KPI (có phiên bản, không sửa sau khi tạo)
-- ---------------------------------------------------------------------------
CREATE TABLE commission_policies (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'GLOBAL' CHECK (scope IN ('GLOBAL', 'EMPLOYEE')),
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  effective_from TEXT NOT NULL CHECK (length(effective_from) = 7),
  renewal_mode TEXT NOT NULL DEFAULT 'NOT_SET'
    CHECK (renewal_mode IN ('NOT_SET', 'SAME_AS_NEW', 'PERCENT_OF_NEW')),
  renewal_percent_bp INTEGER NOT NULL DEFAULT 10000 CHECK (renewal_percent_bp >= 0 AND renewal_percent_bp <= 10000),
  ads_deduction_mode TEXT NOT NULL DEFAULT 'NONE' CHECK (ads_deduction_mode IN ('NONE', 'DEDUCT_APPROVED')),
  ads_deduction_source_code TEXT NOT NULL DEFAULT 'COMPANY_ADS',
  default_ads_budget INTEGER NOT NULL DEFAULT 5000000 CHECK (default_ads_budget >= 0),
  reconciliation_day INTEGER NOT NULL DEFAULT 3 CHECK (reconciliation_day BETWEEN 1 AND 28),
  payment_day_from INTEGER NOT NULL DEFAULT 5 CHECK (payment_day_from BETWEEN 1 AND 28),
  payment_day_to INTEGER NOT NULL DEFAULT 10 CHECK (payment_day_to BETWEEN 1 AND 28),
  expense_categories TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  CHECK ((scope = 'GLOBAL' AND employee_id IS NULL) OR (scope = 'EMPLOYEE' AND employee_id IS NOT NULL))
);

CREATE INDEX idx_commission_policies_lookup ON commission_policies(scope, employee_id, effective_from);

CREATE TABLE commission_tiers (
  id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL REFERENCES commission_policies(id) ON DELETE CASCADE,
  tier_no INTEGER NOT NULL CHECK (tier_no >= 1),
  name TEXT NOT NULL,
  min_amount INTEGER NOT NULL CHECK (min_amount >= 0),
  UNIQUE (policy_id, tier_no)
);

CREATE TABLE commission_rates (
  id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL REFERENCES commission_policies(id) ON DELETE CASCADE,
  tier_no INTEGER NOT NULL,
  source_id TEXT NOT NULL REFERENCES customer_sources(id),
  rate_bp INTEGER NOT NULL CHECK (rate_bp >= 0 AND rate_bp <= 10000),
  UNIQUE (policy_id, tier_no, source_id)
);

CREATE TABLE kpi_tiers (
  id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL REFERENCES commission_policies(id) ON DELETE CASCADE,
  level INTEGER NOT NULL CHECK (level >= 1),
  name TEXT NOT NULL,
  min_amount INTEGER NOT NULL CHECK (min_amount >= 0),
  bonus_amount INTEGER NOT NULL CHECK (bonus_amount >= 0),
  UNIQUE (policy_id, level)
);

-- Chính sách mặc định v1 (áp dụng từ 2000-01)
INSERT INTO commission_policies (
  id, version, scope, employee_id, name, effective_from, renewal_mode, renewal_percent_bp,
  ads_deduction_mode, ads_deduction_source_code, default_ads_budget, reconciliation_day,
  payment_day_from, payment_day_to, expense_categories, note, created_by, created_at
) VALUES (
  'pol_default_v1', 1, 'GLOBAL', NULL, 'Chính sách mặc định', '2000-01', 'NOT_SET', 10000,
  'NONE', 'COMPANY_ADS', 5000000, 3, 5, 10,
  '["Chi phí triển khai","Chi phí thiết kế","Chi phí nhân sự thuê ngoài","Chi phí công cụ/phần mềm","Chi phí khác"]',
  'Khởi tạo từ migration 0002', NULL, datetime('now')
);

INSERT INTO commission_tiers (id, policy_id, tier_no, name, min_amount) VALUES
  ('ct_v1_1', 'pol_default_v1', 1, 'Bậc 1', 0),
  ('ct_v1_2', 'pol_default_v1', 2, 'Bậc 2', 100000001),
  ('ct_v1_3', 'pol_default_v1', 3, 'Bậc 3', 300000001);

INSERT INTO commission_rates (id, policy_id, tier_no, source_id, rate_bp) VALUES
  ('cr_v1_1_self', 'pol_default_v1', 1, 'src_self', 1500),
  ('cr_v1_2_self', 'pol_default_v1', 2, 'src_self', 2000),
  ('cr_v1_3_self', 'pol_default_v1', 3, 'src_self', 2500),
  ('cr_v1_1_ads', 'pol_default_v1', 1, 'src_company_ads', 1000),
  ('cr_v1_2_ads', 'pol_default_v1', 2, 'src_company_ads', 1500),
  ('cr_v1_3_ads', 'pol_default_v1', 3, 'src_company_ads', 2000),
  ('cr_v1_1_data', 'pol_default_v1', 1, 'src_company_data', 500),
  ('cr_v1_2_data', 'pol_default_v1', 2, 'src_company_data', 750),
  ('cr_v1_3_data', 'pol_default_v1', 3, 'src_company_data', 1000),
  ('cr_v1_1_ref', 'pol_default_v1', 1, 'src_referral', 500),
  ('cr_v1_2_ref', 'pol_default_v1', 2, 'src_referral', 750),
  ('cr_v1_3_ref', 'pol_default_v1', 3, 'src_referral', 1000);

INSERT INTO kpi_tiers (id, policy_id, level, name, min_amount, bonus_amount) VALUES
  ('kt_v1_1', 'pol_default_v1', 1, 'KPI 1', 50000000, 500000),
  ('kt_v1_2', 'pol_default_v1', 2, 'KPI 2', 100000001, 1000000),
  ('kt_v1_3', 'pol_default_v1', 3, 'KPI 3', 300000001, 1500000);

-- ---------------------------------------------------------------------------
-- Khách hàng & giao dịch
-- ---------------------------------------------------------------------------
CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  customer_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT,
  industry TEXT,
  platform TEXT CHECK (platform IS NULL OR platform IN ('FACEBOOK', 'GOOGLE', 'TIKTOK', 'ZALO', 'OTHER')),
  source_id TEXT NOT NULL REFERENCES customer_sources(id),
  owner_employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  received_date TEXT,
  closed_date TEXT,
  status TEXT NOT NULL DEFAULT 'NEW'
    CHECK (status IN ('NEW', 'CONSULTING', 'QUOTING', 'CLOSED', 'IMPLEMENTING', 'CARING', 'COMPLETED', 'FAILED')),
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_customers_owner ON customers(owner_employee_id);
CREATE INDEX idx_customers_source ON customers(source_id);
CREATE INDEX idx_customers_status ON customers(status);
CREATE INDEX idx_customers_phone ON customers(phone);

CREATE TABLE customer_transactions (
  id TEXT PRIMARY KEY,
  transaction_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  source_id TEXT NOT NULL REFERENCES customer_sources(id),
  owner_employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  transaction_type TEXT NOT NULL DEFAULT 'NEW' CHECK (transaction_type IN ('NEW', 'RENEWAL')),
  platform TEXT CHECK (platform IS NULL OR platform IN ('FACEBOOK', 'GOOGLE', 'TIKTOK', 'ZALO', 'OTHER')),
  contract_value INTEGER NOT NULL DEFAULT 0 CHECK (contract_value >= 0),
  signed_date TEXT,
  status TEXT NOT NULL DEFAULT 'UNPAID'
    CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID', 'REFUNDED', 'CANCELLED')),
  approval_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approved_by TEXT,
  approved_at TEXT,
  note TEXT,
  attachment_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_transactions_customer ON customer_transactions(customer_id);
CREATE INDEX idx_transactions_owner ON customer_transactions(owner_employee_id);
CREATE INDEX idx_transactions_status ON customer_transactions(status, approval_status);

CREATE TABLE transaction_payments (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES customer_transactions(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (kind IN ('PAYMENT', 'REFUND')),
  payment_date TEXT NOT NULL,
  period TEXT NOT NULL CHECK (length(period) = 7),
  amount INTEGER NOT NULL CHECK (amount > 0),
  ads_pass_through INTEGER NOT NULL DEFAULT 0 CHECK (ads_pass_through >= 0),
  reference_code TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'REJECTED')),
  confirmed_by TEXT,
  confirmed_at TEXT,
  note TEXT,
  attachment_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (ads_pass_through <= amount),
  CHECK (kind = 'PAYMENT' OR ads_pass_through = 0)
);

CREATE INDEX idx_payments_transaction ON transaction_payments(transaction_id);
CREATE INDEX idx_payments_period ON transaction_payments(period, status);
-- Chống ghi nhận trùng chứng từ (mã giao dịch ngân hàng / số phiếu thu)
CREATE UNIQUE INDEX ux_payments_reference
  ON transaction_payments(reference_code COLLATE NOCASE)
  WHERE reference_code IS NOT NULL AND status != 'REJECTED';

-- Ngân sách Ads hỗ trợ CTV (tạo trước vì transaction_expenses tham chiếu ads_expenses)
CREATE TABLE ads_budgets (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (length(period) = 7),
  allocated_amount INTEGER NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'REVOKED')),
  leads_count INTEGER NOT NULL DEFAULT 0 CHECK (leads_count >= 0),
  potential_count INTEGER NOT NULL DEFAULT 0 CHECK (potential_count >= 0),
  closed_count INTEGER NOT NULL DEFAULT 0 CHECK (closed_count >= 0),
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (employee_id, period)
);

CREATE INDEX idx_ads_budgets_period ON ads_budgets(period);

CREATE TABLE ads_expenses (
  id TEXT PRIMARY KEY,
  budget_id TEXT NOT NULL REFERENCES ads_budgets(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  spend_date TEXT NOT NULL,
  platform TEXT CHECK (platform IS NULL OR platform IN ('FACEBOOK', 'GOOGLE', 'TIKTOK', 'ZALO', 'OTHER')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approved_by TEXT,
  approved_at TEXT,
  deducted_in_commission_id TEXT,
  note TEXT,
  attachment_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_ads_expenses_budget ON ads_expenses(budget_id, status);

CREATE TABLE transaction_expenses (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES customer_transactions(id) ON DELETE RESTRICT,
  expense_date TEXT NOT NULL,
  period TEXT NOT NULL CHECK (length(period) = 7),
  category TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  -- Nếu chi phí trực tiếp này chính là một khoản chi Ads đã ghi nhận → không khấu trừ lần 2
  ads_expense_id TEXT UNIQUE REFERENCES ads_expenses(id) ON DELETE SET NULL,
  approved_by TEXT,
  approved_at TEXT,
  note TEXT,
  attachment_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_expenses_transaction ON transaction_expenses(transaction_id);
CREATE INDEX idx_expenses_period ON transaction_expenses(period, status);

-- ---------------------------------------------------------------------------
-- Hoa hồng tháng
-- ---------------------------------------------------------------------------
CREATE TABLE monthly_commissions (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (length(period) = 7),
  policy_id TEXT NOT NULL REFERENCES commission_policies(id),
  policy_version INTEGER NOT NULL,
  tier_no INTEGER NOT NULL DEFAULT 1,
  tier_name TEXT,
  total_collected INTEGER NOT NULL DEFAULT 0,
  total_ads_pass_through INTEGER NOT NULL DEFAULT 0,
  total_expenses INTEGER NOT NULL DEFAULT 0,
  total_refunds INTEGER NOT NULL DEFAULT 0,
  total_ads_deduction INTEGER NOT NULL DEFAULT 0,
  eligible_revenue INTEGER NOT NULL DEFAULT 0,
  negative_eligible INTEGER NOT NULL DEFAULT 0,
  commission_amount INTEGER NOT NULL DEFAULT 0 CHECK (commission_amount >= 0),
  kpi_level INTEGER NOT NULL DEFAULT 0,
  kpi_bonus INTEGER NOT NULL DEFAULT 0 CHECK (kpi_bonus >= 0),
  warnings TEXT NOT NULL DEFAULT '[]',
  is_stale INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'LOCKED', 'PAID', 'CANCELLED')),
  calculated_at TEXT,
  submitted_by TEXT,
  submitted_at TEXT,
  approved_by TEXT,
  approved_at TEXT,
  locked_by TEXT,
  locked_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (employee_id, period)
);

CREATE INDEX idx_monthly_commissions_period ON monthly_commissions(period, status);

CREATE TABLE commission_details (
  id TEXT PRIMARY KEY,
  monthly_commission_id TEXT NOT NULL REFERENCES monthly_commissions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_code TEXT NOT NULL,
  source_name TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('NEW', 'RENEWAL')),
  collected INTEGER NOT NULL DEFAULT 0,
  ads_pass_through INTEGER NOT NULL DEFAULT 0,
  expenses INTEGER NOT NULL DEFAULT 0,
  refunds INTEGER NOT NULL DEFAULT 0,
  ads_deduction INTEGER NOT NULL DEFAULT 0,
  eligible_revenue INTEGER NOT NULL DEFAULT 0,
  rate_bp INTEGER NOT NULL DEFAULT 0,
  commission_amount INTEGER NOT NULL DEFAULT 0 CHECK (commission_amount >= 0),
  excluded INTEGER NOT NULL DEFAULT 0,
  UNIQUE (monthly_commission_id, source_id, transaction_type)
);

CREATE TABLE commission_adjustments (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (length(period) = 7),
  original_period TEXT,
  monthly_commission_id TEXT REFERENCES monthly_commissions(id) ON DELETE SET NULL,
  amount INTEGER NOT NULL CHECK (amount != 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  created_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_commission_adjustments_period ON commission_adjustments(period, status);

CREATE TABLE commission_payments (
  id TEXT PRIMARY KEY,
  monthly_commission_id TEXT NOT NULL UNIQUE REFERENCES monthly_commissions(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  paid_date TEXT NOT NULL,
  method TEXT,
  reference TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Khoản thu nhập / khấu trừ bổ sung cho bảng lương
-- ---------------------------------------------------------------------------
CREATE TABLE payroll_items (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (length(period) = 7),
  item_type TEXT NOT NULL CHECK (item_type IN ('ALLOWANCE', 'OTHER_BONUS', 'ADVANCE', 'DEDUCTION')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_payroll_items_lookup ON payroll_items(employee_id, period);
