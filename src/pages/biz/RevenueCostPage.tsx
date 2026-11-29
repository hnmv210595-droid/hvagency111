import { useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, GoldButton, MoneyInput, PeriodSelect, StatusBadge, Tabs } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api, ApiError } from '@/lib/api';
import { currentPeriod, errMsg, formatDate, formatPeriod, LABELS, qs, todayIso, useApi, useBizMe } from '@/lib/biz';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function RevenueCostPage() {
  const [tab, setTab] = useState<'payments' | 'expenses'>('payments');
  const [period, setPeriod] = useState(currentPeriod());
  return (
    <div>
      <BizHeader
        title="Doanh thu & Chi phí"
        description="Ghi nhận thực thu từng lần, hoàn tiền, ngân sách QC thu hộ và chi phí trực tiếp — kế toán xác nhận"
        actions={<PeriodSelect value={period} onChange={setPeriod} allowEmpty="Tất cả kỳ" />}
      />
      <Tabs
        tabs={[
          { key: 'payments', label: 'Thực thu & hoàn tiền' },
          { key: 'expenses', label: 'Chi phí trực tiếp' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'payments' ? <Payments period={period} /> : <Expenses period={period} />}
    </div>
  );
}

function useTransactions() {
  return useApi<{ data: Row[] }>('/api/biz/transactions?limit=500');
}

function Payments({ period }: { period: string }) {
  const toast = useToast();
  const { me } = useBizMe();
  const [status, setStatus] = useState('');
  const list = useApi<{ data: Row[] }>(`/api/biz/payments${qs({ period, status, limit: 1000 })}`);
  const txs = useTransactions();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    transaction_id: '',
    kind: 'PAYMENT',
    payment_date: todayIso(),
    period: '',
    amount: 0,
    ads_pass_through: 0,
    reference_code: '',
    note: '',
    attachment_url: '',
  });

  async function save(e: FormEvent | null, force = false) {
    e?.preventDefault();
    try {
      await api('/api/biz/payments', {
        method: 'POST',
        json: {
          ...form,
          period: form.period || null,
          reference_code: form.reference_code || null,
          note: form.note || null,
          attachment_url: form.attachment_url || null,
          ads_pass_through: form.kind === 'PAYMENT' ? form.ads_pass_through : 0,
          force,
        },
      });
      toast.push('Đã ghi nhận, chờ kế toán xác nhận', 'success');
      setOpen(false);
      await list.reload();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message.includes('force')) {
        if (confirm(`${err.message}\n\nĐây đúng là một lần thu khác?`)) return save(null, true);
      } else toast.push(errMsg(err), 'error');
    }
  }

  async function act(row: Row, action: 'confirm' | 'reject' | 'delete') {
    const label = { confirm: 'Xác nhận', reject: 'Từ chối', delete: 'Xóa' }[action];
    if (!confirm(`${label} khoản ${formatDate(row.payment_date)} – ${new Intl.NumberFormat('vi-VN').format(row.amount)} ₫?`)) return;
    try {
      if (action === 'delete') await api(`/api/biz/payments/${row.id}`, { method: 'DELETE' });
      else await api(`/api/biz/payments/${row.id}/${action}`, { method: 'POST' });
      toast.push('Đã cập nhật', 'success');
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }

  const set = (k: keyof typeof form) => (v: string | number) => setForm((s) => ({ ...s, [k]: v }));

  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle={`Thuc thu ${period || 'tat ca'}`}
        searchKeys={['transaction_code', 'customer_name', 'owner_name', 'reference_code']}
        toolbar={
          <>
            <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Mọi trạng thái</option>
              <option value="PENDING">Chờ xác nhận</option>
              <option value="CONFIRMED">Đã xác nhận</option>
              <option value="REJECTED">Từ chối</option>
            </Select>
            <GoldButton size="sm" onClick={() => setOpen(true)}>
              + Ghi nhận thu / hoàn tiền
            </GoldButton>
          </>
        }
        columns={[
          { key: 'payment_date', label: 'Ngày TT', type: 'date', render: (r) => formatDate(r.payment_date) },
          { key: 'period', label: 'Kỳ HH', render: (r) => formatPeriod(r.period) },
          { key: 'transaction_code', label: 'Mã HĐ' },
          { key: 'customer_name', label: 'Khách hàng' },
          { key: 'source_name', label: 'Nguồn' },
          { key: 'owner_name', label: 'Phụ trách' },
          { key: 'kind', label: 'Loại', value: (r) => (r.kind === 'REFUND' ? 'Hoàn tiền' : 'Thu tiền') },
          { key: 'amount', label: 'Số tiền', type: 'money' },
          { key: 'ads_pass_through', label: 'QC thu hộ', type: 'money' },
          { key: 'net_amount', label: 'Thuần', type: 'money' },
          { key: 'reference_code', label: 'Chứng từ' },
          {
            key: 'status',
            label: 'Trạng thái',
            value: (r) => LABELS.payment[r.status as 'PENDING'],
            render: (r) => <StatusBadge status={r.status} label={LABELS.payment[r.status as 'PENDING']} />,
          },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) => (
              <div className="flex justify-end gap-1">
                {r.attachment_url ? (
                  <a className="px-2 text-xs text-gold-700 underline" href={r.attachment_url} target="_blank" rel="noreferrer">
                    Chứng từ
                  </a>
                ) : null}
                {me?.permissions.confirm_revenue && r.status === 'PENDING' && (me.role === 'ADMIN' || r.owner_employee_id !== me.employee_id) ? (
                  <>
                    <Button size="sm" variant="ghost" className="text-success" onClick={() => void act(r, 'confirm')}>
                      Xác nhận
                    </Button>
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => void act(r, 'reject')}>
                      Từ chối
                    </Button>
                  </>
                ) : null}
                {r.status === 'PENDING' ? (
                  <Button size="sm" variant="ghost" onClick={() => void act(r, 'delete')}>
                    Xóa
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
        emptyTitle="Chưa có khoản thu nào"
      />
      <Modal open={open} onClose={() => setOpen(false)} title="Ghi nhận thực thu / hoàn tiền">
        <form className="grid max-h-[70vh] gap-3 overflow-y-auto sm:grid-cols-2" onSubmit={(e) => void save(e)}>
          <Field label="Hợp đồng / giao dịch *" className="sm:col-span-2">
            <Select required value={form.transaction_id} onChange={(e) => set('transaction_id')(e.target.value)}>
              <option value="">— Chọn —</option>
              {(txs.data?.data ?? [])
                .filter((t) => t.status !== 'CANCELLED')
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.transaction_code} · {t.customer_name} ({t.owner_name ?? '—'})
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Loại">
            <Select value={form.kind} onChange={(e) => set('kind')(e.target.value)}>
              <option value="PAYMENT">Thu tiền</option>
              <option value="REFUND">Hoàn tiền / giảm trừ</option>
            </Select>
          </Field>
          <Field label="Ngày thanh toán *">
            <Input type="date" required value={form.payment_date} onChange={(e) => set('payment_date')(e.target.value)} />
          </Field>
          <Field label="Số tiền (VNĐ) *">
            <MoneyInput required value={form.amount} onChange={(v) => set('amount')(v)} />
          </Field>
          {form.kind === 'PAYMENT' ? (
            <Field label="Trong đó: ngân sách QC thu hộ">
              <MoneyInput value={form.ads_pass_through} onChange={(v) => set('ads_pass_through')(v)} />
            </Field>
          ) : null}
          <Field label="Kỳ tính hoa hồng (trống = theo ngày TT)">
            <PeriodSelect value={form.period} onChange={(v) => set('period')(v)} allowEmpty="Theo ngày thanh toán" className="w-full" />
          </Field>
          <Field label="Mã chứng từ (chống trùng)">
            <Input value={form.reference_code} onChange={(e) => set('reference_code')(e.target.value)} placeholder="VD: FT2611..." />
          </Field>
          <Field label="Link chứng từ">
            <Input type="url" value={form.attachment_url} onChange={(e) => set('attachment_url')(e.target.value)} placeholder="https://..." />
          </Field>
          <Field label="Ghi chú" className="sm:col-span-2">
            <Input value={form.note} onChange={(e) => set('note')(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Hủy
            </Button>
            <GoldButton type="submit" disabled={!form.transaction_id || form.amount <= 0}>
              Lưu
            </GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

function Expenses({ period }: { period: string }) {
  const toast = useToast();
  const { me } = useBizMe();
  const [status, setStatus] = useState('');
  const list = useApi<{ data: Row[] }>(`/api/biz/expenses${qs({ period, status, limit: 1000 })}`);
  const txs = useTransactions();
  const policy = useApi<{ data: { expense_categories: string[] } }>(`/api/biz/policies/current${qs({ period: period || undefined })}`);
  const ads = useApi<{ data: Row[] }>(`/api/biz/ads/expenses${qs({ period: period || undefined, status: 'APPROVED' })}`);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ transaction_id: '', expense_date: todayIso(), period: '', category: '', amount: 0, ads_expense_id: '', note: '', attachment_url: '' });
  const cats = policy.data?.data.expense_categories ?? [];

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/biz/expenses', {
        method: 'POST',
        json: { ...form, period: form.period || null, ads_expense_id: form.ads_expense_id || null, note: form.note || null, attachment_url: form.attachment_url || null },
      });
      toast.push('Đã ghi nhận chi phí, chờ duyệt', 'success');
      setOpen(false);
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }

  async function act(row: Row, action: 'approve' | 'reject' | 'delete') {
    if (!confirm(`${{ approve: 'Duyệt', reject: 'Từ chối', delete: 'Xóa' }[action]} chi phí này?`)) return;
    try {
      if (action === 'delete') await api(`/api/biz/expenses/${row.id}`, { method: 'DELETE' });
      else await api(`/api/biz/expenses/${row.id}/${action}`, { method: 'POST' });
      toast.push('Đã cập nhật', 'success');
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  const set = (k: keyof typeof form) => (v: string | number) => setForm((s) => ({ ...s, [k]: v }));

  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle={`Chi phi truc tiep ${period || 'tat ca'}`}
        toolbar={
          <>
            <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Mọi trạng thái</option>
              <option value="PENDING">Chờ duyệt</option>
              <option value="APPROVED">Đã duyệt</option>
              <option value="REJECTED">Từ chối</option>
            </Select>
            <GoldButton
              size="sm"
              onClick={() => {
                setForm((f) => ({ ...f, category: f.category || cats[0] || '' }));
                setOpen(true);
              }}
            >
              + Ghi nhận chi phí
            </GoldButton>
          </>
        }
        columns={[
          { key: 'expense_date', label: 'Ngày', type: 'date', render: (r) => formatDate(r.expense_date) },
          { key: 'period', label: 'Kỳ', render: (r) => formatPeriod(r.period) },
          { key: 'transaction_code', label: 'Mã HĐ' },
          { key: 'customer_name', label: 'Khách hàng' },
          { key: 'owner_name', label: 'Phụ trách' },
          { key: 'category', label: 'Danh mục' },
          { key: 'amount', label: 'Số tiền', type: 'money' },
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
            render: (r) => (
              <div className="flex justify-end gap-1">
                {me?.permissions.confirm_revenue && r.status === 'PENDING' && (me.role === 'ADMIN' || r.owner_employee_id !== me.employee_id) ? (
                  <>
                    <Button size="sm" variant="ghost" className="text-success" onClick={() => void act(r, 'approve')}>
                      Duyệt
                    </Button>
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => void act(r, 'reject')}>
                      Từ chối
                    </Button>
                  </>
                ) : null}
                {r.status === 'PENDING' ? (
                  <Button size="sm" variant="ghost" onClick={() => void act(r, 'delete')}>
                    Xóa
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
        emptyTitle="Chưa có chi phí trực tiếp"
      />
      <Modal open={open} onClose={() => setOpen(false)} title="Ghi nhận chi phí trực tiếp">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void save(e)}>
          <Field label="Hợp đồng *" className="sm:col-span-2">
            <Select required value={form.transaction_id} onChange={(e) => set('transaction_id')(e.target.value)}>
              <option value="">— Chọn —</option>
              {(txs.data?.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.transaction_code} · {t.customer_name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Danh mục được khấu trừ *">
            <Select required value={form.category} onChange={(e) => set('category')(e.target.value)}>
              <option value="">— Chọn —</option>
              {cats.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <Field label="Ngày chi *">
            <Input type="date" required value={form.expense_date} onChange={(e) => set('expense_date')(e.target.value)} />
          </Field>
          <Field label="Số tiền *">
            <MoneyInput value={form.amount} onChange={(v) => set('amount')(v)} />
          </Field>
          <Field label="Kỳ (trống = theo ngày chi)">
            <PeriodSelect value={form.period} onChange={(v) => set('period')(v)} allowEmpty="Theo ngày chi" className="w-full" />
          </Field>
          <Field label="Là khoản chi Ads đã duyệt? (chống trừ 2 lần)" className="sm:col-span-2">
            <Select value={form.ads_expense_id} onChange={(e) => set('ads_expense_id')(e.target.value)}>
              <option value="">Không</option>
              {(ads.data?.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {formatDate(a.spend_date)} · {a.employee_name} · {new Intl.NumberFormat('vi-VN').format(a.amount)} ₫
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Link chứng từ">
            <Input type="url" value={form.attachment_url} onChange={(e) => set('attachment_url')(e.target.value)} />
          </Field>
          <Field label="Ghi chú">
            <Input value={form.note} onChange={(e) => set('note')(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Hủy
            </Button>
            <GoldButton type="submit" disabled={!form.transaction_id || form.amount <= 0}>
              Lưu
            </GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}
