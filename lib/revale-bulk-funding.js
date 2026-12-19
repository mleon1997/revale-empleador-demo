import { createHash } from 'node:crypto';
import { employees, problem, requestFunding, MAX_BULK_ROWS } from './revale-employer.js';
import { loadWorkbook, uploadBytes } from './revale-spreadsheet.js';

const headings = ['Código ReVale', 'Identificación', 'Colaborador', 'Centro de costo', 'Monto (USD)'];
const nameOf = e => [e.first_name, e.last_name].filter(Boolean).join(' ').trim();
const codeOf = e => 'RV-' + e.enrollment_id;
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');

async function roster(sql, principal, options) {
  const program = String(options.program_id || '');
  const center = String(options.cost_center || '');
  if (!program || center.length > 80) throw problem(400, 'Selecciona un beneficio y revisa el centro de costo.');
  const people = (await employees(sql, principal.employerId, program))
    .filter(e => e.funding_ready && (!center || e.cost_center === center));
  if (!people.length) throw problem(409, 'No hay colaboradores habilitados para esta selección. Actualiza tu equipo.');
  return people;
}

export async function bonusTemplate(sql, principal, options) {
  const people = await roster(sql, principal, options);
  if (people.length > MAX_BULK_ROWS) throw problem(400, 'Selecciona un centro de costo con hasta 5.000 colaboradores.');
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.creator = 'ReVale Empresas';
  const sheet = book.addWorksheet('Bonos', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = headings.map((header, index) => ({ header, width: [22, 24, 44, 28, 20][index] }));
  sheet.autoFilter = 'A1:E' + (people.length + 1);
  for (const e of people) {
    // The file identifies the enrollment, never the account that will receive money.
    const row = sheet.addRow([codeOf(e), String(e.person_identification || ''), nameOf(e), e.cost_center, 0]);
    row.height = 21;
    row.getCell(2).numFmt = '@';
    const amount = row.getCell(5);
    amount.numFmt = '#,##0.00';
    amount.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4F8EB' } };
  }
  sheet.getRow(1).height = 28;
  sheet.getRow(1).eachCell((cell, col) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col === 5 ? 'FF126544' : 'FF29294B' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  sheet.dataValidations.add('E2:E' + (people.length + 1), {
    type: 'decimal', operator: 'between', formulae: [0, 1000000],
    showInputMessage: true, promptTitle: 'Bono en USD', prompt: 'Usa hasta dos decimales. Deja 0 para omitir a esta persona.',
    showErrorMessage: true, errorTitle: 'Monto inválido', error: 'Ingresa un valor entre 0 y 1.000.000.'
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}

function cents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const total = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return total <= 100000000 ? total : null;
}

// Preview and confirmation read the same file independently. No uploaded workbook is persisted.
async function prepare(sql, principal, body) {
  const reference = String(body.external_reference || '').trim();
  if (!reference || reference.length > 120) throw problem(400, 'Ingresa una referencia de hasta 120 caracteres.');
  const book = await loadWorkbook(uploadBytes(body.file));
  const sheet = book.worksheets[0];
  if (book.worksheets.length !== 1 || sheet.state !== 'visible' ||
      sheet.columnCount !== headings.length || headings.some((h, i) => sheet.getRow(1).getCell(i + 1).value !== h)) {
    throw problem(400, 'Usa la plantilla de bonos de ReVale con una sola hoja y conserva las cinco columnas originales.');
  }
  if (sheet.rowCount > MAX_BULK_ROWS + 1) throw problem(400, 'Incluye hasta 5.000 filas de colaboradores.');
  const people = await roster(sql, principal, body);
  const byCode = new Map(people.map(e => [codeOf(e), e]));
  const rows = [], errors = [], items = [], seen = new Map(), accounts = new Set();
  let total = 0, omitted = 0;
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    const values = headings.map((_, i) => row.getCell(i + 1).value);
    const error = message => errors.push({ row: number, message });
    if (values.every(v => v == null || v === '')) return;
    if (values.some(v => v != null && !['string','number'].includes(typeof v))) {
      return error('Usa solo valores. Reemplaza fórmulas, fechas y enlaces.');
    }
    const [code, identification, name, center, amount] = values;
    const value = cents(amount);
    if (value === null) return error('Ingresa entre 0 y 1.000.000 USD, sin separadores de miles y con hasta dos decimales.');
    if (value === 0) { omitted++; return; }
    if (row.hidden) return error('La fila tiene un monto y está oculta. Muéstrala o coloca 0.');
    const e = byCode.get(code);
    if (!e || String(identification ?? '') !== String(e.person_identification || '') ||
        name !== nameOf(e) || (center ?? '') !== e.cost_center) {
      return error('El colaborador no coincide con la plantilla o ya no está habilitado. Descarga una plantilla actualizada.');
    }
    if (seen.has(code)) return error('Colaborador repetido en la fila ' + seen.get(code) + '.');
    if (accounts.has(e.account_id)) return error('Esta cuenta ya tiene un bono en el archivo.');
    seen.set(code, number);
    accounts.add(e.account_id);
    total += value;
    rows.push({ row: number, name, center: e.cost_center, amount: value / 100, activated: e.access_status === 'activated' });
    items.push({ enrollment_id: e.enrollment_id, account_id: e.account_id, amount: value / 100 });
  });
  if (!items.length && !errors.length) throw problem(400, 'No hay bonos para solicitar. Ingresa al menos un monto mayor que cero.');
  const preview = { rows, errors, omitted, total: total / 100 };
  if (!errors.length) {
    preview.revision = digest([principal.employerId, principal.employerUserId, body.program_id, body.cost_center || '', reference, items, rows, omitted]);
  }
  return { preview, items, reference };
}

export async function previewBonuses(sql, principal, body) {
  return (await prepare(sql, principal, body)).preview;
}

export async function validatedBonuses(sql, principal, body) {
  const { preview, items, reference } = await prepare(sql, principal, body);
  if (preview.errors.length || !preview.revision || preview.revision !== body.revision) {
    throw problem(409, 'La carga cambió. Vuelve a revisar el archivo antes de solicitar la aprobación.');
  }
  return { preview, items, reference };
}

export async function submitBonuses(sql, principal, body) {
  const { preview, items, reference } = await validatedBonuses(sql, principal, body);
  // Stable across retries, reordering and changes to zero rows. A new period needs a new reference.
  const amounts = items.map(i => [i.enrollment_id, i.amount]).sort((a, b) => a[0].localeCompare(b[0]));
  return requestFunding(sql, principal, {
    request_id: 'xlsx_' + digest([body.program_id, reference, amounts]),
    program_id: body.program_id, external_reference: reference, items, expected_employee_count: items.length
  }, { omitted: preview.omitted });
}
