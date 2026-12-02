-- Doanh thu theo nguồn: nhập tay và đồng bộ từ TwoDigital AutoPay.
-- revenues.amount vẫn là tổng (dùng cho bảng lương, dashboard) = manual_amount + autopay_amount.
ALTER TABLE revenues ADD COLUMN manual_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE revenues ADD COLUMN autopay_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE revenues ADD COLUMN autopay_detail TEXT;
ALTER TABLE revenues ADD COLUMN autopay_synced_at TEXT;
UPDATE revenues SET manual_amount = amount;
