// Synthetic selectable test PDFs, built in memory. No paper content or private files.
export function sample(name, marker, count = 2, { dense = false, blank = 0, pages } = {}) {
  const objects = [],
    kids = [];
  const add = (s) => objects.push(s);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 1; i <= count; i++) {
    const page = objects.length + 1;
    kids.push(page + ' 0 R');
    add(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (page + 1) +
        ' 0 R >>',
    );
    let contents = 'BT /F1 14 Tf 32 750 Td (' + marker + '-PAGE-' + i + ') Tj /F1 9 Tf\n';
    if (pages) {
      const [heading, ...lines] = pages[i - 1];
      contents =
        'BT /F1 11 Tf 54 728 Td (MOYE    /    READING GUIDE                                   ' +
        i +
        ' of ' +
        count +
        ') Tj\n';
      contents += '0 -60 Td /F1 23 Tf (' + heading + ') Tj\n/F1 12 Tf\n';
      for (const line of lines) contents += '0 -24 Td (' + line + ') Tj\n';
    }
    if (dense)
      for (let j = 1; j <= 58; j++)
        contents +=
          '0 -12 Td (Line ' +
          j +
          ' of this sample. This is a test paper with dense selectable text. All pages are included.) Tj\n';
    contents += 'ET\n';
    if (i === blank) contents = '0.4 0.2 1 rg 100 450 300 180 re f\n';
    add('<< /Length ' + contents.length + ' >>\nstream\n' + contents + 'endstream');
  }
  objects[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + count + ' >>';
  const offsets = [];
  let pdf = '%PDF-1.4\n';
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += i + 1 + ' 0 obj\n' + o + '\nendobj\n';
  });
  const start = pdf.length;
  pdf += 'xref\n0 ' + (offsets.length + 1) + '\n0000000000 65535 f \n';
  offsets.forEach((n) => (pdf += String(n).padStart(10, '0') + ' 00000 n \n'));
  pdf += 'trailer\n<< /Size ' + (offsets.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) };
}
