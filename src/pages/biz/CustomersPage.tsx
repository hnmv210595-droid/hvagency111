import { useState, type FormEvent } from 'react';
import { Button, Card, ErrorState, Input, LoadingState, Modal, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, GoldButton, Money, MoneyInput, StatusBadge, Tabs } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import {
  CUSTOMER_STATUSES,
  errMsg,
  formatDate,
  LABELS,
  PLATFORMS,
  qs,
  todayIso,
  TRANSACTION_STATUSES,
  useApi,
  useBizMe,
} from '@/lib/biz';
import { ApiError } from '@/lib/api';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function useLookups() {
  const sources = useApi<{ data: Array<{ id: string; code: string; name: string; is_active: number }> }>('/api/biz/sources');
  const employees = useApi<{ data: Array<{ id: string; name: string; employee_code: string; department: string | null; income_type: string; status: string }> }>('/api/biz/employees');
  return {
    sources: sources.data?.data ?? [],
    activeSources: (sources.data?.data ?? []).filter((s) => s.is_active),
    employees: employees.data?.data ?? [],
  };
}

const emptyCustomer = {
  customer_code: '',
  name: '',
  phone: '',
  industry: '',
  platform: 'FACEBOOK',
  source_id: '',
  owner_employee_id: '',
  received_date: todayIso(),
  closed_date: '',
  status: 'NEW',
  note: '',
};

export function CustomersPage() {
  const [tab, setTab] = useState<'customers' | 'transactions'>('customers');
  return (
    <div>
      <BizHeader title="Quản lý khách hàng" description="Khách hàng, hợp đồng/giao dịch và xác nhận nguồn" />
      <Tabs
        tabs={[
          { key: 'customers', label: 'Khách hàng' },
          { key: 'transactions', label: 'Hợp đồng / giao dịch' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'customers' ? <CustomerList /> : <TransactionList />}
    </div>
  );
}

function CustomerList() {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const [f, setF] = useState({ status: '', source_id: '', platform: '', employee_id: '' });
  const list = useApi<{ data: Row[] }>(`/api/biz/customers${qs({ ...f, limit: 500 })}`);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [form, setForm] = useState(emptyCustomer);
  const [detail, setDetail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function openForm(row?: Row) {
    setEditing(row ?? null);
    setForm(
      row
        ? {
            customer_code: row.customer_code,
            name: row.name,
            phone: row.phone ?? '',
            industry: row.industry ?? '',
            platform: row.platform ?? '',
            source_id: row.source_id,
            owner_employee_id: row.owner_employee_id ?? '',
            received_date: row.received_date ?? '',
            closed_date: row.closed_date ?? '',
            status: row.status,
            note: row.note ?? '',
          }
        : { ...emptyCustomer, source_id: lk.activeSources[0]?.id ?? '', owner_employee_id: me?.employee_id ?? '' },
    );
    setOpen(true);
  }

  async function save(e: FormEvent, force = false) {
    e.preventDefault();
    setBusy(true);
    const body = {
      ...form,
      platform: form.platform || null,
      phone: form.phone || null,
      industry: form.industry || null,
      received_date: form.received_date || null,
      closed_date: form.closed_date || null,
      owner_employee_id: form.owner_employee_id || undefined,
      customer_code: editing ? undefined : form.customer_code || undefined,
      note: form.note || null,
    };
    try {
      if (editing) await api(`/api/biz/customers/${editing.id}`, { method: 'PUT', json: body });
      else await api(`/api/biz/customers${force ? '?force=1' : ''}`, { method: 'POST', json: body });
      toast.push(editing ? 'Đã cập nhật khách hàng' : 'Đã thêm khách hàng', 'success');
      setOpen(false);
      await list.reload();
    } catch (err) {
      if (!editing && err instanceof ApiError && err.status === 409 && err.message.includes('Số điện thoại')) {
        if (confirm(`${err.message}\n\nVẫn tạo khách hàng mới?`)) return save(e, true);
      } else toast.push(errMsg(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: Row) {
    if (!confirm(`Xóa khách hàng ${row.customer_code} – ${row.name}?`)) return;
    try {
      await api(`/api/biz/customers/${row.id}`, { method: 'DELETE' });
      toast.push('Đã xóa', 'success');
      await list.reload();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    }
  }

  const canPickOwner = me?.role !== 'STAFF';
  const set = (k: keyof typeof form) => (v: string) => setForm((s) => ({ ...s, [k]: v }));

  return (
    <Card>
      <DataTable
        rows={list.data?.data ?? []}
        loading={list.loading}
        error={list.error}
        exportTitle="Danh sach khach hang"
        searchKeys={['customer_code', 'name', 'phone', 'industry', 'owner_name']}
        toolbar={
          <>
            <Select className="w-40" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">Mọi trạng thái</option>
              {CUSTOMER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LABELS.customerStatus[s]}
                </option>
              ))}
            </Select>
            <Select className="w-40" value={f.source_id} onChange={(e) => setF({ ...f, source_id: e.target.value })}>
              <option value="">Mọi nguồn</option>
              {lk.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select className="w-36" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>
              <option value="">Mọi nền tảng</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {LABELS.platform[p]}
                </option>
              ))}
            </Select>
            {canPickOwner ? (
              <Select className="w-40" value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
                <option value="">Mọi nhân sự</option>
                {lk.employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <GoldButton size="sm" onClick={() => openForm()}>
              + Thêm khách hàng
            </GoldButton>
          </>
        }
        columns={[
          { key: 'customer_code', label: 'Mã KH' },
          {
            key: 'name',
            label: 'Khách hàng',
            render: (r) => (
              <button className="text-left font-medium text-gold-700 hover:underline dark:text-gold-300" onClick={() => setDetail(r.id)}>
                {r.name}
                <div className="text-xs font-normal text-muted">{r.phone ?? ''}</div>
              </button>
            ),
          },
          { key: 'industry', label: 'Ngành nghề' },
          { key: 'platform', label: 'Nền tảng', value: (r) => (r.platform ? LABELS.platform[r.platform as keyof typeof LABELS.platform] : '') },
          { key: 'source_name', label: 'Nguồn' },
          { key: 'owner_name', label: 'Phụ trách' },
          { key: 'received_date', label: 'Tiếp nhận', type: 'date', render: (r) => formatDate(r.received_date) },
          { key: 'closed_date', label: 'Chốt', type: 'date', render: (r) => formatDate(r.closed_date) },
          {
            key: 'status',
            label: 'Trạng thái',
            value: (r) => LABELS.customerStatus[r.status as keyof typeof LABELS.customerStatus],
            render: (r) => <StatusBadge status={r.status} label={LABELS.customerStatus[r.status as keyof typeof LABELS.customerStatus]} />,
          },
          { key: 'total_contract_value', label: 'Giá trị HĐ', type: 'money' },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => openForm(r)}>
                  Sửa
                </Button>
                {me?.role === 'ADMIN' && !r.transaction_count ? (
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove(r)}>
                    Xóa
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
        emptyTitle="Chưa có khách hàng"
        emptyDescription="Bấm “Thêm khách hàng” để bắt đầu."
      />

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? `Sửa ${editing.customer_code}` : 'Thêm khách hàng'}>
        <form className="grid max-h-[70vh] gap-3 overflow-y-auto sm:grid-cols-2" onSubmit={(e) => void save(e)}>
          {!editing ? (
            <Field label="Mã khách hàng (để trống = tự sinh)">
              <Input value={form.customer_code} onChange={(e) => set('customer_code')(e.target.value)} />
            </Field>
          ) : null}
          <Field label="Tên khách hàng / doanh nghiệp *">
            <Input required value={form.name} onChange={(e) => set('name')(e.target.value)} />
          </Field>
          <Field label="Số điện thoại">
            <Input value={form.phone} onChange={(e) => set('phone')(e.target.value)} />
          </Field>
          <Field label="Ngành nghề kinh doanh">
            <Input value={form.industry} onChange={(e) => set('industry')(e.target.value)} />
          </Field>
          <Field label="Nền tảng quảng cáo">
            <Select value={form.platform} onChange={(e) => set('platform')(e.target.value)}>
              <option value="">—</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {LABELS.platform[p]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Nguồn khách hàng *">
            <Select required value={form.source_id} onChange={(e) => set('source_id')(e.target.value)} disabled={Boolean(editing) && me?.role === 'STAFF'}>
              <option value="">— Chọn —</option>
              {lk.sources.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.is_active}>
                  {s.name}
                  {!s.is_active ? ' (ngưng)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Nhân sự phụ trách *">
            <Select value={form.owner_employee_id} onChange={(e) => set('owner_employee_id')(e.target.value)} disabled={!canPickOwner}>
              {!canPickOwner ? <option value={form.owner_employee_id}>{me?.employee_name ?? 'Tôi'}</option> : null}
              {canPickOwner ? <option value="">— Chọn —</option> : null}
              {canPickOwner
                ? lk.employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.employee_code})
                    </option>
                  ))
                : null}
            </Select>
          </Field>
          <Field label="Trạng thái">
            <Select value={form.status} onChange={(e) => set('status')(e.target.value)}>
              {CUSTOMER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LABELS.customerStatus[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Ngày tiếp nhận">
            <Input type="date" value={form.received_date} onChange={(e) => set('received_date')(e.target.value)} />
          </Field>
          <Field label="Ngày chốt khách">
            <Input type="date" value={form.closed_date} onChange={(e) => set('closed_date')(e.target.value)} />
          </Field>
          <Field label="Ghi chú" className="sm:col-span-2">
            <Input value={form.note} onChange={(e) => set('note')(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Hủy
            </Button>
            <GoldButton type="submit" disabled={busy}>
              Lưu
            </GoldButton>
          </div>
        </form>
      </Modal>

      {detail ? <CustomerDetail id={detail} onClose={() => setDetail(null)} onChanged={() => void list.reload()} /> : null}
    </Card>
  );
}

const emptyTx = {
  transaction_code: '',
  transaction_type: 'NEW',
  contract_value: 0,
  signed_date: todayIso(),
  source_id: '',
  owner_employee_id: '',
  platform: '',
  note: '',
  attachment_url: '',
};

export function TransactionForm({
  customerId,
  initial,
  onDone,
  onCancel,
}: {
  customerId?: string;
  initial?: Row;
  onDone: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const [form, setForm] = useState(
    initial
      ? {
          transaction_code: initial.transaction_code,
          transaction_type: initial.transaction_type,
          contract_value: initial.contract_value,
          signed_date: initial.signed_date ?? '',
          source_id: initial.source_id,
          owner_employee_id: initial.owner_employee_id ?? '',
          platform: initial.platform ?? '',
          note: initial.note ?? '',
          attachment_url: initial.attachment_url ?? '',
        }
      : emptyTx,
  );
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body = {
      ...form,
      transaction_code: initial ? undefined : form.transaction_code || undefined,
      source_id: form.source_id || undefined,
      owner_employee_id: form.owner_employee_id || undefined,
      platform: form.platform || null,
      signed_date: form.signed_date || null,
      note: form.note || null,
      attachment_url: form.attachment_url || null,
    };
    try {
      if (initial) await api(`/api/biz/transactions/${initial.id}`, { method: 'PUT', json: body });
      else await api('/api/biz/transactions', { method: 'POST', json: { ...body, customer_id: customerId } });
      toast.push('Đã lưu giao dịch', 'success');
      onDone();
    } catch (err) {
      toast.push(errMsg(err), 'error');
    } finally {
      setBusy(false);
    }
  }
  const set = (k: keyof typeof form) => (v: string | number) => setForm((s) => ({ ...s, [k]: v }));
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
      {!initial ? (
        <Field label="Mã hợp đồng / giao dịch (trống = tự sinh)">
          <Input value={form.transaction_code} onChange={(e) => set('transaction_code')(e.target.value)} />
        </Field>
      ) : null}
      <Field label="Loại giao dịch">
        <Select value={form.transaction_type} onChange={(e) => set('transaction_type')(e.target.value)}>
          <option value="NEW">Khách mới</option>
          <option value="RENEWAL">Tái ký</option>
        </Select>
      </Field>
      <Field label="Giá trị hợp đồng (VNĐ)">
        <MoneyInput value={form.contract_value} onChange={(v) => set('contract_value')(v)} />
      </Field>
      <Field label="Ngày ký">
        <Input type="date" value={form.signed_date} onChange={(e) => set('signed_date')(e.target.value)} />
      </Field>
      <Field label="Nguồn (trống = theo khách hàng)">
        <Select value={form.source_id} onChange={(e) => set('source_id')(e.target.value)}>
          <option value="">Theo khách hàng</option>
          {lk.activeSources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      {me?.role !== 'STAFF' ? (
        <Field label="Nhân sự nhận hoa hồng (trống = theo KH)">
          <Select value={form.owner_employee_id} onChange={(e) => set('owner_employee_id')(e.target.value)}>
            <option value="">Theo khách hàng</option>
            {lk.employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field label="Nền tảng">
        <Select value={form.platform} onChange={(e) => set('platform')(e.target.value)}>
          <option value="">Theo khách hàng</option>
          {PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {LABELS.platform[p]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Chứng từ đính kèm (link)">
        <Input type="url" placeholder="https://..." value={form.attachment_url} onChange={(e) => set('attachment_url')(e.target.value)} />
      </Field>
      <Field label="Ghi chú" className="sm:col-span-2">
        <Input value={form.note} onChange={(e) => set('note')(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Hủy
        </Button>
        <GoldButton type="submit" disabled={busy}>
          Lưu giao dịch
        </GoldButton>
      </div>
    </form>
  );
}

function CustomerDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const d = useApi<{ data: Row }>(`/api/biz/customers/${id}`);
  const [adding, setAdding] = useState(false);
  const c = d.data?.data;
  return (
    <Modal open onClose={onClose} title={c ? `${c.customer_code} · ${c.name}` : 'Khách hàng'}>
      {d.loading && !c ? <LoadingState /> : null}
      {d.error ? <ErrorState message={d.error} /> : null}
      {c ? (
        <div className="max-h-[70vh] space-y-3 overflow-y-auto text-sm">
          <div className="grid grid-cols-2 gap-2">
            <div>Nguồn: <b>{c.source_name}</b></div>
            <div>Phụ trách: <b>{c.owner_name ?? '—'}</b></div>
            <div>SĐT: {c.phone ?? '—'}</div>
            <div>Ngành: {c.industry ?? '—'}</div>
          </div>
          <div className="flex items-center justify-between">
            <h4 className="font-semibold">Hợp đồng / giao dịch</h4>
            {!adding ? (
              <GoldButton size="sm" onClick={() => setAdding(true)}>
                + Thêm giao dịch
              </GoldButton>
            ) : null}
          </div>
          {adding ? (
            <TransactionForm
              customerId={id}
              onCancel={() => setAdding(false)}
              onDone={() => {
                setAdding(false);
                void d.reload();
                onChanged();
              }}
            />
          ) : null}
          {(c.transactions as Row[]).length === 0 ? <p className="text-muted">Chưa có giao dịch.</p> : null}
          {(c.transactions as Row[]).map((t) => (
            <div key={t.id} className="rounded-xl border border-line p-3 dark:border-onyx-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b>{t.transaction_code}</b>
                <div className="flex gap-1">
                  <StatusBadge status={t.status} label={LABELS.transactionStatus[t.status as keyof typeof LABELS.transactionStatus]} />
                  <StatusBadge status={t.approval_status} label={`Nguồn: ${LABELS.approval[t.approval_status as keyof typeof LABELS.approval]}`} />
                </div>
              </div>
              <div className="mt-1 text-muted">
                {LABELS.transactionType[t.transaction_type as keyof typeof LABELS.transactionType]} · {t.source_name} · Giá trị <Money v={t.contract_value} /> · Ký {formatDate(t.signed_date)}
              </div>
            </div>
          ))}
          <p className="text-xs text-muted">Ghi nhận thanh toán từng lần tại mục “Doanh thu &amp; Chi phí”.</p>
        </div>
      ) : null}
    </Modal>
  );
}

function TransactionList() {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const [f, setF] = useState({ approval_status: '', status: '', source_id: '', employee_id: '' });
  const list = useApi<{ data: Row[] }>(`/api/biz/transactions${qs({ ...f, limit: 500 })}`);
  const [editing, setEditing] = useState<Row | null>(null);

  async function act(row: Row, action: 'approve' | 'reject' | 'cancel') {
    const msg = { approve: 'Xác nhận nguồn khách hàng', reject: 'Từ chối nguồn', cancel: 'Hủy giao dịch' }[action];
    if (!confirm(`${msg} cho ${row.transaction_code}?`)) return;
    try {
      await api(`/api/biz/transactions/${row.id}/${action}`, { method: 'POST' });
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
        exportTitle="Danh sach hop dong"
        searchKeys={['transaction_code', 'customer_name', 'customer_code', 'owner_name']}
        toolbar={
          <>
            <Select className="w-40" value={f.approval_status} onChange={(e) => setF({ ...f, approval_status: e.target.value })}>
              <option value="">Mọi trạng thái duyệt</option>
              <option value="PENDING">Chờ duyệt nguồn</option>
              <option value="APPROVED">Đã duyệt</option>
              <option value="REJECTED">Từ chối</option>
            </Select>
            <Select className="w-40" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">Mọi trạng thái TT</option>
              {TRANSACTION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LABELS.transactionStatus[s]}
                </option>
              ))}
            </Select>
            <Select className="w-40" value={f.source_id} onChange={(e) => setF({ ...f, source_id: e.target.value })}>
              <option value="">Mọi nguồn</option>
              {lk.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </>
        }
        columns={[
          { key: 'transaction_code', label: 'Mã HĐ' },
          { key: 'customer_name', label: 'Khách hàng' },
          { key: 'transaction_type', label: 'Loại', value: (r) => LABELS.transactionType[r.transaction_type as 'NEW'] },
          { key: 'source_name', label: 'Nguồn' },
          { key: 'owner_name', label: 'Phụ trách' },
          { key: 'contract_value', label: 'Giá trị HĐ', type: 'money' },
          { key: 'net_collected', label: 'Đã thu (thuần)', type: 'money' },
          { key: 'ads_pass_through', label: 'QC thu hộ', type: 'money' },
          { key: 'approved_expenses', label: 'Chi phí', type: 'money' },
          {
            key: 'status',
            label: 'Thanh toán',
            value: (r) => LABELS.transactionStatus[r.status as 'PAID'],
            render: (r) => <StatusBadge status={r.status} label={LABELS.transactionStatus[r.status as 'PAID']} />,
          },
          {
            key: 'approval_status',
            label: 'Duyệt nguồn',
            value: (r) => LABELS.approval[r.approval_status as 'PENDING'],
            render: (r) => <StatusBadge status={r.approval_status} label={LABELS.approval[r.approval_status as 'PENDING']} />,
          },
          {
            key: 'actions',
            label: '',
            noExport: true,
            render: (r) => (
              <div className="flex flex-wrap justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                  Sửa
                </Button>
                {me?.permissions.confirm_source && r.approval_status !== 'APPROVED' && r.owner_employee_id !== me.employee_id ? (
                  <Button size="sm" variant="ghost" className="text-success" onClick={() => void act(r, 'approve')}>
                    Duyệt nguồn
                  </Button>
                ) : null}
                {me?.permissions.confirm_source && r.approval_status === 'PENDING' && r.owner_employee_id !== me.employee_id ? (
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => void act(r, 'reject')}>
                    Từ chối
                  </Button>
                ) : null}
                {me?.permissions.confirm_revenue && r.status !== 'CANCELLED' ? (
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => void act(r, 'cancel')}>
                    Hủy
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
        emptyTitle="Chưa có giao dịch"
        emptyDescription="Thêm giao dịch từ chi tiết khách hàng."
      />
      {editing ? (
        <Modal open onClose={() => setEditing(null)} title={`Sửa ${editing.transaction_code}`}>
          <TransactionForm
            initial={editing}
            onCancel={() => setEditing(null)}
            onDone={() => {
              setEditing(null);
              void list.reload();
            }}
          />
        </Modal>
      ) : null}
    </Card>
  );
}
