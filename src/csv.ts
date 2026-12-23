/** Download rows as a file Excel and Google Sheets open directly. Text that looks like a formula is made harmless. */
export function downloadCsv(name: string, rows: (string | number | undefined | null)[][]) {
  const cell = (v: string | number | undefined | null) => {
    let t = v === undefined || v === null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t]/.test(t)) t = "'" + t;
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const url = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name + '.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
