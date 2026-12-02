import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { currentYearMonth, formatVnd } from '@/lib/utils';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  Table,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { SOURCE_LABELS } from '@shared/CommissionTierService';

interface RevenueRow {
  id: string;
  employee_id: string;
  employee_name?: string;
  employee_code?: string;
  commission_rate?: number;
  sales_type?: string;
  manual_source?: string | null;
  commission_estimate?: number;
  effective_rate?: number;
  kpi_bonus?: number;
  tier?: number;
  has_unknown_source?: boolean;
  year: number;
  month: number;
  amount: number;
  manual_amount?: number;
  autopay_amount?: number;
  cost_amount?: number;
  cost_note?: string | null;
  autopay_detail?: string | null;
  autopay_synced_at?: string | null;
  note: string | null;
}

/** Danh sách khách AutoPay đóng góp vào doanh thu (hiện khi rê chuột). */
function autopayTooltip(detail?: string | null): string | undefined {
  if (!detail) return undefined;
  try {
    const d = JSON.parse(detail) as { customers?: Array<{ code: string; name: string; deposits: number; amount: number }> };
    return (d.customers ?? [])
      .map((c) => `${c.code} ${c.name}: ${c.deposits} đơn, ${c.amount.toLocaleString('vi-VN')} đ`)
      .join('\n');
  } catch {
    return undefined;
  }
}

export function RevenuesPage() {
  const { user } = useAuth();
  const toast = useToast();
  const { year, month } = currentYearMonth();
  const [period, setPeriod] = useState({ year, month });
  const [rows, setRows] = useState<RevenueRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [employees, setEmployees] = useState<Array<{ id: string; name: string }>>([]);
  const [form, setForm] = useState({
    employee_id: '',
    year,
    month,
    amount: 0,
    cost: 0,
    cost_note: '',
    manual_source: '',
    note: '',
  });

  async function load() {
    setLoading(true);
    try {
      const res = await api<{ data: RevenueRow[] }>(
        `/api/revenues?year=${period.year}&month=${period.month}&limit=100`,
      );
      setRows(res.data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lỗi tải doanh thu');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [period]);

  useEffect(() => {
    if (user?.role === 'ADMIN') {
      api<{ data: Array<{ id: string; name: string }> }>('/api/employees?limit=100&status=ACTIVE').then(
        (res) => setEmployees(res.data.map((e) => ({ id: e.id, name: e.name }))),
      );
    }
  }, [user]);

  async function onSyncAutopay() {
    setSyncing(true);
    try {
      const res = await api<{
        data: { updated: unknown[]; unmatched: string[]; skipped_locked: string[] };
      }>('/api/revenues/sync-autopay', { method: 'POST', json: { year: period.year, month: period.month } });
      const r = res.data;
      let text = `Đã đồng bộ AutoPay: ${r.updated.length} nhân viên`;
      if (r.unmatched.length) text += `. Mã chưa có bên này: ${r.unmatched.join(', ')}`;
      if (r.skipped_locked.length) text += `. Bỏ qua kỳ lương đã khóa: ${r.skipped_locked.join(', ')}`;
      toast.push(text, r.unmatched.length ? 'error' : 'success');
      await load();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Lỗi đồng bộ', 'error');
    } finally {
      setSyncing(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/revenues', {
        method: 'POST',
        json: {
          ...form,
          year: Number(form.year),
          month: Number(form.month),
          amount: Number(form.amount),
          cost: Number(form.cost),
          cost_note: form.cost_note || null,
          manual_source: form.manual_source || null,
          note: form.note || null,
        },
      });
      toast.push('Đã lưu doanh thu', 'success');
      setOpen(false);
      await load();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Lỗi', 'error');
    }
  }

  return (
    <div>
      <PageHeader
        title="Doanh thu"
        description="Doanh thu tính hoa hồng = nhập tay + phí dịch vụ AutoPay (tự đồng bộ mỗi giờ) − chi phí (ads...). Hoa hồng: % cố định, hoặc % theo mốc (Offline/CTV, xem Cài đặt) + thưởng KPI"
        actions={
          <div className="flex gap-2">
            {user?.role === 'ADMIN' ? (
              <Button variant="secondary" disabled={syncing} onClick={() => void onSyncAutopay()}>
                {syncing ? 'Đang đồng bộ...' : 'Đồng bộ AutoPay'}
              </Button>
            ) : null}
            {user?.role === 'ADMIN' ? (
              <Button
                onClick={() => {
                  setForm({ employee_id: '', year: period.year, month: period.month, amount: 0, cost: 0, cost_note: '', manual_source: '', note: '' });
                  setOpen(true);
                }}
              >
                Nhập doanh thu, chi phí
              </Button>
            ) : null}
            <Select
              className="w-32"
              value={period.month}
              onChange={(e) => setPeriod((p) => ({ ...p, month: Number(e.target.value) }))}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Tháng {i + 1}
                </option>
              ))}
            </Select>
          </div>
        }
      />

      {loading ? <LoadingState /> : null}
      {error ? <ErrorState message={error} /> : null}
      {!loading && rows.length === 0 ? <EmptyState title="Chưa có doanh thu tháng này" /> : null}

      {rows.length > 0 ? (
        <Table>
          <thead className="bg-brand-50/70 text-xs uppercase text-muted dark:bg-brand-900/40">
            <tr>
              {user?.role === 'ADMIN' ? <th className="px-3 py-2">Nhân viên</th> : null}
              <th className="px-3 py-2">Kỳ</th>
              <th className="px-3 py-2">Nhập tay</th>
              <th className="px-3 py-2">Phí DV AutoPay</th>
              <th className="px-3 py-2">Chi phí</th>
              <th className="px-3 py-2">DT tính HH</th>
              <th className="px-3 py-2">% DT</th>
              <th className="px-3 py-2">Hoa hồng ước tính</th>
              <th className="px-3 py-2">Thưởng KPI</th>
              <th className="px-3 py-2">Ghi chú</th>
              {user?.role === 'ADMIN' ? <th className="px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const commission = row.commission_estimate ?? Math.round((row.amount * (row.commission_rate ?? 0)) / 100);
              return (
                <tr key={row.id} className="border-t border-line dark:border-brand-800">
                  {user?.role === 'ADMIN' ? (
                    <td className="px-3 py-2">{row.employee_name}</td>
                  ) : null}
                  <td className="px-3 py-2">
                    {row.year}-{String(row.month).padStart(2, '0')}
                  </td>
                  <td className="px-3 py-2">{formatVnd(row.manual_amount ?? 0)}</td>
                  <td className="px-3 py-2" title={autopayTooltip(row.autopay_detail)}>
                    {formatVnd(row.autopay_amount ?? 0)}
                  </td>
                  <td className="px-3 py-2" title={row.cost_note ?? undefined}>
                    {formatVnd(row.cost_amount ?? 0)}
                  </td>
                  <td className="px-3 py-2 font-medium">{formatVnd(row.amount)}</td>
                  <td className="px-3 py-2">
                    {row.effective_rate ?? row.commission_rate ?? 0}%
                    {row.tier ? <div className="text-xs text-muted">mốc {row.tier}</div> : null}
                    {row.has_unknown_source ? (
                      <div className="text-xs text-danger" title="Có khách chưa chọn nguồn, đang tính theo mức thấp nhất">
                        thiếu nguồn khách
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">{formatVnd(commission)}</td>
                  <td className="px-3 py-2">{formatVnd(row.kpi_bonus ?? 0)}</td>
                  <td className="px-3 py-2">{row.note || '—'}</td>
                  {user?.role === 'ADMIN' ? (
                    <td className="px-3 py-2 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setForm({
                            employee_id: row.employee_id,
                            year: row.year,
                            month: row.month,
                            amount: row.manual_amount ?? 0,
                            cost: row.cost_amount ?? 0,
                            cost_note: row.cost_note ?? '',
                            manual_source: row.manual_source ?? '',
                            note: row.note ?? '',
                          });
                          setOpen(true);
                        }}
                      >
                        Sửa
                      </Button>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}

      <Modal open={open} onClose={() => setOpen(false)} title="Doanh thu và chi phí">
        <form className="space-y-3" onSubmit={onSubmit}>
          <div>
            <Label>Nhân viên</Label>
            <Select
              required
              value={form.employee_id}
              onChange={(e) => setForm((f) => ({ ...f, employee_id: e.target.value }))}
            >
              <option value="">Chọn...</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Năm</Label>
              <Input
                type="number"
                value={form.year}
                onChange={(e) => setForm((f) => ({ ...f, year: Number(e.target.value) }))}
              />
            </div>
            <div>
              <Label>Tháng</Label>
              <Input
                type="number"
                min={1}
                max={12}
                value={form.month}
                onChange={(e) => setForm((f) => ({ ...f, month: Number(e.target.value) }))}
              />
            </div>
          </div>
          <div>
            <Label>Doanh thu nhập tay (VNĐ, không gồm phần AutoPay)</Label>
            <Input
              type="number"
              min={0}
              value={form.amount}
              onChange={(e) => setForm((f) => ({ ...f, amount: Number(e.target.value) }))}
              required
            />
          </div>
          <div>
            <Label>Nguồn của doanh thu nhập tay (chỉ dùng cho CTV)</Label>
            <Select value={form.manual_source} onChange={(e) => setForm((f) => ({ ...f, manual_source: e.target.value }))}>
              <option value="">Chưa chọn</option>
              {Object.entries(SOURCE_LABELS).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Chi phí trong tháng (ads..., VNĐ)</Label>
            <Input
              type="number"
              min={0}
              value={form.cost}
              onChange={(e) => setForm((f) => ({ ...f, cost: Number(e.target.value) }))}
            />
          </div>
          <div>
            <Label>Ghi chú chi phí</Label>
            <Input value={form.cost_note} onChange={(e) => setForm((f) => ({ ...f, cost_note: e.target.value }))} placeholder="Ví dụ: ads Facebook 3.000.000" />
          </div>
          <div>
            <Label>Ghi chú</Label>
            <Input value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
          </div>
          <Button type="submit">Lưu</Button>
        </form>
      </Modal>
    </div>
  );
}
