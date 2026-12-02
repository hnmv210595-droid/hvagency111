-- Hoa hồng theo mốc doanh thu (cách B, xác nhận 2026-12-02).
-- employees.sales_type: NONE = % cố định như cũ, OFFLINE = % theo mốc, CTV = % theo mốc và nguồn khách.
ALTER TABLE employees ADD COLUMN sales_type TEXT NOT NULL DEFAULT 'NONE' CHECK (sales_type IN ('NONE', 'OFFLINE', 'CTV'));
-- Nguồn của phần doanh thu nhập tay (dùng cho CTV).
ALTER TABLE revenues ADD COLUMN manual_source TEXT;
-- Thưởng KPI theo mốc, cộng vào tổng thu nhập.
ALTER TABLE payrolls ADD COLUMN kpi_bonus REAL NOT NULL DEFAULT 0;
