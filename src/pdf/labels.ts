import { jsPDF } from 'jspdf';
import qrcode from 'qrcode-generator';

export interface LabelSpec { code: string; name: string; brand: string; unit: string; count: number }

/** A4 sticker sheet, 3 x 8 labels of 70 x 37 mm (a standard size). QR + item + brand; no price on it. */
export function buildLabels(list: LabelSpec[], fonts: { regular: string; semibold: string }): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  doc.addFileToVFS('r.ttf', fonts.regular); doc.addFont('r.ttf', 'Inter', 'normal');
  doc.addFileToVFS('b.ttf', fonts.semibold); doc.addFont('b.ttf', 'Inter', 'bold');
  const COLS = 3, ROWS = 8, W = 70, H = 37, QR = 27;
  let n = 0;
  for (const l of list) {
    const qr = qrcode(0, 'M');
    qr.addData(l.code); qr.make();
    const size = qr.getModuleCount(), m = QR / size;
    for (let k = 0; k < l.count; k++, n++) {
      const slot = n % (COLS * ROWS);
      if (n && slot === 0) doc.addPage();
      const x = (slot % COLS) * W + 5, y = Math.floor(slot / COLS) * H + 5;
      doc.setFillColor(0, 0, 0);
      for (let r = 0; r < size; r++) for (let c = 0; c < size;) { // one bar per run of dark squares: no hairline gaps, small file
        if (!qr.isDark(r, c)) { c++; continue; }
        let e = c; while (e < size && qr.isDark(r, e)) e++;
        doc.rect(x + c * m, y + r * m, (e - c) * m, m + 0.01, 'F');
        c = e;
      }
      const tx = x + QR + 3, tw = W - QR - 11;
      doc.setTextColor(0, 0, 0); doc.setFont('Inter', 'bold'); doc.setFontSize(9);
      const name = (doc.splitTextToSize(l.name, tw) as string[]).slice(0, 3);
      doc.text(name, tx, y + 4);
      let ty = y + 4 + name.length * 3.9;
      doc.setFont('Inter', 'normal'); doc.setFontSize(8);
      if (l.brand) { doc.text((doc.splitTextToSize(l.brand, tw) as string[])[0], tx, ty + 0.5); ty += 3.8; }
      doc.setTextColor(110, 110, 115); doc.setFontSize(6);
      doc.text(`Unit: ${l.unit}`, tx, ty + 0.5);
      doc.text(doc.splitTextToSize(l.code, tw) as string[], tx, y + QR - 2);
    }
  }
  return new Uint8Array(doc.output('arraybuffer'));
}
