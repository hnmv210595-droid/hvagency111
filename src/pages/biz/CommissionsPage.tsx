import { useState } from 'react';
import { Button, Card, ErrorState, LoadingState, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, EstimateNotice, GoldButton, Money, PeriodSelect, ProgressBar, StatCard, StatusBadge } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import { currentPeriod, errMsg, formatBp, formatPeriod, LABELS, qs, useApi, useBizMe } from '@/lib/biz';
import { formatVnd } from '@/lib/utils';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const statusLabel = (s: string) => LABELS.commission[s as keyof typeof LABELS.commission] ?? s;

export function CommissionsPage() {
  const toast = useToast();
  const { me } = useBizMe();
  const [period, setPeriod] = useState(currentPeriod());
  const [status, setStatus] = useState('');
  const list = useApi<{ data: Row[] }>(`/api/biz/commissions${qs({ period, status, limit: 1000 })}`);
  const [detail, setDetail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = list.data?.data ?? [];
  const p = me?.permissions;

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      const res = (await fn()) as { data?: Record<string, unknown> };
      const d = res?.data ?? {};
      toast.push(
        `${label}${'calculated' in d ? `: ${d.calculated} dòng` : ''}${'locked' in d ? `: ${d.locked} dòng${d.not_approved ? `, ${d.not_approved} dòng chưa duyệt không được chốt` : ''}` : ''}${'approved' in d ? `: ${d.approved} dòng` : ''}`,
        'success',
      );
      await list.reload();
    } catch (e) {
      toast.push(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  const totals = rows.reduce(
    (s, r) => ({
      eligible: s.eligible + r.eligible_revenue,
      commission: s.commission + r.commission_amount,
      kpi: s.kpi + r.kpi_bonus,
    }),
    { eligible: 0, commission: 0, kpi: 0 },
  );
  const salaryWithCommission = rows.filter((r) => r.income_type === 'SALARY' && r.commission_amount + r.kpi_bonus > 0);

  return (
    <div>
      <BizHeader
        title="Quản lý hoa hồng"
        description="Tính bậc hoa hồng theo tổng doanh thu đủ điều kiện, duyệt và chốt kỳ"
        actions={
          <>
            <PeriodSelect value={period} onChange={setPeriod} />
            {p?.calculate_commission ? (
              <GoldButton disabled={busy} onClick={() => void run('Đã tính hoa hồng', () => api('/api/biz/commissions/calculate', { method: 'POST', json: { period } }))}>
                Tính hoa hồng kỳ
              </GoldButton>
            ) : null}
            {p?.approve_commission ? (
              <Button variant="secondary" disabled={busy} onClick={() => confirm(`Duyệt toàn bộ hoa hồng kỳ ${formatPeriod(period)}?`) && void run('Đã duyệt', () => api('/api/biz/commissions/approve-period', { method: 'POST', json: { period } }))}>
                Duyệt cả kỳ
              </Button>
            ) : null}
            {p?.lock_commission ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  confirm(`CHỐT KỲ ${formatPeriod(period)}?\n\nSau khi chốt, số liệu không sửa trực tiếp được; sai sót phải lập phiếu điều chỉnh.`) &&
                  void run('Đã chốt kỳ', () => api('/api/biz/commissions/lock', { method: 'POST', json: { period } }))
                }
              >
                Chốt kỳ
              </Button>
            ) : null}
          </>
        }
      />
      <EstimateNotice />
      {salaryWithCommission.length ? (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          {salaryWithCommission.map((r) => r.employee_name).join(', ')} đang ở hình thức “Lương theo chấm công” nên hoa hồng/KPI sẽ KHÔNG được đồng bộ vào bảng lương. Đổi hình thức tại Cài đặt chính sách → Nhân sự.
        </div>
      ) : null}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <StatCard tone="dark" label="DT đủ điều kiện" value={formatVnd(totals.eligible)} />
        <StatCard tone="gold" label="Tổng hoa hồng" value={formatVnd(totals.commission)} />
        <StatCard label="Tổng thưởng KPI" value={formatVnd(totals.kpi)} />
      </div>
      <Card>
        <DataTable
          rows={rows}
          loading={list.loading}
          error={list.error}
          exportTitle={`Bang hoa hong ${period}`}
          searchKeys={['employee_name', 'employee_code', 'department']}
          toolbar={
            <Select className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Mọi trạng thái</option>
              {Object.entries(LABELS.commission).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          }
          columns={[
            { key: 'employee_code', label: 'Mã' },
            {
              key: 'employee_name',
              label: 'Nhân sự',
              render: (r) => (
                <button className="text-left font-medium text-gold-700 hover:underline dark:text-gold-300" onClick={() => setDetail(r.id)}>
                  {r.employee_name}
                  <div className="text-xs font-normal text-muted">{LABELS.incomeType[r.income_type as 'SALARY']}</div>
                </button>
              ),
            },
            { key: 'total_collected', label: 'Thực thu', type: 'money' },
            { key: 'eligible_revenue', label: 'DT đủ ĐK', type: 'money' },
            { key: 'tier_name', label: 'Bậc' },
            { key: 'commission_amount', label: 'Hoa hồng', type: 'money' },
            { key: 'kpi_bonus', label: 'KPI', type: 'money' },
            { key: 'total', label: 'Tổng', type: 'money', value: (r) => r.commission_amount + r.kpi_bonus },
            {
              key: 'status',
              label: 'Trạng thái',
              value: (r) => statusLabel(r.status),
              render: (r) => (
                <div className="flex flex-col gap-1">
                  <StatusBadge status={r.status} label={statusLabel(r.status)} />
                  {r.is_stale ? <span className="text-[11px] text-amber-600">Dữ liệu đã đổi – cần tính lại</span> : null}
                  {JSON.parse(r.warnings || '[]').length ? <span className="text-[11px] text-amber-600">Có cảnh báo</span> : null}
                </div>
              ),
            },
            {
              key: 'actions',
              label: '',
              noExport: true,
              render: (r) => (
                <div className="flex flex-wrap justify-end gap-1">
                  {p?.calculate_commission && r.status === 'DRAFT' && !r.is_stale ? (
                    <Button size="sm" variant="ghost" onClick={() => void run('Đã gửi duyệt', () => api(`/api/biz/commissions/${r.id}/submit`, { method: 'POST' }))}>
                      Gửi duyệt
                    </Button>
                  ) : null}
                  {p?.approve_commission && ['DRAFT', 'PENDING_APPROVAL'].includes(r.status) && !r.is_stale ? (
                    <Button size="sm" variant="ghost" className="text-success" onClick={() => void run('Đã duyệt', () => api(`/api/biz/commissions/${r.id}/approve`, { method: 'POST' }))}>
                      Duyệt
                    </Button>
                  ) : null}
                  {p?.approve_commission && ['PENDING_APPROVAL', 'APPROVED'].includes(r.status) ? (
                    <Button size="sm" variant="ghost" onClick={() => void run('Đã mở lại', () => api(`/api/biz/commissions/${r.id}/reopen`, { method: 'POST' }))}>
                      Mở lại
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setDetail(r.id)}>
                    Chi tiết
                  </Button>
                </div>
              ),
            },
          ]}
          emptyTitle="Chưa tính hoa hồng cho kỳ này"
          emptyDescription={p?.calculate_commission ? 'Bấm “Tính hoa hồng kỳ” sau khi kế toán đã xác nhận doanh thu.' : undefined}
        />
      </Card>
      {detail ? <CommissionDetail id={detail} onClose={() => setDetail(null)} /> : null}
    </div>
  );
}

export function CommissionDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useApi<{ data: Row }>(`/api/biz/commissions/${id}`);
  const m = d.data?.data;
  return (
    <Modal open onClose={onClose} title={m ? `${m.employee_name} · ${formatPeriod(m.period)}` : 'Chi tiết hoa hồng'}>
      {d.loading && !m ? <LoadingState /> : null}
      {d.error ? <ErrorState message={d.error} /> : null}
      {m ? (
        <div className="max-h-[70vh] space-y-3 overflow-y-auto text-sm">
          <div className="flex flex-wrap gap-2">
            <StatusBadge status={m.status} label={statusLabel(m.status)} />
            <StatusBadge status="NEW" label={`Chính sách v${m.policy_version}${m.policy_name ? ` · ${m.policy_name}` : ''}`} />
            <StatusBadge status="NEW" label={m.tier_name} />
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
            {(
              [
                ['Thực thu', m.total_collected],
                ['QC thu hộ', -m.total_ads_pass_through],
                ['Chi phí trực tiếp', -m.total_expenses],
                ['Hoàn tiền / giảm trừ', -m.total_refunds],
                ['Khấu trừ Ads (theo CS)', -m.total_ads_deduction],
                ['DT đủ điều kiện', m.eligible_revenue],
                ['Hoa hồng', m.commission_amount],
                ['Thưởng KPI', m.kpi_bonus],
              ] as Array<[string, number]>
            ).map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-line py-1 dark:border-onyx-700">
                <dt className="text-muted">{k}</dt>
                <dd><Money v={v} /></dd>
              </div>
            ))}
          </dl>
          {m.negative_eligible < 0 ? (
            <p className="text-amber-700">Phần doanh thu âm không phát sinh hoa hồng: <Money v={m.negative_eligible} /></p>
          ) : null}
          {(JSON.parse(m.warnings || '[]') as string[]).map((w) => (
            <p key={w} className="rounded-lg bg-amber-50 px-3 py-1.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{w}</p>
          ))}
          <table className="w-full">
            <thead className="text-xs uppercase text-muted">
              <tr>
                <th className="py-1 text-left">Nguồn</th>
                <th className="py-1 text-right">DT đủ ĐK</th>
                <th className="py-1 text-right">Tỷ lệ</th>
                <th className="py-1 text-right">Hoa hồng</th>
              </tr>
            </thead>
            <tbody>
              {(m.details as Row[]).map((x) => (
                <tr key={x.id} className="border-t border-line dark:border-onyx-700">
                  <td className="py-1">
                    {x.source_name}
                    {x.transaction_type === 'RENEWAL' ? ' (tái ký)' : ''}
                    {x.excluded ? <span className="ml-1 text-xs text-amber-600">không tính</span> : null}
                  </td>
                  <td className="py-1 text-right"><Money v={x.eligible_revenue} /></td>
                  <td className="py-1 text-right">{formatBp(x.rate_bp)}</td>
                  <td className="py-1 text-right font-medium"><Money v={x.commission_amount} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {m.payment ? (
            <p className="text-success">
              Đã thanh toán <Money v={m.payment.amount} /> ngày {m.payment.paid_date?.split('-').reverse().join('/')} {m.payment.reference ? `· ${m.payment.reference}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}

export function KpiPage() {
  const [period, setPeriod] = useState(currentPeriod());
  const list = useApi<{ data: Row[] }>(`/api/biz/commissions${qs({ period, limit: 1000 })}`);
  const policy = useApi<{ data: { version: number; name: string; kpi_tiers: Array<{ level: number; name: string; min_amount: number; bonus_amount: number }> } }>(
    `/api/biz/policies/current${qs({ period })}`,
  );
  const kpis = [...(policy.data?.data.kpi_tiers ?? [])].sort((a, b) => a.min_amount - b.min_amount);
  const rows = list.data?.data ?? [];
  const reached = rows.filter((r) => r.kpi_level > 0).length;

  return (
    <div>
      <BizHeader title="KPI & Thưởng" description="Thưởng KPI theo tổng doanh thu đủ điều kiện — chỉ áp dụng mức cao nhất đạt được" actions={<PeriodSelect value={period} onChange={setPeriod} />} />
      <EstimateNotice />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((k) => (
          <StatCard key={k.level} tone="gold" label={`${k.name} · từ ${formatVnd(k.min_amount)}`} value={formatVnd(k.bonus_amount)} hint={`${rows.filter((r) => r.kpi_level === k.level).length} nhân sự đạt`} />
        ))}
        <StatCard tone="dark" label="Đạt KPI / tổng" value={`${reached} / ${rows.length}`} hint={`Tổng thưởng ${formatVnd(rows.reduce((s, r) => s + r.kpi_bonus, 0))}`} />
      </div>
      <Card>
        <DataTable
          rows={rows}
          loading={list.loading}
          error={list.error}
          exportTitle={`Bao cao KPI ${period}`}
          columns={[
            { key: 'employee_code', label: 'Mã' },
            { key: 'employee_name', label: 'Nhân sự' },
            { key: 'department', label: 'Phòng ban' },
            { key: 'eligible_revenue', label: 'DT đủ điều kiện', type: 'money' },
            { key: 'kpi_level', label: 'Mức KPI', value: (r) => (r.kpi_level ? kpis.find((k) => k.level === r.kpi_level)?.name ?? `KPI ${r.kpi_level}` : 'Chưa đạt') },
            { key: 'kpi_bonus', label: 'Thưởng KPI', type: 'money' },
            {
              key: 'next',
              label: 'KPI tiếp theo',
              noExport: true,
              render: (r) => {
                const next = kpis.find((k) => k.min_amount > r.eligible_revenue);
                const prevMin = kpis.filter((k) => k.min_amount <= r.eligible_revenue).pop()?.min_amount ?? 0;
                if (!next) return <span className="text-xs text-success">Đã đạt mức cao nhất</span>;
                return (
                  <div className="min-w-48">
                    <ProgressBar value={r.eligible_revenue - prevMin} max={next.min_amount - prevMin} />
                    <p className="mt-1 text-xs text-muted">
                      Còn {formatVnd(next.min_amount - r.eligible_revenue)} → {next.name}
                    </p>
                  </div>
                );
              },
            },
            { key: 'status', label: 'Trạng thái', value: (r) => statusLabel(r.status), render: (r) => <StatusBadge status={r.status} label={statusLabel(r.status)} /> },
          ]}
          emptyTitle="Chưa có dữ liệu KPI cho kỳ này"
          emptyDescription="KPI được tính cùng lúc với hoa hồng ở mục Quản lý hoa hồng."
        />
      </Card>
    </div>
  );
}
