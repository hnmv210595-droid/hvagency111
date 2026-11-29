import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, ErrorState, Input, LoadingState, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, GoldButton, MoneyInput, PeriodSelect, StatusBadge, Tabs } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import { currentPeriod, errMsg, formatBp, formatDateTime, formatPeriod, LABELS, nextPeriodOf, percentToBp, qs, useApi, useBizMe } from '@/lib/biz';
import { formatVnd } from '@/lib/utils';
import { useLookups } from './CustomersPage';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface PolicyForm {
  name: string;
  scope: 'GLOBAL' | 'EMPLOYEE';
  employee_id: string;
  effective_from: string;
  renewal_mode: 'NOT_SET' | 'SAME_AS_NEW' | 'PERCENT_OF_NEW';
  renewal_percent: string;
  ads_deduction_mode: 'NONE' | 'DEDUCT_APPROVED';
  ads_deduction_source_code: string;
  default_ads_budget: number;
  reconciliation_day: number;
  payment_day_from: number;
  payment_day_to: number;
  expense_categories: string;
  note: string;
  tiers: Array<{ tier_no: number; name: string; min_amount: number }>;
  /** rates[tier_no][source_id] = percent string */
  rates: Record<number, Record<string, string>>;
  kpi_tiers: Array<{ level: number; name: string; min_amount: number; bonus_amount: number }>;
}

export function PolicySettingsPage() {
  const { me } = useBizMe();
  const [tab, setTab] = useState<'policy' | 'history' | 'sources' | 'people'>('policy');
  const canEdit = Boolean(me?.permissions.manage_policy);
  if (!me) return <LoadingState />;
  if (me.role !== 'ADMIN' && me.role !== 'ACCOUNTANT') {
    return (
      <div>
        <BizHeader title="Cài đặt chính sách" />
        <ErrorState message="Bạn không có quyền xem trang này. Tỷ lệ hoa hồng áp dụng cho bạn hiển thị ở trang Tổng quan." />
      </div>
    );
  }
  return (
    <div>
      <BizHeader title="Cài đặt chính sách" description="Settings › Hoa hồng & KPI — mỗi lần lưu tạo phiên bản mới, không áp dụng hồi tố kỳ đã chốt" />
      {!canEdit ? (
        <div className="mb-4 rounded-xl border border-line bg-silver-100 px-4 py-2 text-sm dark:border-onyx-700 dark:bg-onyx-800">
          Bạn chỉ có quyền xem. Chỉ Admin được thay đổi chính sách hoa hồng.
        </div>
      ) : null}
      <Tabs
        tabs={[
          { key: 'policy', label: 'Hoa hồng & KPI' },
          { key: 'history', label: 'Lịch sử phiên bản' },
          { key: 'sources', label: 'Nguồn khách hàng' },
          { key: 'people', label: 'Nhân sự & hình thức thu nhập' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'policy' ? <PolicyEditor canEdit={canEdit} onSaved={() => setTab('history')} /> : null}
      {tab === 'history' ? <PolicyHistory /> : null}
      {tab === 'sources' ? <Sources canEdit={canEdit} /> : null}
      {tab === 'people' ? <People canEdit={canEdit} /> : null}
    </div>
  );
}

function toForm(p: Row, sources: Array<{ id: string }>): PolicyForm {
  const rates: PolicyForm['rates'] = {};
  for (const t of p.tiers as Row[]) {
    rates[t.tier_no] = {};
    for (const s of sources) rates[t.tier_no]![s.id] = '0';
  }
  for (const r of p.rates as Row[]) {
    rates[r.tier_no] ??= {};
    rates[r.tier_no]![r.source_id] = String(r.rate_bp / 100).replace('.', ',');
  }
  return {
    name: p.name,
    scope: 'GLOBAL',
    employee_id: '',
    effective_from: nextPeriodOf(currentPeriod()),
    renewal_mode: p.renewal_mode,
    renewal_percent: String(p.renewal_percent_bp / 100),
    ads_deduction_mode: p.ads_deduction_mode,
    ads_deduction_source_code: p.ads_deduction_source_code,
    default_ads_budget: p.default_ads_budget,
    reconciliation_day: p.reconciliation_day,
    payment_day_from: p.payment_day_from,
    payment_day_to: p.payment_day_to,
    expense_categories: (p.expense_categories as string[]).join('\n'),
    note: '',
    tiers: (p.tiers as Row[]).map((t) => ({ tier_no: t.tier_no, name: t.name, min_amount: t.min_amount })),
    rates,
    kpi_tiers: (p.kpi_tiers as Row[]).map((k) => ({ level: k.level, name: k.name, min_amount: k.min_amount, bonus_amount: k.bonus_amount })),
  };
}

function PolicyEditor({ canEdit, onSaved }: { canEdit: boolean; onSaved: () => void }) {
  const toast = useToast();
  const lk = useLookups();
  const [viewPeriod, setViewPeriod] = useState(currentPeriod());
  const cur = useApi<{ data: Row }>(`/api/biz/policies/current${qs({ period: viewPeriod })}`);
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (cur.data && lk.sources.length) setForm(toForm(cur.data.data, lk.sources));
  }, [cur.data, lk.sources]);

  if (cur.error) return <ErrorState message={cur.error} />;
  if (!form || !cur.data) return <LoadingState />;
  const p = cur.data.data;

  const upd = (patch: Partial<PolicyForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      const body = {
        name: form.name,
        scope: form.scope,
        employee_id: form.scope === 'EMPLOYEE' ? form.employee_id : null,
        effective_from: form.effective_from,
        renewal_mode: form.renewal_mode,
        renewal_percent_bp: percentToBp(form.renewal_percent || '100'),
        ads_deduction_mode: form.ads_deduction_mode,
        ads_deduction_source_code: form.ads_deduction_source_code,
        default_ads_budget: form.default_ads_budget,
        reconciliation_day: Number(form.reconciliation_day),
        payment_day_from: Number(form.payment_day_from),
        payment_day_to: Number(form.payment_day_to),
        expense_categories: form.expense_categories
          .split(/\n|,/)
          .map((s) => s.trim())
          .filter(Boolean),
        note: form.note || null,
        tiers: form.tiers,
        rates: form.tiers.flatMap((t) =>
          Object.entries(form.rates[t.tier_no] ?? {}).map(([source_id, v]) => ({ tier_no: t.tier_no, source_id, rate_bp: percentToBp(v || '0') })),
        ),
        kpi_tiers: form.kpi_tiers,
      };
      const res = await api<{ data: { version: number } }>('/api/biz/policies', { method: 'POST', json: body });
      toast.push(`Đã lưu chính sách phiên bản ${res.data.version}, hiệu lực từ ${formatPeriod(form.effective_from)}`, 'success');
      onSaved();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  function addTier() {
    if (!form) return;
    const no = Math.max(0, ...form.tiers.map((t) => t.tier_no)) + 1;
    const last = form.tiers[form.tiers.length - 1];
    upd({
      tiers: [...form.tiers, { tier_no: no, name: `Bậc ${no}`, min_amount: (last?.min_amount ?? 0) + 100_000_000 }],
      rates: { ...form.rates, [no]: Object.fromEntries(lk.sources.map((s) => [s.id, '0'])) },
    });
  }
  function removeTier(no: number) {
    if (!form || form.tiers.length <= 1) return;
    const rates = { ...form.rates };
    delete rates[no];
    upd({ tiers: form.tiers.filter((t) => t.tier_no !== no), rates });
  }

  const ro = !canEdit;
  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Xem chính sách đang áp dụng cho kỳ">
            <PeriodSelect value={viewPeriod} onChange={setViewPeriod} />
          </Field>
          <div className="pb-2 text-sm">
            Đang áp dụng: <b>v{p.version}</b> · {p.name} · hiệu lực từ {formatPeriod(p.effective_from)}
          </div>
        </div>
      </Card>

      <Card title="Bậc hoa hồng & tỷ lệ theo nguồn (%)" action={canEdit ? <Button type="button" size="sm" variant="secondary" onClick={addTier}>+ Thêm bậc</Button> : null}>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-onyx-900 text-xs uppercase text-gold-200">
              <tr>
                <th className="px-3 py-2 text-left">Bậc</th>
                <th className="px-3 py-2 text-left">Doanh thu từ (VNĐ, bao gồm)</th>
                {lk.sources.map((s) => (
                  <th key={s.id} className="px-3 py-2 text-left">
                    {s.name}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {[...form.tiers]
                .sort((a, b) => a.min_amount - b.min_amount)
                .map((t) => (
                  <tr key={t.tier_no} className="border-t border-line dark:border-onyx-700">
                    <td className="px-2 py-1.5">
                      <Input disabled={ro} value={t.name} onChange={(e) => upd({ tiers: form.tiers.map((x) => (x.tier_no === t.tier_no ? { ...x, name: e.target.value } : x)) })} className="w-28" />
                    </td>
                    <td className="px-2 py-1.5">
                      <MoneyInput disabled={ro} value={t.min_amount} onChange={(v) => upd({ tiers: form.tiers.map((x) => (x.tier_no === t.tier_no ? { ...x, min_amount: v } : x)) })} className="w-40" />
                    </td>
                    {lk.sources.map((s) => (
                      <td key={s.id} className="px-2 py-1.5">
                        <Input
                          disabled={ro}
                          inputMode="decimal"
                          className="w-20"
                          value={form.rates[t.tier_no]?.[s.id] ?? '0'}
                          onChange={(e) => upd({ rates: { ...form.rates, [t.tier_no]: { ...(form.rates[t.tier_no] ?? {}), [s.id]: e.target.value } } })}
                        />
                      </td>
                    ))}
                    <td className="px-2">
                      {canEdit && form.tiers.length > 1 ? (
                        <Button type="button" size="sm" variant="ghost" className="text-danger" onClick={() => removeTier(t.tier_no)}>
                          Xóa
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">
          Bậc được xác định theo TỔNG doanh thu đủ điều kiện của nhân sự trong tháng; tỷ lệ của bậc đạt được áp dụng cho toàn bộ doanh thu từng nguồn (không lũy tiến). Bậc thấp nhất phải bắt đầu từ 0. Ví dụ “Trên 100 triệu” = từ 100.000.001.
        </p>
      </Card>

      <Card
        title="Mốc thưởng KPI"
        action={
          canEdit ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                const lv = Math.max(0, ...form.kpi_tiers.map((k) => k.level)) + 1;
                upd({ kpi_tiers: [...form.kpi_tiers, { level: lv, name: `KPI ${lv}`, min_amount: 0, bonus_amount: 0 }] });
              }}
            >
              + Thêm mốc
            </Button>
          ) : null
        }
      >
        <div className="space-y-2">
          {form.kpi_tiers.map((k) => (
            <div key={k.level} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <Field label="Tên">
                <Input disabled={ro} value={k.name} onChange={(e) => upd({ kpi_tiers: form.kpi_tiers.map((x) => (x.level === k.level ? { ...x, name: e.target.value } : x)) })} />
              </Field>
              <Field label="Doanh thu từ (bao gồm)">
                <MoneyInput disabled={ro} value={k.min_amount} onChange={(v) => upd({ kpi_tiers: form.kpi_tiers.map((x) => (x.level === k.level ? { ...x, min_amount: v } : x)) })} />
              </Field>
              <Field label="Thưởng (VNĐ)">
                <MoneyInput disabled={ro} value={k.bonus_amount} onChange={(v) => upd({ kpi_tiers: form.kpi_tiers.map((x) => (x.level === k.level ? { ...x, bonus_amount: v } : x)) })} />
              </Field>
              {canEdit ? (
                <Button type="button" variant="ghost" className="text-danger" onClick={() => upd({ kpi_tiers: form.kpi_tiers.filter((x) => x.level !== k.level) })}>
                  Xóa
                </Button>
              ) : null}
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">Chỉ một mức thưởng cao nhất đạt được được áp dụng, không cộng dồn.</p>
      </Card>

      <Card title="Tái ký, ngân sách Ads, đối soát & thanh toán">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Chính sách khách tái ký">
            <Select disabled={ro} value={form.renewal_mode} onChange={(e) => upd({ renewal_mode: e.target.value as PolicyForm['renewal_mode'] })}>
              {Object.entries(LABELS.renewalMode).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {form.renewal_mode === 'PERCENT_OF_NEW' ? (
            <Field label="% so với tỷ lệ khách mới">
              <Input disabled={ro} inputMode="decimal" value={form.renewal_percent} onChange={(e) => upd({ renewal_percent: e.target.value })} />
            </Field>
          ) : null}
          <Field label="Ngân sách Ads mặc định / CTV / tháng">
            <MoneyInput disabled={ro} value={form.default_ads_budget} onChange={(v) => upd({ default_ads_budget: v })} />
          </Field>
          <Field label="Khấu trừ chi Ads vào cơ sở tính HH">
            <Select disabled={ro} value={form.ads_deduction_mode} onChange={(e) => upd({ ads_deduction_mode: e.target.value as PolicyForm['ads_deduction_mode'] })}>
              {Object.entries(LABELS.adsDeduction).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {form.ads_deduction_mode === 'DEDUCT_APPROVED' ? (
            <Field label="Khấu trừ vào nguồn">
              <Select disabled={ro} value={form.ads_deduction_source_code} onChange={(e) => upd({ ads_deduction_source_code: e.target.value })}>
                {lk.sources.map((s) => (
                  <option key={s.id} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Ngày đối soát (hàng tháng)">
            <Input disabled={ro} type="number" min={1} max={28} value={form.reconciliation_day} onChange={(e) => upd({ reconciliation_day: Number(e.target.value) })} />
          </Field>
          <Field label="Thanh toán từ ngày">
            <Input disabled={ro} type="number" min={1} max={28} value={form.payment_day_from} onChange={(e) => upd({ payment_day_from: Number(e.target.value) })} />
          </Field>
          <Field label="Thanh toán đến ngày">
            <Input disabled={ro} type="number" min={1} max={28} value={form.payment_day_to} onChange={(e) => upd({ payment_day_to: Number(e.target.value) })} />
          </Field>
          <Field label="Danh mục chi phí được khấu trừ (mỗi dòng 1 mục)" className="sm:col-span-2">
            <textarea
              disabled={ro}
              className="min-h-24 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none focus:border-gold-500 dark:border-onyx-700 dark:bg-onyx-900/40"
              value={form.expense_categories}
              onChange={(e) => upd({ expense_categories: e.target.value })}
            />
          </Field>
        </div>
        <p className="mt-2 text-xs text-muted">
          Mặc định ngân sách Ads không khấu trừ vào cơ sở tính hoa hồng. Khi bật khấu trừ, mỗi khoản chi Ads chỉ bị trừ một lần (khoản đã gắn làm chi phí trực tiếp hoặc đã trừ ở kỳ chốt sẽ không trừ lại).
        </p>
      </Card>

      {canEdit ? (
        <Card title="Lưu thành phiên bản mới">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Tên chính sách">
              <Input required value={form.name} onChange={(e) => upd({ name: e.target.value })} />
            </Field>
            <Field label="Áp dụng từ kỳ">
              <PeriodSelect value={form.effective_from} onChange={(v) => upd({ effective_from: v })} className="w-full" />
            </Field>
            <Field label="Phạm vi">
              <Select value={form.scope} onChange={(e) => upd({ scope: e.target.value as 'GLOBAL' | 'EMPLOYEE' })}>
                <option value="GLOBAL">Toàn công ty</option>
                <option value="EMPLOYEE">Riêng một nhân sự</option>
              </Select>
            </Field>
            {form.scope === 'EMPLOYEE' ? (
              <Field label="Nhân sự">
                <Select required value={form.employee_id} onChange={(e) => upd({ employee_id: e.target.value })}>
                  <option value="">— Chọn —</option>
                  {lk.employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Ghi chú thay đổi" className="sm:col-span-2">
              <Input value={form.note} onChange={(e) => upd({ note: e.target.value })} />
            </Field>
          </div>
          <div className="mt-3 flex justify-end">
            <GoldButton type="submit" disabled={busy}>
              Lưu phiên bản mới
            </GoldButton>
          </div>
        </Card>
      ) : null}
    </form>
  );
}

function PolicyHistory() {
  const list = useApi<{ data: Row[] }>('/api/biz/policies');
  const [view, setView] = useState<string | null>(null);
  const detail = useApi<{ data: Row }>(view ? `/api/biz/policies/${view}` : null);
  const lk = useLookups();
  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle="Lich su chinh sach hoa hong"
        columns={[
          { key: 'version', label: 'Phiên bản', type: 'number', render: (r) => <b>v{r.version}</b> },
          { key: 'name', label: 'Tên' },
          { key: 'scope', label: 'Phạm vi', value: (r) => (r.scope === 'GLOBAL' ? 'Toàn công ty' : `Riêng: ${r.employee_name ?? ''}`) },
          { key: 'effective_from', label: 'Hiệu lực từ', render: (r) => formatPeriod(r.effective_from) },
          { key: 'renewal_mode', label: 'Tái ký', value: (r) => LABELS.renewalMode[r.renewal_mode as 'NOT_SET'] },
          { key: 'created_by_name', label: 'Người thay đổi', value: (r) => r.created_by_name ?? 'Hệ thống' },
          { key: 'created_at', label: 'Thời điểm', render: (r) => formatDateTime(r.created_at) },
          { key: 'note', label: 'Ghi chú' },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) => (
              <Button size="sm" variant="ghost" onClick={() => setView(r.id)}>
                Xem
              </Button>
            ),
          },
        ]}
      />
      <Modal open={Boolean(view)} onClose={() => setView(null)} title={detail.data ? `Chính sách v${detail.data.data.version}` : 'Chính sách'}>
        {detail.data ? (
          <div className="max-h-[70vh] space-y-3 overflow-y-auto text-sm">
            <table className="w-full">
              <thead className="text-xs uppercase text-muted">
                <tr>
                  <th className="text-left">Bậc</th>
                  <th className="text-left">Từ</th>
                  {lk.sources.map((s) => (
                    <th key={s.id} className="text-right">
                      {s.code}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(detail.data.data.tiers as Row[]).map((t) => (
                  <tr key={t.tier_no} className="border-t border-line dark:border-onyx-700">
                    <td>{t.name}</td>
                    <td>{formatVnd(t.min_amount)}</td>
                    {lk.sources.map((s) => (
                      <td key={s.id} className="text-right">
                        {formatBp((detail.data!.data.rates as Row[]).find((r) => r.tier_no === t.tier_no && r.source_id === s.id)?.rate_bp ?? 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <ul>
              {(detail.data.data.kpi_tiers as Row[]).map((k) => (
                <li key={k.level}>
                  {k.name}: từ {formatVnd(k.min_amount)} → {formatVnd(k.bonus_amount)}
                </li>
              ))}
            </ul>
            <p>
              Ads mặc định {formatVnd(detail.data.data.default_ads_budget)} · {LABELS.adsDeduction[detail.data.data.ads_deduction_mode as 'NONE']} · Thanh toán ngày {detail.data.data.payment_day_from}–{detail.data.data.payment_day_to}
            </p>
          </div>
        ) : (
          <LoadingState />
        )}
      </Modal>
    </Card>
  );
}

function Sources({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const list = useApi<{ data: Row[] }>('/api/biz/sources');
  const [edit, setEdit] = useState<Row | null>(null);
  const [f, setF] = useState({ code: '', name: '', description: '', is_active: true, sort_order: 10 });

  function open(r?: Row) {
    setEdit(r ?? {});
    setF(r ? { code: r.code, name: r.name, description: r.description ?? '', is_active: Boolean(r.is_active), sort_order: r.sort_order } : { code: '', name: '', description: '', is_active: true, sort_order: 10 });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      if (edit?.id) await api(`/api/biz/sources/${edit.id}`, { method: 'PUT', json: { name: f.name, description: f.description || null, is_active: f.is_active, sort_order: f.sort_order } });
      else await api('/api/biz/sources', { method: 'POST', json: { ...f, code: f.code.toUpperCase(), description: f.description || null } });
      toast.push('Đã lưu nguồn khách hàng. Nhớ thêm tỷ lệ hoa hồng cho nguồn mới trong một phiên bản chính sách mới.', 'success');
      setEdit(null);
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
        toolbar={canEdit ? <GoldButton size="sm" onClick={() => open()}>+ Thêm nguồn</GoldButton> : null}
        columns={[
          { key: 'code', label: 'Mã' },
          { key: 'name', label: 'Tên' },
          { key: 'description', label: 'Mô tả' },
          { key: 'is_active', label: 'Trạng thái', render: (r) => <StatusBadge status={r.is_active ? 'ACTIVE' : 'REVOKED'} label={r.is_active ? 'Đang dùng' : 'Vô hiệu hóa'} /> },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) =>
              canEdit ? (
                <Button size="sm" variant="ghost" onClick={() => open(r)}>
                  Sửa
                </Button>
              ) : null,
          },
        ]}
      />
      <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={edit?.id ? `Sửa nguồn ${edit.code}` : 'Thêm nguồn khách hàng'}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void save(e)}>
          <Field label="Mã (IN_HOA)">
            <Input required disabled={Boolean(edit?.id)} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Tên">
            <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Mô tả" className="sm:col-span-2">
            <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          </Field>
          <Field label="Thứ tự">
            <Input type="number" value={f.sort_order} onChange={(e) => setF({ ...f, sort_order: Number(e.target.value) })} />
          </Field>
          <Field label="Trạng thái">
            <Select value={f.is_active ? '1' : '0'} onChange={(e) => setF({ ...f, is_active: e.target.value === '1' })}>
              <option value="1">Đang dùng</option>
              <option value="0">Vô hiệu hóa</option>
            </Select>
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setEdit(null)}>
              Hủy
            </Button>
            <GoldButton type="submit">Lưu</GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

function People({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const list = useApi<{ data: Row[] }>('/api/biz/employees');
  const [edit, setEdit] = useState<Row | null>(null);
  const [f, setF] = useState({ income_type: 'SALARY', biz_role: 'STAFF', leader_id: '', allowance: 0 });
  const rows = list.data?.data ?? [];

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    try {
      await api(`/api/biz/employees/${edit.id}`, { method: 'PUT', json: { ...f, leader_id: f.leader_id || null } });
      toast.push('Đã lưu', 'success');
      setEdit(null);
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
        exportTitle="Hinh thuc thu nhap nhan su"
        columns={[
          { key: 'employee_code', label: 'Mã' },
          { key: 'name', label: 'Họ tên' },
          { key: 'department', label: 'Phòng ban' },
          { key: 'income_type', label: 'Hình thức thu nhập', value: (r) => LABELS.incomeType[r.income_type as 'SALARY'] },
          { key: 'biz_role', label: 'Vai trò', value: (r) => LABELS.bizRole[r.biz_role as 'STAFF'] },
          { key: 'leader_name', label: 'Leader' },
          { key: 'allowance', label: 'Phụ cấp cố định', type: 'money' },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) =>
              canEdit ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEdit(r);
                    setF({ income_type: r.income_type, biz_role: r.biz_role, leader_id: r.leader_id ?? '', allowance: r.allowance });
                  }}
                >
                  Sửa
                </Button>
              ) : null,
          },
        ]}
      />
      <p className="mt-3 text-xs text-muted">
        “Lương theo chấm công” giữ nguyên công thức lương hiện tại. “Lương + hoa hồng”, “CTV” và “Tùy chỉnh” nhận hoa hồng/KPI đã chốt kỳ vào bảng lương (CTV không có lương cứng). Chính sách tùy chỉnh: tạo chính sách “Riêng một nhân sự” ở tab Hoa hồng &amp; KPI.
      </p>
      <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={`Thiết lập ${edit?.name ?? ''}`}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void save(e)}>
          <Field label="Hình thức thu nhập">
            <Select value={f.income_type} onChange={(e) => setF({ ...f, income_type: e.target.value })}>
              {Object.entries(LABELS.incomeType).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Vai trò trong module">
            <Select value={f.biz_role} onChange={(e) => setF({ ...f, biz_role: e.target.value })}>
              <option value="STAFF">Nhân viên / CTV</option>
              <option value="LEADER">Leader</option>
              <option value="ACCOUNTANT">Kế toán</option>
            </Select>
          </Field>
          <Field label="Thuộc nhóm của Leader">
            <Select value={f.leader_id} onChange={(e) => setF({ ...f, leader_id: e.target.value })}>
              <option value="">— Không —</option>
              {rows
                .filter((r) => r.biz_role === 'LEADER' && r.id !== edit?.id)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Phụ cấp cố định / tháng">
            <MoneyInput value={f.allowance} onChange={(v) => setF({ ...f, allowance: v })} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setEdit(null)}>
              Hủy
            </Button>
            <GoldButton type="submit">Lưu</GoldButton>
          </div>
        </form>
      </Modal>
    </Card>
  );
}
