-- Rollback for migrations/0002_sales_commission_module.sql (module Kinh doanh & Hoa hồng)
--
-- KHÔNG đặt file này trong thư mục migrations/. Chỉ chạy thủ công khi thật sự cần gỡ module:
--   1. Sao lưu trước:  npx wrangler d1 export hv-agency --remote --output=backup-before-rollback.sql
--   2. Triển khai lại code KHÔNG có module (commit trước PR này).
--   3. npx wrangler d1 execute hv-agency --remote --file=docs/rollback/0002_sales_commission_module_down.sql
--   4. npx wrangler d1 execute hv-agency --remote --command="DELETE FROM d1_migrations WHERE name='0002_sales_commission_module.sql'"
--
-- CẢNH BÁO: xoá toàn bộ dữ liệu khách hàng, giao dịch, hoa hồng, ngân sách Ads của module.
-- Bảng / cột cũ (users, employees, attendance, revenues, payrolls…) và dữ liệu cũ được giữ nguyên.
-- Cột employees.leader_id có khóa ngoại nên SQLite không cho DROP COLUMN; cột này được giữ lại
-- (giá trị NULL, code cũ không đọc tới nên vô hại).

PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS payroll_items;
DROP TABLE IF EXISTS commission_payments;
DROP TABLE IF EXISTS commission_adjustments;
DROP TABLE IF EXISTS commission_details;
DROP TABLE IF EXISTS monthly_commissions;
DROP TABLE IF EXISTS transaction_expenses;
DROP TABLE IF EXISTS ads_expenses;
DROP TABLE IF EXISTS ads_budgets;
DROP TABLE IF EXISTS transaction_payments;
DROP TABLE IF EXISTS customer_transactions;
DROP TABLE IF EXISTS customers;
DROP TABLE IF EXISTS kpi_tiers;
DROP TABLE IF EXISTS commission_rates;
DROP TABLE IF EXISTS commission_tiers;
DROP TABLE IF EXISTS commission_policies;
DROP TABLE IF EXISTS customer_sources;

DROP INDEX IF EXISTS idx_employees_leader;
DROP INDEX IF EXISTS idx_employees_income_type;
UPDATE employees SET leader_id = NULL;

ALTER TABLE employees DROP COLUMN income_type;
ALTER TABLE employees DROP COLUMN biz_role;
ALTER TABLE employees DROP COLUMN allowance;

ALTER TABLE payrolls DROP COLUMN income_type;
ALTER TABLE payrolls DROP COLUMN allowance;
ALTER TABLE payrolls DROP COLUMN sales_commission;
ALTER TABLE payrolls DROP COLUMN kpi_bonus;
ALTER TABLE payrolls DROP COLUMN other_bonus;
ALTER TABLE payrolls DROP COLUMN commission_adjustment;
ALTER TABLE payrolls DROP COLUMN advance_payment;
ALTER TABLE payrolls DROP COLUMN monthly_commission_id;

PRAGMA foreign_keys = ON;
