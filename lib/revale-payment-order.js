import { createHash } from 'node:crypto';
import { companyApprovalGuard } from './revale-employer-governance.js';
import { confirmedReportJoin } from './revale-transfer-reports.js';
import { paymentReference } from './revale-payment-reference.js';
import { problem } from './revale-employer.js';

// Only operations can provision this destination. Never accept payment instructions
// from the request, a workbook, the employer's reference or an uploaded receipt.
export function configuredDestination(env) {
  if (env.REVALE_MODE !== 'live' || env.VERCEL_ENV === 'preview') return null;
  let account;
  try { account = JSON.parse(env.REVALE_PAYMENT_ACCOUNT); } catch { return null; }
  if (account?.verified !== true) return null;
  const { treasury_id, bank, account_type, account_number, beneficiary, ruc } = account;
  if (![treasury_id, bank, account_type, account_number, beneficiary, ruc].every(
    s => typeof s==='string' && s.trim()===s && s.length>0 && s.length<=100 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s)
  )) return null;
  if (!/^[\p{L}\d .&'()-]{3,80}$/u.test(bank) || !['Corriente','Ahorros'].includes(account_type) ||
      !/^\d{6,24}$/.test(account_number) || /^0+$/.test(account_number) || !/^\d{10}001$/.test(ruc) ||
      !/^BENEFIZ S\.?A\.?$/i.test(beneficiary)) return null;
  return { treasury_id, bank, account_type, account_number, beneficiary, ruc };
}

// Re-evaluate in a single database snapshot on each request, including a fresh
// download. Pending evidence puts the order on hold. Only net bank cash reduces it.
export async function paymentOrder(sql,principal,id,env=process.env) {
  const config=configuredDestination(env);
  const [row]=await sql.query(`
    SELECT ${paymentReference()} AS reference, fb.external_reference AS concept,
      e.name AS employer,e.tax_id,bp.name AS program,fb.amount::float8 AS total,
      items.people,(fb.amount-paid.net)::float8 AS due,paid.net::float8 AS received,
      (e.active AND fb.status IN ('pending','received') AND fb.currency='USD'
       AND ca.status='approved' AND ${companyApprovalGuard('fb')}
       AND items.total=fb.amount AND items.all_pending AND paid.net>=0 AND paid.net<fb.amount) AS payable,
      EXISTS(SELECT 1 FROM revale.employer_transfer_reports t ${confirmedReportJoin}
        WHERE t.funding_batch_id=fb.id AND t.employer_id=fb.employer_id
          AND t.rejection IS NULL AND confirmed.id IS NULL) AS verifying,
      ${config ? `EXISTS(SELECT 1 FROM revale.treasury_bank_accounts ta WHERE ta.id=$3 AND ta.active AND ta.is_primary
        AND ta.currency='USD' AND ta.purpose='client_funds' AND ta.bank_name=$4 AND ta.account_number_last4=$5)` : 'false'} AS verified
    FROM revale.funding_batches fb
    JOIN revale.employers e ON e.id=fb.employer_id
    LEFT JOIN revale.benefit_programs bp ON bp.id=fb.program_id AND bp.employer_id=e.id
    LEFT JOIN revale.employer_funding_approvals ca ON ca.funding_batch_id=fb.id AND ca.employer_id=e.id
    CROSS JOIN LATERAL (SELECT count(*)::int AS people,sum(i.amount) AS total,bool_and(i.status='pending') AS all_pending
      FROM revale.funding_batch_items i WHERE i.funding_batch_id=fb.id) items
    CROSS JOIN LATERAL (SELECT
      COALESCE((SELECT sum(r.amount) FROM revale.employer_funding_receipts r WHERE r.funding_batch_id=fb.id AND r.status='confirmed'),0)
      -COALESCE((SELECT sum(r.amount) FROM revale.employer_funding_refunds r WHERE r.funding_batch_id=fb.id AND r.status='confirmed'),0) AS net) paid
    WHERE fb.employer_id=$1 AND fb.id=$2`,
    [principal.employerId,id,...(config?[config.treasury_id,config.bank,config.account_number.slice(-4)]:[])]);
  if(!row) throw problem(404,'Recarga no encontrada.');
  if(!row.payable) return {status:'unavailable'};
  if(row.verifying) return {status:'verifying'};
  if(!config || !row.verified) return {status:'unverified'};
  const {treasury_id,...destination}=config;
  const {payable,verifying,verified,...order}=row;
  const revision=createHash('sha256').update(JSON.stringify([id,order,config])).digest('hex');
  return {status:'ready',...order,destination,revision};
}

export async function sendPaymentOrder(res,order,revision,archived) {
  if(order.status!=='ready'||revision!==order.revision) {
    throw problem(409,order.status==='unverified'?'Cuenta bancaria pendiente de verificación. No transfieras todavía.':
      'La orden cambió o ya no está disponible. Actualiza la recarga antes de transferir.');
  }
  const { renderPaymentOrder } = await import('./revale-payment-pdf.js');
  const pdf=archived?.bytes||await renderPaymentOrder(order,{sample:order.demo===true});
  return res.status(200).setHeader('Cache-Control','private, no-store')
    .setHeader('X-Content-Type-Options','nosniff').setHeader('Content-Type','application/pdf')
    .setHeader('Content-Disposition',`attachment; filename="ReVale-Orden-${order.reference}.pdf"`).send(pdf);
}
