import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import {
  Button,
  Card,
  ErrorState,
  Input,
  Label,
  LoadingState,
  PageHeader,
  Select,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import type { SystemSettings } from '@shared/types';
import { CUSTOMER_SOURCES, SOURCE_LABELS, type CommissionPolicy } from '@shared/CommissionTierService';

export function SettingsPage() {
  const toast = useToast();
  const [form, setForm] = useState<SystemSettings | null>(null);
  const [ipsText, setIpsText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ data: SystemSettings }>('/api/settings')
      .then((res) => {
        setForm(res.data);
        setIpsText(res.data.company_ips.join('\n'));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    try {
      const company_ips = ipsText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api<{ data: SystemSettings }>('/api/settings', {
        method: 'PUT',
        json: {
          company_name: form.company_name,
          company_ips,
          standard_work_days: Number(form.standard_work_days),
          paid_leave_days: Number(form.paid_leave_days),
          default_insurance_rate: Number(form.default_insurance_rate),
          currency: form.currency,
          timezone: form.timezone,
        },
      });
      setForm(res.data);
      setIpsText(res.data.company_ips.join('\n'));
      toast.push('Đã lưu cài đặt', 'success');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Lỗi lưu', 'error');
    }
  }

  if (loading) return <LoadingState />;
  if (error) return <ErrorState message={error} />;
  if (!form) return null;

  return (
    <div>
      <PageHeader
        title="Cài đặt"
        description="Cấu hình công ty, IP, ngày công và tham số lương"
      />
      <Card>
        <form className="grid max-w-2xl gap-4 sm:grid-cols-2" onSubmit={onSubmit}>
          <div className="sm:col-span-2">
            <Label>Tên công ty</Label>
            <Input
              value={form.company_name}
              onChange={(e) => setForm({ ...form, company_name: e.target.value })}
              required
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Company IP hoặc dải IP, ví dụ 115.76.54.0/23 (mỗi dòng hoặc cách bằng dấu phẩy)</Label>
            <textarea
              className="min-h-24 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm dark:bg-brand-950/40 dark:border-brand-700"
              value={ipsText}
              onChange={(e) => setIpsText(e.target.value)}
              required
            />
          </div>
          <div>
            <Label>Ngày công chuẩn</Label>
            <Input
              type="number"
              min={1}
              max={31}
              value={form.standard_work_days}
              onChange={(e) =>
                setForm({ ...form, standard_work_days: Number(e.target.value) })
              }
            />
          </div>
          <div>
            <Label>Nghỉ có lương (ngày)</Label>
            <Input
              type="number"
              min={0}
              max={31}
              value={form.paid_leave_days}
              onChange={(e) => setForm({ ...form, paid_leave_days: Number(e.target.value) })}
            />
          </div>
          <div>
            <Label>% BHXH mặc định</Label>
            <Input
              type="number"
              step="0.01"
              value={form.default_insurance_rate}
              onChange={(e) =>
                setForm({ ...form, default_insurance_rate: Number(e.target.value) })
              }
            />
          </div>
          <div>
            <Label>Tiền tệ</Label>
            <Input
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Timezone</Label>
            <Input
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit">Lưu cài đặt</Button>
          </div>
        </form>
        <p className="mt-4 text-xs text-muted dark:text-brand-300">
          Quy tắc lương/BHXH chỉ áp dụng theo cấu hình Admin — không phải tư vấn pháp lý.
        </p>
      </Card>
      <CommissionPolicyCard />
      <AutopayCard />
    </div>
  );
}

/** Kết nối TwoDigital AutoPay: khách của sale nào bên AutoPay thì doanh thu tính cho nhân viên đó. */
function AutopayCard() {
  const toast = useToast();
  const [status, setStatus] = useState<{ configured: boolean; url: string; metric: string; last_synced_at: string | null } | null>(null);
  const [key, setKey] = useState('');

  async function load() {
    try {
      setStatus((await api<{ data: NonNullable<typeof status> }>('/api/revenues/autopay')).data);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Lỗi tải kết nối AutoPay', 'error');
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save(body: { key?: string; url?: string }) {
    try {
      await api('/api/revenues/autopay', { method: 'PUT', json: body });
      toast.push('Đã lưu kết nối AutoPay', 'success');
      setKey('');
      await load();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Lỗi lưu', 'error');
    }
  }

  if (!status) return null;
  return (
    <Card className="mt-6" title="Kết nối TwoDigital AutoPay">
      <div className="space-y-4 text-sm">
        <p className="text-muted dark:text-brand-300">
          Bên AutoPay gán mỗi khách cho một mã nhân viên sale. Phí dịch vụ của khách (đơn nạp hoàn thành trong tháng) được cộng vào
          doanh thu của nhân viên có cùng mã ở đây, tự đồng bộ mỗi giờ. Hoa hồng = (phí dịch vụ − chi phí) × % DT; chi phí nhập ở
          trang Doanh thu.
        </p>
        <p>
          Trạng thái:{' '}
          {status.configured ? <b className="text-success">đã nhập khóa</b> : <b>chưa nhập khóa</b>}
          {status.last_synced_at ? ` · đồng bộ lần cuối ${status.last_synced_at.replace('T', ' ')}` : ''}
        </p>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ key: key.trim() });
          }}
        >
          <div className="flex-1">
            <Label>Khóa kết nối (lấy ở AutoPay → Cài đặt → Kết nối web nhân sự)</Label>
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="tdhr_..." required />
          </div>
          <Button type="submit">{status.configured ? 'Thay khóa' : 'Lưu khóa'}</Button>
        </form>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const url = String(new FormData(e.currentTarget).get('url') ?? '').trim();
            void save({ url });
          }}
        >
          <div className="flex-1">
            <Label>Địa chỉ AutoPay (Admin Panel)</Label>
            <Input key={status.url} name="url" type="url" defaultValue={status.url} required />
          </div>
          <Button type="submit" variant="secondary">
            Lưu địa chỉ
          </Button>
        </form>
      </div>
    </Card>
  );
}

/** Chính sách hoa hồng theo mốc doanh thu và thưởng KPI (nhân viên Offline / CTV). */
function CommissionPolicyCard() {
  const toast = useToast();
  const [p, setP] = useState<CommissionPolicy | null>(null);

  useEffect(() => {
    api<{ data: CommissionPolicy }>('/api/settings/commission-policy')
      .then((res) => setP(res.data))
      .catch((e) => toast.push(e instanceof Error ? e.message : 'Lỗi tải chính sách', 'error'));
  }, []);

  if (!p) return null;
  const num = (v: string) => (v === '' ? 0 : Number(v));
  const tiers = [
    `Đến ${formatM(p.thresholds[0])}`,
    `${formatM(p.thresholds[0])} – ${formatM(p.thresholds[1])}`,
    `Trên ${formatM(p.thresholds[1])}`,
  ];
  const setThree = (arr: [number, number, number], i: number, v: number): [number, number, number] => {
    const next = [...arr] as [number, number, number];
    next[i] = v;
    return next;
  };

  async function onSave(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ data: CommissionPolicy }>('/api/settings/commission-policy', { method: 'PUT', json: p });
      setP(res.data);
      toast.push('Đã lưu chính sách hoa hồng', 'success');
    } catch (err) {
      toast.push(err instanceof Error ? err.message : 'Lỗi lưu', 'error');
    }
  }

  const cell = 'w-20 rounded-md border border-line bg-white/70 px-2 py-1 text-right dark:border-brand-800 dark:bg-brand-950/40';
  return (
    <Card className="mt-6" title="Chính sách hoa hồng theo mốc và thưởng KPI">
      <form className="space-y-5 text-sm" onSubmit={onSave}>
        <p className="text-muted dark:text-brand-300">
          Áp dụng cho nhân viên chọn cách tính "Offline" hoặc "CTV" ở trang Nhân viên. Doanh thu tính hoa hồng = phí dịch vụ − chi phí, tổng
          trong tháng. Đạt mốc nào thì áp % mốc đó cho toàn bộ doanh thu tháng.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>Mốc 1 (VNĐ, tính cả mốc)</Label>
            <Input type="number" min={1} value={p.thresholds[0]} onChange={(e) => setP({ ...p, thresholds: [num(e.target.value), p.thresholds[1]] })} />
          </div>
          <div>
            <Label>Mốc 2 (VNĐ, tính cả mốc)</Label>
            <Input type="number" min={1} value={p.thresholds[1]} onChange={(e) => setP({ ...p, thresholds: [p.thresholds[0], num(e.target.value)] })} />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr>
                <th className="py-1 pr-3">% hoa hồng</th>
                {tiers.map((t) => (
                  <th key={t} className="py-1 pr-3 text-right">
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-line dark:border-brand-800">
                <td className="py-1 pr-3 font-medium">Nhân viên offline</td>
                {p.offline_rates.map((v, i) => (
                  <td key={i} className="py-1 pr-3 text-right">
                    <input className={cell} type="number" step="0.1" min={0} max={100} value={v} onChange={(e) => setP({ ...p, offline_rates: setThree(p.offline_rates, i, num(e.target.value)) })} />
                  </td>
                ))}
              </tr>
              {CUSTOMER_SOURCES.map((src) => (
                <tr key={src} className="border-t border-line dark:border-brand-800">
                  <td className="py-1 pr-3">CTV · {SOURCE_LABELS[src]}</td>
                  {p.ctv_rates[src].map((v, i) => (
                    <td key={i} className="py-1 pr-3 text-right">
                      <input
                        className={cell}
                        type="number"
                        step="0.1"
                        min={0}
                        max={100}
                        value={v}
                        onChange={(e) => setP({ ...p, ctv_rates: { ...p.ctv_rates, [src]: setThree(p.ctv_rates[src], i, num(e.target.value)) } })}
                      />
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-line dark:border-brand-800">
                <td className="py-1 pr-3 font-medium">Thưởng KPI (VNĐ)</td>
                {p.kpi_bonuses.map((v, i) => (
                  <td key={i} className="py-1 pr-3 text-right">
                    <input className={`${cell} w-28`} type="number" min={0} value={v} onChange={(e) => setP({ ...p, kpi_bonuses: setThree(p.kpi_bonuses, i, num(e.target.value)) })} />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>Doanh thu tối thiểu để có thưởng KPI (VNĐ)</Label>
            <Input type="number" min={0} value={p.kpi_min} onChange={(e) => setP({ ...p, kpi_min: num(e.target.value) })} />
          </div>
          <div>
            <Label>Khách CTV chưa chọn nguồn thì tính theo</Label>
            <Select value={p.ctv_unknown_source} onChange={(e) => setP({ ...p, ctv_unknown_source: e.target.value as CommissionPolicy['ctv_unknown_source'] })}>
              {CUSTOMER_SOURCES.map((src) => (
                <option key={src} value={src}>
                  {SOURCE_LABELS[src]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div className="flex flex-wrap gap-4">
          <span className="text-muted">Thưởng KPI cho:</span>
          {(['OFFLINE', 'CTV'] as const).map((t) => (
            <label key={t} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={p.kpi_applies_to.includes(t)}
                onChange={(e) =>
                  setP({ ...p, kpi_applies_to: e.target.checked ? [...p.kpi_applies_to.filter((x) => x !== t), t] : p.kpi_applies_to.filter((x) => x !== t) })
                }
              />
              {t === 'OFFLINE' ? 'Nhân viên offline' : 'CTV'}
            </label>
          ))}
        </div>
        <Button type="submit">Lưu chính sách</Button>
      </form>
    </Card>
  );
}

function formatM(v: number): string {
  return `${(v / 1_000_000).toLocaleString('vi-VN')}tr`;
}
