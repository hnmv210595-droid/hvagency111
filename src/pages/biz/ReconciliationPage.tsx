import { useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, GoldButton, MoneyInput, PeriodSelect, StatusBadge, Tabs } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import { currentPeriod, errMsg, formatDate, formatPeriod, LABELS, previousPeriodOf, qs, todayIso, useApi, useBizMe } from '@/lib/biz';
import { useLookups } from './CustomersPage';
import { CommissionDetail } from './CommissionsPage';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const STEPS = [
  'Nhân sự thêm khách hàng / giao dịch',
  'Admin/Leader xác nhận nguồn khách hàng',
  'Kế toán/Admin xác nhận thực thu & chi phí',
  'Hệ thống tính doanh thu đủ điều kiện',
  'Hệ thống xác định bậc theo tổng DT tháng',
  'Hệ thống tính hoa hồng từng nguồn + KPI',
  'Admin kiểm tra & duyệt',
  'Chốt bảng hoa hồng cuối tháng',
  'Đồng bộ hoa hồng & KPI vào bảng lương',
  'Xác nhận đã thanh toán',
];

export function ReconciliationPage() {
  const [period, setPeriod] = useState(previousPeriodOf(currentPeriod()));
  const [tab, setTab] = useState<'pay' | 'adjust' | 'items'>('pay');
  const { me } = useBizMe();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function syncPayroll() {
    if (!confirm(`Tính lại bảng lương ${formatPeriod(period)} để đồng bộ hoa hồng & KPI đã chốt? Phiếu lương đã khóa sẽ không bị thay đổi.`)) return;
    setBusy(true);
    try {
      const res = await api<{ data: unknown[] }>('/api/payroll/calculate', {
        method: 'POST',
        json: { year: Number(period.slice(0, 4)), month: Number(period.slice(5, 7)) },
      });
      toast.push(`Đã đồng bộ ${res.data.length} phiếu lương`, 'success');
    } catch (e) {
      toast.push(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <BizHeader
        title="Đối soát & Thanh toán"
        description="Thanh toán hoa hồng đã chốt, phiếu điều chỉnh sau chốt kỳ và khoản lương bổ sung"
        actions={
          <>
            <PeriodSelect value={period} onChange={setPeriod} />
            {me?.role === 'ADMIN' ? (
              <GoldButton disabled={busy} onClick={() => void syncPayroll()}>
                Đồng bộ vào bảng lương
              </GoldButton>
            ) : null}
          </>
        }
      />
      <Card className="mb-4">
        <ol className="grid gap-2 text-sm sm:grid-cols-2 xl:grid-cols-5">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-start gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-onyx-900 text-xs font-semibold text-gold-200">{i + 1}</span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
      </Card>
      <Tabs
        tabs={[
          { key: 'pay', label: 'Thanh toán hoa hồng' },
          { key: 'adjust', label: 'Phiếu điều chỉnh' },
          { key: 'items', label: 'Phụ cấp / thưởng / tạm ứng' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'pay' ? <PayTab period={period} /> : tab === 'adjust' ? <AdjustTab period={period} /> : <ItemsTab period={period} />}
    </div>
  );
}

function PayTab({ period }: { period: string }) {
  const toast = useToast();
  const { me } = useBizMe();
  const list = useApi<{ data: Row[] }>(`/api/biz/commissions${qs({ period, limit: 1000 })}`);
  const [pay, setPay] = useState<Row | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [f, setF] = useState({ paid_date: todayIso(), method: 'Chuyển khoản', reference: '', note: '' });
  const rows = (list.data?.data ?? []).filter((r) => ['LOCKED', 'PAID', 'APPROVED'].includes(r.status));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pay) return;
    try {
      await api(`/api/biz/commissions/${pay.id}/pay`, { method: 'POST', json: { ...f, reference: f.reference || null, note: f.note || null } });
      toast.push('Đã xác nhận thanh toán', 'success');
      setPay(null);
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }

  return (
    <Card>
      <DataTable
        rows={rows}
        loading={list.loading}
        error={list.error}
        exportTitle={`Bang thanh toan hoa hong ${period}`}
        columns={[
          { key: 'employee_code', label: 'Mã' },
          { key: 'employee_name', label: 'Nhân sự' },
          { key: 'eligible_revenue', label: 'DT đủ ĐK', type: 'money' },
          { key: 'commission_amount', label: 'Hoa hồng', type: 'money' },
          { key: 'kpi_bonus', label: 'KPI', type: 'money' },
          { key: 'payable', label: 'Phải trả', type: 'money', value: (r) => r.commission_amount + r.kpi_bonus },
          { key: 'paid_date', label: 'Ngày trả', type: 'date', render: (r) => formatDate(r.paid_date) },
          { key: 'payment_reference', label: 'Chứng từ' },
          {
            key: 'status',
            label: 'Trạng thái',
            value: (r) => LABELS.commission[r.status as 'PAID'],
            render: (r) => <StatusBadge status={r.status} label={LABELS.commission[r.status as 'PAID']} />,
          },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => setDetail(r.id)}>
                  Chi tiết
                </Button>
                {me?.permissions.pay_commission && r.status === 'LOCKED' ? (
                  <Button size="sm" variant="ghost" className="text-success" onClick={() => setPay(r)}>
                    Xác nhận đã trả
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
        emptyTitle="Chưa có kỳ hoa hồng đã duyệt / chốt"
      />
      <Modal open={Boolean(pay)} onClose={() => setPay(null)} title={`Thanh toán ${pay?.employee_name ?? ''}`}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
          <Field label="Ngày thanh toán">
            <Input type="date" required value={f.paid_date} onChange={(e) => setF({ ...f, paid_date: e.target.value })} />
          </Field>
          <Field label="Hình thức">
            <Input value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} />
          </Field>
          <Field label="Mã chứng từ / UNC">
            <Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
          </Field>
          <Field label="Ghi chú">
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setPay(null)}>
              Hủy
            </Button>
            <GoldButton type="submit">Xác nhận</GoldButton>
          </div>
        </form>
      </Modal>
      {detail ? <CommissionDetail id={detail} onClose={() => setDetail(null)} /> : null}
    </Card>
  );
}

function AdjustTab({ period }: { period: string }) {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const list = useApi<{ data: Row[] }>(`/api/biz/adjustments${qs({ period })}`);
  const [open, setOpen] = useState(false);
  const [sign, setSign] = useState<1 | -1>(-1);
  const [f, setF] = useState({ employee_id: '', period, original_period: previousPeriodOf(period), amount: 0, reason: '' });

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/biz/adjustments', { method: 'POST', json: { ...f, amount: sign * f.amount, original_period: f.original_period || null } });
      toast.push('Đã tạo phiếu điều chỉnh, chờ Admin duyệt', 'success');
      setOpen(false);
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  async function act(r: Row, action: 'approve' | 'reject') {
    try {
      await api(`/api/biz/adjustments/${r.id}/${action}`, { method: 'POST' });
      toast.push('Đã cập nhật', 'success');
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }

  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle={`Phieu dieu chinh ${period}`}
        toolbar={
          me?.permissions.create_adjustment ? (
            <GoldButton size="sm" onClick={() => { setF((x) => ({ ...x, period })); setOpen(true); }}>
              + Lập phiếu điều chỉnh
            </GoldButton>
          ) : null
        }
        columns={[
          { key: 'created_at', label: 'Ngày lập', type: 'date', render: (r) => formatDate(r.created_at) },
          { key: 'employee_name', label: 'Nhân sự' },
          { key: 'original_period', label: 'Kỳ gốc', render: (r) => formatPeriod(r.original_period) },
          { key: 'period', label: 'Kỳ đối soát', render: (r) => formatPeriod(r.period) },
          { key: 'amount', label: 'Số tiền (+/−)', type: 'money' },
          { key: 'reason', label: 'Lý do' },
          { key: 'created_by_name', label: 'Người lập' },
          { key: 'approved_by_name', label: 'Người phê duyệt' },
          {
            key: 'status',
            label: 'Trạng thái',
            value: (r) => LABELS.approval[r.status as 'PENDING'],
            render: (r) => <StatusBadge status={r.status} label={LABELS.approval[r.status as 'PENDING']} />,
          },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) =>
              me?.permissions.approve_adjustment && r.status === 'PENDING' ? (
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" className="text-success" onClick={() => void act(r, 'approve')}>
                    Duyệt
                  </Button>
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => void act(r, 'reject')}>
                    Từ chối
                  </Button>
                </div>
              ) : null,
          },
        ]}
        emptyTitle="Không có phiếu điều chỉnh"
        emptyDescription="Dùng khi phát sinh sai sót hoặc hoàn tiền sau khi đã chốt kỳ."
      />
      <Modal open={open} onClose={() => setOpen(false)} title="Phiếu điều chỉnh hoa hồng">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
          <Field label="Nhân sự *" className="sm:col-span-2">
            <Select required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
              <option value="">— Chọn —</option>
              {lk.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.employee_code})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Kỳ gốc phát sinh sai sót">
            <PeriodSelect value={f.original_period} onChange={(v) => setF({ ...f, original_period: v })} allowEmpty="—" className="w-full" />
          </Field>
          <Field label="Kỳ đối soát (ghi vào lương kỳ)">
            <PeriodSelect value={f.period} onChange={(v) => setF({ ...f, period: v })} className="w-full" />
          </Field>
          <Field label="Loại">
            <Select value={sign} onChange={(e) => setSign(Number(e.target.value) as 1 | -1)}>
              <option value={-1}>Truy thu (giảm)</option>
              <option value={1}>Bổ sung (tăng)</option>
            </Select>
          </Field>
          <Field label="Số tiền">
            <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
          </Field>
          <Field label="Lý do *" className="sm:col-span-2">
            <Input required minLength={5} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Hủy
            </Button>
            <GoldButton type="submit" disabled={!f.employee_id || f.amount <= 0}>
              Lập phiếu
            </GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

function ItemsTab({ period }: { period: string }) {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const list = useApi<{ data: Row[] }>(`/api/biz/payroll-items${qs({ period })}`);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ employee_id: '', item_type: 'OTHER_BONUS', amount: 0, note: '' });
  const canEdit = Boolean(me?.permissions.manage_payroll_items);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/biz/payroll-items', { method: 'POST', json: { ...f, period, note: f.note || null } });
      toast.push('Đã thêm', 'success');
      setOpen(false);
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  async function remove(r: Row) {
    if (!confirm('Xóa khoản này?')) return;
    try {
      await api(`/api/biz/payroll-items/${r.id}`, { method: 'DELETE' });
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle={`Khoan luong bo sung ${period}`}
        toolbar={
          canEdit ? (
            <GoldButton size="sm" onClick={() => setOpen(true)}>
              + Thêm khoản
            </GoldButton>
          ) : null
        }
        columns={[
          { key: 'employee_name', label: 'Nhân sự' },
          { key: 'item_type', label: 'Loại', value: (r) => LABELS.payrollItem[r.item_type as 'ADVANCE'] },
          { key: 'amount', label: 'Số tiền', type: 'money' },
          { key: 'note', label: 'Ghi chú' },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) =>
              canEdit ? (
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove(r)}>
                  Xóa
                </Button>
              ) : null,
          },
        ]}
        emptyTitle="Chưa có khoản phụ cấp / thưởng / tạm ứng"
        emptyDescription="Các khoản này được cộng/trừ khi tính bảng lương kỳ tương ứng."
      />
      <Modal open={open} onClose={() => setOpen(false)} title={`Khoản lương bổ sung · ${formatPeriod(period)}`}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
          <Field label="Nhân sự *" className="sm:col-span-2">
            <Select required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
              <option value="">— Chọn —</option>
              {lk.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Loại">
            <Select value={f.item_type} onChange={(e) => setF({ ...f, item_type: e.target.value })}>
              {Object.entries(LABELS.payrollItem).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Số tiền">
            <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
          </Field>
          <Field label="Ghi chú" className="sm:col-span-2">
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Hủy
            </Button>
            <GoldButton type="submit" disabled={!f.employee_id || f.amount <= 0}>
              Lưu
            </GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}
