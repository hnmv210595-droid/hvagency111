import { useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { Button, Card, ErrorState, LoadingState, Select } from '@/components/ui';
import { BizHeader, DataTable, Field, PeriodSelect, type Column } from '@/components/biz';
import { useToast } from '@/components/toast';
import { api } from '@/lib/api';
import { currentPeriod, errMsg, qs, useBizMe } from '@/lib/biz';
import { exportXlsx, printPdf, type ExportReport } from '@/lib/export';
import { useLookups } from './CustomersPage';

const TYPES: Array<{ key: string; title: string; managersOnly?: boolean; adminOnly?: boolean }> = [
  { key: 'revenue', title: 'Báo cáo doanh thu' },
  { key: 'expenses', title: 'Báo cáo chi phí' },
  { key: 'commission_staff', title: 'Bảng hoa hồng nhân viên' },
  { key: 'commission_ctv', title: 'Bảng hoa hồng CTV' },
  { key: 'kpi', title: 'Báo cáo KPI' },
  { key: 'ads', title: 'Báo cáo ngân sách Ads' },
  { key: 'payroll', title: 'Bảng lương tổng hợp', adminOnly: true },
  { key: 'payslip', title: 'Phiếu thu nhập cá nhân' },
  { key: 'reconciliation', title: 'Báo cáo đối soát tháng' },
];

export function BizReportsPage() {
  const toast = useToast();
  const { me } = useBizMe();
  const lk = useLookups();
  const cur = currentPeriod();
  const [f, setF] = useState({ type: 'revenue', from: cur, to: cur, employee_id: '' });
  const [report, setReport] = useState<ExportReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const fullAccess = me?.role === 'ADMIN' || me?.role === 'ACCOUNTANT';
  const types = TYPES.filter((t) => !t.adminOnly || fullAccess);

  async function load(): Promise<ExportReport | null> {
    setLoading(true);
    setError('');
    try {
      const res = await api<{ data: ExportReport }>(`/api/biz/reports/${f.type}${qs({ from: f.from, to: f.to, employee_id: f.employee_id })}`);
      setReport(res.data);
      return res.data;
    } catch (e) {
      setError(errMsg(e));
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function exportAs(kind: 'xlsx' | 'pdf') {
    const r = await load(); // always export with the current filters
    if (!r) return;
    try {
      if (kind === 'xlsx') exportXlsx(r);
      else printPdf(r);
    } catch (e) {
      toast.push(errMsg(e), 'error');
    }
  }

  const columns: Column<Record<string, unknown>>[] =
    report?.columns.map((c) => ({ key: c.key, label: c.label, type: c.type })) ?? [];

  return (
    <div>
      <BizHeader title="Báo cáo" description="Xuất Excel / PDF theo bộ lọc và quyền truy cập hiện tại" />
      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Loại báo cáo">
            <Select value={f.type} onChange={(e) => { setF({ ...f, type: e.target.value }); setReport(null); }}>
              {types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Từ kỳ">
            <PeriodSelect value={f.from} onChange={(v) => setF({ ...f, from: v })} className="w-full" />
          </Field>
          <Field label="Đến kỳ">
            <PeriodSelect value={f.to} onChange={(v) => setF({ ...f, to: v })} className="w-full" />
          </Field>
          <Field label="Nhân sự">
            <Select value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
              <option value="">{f.type === 'payslip' ? 'Tôi' : 'Tất cả (trong quyền)'}</option>
              {lk.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex items-end gap-2">
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              Xem
            </Button>
            <Button variant="secondary" onClick={() => void exportAs('xlsx')} disabled={loading}>
              <FileSpreadsheet size={14} /> Excel
            </Button>
            <Button variant="secondary" onClick={() => void exportAs('pdf')} disabled={loading}>
              <FileText size={14} /> PDF
            </Button>
          </div>
        </div>
        <p className="mt-2 text-xs text-muted">
          PDF: trình duyệt mở trang in, chọn “Lưu dưới dạng PDF”. Nhân viên chỉ xuất được dữ liệu của mình (và nhóm nếu là Leader).
        </p>
      </Card>
      {loading && !report ? <LoadingState /> : null}
      {error ? <ErrorState message={error} /> : null}
      {report ? (
        <Card title={report.title}>
          <DataTable rows={report.rows} columns={columns} emptyTitle="Không có dữ liệu trong khoảng đã chọn" />
        </Card>
      ) : null}
    </div>
  );
}
