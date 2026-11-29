/**
 * Report export helpers (no external dependency):
 *  - exportXlsx: writes a real .xlsx (Office Open XML, ZIP "stored") file.
 *  - printPdf:   opens a print-ready page; the browser's "Save as PDF" produces the PDF.
 */
import { formatDate } from '@/lib/biz';

export interface ExportColumn {
  key: string;
  label: string;
  type?: 'text' | 'money' | 'number' | 'date' | 'percent_bp';
}

export interface ExportReport {
  title: string;
  columns: ExportColumn[];
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
}

// ---------------------------------------------------------------------------
// ZIP (store, no compression)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStore(files: Array<{ name: string; data: string }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // UTF-8 names
    dv.setUint16(8, 0, true); // store
    dv.setUint16(10, 0, true);
    dv.setUint16(12, 0x21, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, name.length, true);
    dv.setUint16(28, 0, true);
    local.set(name, 30);
    chunks.push(local, data);

    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function colName(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cell(ref: string, value: unknown, col: ExportColumn | null, style = 0): string {
  if (value == null || value === '') return `<c r="${ref}"${style ? ` s="${style}"` : ''}/>`;
  const isNum = col && (col.type === 'money' || col.type === 'number') && Number.isFinite(Number(value));
  if (isNum) return `<c r="${ref}" s="${col!.type === 'money' ? (style === 2 ? 3 : 1) : style}"><v>${Number(value)}</v></c>`;
  let text = String(value);
  if (col?.type === 'date') text = formatDate(text);
  if (col?.type === 'percent_bp') text = `${Number(value) / 100}%`;
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
}

export function buildXlsx(report: ExportReport): Uint8Array {
  const rowsXml: string[] = [];
  let r = 1;
  rowsXml.push(`<row r="${r}">${cell(`A${r}`, report.title, null, 2)}</row>`);
  r += 2;
  rowsXml.push(
    `<row r="${r}">${report.columns.map((c, i) => cell(`${colName(i)}${r}`, c.label, null, 2)).join('')}</row>`,
  );
  for (const row of report.rows) {
    r++;
    rowsXml.push(
      `<row r="${r}">${report.columns.map((c, i) => cell(`${colName(i)}${r}`, row[c.key], c)).join('')}</row>`,
    );
  }
  if (report.totals && Object.keys(report.totals).length) {
    r++;
    rowsXml.push(
      `<row r="${r}">${report.columns
        .map((c, i) =>
          i === 0
            ? cell(`${colName(i)}${r}`, 'Tổng cộng', null, 2)
            : report.totals![c.key] != null
              ? cell(`${colName(i)}${r}`, report.totals![c.key], c, 2)
              : cell(`${colName(i)}${r}`, '', null, 2),
        )
        .join('')}</row>`,
    );
  }
  const cols = report.columns
    .map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.type === 'money' ? 18 : Math.min(40, Math.max(12, c.label.length + 4))}" customWidth="1"/>`)
    .join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rowsXml.join('')}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs>
</styleSheet>`;
  return zipStore([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Bao cao" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    { name: 'xl/styles.xml', data: styles },
  ]);
}

function download(bytes: Uint8Array, filename: string, mime: string) {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFilename(title: string) {
  return title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9-_]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80);
}

export function exportXlsx(report: ExportReport) {
  download(
    buildXlsx(report),
    `${safeFilename(report.title)}.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
}

const vnd = new Intl.NumberFormat('vi-VN');

function fmt(v: unknown, col: ExportColumn): string {
  if (v == null || v === '') return '';
  if (col.type === 'money') return `${vnd.format(Number(v))} ₫`;
  if (col.type === 'number') return vnd.format(Number(v));
  if (col.type === 'date') return formatDate(String(v));
  if (col.type === 'percent_bp') return `${Number(v) / 100}%`;
  return String(v);
}

/** Opens a printable A4 landscape page and triggers the print dialog (choose "Save as PDF"). */
export function printPdf(report: ExportReport, company = 'TWO DIGITAL') {
  const w = window.open('', '_blank');
  if (!w) throw new Error('Trình duyệt chặn cửa sổ in. Hãy cho phép pop-up để xuất PDF.');
  const head = report.columns.map((c) => `<th>${esc(c.label)}</th>`).join('');
  const body = report.rows
    .map(
      (r) =>
        `<tr>${report.columns
          .map((c) => `<td class="${c.type === 'money' || c.type === 'number' ? 'num' : ''}">${esc(fmt(r[c.key], c))}</td>`)
          .join('')}</tr>`,
    )
    .join('');
  const totals = report.totals
    ? `<tr class="tot">${report.columns
        .map((c, i) => `<td class="num">${i === 0 ? 'Tổng cộng' : report.totals![c.key] != null ? esc(fmt(report.totals![c.key], c)) : ''}</td>`)
        .join('')}</tr>`
    : '';
  const printed = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date());
  w.document.write(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${esc(report.title)}</title>
<style>
@page{size:A4 landscape;margin:12mm}
body{font-family:"Segoe UI",Arial,sans-serif;color:#141416;font-size:11px}
.brand{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #c19322;padding-bottom:6px;margin-bottom:10px}
.brand b{font-size:18px;letter-spacing:.08em}
.brand span{color:#7f5719}
h1{font-size:15px;margin:6px 0 10px}
table{width:100%;border-collapse:collapse}
th{background:#1f1f22;color:#ebd68f;text-align:left;padding:5px;font-weight:600}
td{border-bottom:1px solid #d9dde3;padding:4px 5px}
td.num{text-align:right;white-space:nowrap}
tr.tot td{font-weight:700;border-top:2px solid #c19322}
.foot{margin-top:12px;color:#5b6b66;font-size:10px}
</style></head><body>
<div class="brand"><b>${esc(company)}</b><span>In lúc ${esc(printed)} (GMT+7)</span></div>
<h1>${esc(report.title)}</h1>
<table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${report.columns.length}">Không có dữ liệu</td></tr>`}${totals}</tbody></table>
<p class="foot">Số liệu tạm tính có thể thay đổi trước khi chốt kỳ. Ngân sách Ads hỗ trợ không phải thu nhập.</p>
<script>window.onload=function(){window.print()}</script>
</body></html>`);
  w.document.close();
}
