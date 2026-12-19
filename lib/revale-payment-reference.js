// A database identity also covers historical requests and batches created outside the portal.
// Gaps after a rollback are intentional. Padding is a minimum, never a truncation.
export const paymentReferenceDDL = `ALTER TABLE revale.funding_batches ADD COLUMN IF NOT EXISTS payment_number bigint GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX IF NOT EXISTS funding_payment_number_unique ON revale.funding_batches(payment_number);`;
export const paymentReference = (alias='fb') => {
  const column = (alias ? alias+'.' : '')+'payment_number::text';
  return `('RV-'||lpad(${column},GREATEST(6,length(${column})),'0'))`;
};

export async function ensurePaymentReferences(sql){
  const [schema] = await sql.query(`SELECT to_regclass('revale.funding_payment_number_unique') IS NOT NULL AS ready`);
  if (!schema.ready) {
    for (const command of paymentReferenceDDL.split(';').filter(s=>s.trim())) await sql.query(command);
  }
}
