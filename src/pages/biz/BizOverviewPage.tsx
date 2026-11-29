import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, ErrorState, LoadingState, Select } from '@/components/ui';
import {
  BizHeader,
  DataTable,
  EstimateNotice,
  Money,
  PeriodSelect,
  ProgressBar,
  StatCard,
  StatusBadge,
  Tabs,
} from '@/components/biz';
import {
  currentPeriod,
  formatBp,
  formatDate,
  formatPeriod,
  LABELS,
  PLATFORMS,
  qs,
  TRANSACTION_STATUSES,
  useApi,
  useBizMe,
} from '@/lib/biz';
import { formatVnd } from '@/lib/utils';

const GOLD = ['#c19322', '#2b2b2e', '#a5acb7', '#dfbe57', '#7f5719', '#5b6b66'];
const short = (v: number) =>
  Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(1)} tỷ` : Math.abs(v) >= 1e6 ? `${Math.round(v / 1e6)} tr` : String(v);

export function BizOverviewPage() {
  const { me, error } = useBizMe();
  const [tab, setTab] = useState<'admin' | 'me'>('admin');
  if (error) return <ErrorState message={error} />;
  if (!me) return <LoadingState />;
  const canAdmin = me.permissions.view_admin_dashboard;
  const active = canAdmin ? tab : 'me';
  return (
    <div>
      <BizHeader title="Tổng quan" description="Doanh thu, hoa hồng, KPI và ngân sách Ads" />
      {canAdmin && me.employee_id ? (
        <Tabs
          tabs={[
            { key: 'admin', label: me.role === 'LEADER' ? 'Nhóm của tôi' : 'Toàn công ty' },
            { key: 'me', label: 'Của tôi' },
          ]}
          value={active}
          onChange={setTab}
        />
      ) : null}
      {active === 'admin' ? <AdminDashboard /> : <MyDashboard />}
    </div>
  );
}

interface AdminData {
  totals: Record<string, number | null>;
  by_source: Array<{ name: string; revenue: number }>;
  by_platform: Array<{ label: string; revenue: number }>;
  ranking: Array<{ id: string; name: string; employee_code: string; department: string | null; income_type: string; revenue: number; deals: number }>;
  revenue_chart: Array<{ label: string; collected: number; net: number }>;
  commission_chart: Array<{ label: string; commission: number; kpi: number }>;
}

function AdminDashboard() {
  const cur = currentPeriod();
  const [f, setF] = useState({
    from: `${cur.slice(0, 4)}-01`,
    to: cur,
    granularity: 'month',
    employee_id: '',
    department: '',
    source_id: '',
    platform: '',
    tx_status: '',
  });
  const { data, loading, error } = useApi<AdminData>(`/api/biz/dashboard/admin${qs(f)}`);
  const emps = useApi<{ data: Array<{ id: string; name: string; department: string | null }> }>('/api/biz/employees');
  const sources = useApi<{ data: Array<{ id: string; name: string }> }>('/api/biz/sources');
  const departments = useMemo(
    () => [...new Set((emps.data?.data ?? []).map((e) => e.department).filter(Boolean))] as string[],
    [emps.data],
  );
  const t = data?.totals ?? {};
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  return (
    <div className="space-y-5">
      <Card>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <PeriodSelect value={f.from} onChange={set('from')} className="w-full" />
          <PeriodSelect value={f.to} onChange={set('to')} className="w-full" />
          <Select value={f.granularity} onChange={(e) => set('granularity')(e.target.value)}>
            <option value="day">Theo ngày</option>
            <option value="month">Theo tháng</option>
            <option value="quarter">Theo quý</option>
            <option value="year">Theo năm</option>
          </Select>
          <Select value={f.employee_id} onChange={(e) => set('employee_id')(e.target.value)}>
            <option value="">Tất cả nhân sự</option>
            {(emps.data?.data ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </Select>
          <Select value={f.department} onChange={(e) => set('department')(e.target.value)}>
            <option value="">Tất cả phòng ban</option>
            {departments.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </Select>
          <Select value={f.source_id} onChange={(e) => set('source_id')(e.target.value)}>
            <option value="">Tất cả nguồn</option>
            {(sources.data?.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select value={f.platform} onChange={(e) => set('platform')(e.target.value)}>
            <option value="">Tất cả nền tảng</option>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {LABELS.platform[p]}
              </option>
            ))}
          </Select>
          <Select value={f.tx_status} onChange={(e) => set('tx_status')(e.target.value)}>
            <option value="">Mọi trạng thái GD</option>
            {TRANSACTION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {LABELS.transactionStatus[s]}
              </option>
            ))}
          </Select>
        </div>
      </Card>

      {error ? <ErrorState message={error} /> : null}
      {loading && !data ? <LoadingState /> : null}
      {data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard tone="dark" label="Tổng doanh thu thực thu" value={formatVnd(t.collected)} />
            <StatCard label="Tổng chi phí (trực tiếp + hoàn tiền + QC thu hộ)" value={formatVnd(t.total_costs)} hint={`Chi phí trực tiếp ${formatVnd(t.expenses)} · Hoàn ${formatVnd(t.refunds)}`} />
            <StatCard tone="gold" label="Doanh thu đủ điều kiện" value={formatVnd(t.eligible_revenue)} />
            <StatCard label="Hoa hồng phải trả" value={formatVnd(t.commission)} hint={`Đã duyệt ${formatVnd(t.commission_approved)} · Đã trả ${formatVnd(t.commission_paid)}`} />
            <StatCard label="Tổng thưởng KPI" value={formatVnd(t.kpi_bonus)} />
            <StatCard label="Ngân sách Ads đã cấp / đã dùng" value={`${short(Number(t.ads_allocated ?? 0))} / ${short(Number(t.ads_used ?? 0))}`} hint={t.ads_efficiency != null ? `Hiệu quả: ${t.ads_efficiency} lần doanh thu / chi Ads` : 'Chưa có chi Ads'} />
            <StatCard label="CTV · Khách hàng" value={`${t.ctv_count ?? 0} · ${t.customer_count ?? 0}`} />
            <StatCard
              tone="gold"
              label="Doanh thu còn lại sau HH, KPI & hỗ trợ Ads"
              value={formatVnd(t.remaining_after_commission)}
              hint="Chưa phải lợi nhuận ròng — chưa trừ chi phí vận hành, thuế và nghĩa vụ khác."
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="Doanh thu theo thời gian">
              <div className="h-72">
                <ResponsiveContainer>
                  <LineChart data={data.revenue_chart}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                    <XAxis dataKey="label" tickFormatter={(v: string) => (v.length === 7 ? formatPeriod(v) : v.length === 10 ? formatDate(v).slice(0, 5) : v)} fontSize={11} />
                    <YAxis tickFormatter={short} fontSize={11} />
                    <Tooltip formatter={(v) => formatVnd(Number(v))} />
                    <Legend />
                    <Line type="monotone" dataKey="collected" name="Thực thu" stroke="#c19322" strokeWidth={2} />
                    <Line type="monotone" dataKey="net" name="Sau thu hộ & hoàn" stroke="#2b2b2e" strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="Hoa hồng & KPI theo tháng">
              <div className="h-72">
                <ResponsiveContainer>
                  <BarChart data={data.commission_chart}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                    <XAxis dataKey="label" tickFormatter={formatPeriod} fontSize={11} />
                    <YAxis tickFormatter={short} fontSize={11} />
                    <Tooltip formatter={(v) => formatVnd(Number(v))} labelFormatter={(l) => formatPeriod(String(l))} />
                    <Legend />
                    <Bar dataKey="commission" name="Hoa hồng" stackId="a" fill="#c19322" />
                    <Bar dataKey="kpi" name="KPI" stackId="a" fill="#2b2b2e" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="Doanh thu theo nguồn khách hàng">
              <HBar rows={data.by_source.map((s) => ({ label: s.name, value: s.revenue }))} />
            </Card>
            <Card title="Doanh thu theo nền tảng quảng cáo">
              <HBar rows={data.by_platform.map((s) => ({ label: s.label, value: s.revenue }))} />
            </Card>
          </div>

          <Card title="Bảng xếp hạng nhân viên & CTV">
            <DataTable
              rows={data.ranking.map((r, i) => ({ ...r, rank: i + 1 }))}
              exportTitle={`Xep hang doanh thu ${f.from} ${f.to}`}
              columns={[
                { key: 'rank', label: '#', type: 'number' },
                { key: 'employee_code', label: 'Mã' },
                { key: 'name', label: 'Họ tên' },
                { key: 'department', label: 'Phòng ban' },
                { key: 'income_type', label: 'Hình thức', value: (r) => LABELS.incomeType[r.income_type as keyof typeof LABELS.incomeType] },
                { key: 'deals', label: 'Số HĐ', type: 'number' },
                { key: 'revenue', label: 'Doanh thu', type: 'money' },
              ]}
              emptyTitle="Chưa có doanh thu trong khoảng thời gian này"
            />
          </Card>
        </>
      ) : null}
    </div>
  );
}

function HBar({ rows }: { rows: Array<{ label: string; value: number }> }) {
  if (!rows.length) return <p className="py-8 text-center text-sm text-muted">Chưa có dữ liệu</p>;
  return (
    <div className="h-64">
      <ResponsiveContainer>
        <BarChart data={rows} layout="vertical" margin={{ left: 20 }}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis type="number" tickFormatter={short} fontSize={11} />
          <YAxis type="category" dataKey="label" width={130} fontSize={11} />
          <Tooltip formatter={(v) => formatVnd(Number(v))} />
          <Bar dataKey="value" name="Doanh thu" fill={GOLD[0]} radius={[0, 6, 6, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface MeData {
  period: string;
  employee: { name: string; income_type: string };
  is_estimate: boolean;
  commission_status: string | null;
  eligible_revenue: number;
  tier: { no: number; name: string };
  next_tier: { name: string; minAmount: number; missing: number } | null;
  kpi: { level: number; name: string | null; bonus: number };
  next_kpi: { name: string; minAmount: number; bonusAmount: number; missing: number } | null;
  commission_estimate: number;
  commission_approved: number;
  details: Array<{ sourceName: string; transactionType: string; eligibleRevenue: number; rateBp: number; commissionAmount: number; excluded: boolean }>;
  warnings: string[];
  policy: {
    version: number;
    name: string;
    tiers: Array<{ tier_no: number; name: string; min_amount: number }>;
    kpi_tiers: Array<{ level: number; name: string; min_amount: number; bonus_amount: number }>;
    rates: Array<{ source_name: string; by_tier: Array<{ tier_no: number; rate_bp: number }>; current_rate_bp: number }>;
    payment_day_from: number;
    payment_day_to: number;
  };
  ads_budget: { allocated: number; used: number; remaining: number; status: string | null; note: string };
  expected_income: Record<string, number | string> | null;
  customers: Array<Record<string, string>>;
  history: Array<{ period: string; eligible_revenue: number; tier_name: string; commission_amount: number; kpi_bonus: number; status: string; paid_date: string | null }>;
}

export function MyDashboard({ employeeId }: { employeeId?: string }) {
  const [period, setPeriod] = useState(currentPeriod());
  const { data, loading, error } = useApi<MeData>(`/api/biz/dashboard/me${qs({ period, employee_id: employeeId })}`);

  if (error) return <ErrorState message={error} />;
  if (!data) return loading ? <LoadingState /> : null;

  const tiers = [...data.policy.tiers].sort((a, b) => a.min_amount - b.min_amount);
  const kpis = [...data.policy.kpi_tiers].sort((a, b) => a.min_amount - b.min_amount);
  const curTierMin = tiers.find((t) => t.tier_no === data.tier.no)?.min_amount ?? 0;
  const curKpiMin = kpis.filter((k) => k.min_amount <= data.eligible_revenue).pop()?.min_amount ?? 0;
  const inc = data.expected_income;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <PeriodSelect value={period} onChange={setPeriod} />
        {data.commission_status ? (
          <StatusBadge status={data.commission_status} label={LABELS.commission[data.commission_status as keyof typeof LABELS.commission]} />
        ) : (
          <StatusBadge status="DRAFT" label="Chưa tính kỳ" />
        )}
        <span className="text-sm text-muted dark:text-silver-400">
          {data.employee.name} · {LABELS.incomeType[data.employee.income_type as keyof typeof LABELS.incomeType]}
        </span>
      </div>
      {data.is_estimate ? <EstimateNotice /> : null}
      {data.warnings.map((w) => (
        <div key={w} className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          {w}
        </div>
      ))}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard tone="dark" label={`Doanh thu đủ điều kiện ${formatPeriod(period)}`} value={formatVnd(data.eligible_revenue)} />
        <StatCard tone="gold" label="Bậc hoa hồng hiện tại" value={data.tier.name} hint={data.next_tier ? `Còn ${formatVnd(data.next_tier.missing)} để lên ${data.next_tier.name}` : 'Đã đạt bậc cao nhất'} />
        <StatCard label="Hoa hồng tạm tính" value={formatVnd(data.commission_estimate)} hint={`Đã duyệt: ${formatVnd(data.commission_approved)}`} />
        <StatCard label="Thưởng KPI hiện tại" value={formatVnd(data.kpi.bonus)} hint={data.next_kpi ? `${data.next_kpi.name}: thưởng ${formatVnd(data.next_kpi.bonusAmount)}, còn thiếu ${formatVnd(data.next_kpi.missing)}` : data.kpi.level ? 'Đã đạt mức KPI cao nhất' : '—'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Tiến độ lên bậc hoa hồng">
          <ProgressBar
            value={data.eligible_revenue - curTierMin}
            max={data.next_tier ? data.next_tier.minAmount - curTierMin : 1}
            label={
              <>
                <span>{data.tier.name}</span>
                <span>{data.next_tier ? `${data.next_tier.name} từ ${formatVnd(data.next_tier.minAmount)}` : 'Cao nhất'}</span>
              </>
            }
          />
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs uppercase text-muted">
                <tr>
                  <th className="py-1 text-left">Nguồn</th>
                  {tiers.map((t) => (
                    <th key={t.tier_no} className={`py-1 text-right ${t.tier_no === data.tier.no ? 'text-gold-600' : ''}`}>
                      {t.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.policy.rates.map((r) => (
                  <tr key={r.source_name} className="border-t border-line dark:border-onyx-700">
                    <td className="py-1.5">{r.source_name}</td>
                    {r.by_tier.map((b) => (
                      <td key={b.tier_no} className={`py-1.5 text-right ${b.tier_no === data.tier.no ? 'font-semibold text-gold-700 dark:text-gold-300' : ''}`}>
                        {formatBp(b.rate_bp)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">Chính sách v{data.policy.version} · {data.policy.name}</p>
          </div>
        </Card>

        <Card title="Tiến độ KPI">
          <ProgressBar
            value={data.eligible_revenue - curKpiMin}
            max={data.next_kpi ? data.next_kpi.minAmount - curKpiMin : 1}
            label={
              <>
                <span>{data.kpi.name ?? 'Chưa đạt KPI'}</span>
                <span>{data.next_kpi ? `${data.next_kpi.name} từ ${formatVnd(data.next_kpi.minAmount)}` : 'Cao nhất'}</span>
              </>
            }
          />
          <ul className="mt-4 space-y-1 text-sm">
            {kpis.map((k) => (
              <li key={k.level} className={`flex justify-between ${k.level === data.kpi.level ? 'font-semibold text-gold-700 dark:text-gold-300' : ''}`}>
                <span>
                  {k.name}: từ {formatVnd(k.min_amount)}
                </span>
                <Money v={k.bonus_amount} />
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">Chỉ áp dụng một mức thưởng KPI cao nhất đạt được, không cộng dồn.</p>
        </Card>

        <Card title="Hoa hồng theo nguồn (tạm tính)">
          {data.details.length ? (
            <table className="w-full text-sm">
              <tbody>
                {data.details.map((d) => (
                  <tr key={`${d.sourceName}-${d.transactionType}`} className="border-t border-line first:border-0 dark:border-onyx-700">
                    <td className="py-1.5">
                      {d.sourceName}
                      {d.transactionType === 'RENEWAL' ? ' (tái ký)' : ''}
                      {d.excluded ? <span className="ml-1 text-xs text-amber-600">chưa tính</span> : null}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pl-3 text-right"><Money v={d.eligibleRevenue} /></td>
                    <td className="whitespace-nowrap py-1.5 pl-3 text-right">{formatBp(d.rateBp)}</td>
                    <td className="whitespace-nowrap py-1.5 pl-3 text-right font-medium"><Money v={d.commissionAmount} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-muted">Chưa có doanh thu đã xác nhận trong kỳ.</p>
          )}
        </Card>

        <Card title="Tổng thu nhập dự kiến">
          {inc ? (
            <dl className="space-y-1.5 text-sm">
              {(
                [
                  ['Lương theo chấm công', 'base_salary_paid'],
                  ['Phụ cấp', 'allowance'],
                  ['Hoa hồng', 'sales_commission'],
                  ['Thưởng KPI', 'kpi_bonus'],
                  ['Thưởng khác', 'other_bonus'],
                  ['Điều chỉnh', 'commission_adjustment'],
                  ['BHXH', 'social_insurance'],
                  ['Khấu trừ', 'other_deductions'],
                  ['Tạm ứng', 'advance_payment'],
                ] as const
              ).map(([label, k]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-muted">{label}</dt>
                  <dd>
                    <Money v={Number(inc[k] ?? 0)} />
                  </dd>
                </div>
              ))}
              <div className="flex justify-between border-t border-line pt-2 text-base font-semibold dark:border-onyx-700">
                <dt>Thực nhận dự kiến</dt>
                <dd>
                  <Money v={Number(inc.net_income ?? 0)} />
                </dd>
              </div>
            </dl>
          ) : null}
          <div className="mt-4 rounded-xl bg-silver-100 p-3 text-sm dark:bg-onyx-800">
            <div className="flex justify-between">
              <span>Ngân sách Ads được cấp</span>
              <Money v={data.ads_budget.allocated} />
            </div>
            <div className="flex justify-between">
              <span>Ngân sách Ads còn lại</span>
              <Money v={data.ads_budget.remaining} />
            </div>
            <p className="mt-1 text-xs text-muted">{data.ads_budget.note}</p>
          </div>
          <p className="mt-2 text-xs text-muted">
            Thanh toán dự kiến từ ngày {data.policy.payment_day_from} đến ngày {data.policy.payment_day_to} tháng kế tiếp.
          </p>
        </Card>
      </div>

      <Card title="Khách hàng phụ trách (gần đây)">
        <DataTable
          rows={data.customers}
          pageSize={10}
          columns={[
            { key: 'customer_code', label: 'Mã KH' },
            { key: 'name', label: 'Tên' },
            { key: 'source_name', label: 'Nguồn' },
            { key: 'status', label: 'Trạng thái', render: (r) => <StatusBadge status={r.status!} label={LABELS.customerStatus[r.status as keyof typeof LABELS.customerStatus]} /> },
            { key: 'received_date', label: 'Ngày tiếp nhận', render: (r) => formatDate(r.received_date) },
          ]}
          emptyTitle="Chưa có khách hàng"
        />
      </Card>

      <Card title="Lịch sử thu nhập & thanh toán">
        <DataTable
          rows={data.history}
          pageSize={12}
          exportTitle="Lich su hoa hong"
          rowKey={(r) => r.period}
          columns={[
            { key: 'period', label: 'Kỳ', render: (r) => formatPeriod(r.period) },
            { key: 'eligible_revenue', label: 'DT đủ điều kiện', type: 'money' },
            { key: 'tier_name', label: 'Bậc' },
            { key: 'commission_amount', label: 'Hoa hồng', type: 'money' },
            { key: 'kpi_bonus', label: 'KPI', type: 'money' },
            { key: 'status', label: 'Trạng thái', value: (r) => LABELS.commission[r.status as keyof typeof LABELS.commission] },
            { key: 'paid_date', label: 'Ngày trả', type: 'date', render: (r) => formatDate(r.paid_date) },
          ]}
          emptyTitle="Chưa có kỳ hoa hồng nào"
        />
      </Card>
    </div>
  );
}
