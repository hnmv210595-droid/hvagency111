-- Doanh thu theo nguồn: nhập tay và đồng bộ từ TwoDigital AutoPay.
-- Chi phí (ads...) của nhân viên trong tháng trừ vào doanh thu: hoa hồng = (phí dịch vụ − chi phí) × %.
-- revenues.amount vẫn là số dùng cho bảng lương, dashboard = MAX(0, manual_amount + autopay_amount − cost_amount).
ALTER TABLE revenues ADD COLUMN manual_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE revenues ADD COLUMN autopay_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE revenues ADD COLUMN cost_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE revenues ADD COLUMN cost_note TEXT;
ALTER TABLE revenues ADD COLUMN autopay_detail TEXT;
ALTER TABLE revenues ADD COLUMN autopay_synced_at TEXT;
UPDATE revenues SET manual_amount = amount;
