import { jsPDF } from 'jspdf';
import qrcode from 'qrcode-generator';

export interface LabelSpec { code: string; name: string; brand: string; unit: string; count: number }

/** Sticker sheets with 24 labels (3 x 8), in mm: label size, first label's corner, distance from one label to the next. */
export const SHEETS = {
  '64x34': { w: 63.5, h: 33.87, left: 7.25, top: 13.02, dx: 66, dy: 33.87 },
  '70x37': { w: 70, h: 37, left: 0, top: 0.5, dx: 70, dy: 37 },
};
export type SheetId = keyof typeof SHEETS;

/** A4 sticker sheet: QR + item + brand; no price on it. */
export function buildLabels(list: LabelSpec[], fonts: { regular: string; semibold: string }, sheet: SheetId = '64x34'): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  doc.addFileToVFS('r.ttf', fonts.regular); doc.addFont('r.ttf', 'Inter', 'normal');
  doc.addFileToVFS('b.ttf', fonts.semibold); doc.addFont('b.ttf', 'Inter', 'bold');
  const COLS = 3, ROWS = 8, S = SHEETS[sheet], PAD = 4, QR = S.h - 2 * PAD;
  let n = 0;
  for (const l of list) {
    const qr = qrcode(0, 'M');
    qr.addData(l.code); qr.make();
    const size = qr.getModuleCount(), m = QR / size;
    for (let k = 0; k < l.count; k++, n++) {
      const slot = n % (COLS * ROWS);
      if (n && slot === 0) doc.addPage();
      const x = S.left + (slot % COLS) * S.dx + PAD, y = S.top + Math.floor(slot / COLS) * S.dy + PAD;
      doc.setFillColor(0, 0, 0);
      for (let r = 0; r < size; r++) for (let c = 0; c < size;) { // one bar per run of dark squares: no hairline gaps, small file
        if (!qr.isDark(r, c)) { c++; continue; }
        let e = c; while (e < size && qr.isDark(r, e)) e++;
        doc.rect(x + c * m, y + r * m, (e - c) * m, m + 0.01, 'F');
        c = e;
      }
      const tx = x + QR + 3, tw = S.w - QR - 2 * PAD - 2;
      doc.setTextColor(0, 0, 0); doc.setFont('Inter', 'bold'); doc.setFontSize(9);
      const name = (doc.splitTextToSize(l.name, tw) as string[]).slice(0, 3);
      doc.text(name, tx, y + 3.5);
      let ty = y + 3.5 + name.length * 3.9;
      doc.setFont('Inter', 'normal'); doc.setFontSize(8);
      if (l.brand) { doc.text((doc.splitTextToSize(l.brand, tw) as string[])[0], tx, ty + 0.5); ty += 3.8; }
      doc.setTextColor(110, 110, 115); doc.setFontSize(6);
      doc.text(`Unit: ${l.unit}`, tx, ty + 0.5);
      doc.text(doc.splitTextToSize(l.code, tw) as string[], tx, y + QR - 2.5);
    }
  }
  return new Uint8Array(doc.output('arraybuffer'));
}
