import { problem } from './revale-employer.js';

// Accept the FileReader base64 payload, never an external URL or filesystem path.
export function uploadBytes(file, allowCsv = false) {
  const content = file?.content;
  const ext = allowCsv ? /\.(xlsx|csv)$/i : /\.xlsx$/i;
  if (!ext.test(String(file?.name || '').trim()) || typeof content !== 'string' ||
      !content.length || content.length > 2666668 || content.length % 4 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(content)) {
    throw problem(400, 'Selecciona un archivo ' + (allowCsv ? 'CSV o ' : '') + 'Excel (.xlsx) de hasta 2 MB.');
  }
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > 2000000) throw problem(400, 'El archivo supera los 2 MB.');
  return bytes;
}

export async function loadWorkbook(bytes) {
  // Check the ZIP directory before giving the workbook to ExcelJS.
  let expanded = 0, entries = 0;
  for (let i = 0; i + 46 <= bytes.length; i++) {
    if (bytes.readUInt32LE(i) !== 0x02014b50) continue;
    expanded += bytes.readUInt32LE(i + 24);
    entries++;
  }
  if (!entries || entries > 250 || expanded > 12000000) {
    throw problem(400, 'El Excel es demasiado complejo o no es válido. Usa la plantilla de ReVale.');
  }
  const { default: ExcelJS } = await import('exceljs');
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes, { ignoreNodes: ['mergeCells', 'dataValidations', 'conditionalFormatting'] });
    return workbook;
  } catch {
    throw problem(400, 'No pudimos leer ese Excel. Usa un archivo .xlsx válido.');
  }
}
