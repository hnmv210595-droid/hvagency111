# Module Kinh doanh & Hoa hồng – TWO DIGITAL

Module quản lý doanh thu, hoa hồng, KPI và ngân sách Ads cho nhân viên kinh doanh và cộng tác viên (CTV). Module tích hợp vào hệ thống đăng nhập, phân quyền, nhân sự và bảng lương hiện có, không thay đổi công thức lương cũ.

Menu: **Kinh doanh & Hoa hồng** → Tổng quan · Quản lý khách hàng · Doanh thu & Chi phí · Quản lý hoa hồng · KPI & Thưởng · Ngân sách Ads · Đối soát & Thanh toán · Báo cáo · Cài đặt chính sách.

## 1. Cài đặt lần đầu (Admin)

1. **Cài đặt chính sách → Nhân sự & hình thức thu nhập**: với từng người, chọn
   - Hình thức thu nhập: `Lương theo chấm công` (giữ nguyên công thức cũ), `Lương + hoa hồng`, `CTV (chỉ hoa hồng + thưởng)`, `Tùy chỉnh`.
   - Vai trò trong module: Nhân viên/CTV, Leader, Kế toán. (Tài khoản ADMIN hiện có tự là Admin.)
   - Leader quản lý (để Leader xem dữ liệu nhóm) và phụ cấp cố định nếu có.
2. **Cài đặt chính sách → Hoa hồng & KPI**: chính sách mặc định v1 đã có sẵn đúng bảng trong yêu cầu. Muốn đổi tỷ lệ thì sửa, chọn kỳ áp dụng và bấm **Lưu phiên bản mới**.
3. **Ngân sách Ads → Cấp ngân sách tháng**: mặc định cấp 5.000.000đ cho mọi CTV đang hoạt động.

> Nhân viên đăng nhập vẫn bị giới hạn IP công ty như trước. CTV làm việc từ xa sẽ không đăng nhập được cho đến khi Admin quyết định nới giới hạn này (chưa thay đổi trong PR).

## 2. Quy tắc tính

- **Doanh thu đủ điều kiện** = thực thu − ngân sách quảng cáo thu hộ − chi phí trực tiếp đã duyệt − hoàn tiền. Chỉ tính khoản thanh toán **đã xác nhận** của giao dịch **đã duyệt**, không bị hủy. Mỗi khoản tính vào kỳ (tháng) của ngày thanh toán, nên một hợp đồng trả nhiều đợt sẽ được tính theo từng tháng.
- **Bậc hoa hồng** xác định theo TỔNG doanh thu đủ điều kiện trong tháng của mỗi người. Tỷ lệ của bậc đạt được áp dụng cho toàn bộ doanh thu từng nguồn (không lũy tiến).

  | Nguồn | Bậc 1 (0–100tr) | Bậc 2 (>100tr–300tr) | Bậc 3 (>300tr) |
  |---|---|---|---|
  | CTV tự tìm kiếm | 15% | 20% | 25% |
  | Khách từ Ads công ty | 10% | 15% | 20% |
  | Công ty cấp data | 5% | 7,5% | 10% |
  | CTV chỉ giới thiệu | 5% | 7,5% | 10% |

- **KPI**: dưới 50tr = 0; 50tr–100tr = 500.000đ; >100tr–300tr = 1.000.000đ; >300tr = 1.500.000đ. Chỉ nhận một mức cao nhất.
- Doanh thu âm (hoàn tiền lớn hơn thu) không tạo hoa hồng âm; hệ thống ghi cảnh báo, phần chênh xử lý bằng phiếu điều chỉnh.
- **Khách tái ký**: mặc định chính sách là "Chưa thiết lập", nên doanh thu tái ký không tự tính hoa hồng (có cảnh báo). Admin có thể đặt "Bằng khách mới" hoặc "% so với khách mới".
- **Ngân sách Ads** không phải thu nhập và mặc định không trừ vào cơ sở tính hoa hồng. Nếu bật khấu trừ, mỗi khoản chi Ads chỉ bị trừ một lần.
- Tiền lưu bằng số nguyên VNĐ, tỷ lệ lưu bằng phần vạn (1% = 100), làm tròn nửa lên. Mọi phép tính chạy ở server.

## 3. Quy trình hằng tháng

1. Nhân viên/CTV thêm khách hàng và giao dịch.
2. Admin/Leader xác nhận nguồn khách và **duyệt giao dịch** (Leader không tự duyệt giao dịch của mình).
3. Kế toán/Admin **xác nhận thanh toán** và duyệt chi phí trực tiếp. Hệ thống chặn mã giao dịch trùng, cảnh báo cùng ngày và cùng số tiền, và không cho hoàn tiền vượt số đã thu.
4. **Quản lý hoa hồng → Tính hoa hồng kỳ**. Có thể chạy lại nhiều lần mà không tạo bản trùng.
5. Gửi duyệt, rồi Admin **Duyệt** (từng người hoặc cả kỳ).
6. Admin **Chốt kỳ**. Sau khi chốt, không sửa trực tiếp thanh toán, chi phí hay giao dịch của kỳ đó.
7. **Đối soát & Thanh toán → Đồng bộ vào bảng lương**. Chỉ hoa hồng đã chốt mới vào bảng lương.
8. Xác nhận **đã thanh toán**. Lịch thanh toán mặc định từ ngày 5 đến ngày 10 tháng kế tiếp (cấu hình được).
9. Phát sinh sau khi chốt (như hoàn tiền) → **Phiếu điều chỉnh**, ghi lý do, người duyệt và kỳ đối soát áp dụng.

Mọi thao tác thay đổi dữ liệu đều ghi Audit Log với giá trị trước và sau (hành động `BIZ_*`).

## 4. Thay đổi chính sách

Mỗi lần lưu tạo **phiên bản mới**, gồm kỳ hiệu lực, người thay đổi và ghi chú. Hệ thống từ chối kỳ hiệu lực rơi vào hoặc trước kỳ đã chốt, nên không áp dụng hồi tố. Bảng hoa hồng đã chốt lưu lại phiên bản chính sách đã dùng. Có thể tạo chính sách riêng cho một nhân sự (phạm vi "Riêng một nhân sự").

## 5. Bảng lương

- Tổng thu nhập = lương cơ bản hưởng + phụ cấp + hoa hồng + thưởng KPI + thưởng khác (+ điều chỉnh).
- Thực nhận = tổng thu nhập − BHXH − khấu trừ − tạm ứng.
- CTV (không lương cứng): chỉ hoa hồng + KPI + thưởng.
- Nhân sự "Lương theo chấm công" giữ nguyên kết quả cũ đến từng đồng. Hệ thống chỉ cộng thêm phụ cấp, thưởng, tạm ứng hoặc khấu trừ nếu Admin nhập ở tab "Phụ cấp / thưởng / tạm ứng".

## 6. Phân quyền

| Vai trò | Được làm |
|---|---|
| Admin | Toàn quyền: chính sách, nguồn khách, duyệt, chốt, điều chỉnh, ngân sách Ads |
| Kế toán | Xác nhận thực thu, chi phí, tính hoa hồng, thanh toán, lập phiếu điều chỉnh, xem báo cáo |
| Leader | Xem và duyệt giao dịch của nhóm, xem doanh thu/hoa hồng nhóm (không sửa chính sách) |
| Nhân viên/CTV | Chỉ xem dữ liệu của mình; thêm khách và giao dịch; không tự xác nhận thực thu |

Quyền được kiểm tra ở API (server). Giao diện chỉ ẩn và hiện cho phù hợp.

## 7. Báo cáo & xuất file

Trang **Báo cáo** có 9 loại: doanh thu, chi phí, hoa hồng nhân viên, hoa hồng CTV, KPI, ngân sách Ads, bảng lương tổng hợp, phiếu thu nhập cá nhân, đối soát tháng. Xuất **Excel (.xlsx)** hoặc **PDF** (cửa sổ in → "Lưu dưới dạng PDF"), theo bộ lọc và quyền hiện tại. Mọi bảng dữ liệu trong module cũng có nút Excel/PDF.

## 8. API (`/api/biz`, cần đăng nhập)

```text
GET  /me                                  quyền của người dùng hiện tại
GET  /employees            PUT /employees/:id          hình thức thu nhập, vai trò, leader, phụ cấp
GET|POST /sources          PUT /sources/:id            nguồn khách hàng
GET  /policies  /policies/current?period=  /policies/:id
POST /policies                                         tạo phiên bản mới
GET|POST /customers        GET|PUT|DELETE /customers/:id
GET|POST /transactions     PUT /transactions/:id
POST /transactions/:id/approve|reject     POST /transactions/:id/cancel
GET|POST /payments         POST /payments/:id/confirm|reject   DELETE /payments/:id
GET|POST /expenses         POST /expenses/:id/approve|reject   DELETE /expenses/:id
POST /commissions/calculate   GET /commissions   GET /commissions/preview   GET /commissions/:id
POST /commissions/:id/submit|approve|reopen|pay
POST /commissions/approve-period   POST /commissions/lock
GET|POST /adjustments      POST /adjustments/:id/approve|reject
GET|POST /payroll-items    DELETE /payroll-items/:id
GET  /ads/budgets          POST /ads/budgets/allocate  PUT /ads/budgets/:id
GET|POST /ads/expenses     POST /ads/expenses/:id/approve|reject
GET  /dashboard/admin      GET /dashboard/me
GET  /reports              GET /reports/:type
```

## 9. Cơ sở dữ liệu

Migration `migrations/0002_sales_commission_module.sql` chỉ **thêm** bảng và cột (có giá trị mặc định), không đổi tên hay xóa gì. Workflow deploy tự chạy `wrangler d1 migrations apply --remote` khi merge vào `main`. Chạy tay nếu cần: `npm run db:migrate:remote`.

Rollback (chỉ khi thật sự cần gỡ module, sẽ mất dữ liệu module): xem `docs/rollback/0002_sales_commission_module_down.sql`.
