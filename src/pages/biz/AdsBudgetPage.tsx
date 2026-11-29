import { useState, type FormEvent } from 'react';
import { Button, Card, Input, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, GoldButton, MoneyInput, PeriodSelect, StatCard, StatusBadge, Tabs } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import { currentPeriod, errMsg, formatDate, LABELS, PLATFORMS, qs, useApi, useBizMe } from '@/lib/biz';
import { formatVnd } from '@/lib/utils';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function AdsBudgetPage() {
  const toast = useToast();
  const { me } = useBizMe();
  const [period, setPeriod] = useState(currentPeriod());
  const [tab, setTab] = useState<'budgets' | 'expenses'>('budgets');
  const budgets = useApi<{ data: Row[] }>(`/api/biz/ads/budgets${qs({ period })}`);
  const expenses = useApi<{ data: Row[] }>(`/api/biz/ads/expenses${qs({ period })}`);
  const isAdmin = Boolean(me?.permissions.manage_ads_budget);
  const [edit, setEdit] = useState<Row | null>(null);
  const [spend, setSpend] = useState<Row | null>(null);
  const [allocAmount, setAllocAmount] = useState<number | null>(null);

  const rows = budgets.data?.data ?? [];
  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);

  async function allocate(amount: number | undefined) {
    try {
      const res = await api<{ data: { created: number; skipped: number; amount: number } }>('/api/biz/ads/budgets/allocate', {
        method: 'POST',
        json: { period, amount },
      });
      toast.push(`Đã cấp ${res.data.created} ngân sách (${formatVnd(res.data.amount)}/CTV), bỏ qua ${res.data.skipped} đã có`, 'success');
      setAllocAmount(null);
      await budgets.reload();
    } catch (e) {
      toast.push(errMsg(e), 'error');
    }
  }

  async function act(row: Row, action: 'approve' | 'reject') {
    try {
      await api(`/api/biz/ads/expenses/${row.id}/${action}`, { method: 'POST' });
      toast.push('Đã cập nhật', 'success');
      await Promise.all([expenses.reload(), budgets.reload()]);
    } catch (e) {
      toast.push(errMsg(e), 'error');
    }
  }

  return (
    <div>
      <BizHeader
        title="Ngân sách Ads"
        description="Ngân sách hỗ trợ tìm kiếm khách hàng — không phải lương cứng, không cộng vào thu nhập"
        actions={
          <>
            <PeriodSelect value={period} onChange={setPeriod} />
            {isAdmin ? (
              <GoldButton onClick={() => setAllocAmount(0)}>Cấp ngân sách tháng</GoldButton>
            ) : null}
          </>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard tone="dark" label="Đã cấp" value={formatVnd(sum('allocated_amount'))} />
        <StatCard label="Đã sử dụng" value={formatVnd(sum('used_amount'))} hint={`Chờ duyệt ${formatVnd(sum('pending_amount'))}`} />
        <StatCard label="Còn lại" value={formatVnd(sum('remaining_amount'))} />
        <StatCard tone="gold" label="Doanh thu nguồn Ads công ty" value={formatVnd(sum('ads_revenue'))} hint={sum('used_amount') ? `Hiệu quả ${(sum('ads_revenue') / sum('used_amount')).toFixed(2)} lần` : undefined} />
      </div>
      <Tabs
        tabs={[
          { key: 'budgets', label: 'Ngân sách theo CTV' },
          { key: 'expenses', label: 'Khoản chi quảng cáo' },
        ]}
        value={tab}
        onChange={setTab}
      />
      <Card>
        {tab === 'budgets' ? (
          <DataTable
            rows={rows}
            loading={budgets.loading}
            error={budgets.error}
            exportTitle={`Ngan sach Ads ${period}`}
            columns={[
              { key: 'employee_code', label: 'Mã' },
              { key: 'employee_name', label: 'CTV' },
              { key: 'allocated_amount', label: 'Được cấp', type: 'money' },
              { key: 'used_amount', label: 'Đã dùng', type: 'money' },
              { key: 'remaining_amount', label: 'Còn lại', type: 'money' },
              { key: 'leads_count', label: 'Data', type: 'number' },
              { key: 'potential_count', label: 'KH tiềm năng', type: 'number' },
              { key: 'closed_count', label: 'KH chốt', type: 'number' },
              { key: 'ads_revenue', label: 'DT Ads', type: 'money' },
              { key: 'cost_per_lead', label: 'CP/data', type: 'money' },
              { key: 'cost_per_customer', label: 'CP/KH', type: 'money' },
              { key: 'efficiency', label: 'Hiệu quả', type: 'number', render: (r) => (r.efficiency != null ? `${r.efficiency}x` : '—') },
              {
                key: 'status',
                label: 'Trạng thái',
                value: (r) => LABELS.adsBudgetStatus[r.status as 'ACTIVE'],
                render: (r) => <StatusBadge status={r.status} label={LABELS.adsBudgetStatus[r.status as 'ACTIVE']} />,
              },
              {
                key: 'actions',
                label: '',
                noExport: true,
                render: (r) => (
                  <div className="flex justify-end gap-1">
                    {r.status === 'ACTIVE' ? (
                      <Button size="sm" variant="ghost" onClick={() => setSpend(r)}>
                        + Chi
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>
                      {isAdmin ? 'Điều chỉnh' : 'Cập nhật số liệu'}
                    </Button>
                  </div>
                ),
              },
            ]}
            emptyTitle="Chưa cấp ngân sách cho kỳ này"
            emptyDescription={isAdmin ? 'Bấm “Cấp ngân sách tháng” để cấp mặc định cho mọi CTV.' : undefined}
          />
        ) : (
          <DataTable
            rows={expenses.data?.data ?? []}
            loading={expenses.loading}
            error={expenses.error}
            exportTitle={`Chi quang cao ${period}`}
            columns={[
              { key: 'spend_date', label: 'Ngày', type: 'date', render: (r) => formatDate(r.spend_date) },
              { key: 'employee_name', label: 'CTV' },
              { key: 'platform', label: 'Nền tảng', value: (r) => (r.platform ? LABELS.platform[r.platform as 'ZALO'] : '') },
              { key: 'amount', label: 'Số tiền', type: 'money' },
              { key: 'note', label: 'Ghi chú' },
              { key: 'approved_by_name', label: 'Người duyệt' },
              {
                key: 'status',
                label: 'Trạng thái',
                value: (r) => LABELS.approval[r.status as 'PENDING'],
                render: (r) => (
                  <div>
                    <StatusBadge status={r.status} label={LABELS.approval[r.status as 'PENDING']} />
                    {r.deducted_in_commission_id ? <div className="text-[11px] text-muted">Đã khấu trừ HH</div> : null}
                  </div>
                ),
              },
              {
                key: 'actions',
                label: '',
                noExport: true,
                render: (r) =>
                  me?.permissions.approve_ads_expense && r.status === 'PENDING' ? (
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
            emptyTitle="Chưa có khoản chi quảng cáo"
          />
        )}
      </Card>

      <Modal open={allocAmount !== null} onClose={() => setAllocAmount(null)} title={`Cấp ngân sách tháng ${period}`}>
        <div className="space-y-3 text-sm">
          <p>Cấp cho tất cả CTV đang hoạt động chưa có ngân sách kỳ này. Để trống = dùng mức mặc định trong chính sách.</p>
          <Field label="Số tiền mỗi CTV (VNĐ)">
            <MoneyInput value={allocAmount ?? 0} onChange={setAllocAmount} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAllocAmount(null)}>
              Hủy
            </Button>
            <GoldButton
              onClick={() => void allocate(allocAmount ? allocAmount : undefined)}
            >
              Cấp ngân sách
            </GoldButton>
          </div>
        </div>
      </Modal>

      {edit ? <BudgetEdit row={edit} admin={isAdmin} onClose={() => setEdit(null)} onDone={() => void budgets.reload()} /> : null}
      {spend ? <SpendForm budget={spend} onClose={() => setSpend(null)} onDone={() => { void expenses.reload(); void budgets.reload(); }} /> : null}
    </div>
  );
}

function BudgetEdit({ row, admin, onClose, onDone }: { row: Row; admin: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    allocated_amount: row.allocated_amount as number,
    status: row.status as string,
    leads_count: row.leads_count as number,
    potential_count: row.potential_count as number,
    closed_count: row.closed_count as number,
    note: (row.note as string) ?? '',
  });
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const body = admin ? f : { leads_count: f.leads_count, potential_count: f.potential_count, closed_count: f.closed_count, note: f.note };
      await api(`/api/biz/ads/budgets/${row.id}`, { method: 'PUT', json: body });
      toast.push('Đã lưu', 'success');
      onDone();
      onClose();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  return (
    <Modal open onClose={onClose} title={`Ngân sách ${row.employee_name}`}>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void save(e)}>
        {admin ? (
          <>
            <Field label="Ngân sách được cấp">
              <MoneyInput value={f.allocated_amount} onChange={(v) => setF({ ...f, allocated_amount: v })} />
            </Field>
            <Field label="Trạng thái">
              <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                <option value="ACTIVE">Đang cấp</option>
                <option value="PAUSED">Tạm dừng</option>
                <option value="REVOKED">Thu hồi</option>
              </Select>
            </Field>
          </>
        ) : null}
        <Field label="Số data thu về">
          <Input type="number" min={0} value={f.leads_count} onChange={(e) => setF({ ...f, leads_count: Number(e.target.value) })} />
        </Field>
        <Field label="Khách hàng tiềm năng">
          <Input type="number" min={0} value={f.potential_count} onChange={(e) => setF({ ...f, potential_count: Number(e.target.value) })} />
        </Field>
        <Field label="Khách hàng đã chốt">
          <Input type="number" min={0} value={f.closed_count} onChange={(e) => setF({ ...f, closed_count: Number(e.target.value) })} />
        </Field>
        <Field label="Ghi chú">
          <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Hủy
          </Button>
          <GoldButton type="submit">Lưu</GoldButton>
        </div>
      </form>
    </Modal>
  );
}

function SpendForm({ budget, onClose, onDone }: { budget: Row; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ spend_date: `${budget.period}-01`, platform: 'FACEBOOK', amount: 0, note: '', attachment_url: '' });
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/biz/ads/expenses', { method: 'POST', json: { ...f, budget_id: budget.id, note: f.note || null, attachment_url: f.attachment_url || null } });
      toast.push('Đã ghi nhận khoản chi, chờ Admin duyệt', 'success');
      onDone();
      onClose();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }
  return (
    <Modal open onClose={onClose} title={`Chi quảng cáo · ${budget.employee_name}`}>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void save(e)}>
        <Field label="Ngày chi">
          <Input type="date" required value={f.spend_date} onChange={(e) => setF({ ...f, spend_date: e.target.value })} />
        </Field>
        <Field label="Nền tảng">
          <Select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {LABELS.platform[p]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Số tiền (còn lại ${formatVnd(budget.remaining_amount)})`}>
          <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
        </Field>
        <Field label="Link chứng từ">
          <Input type="url" value={f.attachment_url} onChange={(e) => setF({ ...f, attachment_url: e.target.value })} />
        </Field>
        <Field label="Ghi chú" className="sm:col-span-2">
          <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Hủy
          </Button>
          <GoldButton type="submit" disabled={f.amount <= 0}>
            Lưu
          </GoldButton>
        </div>
      </form>
    </Modal>
  );
}
