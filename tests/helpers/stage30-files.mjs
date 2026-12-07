export function syntheticPdf() {
  const draw = "0.05 0.25 0.65 rg 15 20 120 100 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 160] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${draw.length} >>\nstream\n${draw}endstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((text, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${text}\nendobj\n`;
    return offset;
  });
  const table = Buffer.byteLength(pdf);
  pdf += "xref\n0 5\n0000000000 65535 f \n" + offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(pdf + `trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n${table}\n%%EOF\n`);
}
