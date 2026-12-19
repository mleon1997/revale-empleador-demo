import { billingFromPerson } from "../lib/revale-billing.js";
import { assertSameOrigin } from '../lib/revale-security.js';
import { financialResponse } from '../lib/revale-financial-transaction.js';
import {
  getSql,
  createCharge,
  getCharge,
  confirmCharge,
  listMerchantTransactions,
  reverseCharge,
  matchInvoice
} from "../lib/revale-db.js";
import { getMerchantPrincipal, getEmployeePrincipal, roleAllowed } from "../lib/revale-auth.js";
import { emitAndPostAccountingEvent } from "../lib/revale-accounting.js";
import {
  ensureSettlementTaxSchema,
  ensureFeeInvoiceForSettlement,
  getSettlementTaxDocuments,
  reportMerchantWithholding,
  ensureFeeCreditNoteForReversal
} from "../lib/revale-settlement-tax.js";


async function postReversalAccounting(sql, tx, result) {
  // A retry after a later settlement close must not reinterpret the original
  // reversal as a second, post-close accounting event.
  if(result.idempotent){
    const [posted]=await sql.query("SELECT id FROM revale.accounting_events WHERE source_type='transaction' AND source_id=$1 AND event_key IN ('reversed','reversed_post_close') AND status='posted' LIMIT 1",[tx]);
    if(posted)return {posting:{code:'ok',idempotent:true}};
  }
  const [ctx] = await sql.query(
    `SELECT
       t.merchant_id,t.location_id,t.person_id,t.account_id,t.program_id,t.amount::float8 AS amount,
       bp.employer_id,
       settled.settlement_id,settled.settlement_status,settled.settlement_metadata
     FROM revale.transactions t
     LEFT JOIN revale.benefit_programs bp ON bp.id=t.program_id
     LEFT JOIN LATERAL (
       SELECT s.id AS settlement_id,s.status AS settlement_status,s.metadata AS settlement_metadata
       FROM revale.settlement_items si
       JOIN revale.settlements s ON s.id=si.settlement_id
       WHERE si.transaction_id=t.id AND si.item_type='consumption'
       ORDER BY s.period_end DESC
       LIMIT 1
     ) settled ON true
     WHERE t.id=$1
     LIMIT 1`,
    [tx]
  );
  if(!ctx) return null;

  const amount=Math.round((Number(result.amount||ctx.amount||0)+Number.EPSILON)*100)/100;
  const isPostClose=Boolean(ctx.settlement_id)&&["closed","failed","paid","reconciled","cancelled"].includes(ctx.settlement_status);
  if(isPostClose){
    const discountRate=Number(ctx.settlement_metadata?.discount_rate||0);
    const taxRate=Number(ctx.settlement_metadata?.tax_rate||0);
    const [refundable]=await sql.query(`SELECT
      (s.gross_amount-s.adjustment_amount-COALESCE(SUM(e.amount),0))::float8 AS principal,
      (s.fee_amount-COALESCE(SUM((e.payload->>'fee_reversal')::numeric),0))::float8 AS fee,
      (s.tax_amount-COALESCE(SUM((e.payload->>'tax_reversal')::numeric),0))::float8 AS tax
      FROM revale.settlements s LEFT JOIN revale.accounting_events e ON e.settlement_id=s.id
        AND e.event_type='settled_redemption_reversed' AND e.status='posted'
      WHERE s.id=$1 GROUP BY s.id`,[ctx.settlement_id]);
    const round=value=>Math.round((Number(value)+Number.EPSILON)*100)/100;
    const last=round(amount)>=round(refundable.principal);
    const feeReversal=round(Math.max(0,Math.min(refundable.fee,last?refundable.fee:round(amount*discountRate))));
    const taxReversal=round(Math.max(0,Math.min(refundable.tax,last?refundable.tax:round(feeReversal*taxRate))));
    const merchantRecovery=Math.round((amount-feeReversal-taxReversal+Number.EPSILON)*100)/100;
    const posting=await emitAndPostAccountingEvent(sql,{
      eventType:"settled_redemption_reversed",
      sourceType:"transaction",
      sourceId:tx,
      eventKey:"reversed_post_close",
      amount,
      merchantId:ctx.merchant_id,
      employerId:ctx.employer_id||null,
      personId:ctx.person_id||null,
      benefitAccountId:ctx.account_id||null,
      settlementId:ctx.settlement_id,
      transactionId:tx,
      payload:{
        program_id:ctx.program_id||null,
        location_id:ctx.location_id||null,
        settlement_status:ctx.settlement_status,
        discount_rate:discountRate,
        tax_rate:taxRate,
        fee_reversal:feeReversal,
        tax_reversal:taxReversal,
        merchant_recovery:merchantRecovery,
        balance_after:result.newBalance
      }
    });

    const fiscalCorrection=await ensureFeeCreditNoteForReversal(sql,{
      settlementId:ctx.settlement_id,
      merchantId:ctx.merchant_id,
      transactionId:tx,
      feeReversal,
      taxReversal,
      reason:"Reverso de consumo "+tx
    });

    if(fiscalCorrection?.creditNote && !fiscalCorrection.idempotent){
      await sql.query(
        `INSERT INTO revale.audit_events (
           merchant_id,actor_type,actor_id,action,resource_type,resource_id,metadata
         ) VALUES ($1,'system',$2,'fee_credit_note.pending','merchant_fee_credit_note',$3,$4::jsonb)`,
        [
          ctx.merchant_id,
          "merchant_reversal",
          fiscalCorrection.creditNote.id,
          JSON.stringify({
            settlementId:ctx.settlement_id,
            transactionId:tx,
            subtotal:fiscalCorrection.creditNote.subtotal,
            vatAmount:fiscalCorrection.creditNote.vat_amount,
            totalAmount:fiscalCorrection.creditNote.total_amount
          })
        ]
      );
    }

    await sql.query(
      `INSERT INTO revale.settlement_items (
         settlement_id,transaction_id,item_type,amount,metadata
       ) VALUES (
         $1,$2,'reversal',$3,
         jsonb_build_object(
           'post_close',true,
           'processed_at',now(),
           'merchant_recovery',$4::numeric,
           'fee_reversal',$5::numeric,
           'tax_reversal',$6::numeric
         )
       )
       ON CONFLICT (transaction_id,item_type) WHERE transaction_id IS NOT NULL DO NOTHING`,
      [ctx.settlement_id,tx,-amount,merchantRecovery,feeReversal,taxReversal]
    );

    if(["closed","failed"].includes(ctx.settlement_status)&&merchantRecovery>0){
      const adjustmentId="adj_rev_"+String(tx).replace(/[^a-z0-9_]/gi,"_");
      await sql.query(
        `INSERT INTO revale.settlement_adjustments (
           id,settlement_id,merchant_id,adjustment_type,source_type,source_id,
           amount,currency,reason,metadata,created_by
         ) VALUES (
           $1,$2,$3,'post_close_reversal','transaction',$4,$5,'USD',
           'Reverso posterior al cierre antes del pago',
           jsonb_build_object('gross_amount',$6::numeric,'fee_reversal',$7::numeric,'tax_reversal',$8::numeric),
           $9
         )
         ON CONFLICT (settlement_id,source_type,source_id,adjustment_type) DO NOTHING`,
        [
          adjustmentId,ctx.settlement_id,ctx.merchant_id,tx,-merchantRecovery,
          amount,feeReversal,taxReversal,"merchant_reversal"
        ]
      );

      const [remaining]=await sql.query(
        `SELECT
           s.net_amount::float8 AS net_amount,
           COALESCE(SUM(sa.amount),0)::float8 AS adjustments,
           (s.net_amount+COALESCE(SUM(sa.amount),0))::float8 AS transfer_amount
         FROM revale.settlements s
         LEFT JOIN revale.settlement_adjustments sa ON sa.settlement_id=s.id
         WHERE s.id=$1
         GROUP BY s.id,s.net_amount`,
        [ctx.settlement_id]
      );
      if(Number(remaining?.transfer_amount||0)<=0){
        await sql.query(
          `UPDATE revale.settlements
           SET status='cancelled',
               metadata=metadata||jsonb_build_object('cancelled_reason','post_close_reversal'),
               updated_at=now()
           WHERE id=$1 AND status IN ('closed','failed')`,
          [ctx.settlement_id]
        );
        await sql.query(
          `INSERT INTO revale.settlement_events (settlement_id,event_type,actor_id,payload)
           VALUES ($1,'cancelled',$2,jsonb_build_object('reason','post_close_reversal','transaction_id',$3::text))
          `,
          [ctx.settlement_id,"merchant_reversal",tx]
        );
      }
    }
    return posting;
  }

  return emitAndPostAccountingEvent(sql,{
    eventType:"redemption_reversed",
    sourceType:"transaction",
    sourceId:tx,
    eventKey:"reversed",
    amount,
    merchantId:ctx.merchant_id,
    employerId:ctx.employer_id||null,
    personId:ctx.person_id||null,
    benefitAccountId:ctx.account_id||null,
    transactionId:tx,
    payload:{
      program_id:ctx.program_id||null,
      location_id:ctx.location_id||null,
      balance_after:result.newBalance
    }
  });
}

async function getMerchantConfig(sql, slug = "el-hornero") {
  const [merchant] = await sql`
    SELECT
      id,
      name,
      slug,
      logo_url,
      brand_primary,
      brand_secondary,
      metadata
    FROM revale.merchants
    WHERE slug = ${slug}
      AND active = true
    LIMIT 1
  `;

  if (!merchant) return null;

  const locations = await sql`
    SELECT
      id,
      name,
      slug,
      metadata
    FROM revale.merchant_locations
    WHERE merchant_id = ${merchant.id}
      AND active = true
    ORDER BY name
  `;

  return {
    id: merchant.id,
    name: merchant.name,
    slug: merchant.slug,
    logoUrl: merchant.logo_url || null,
    brandPrimary: merchant.brand_primary || "#51C878",
    brandSecondary: merchant.brand_secondary || "#29294B",
    shortName: merchant.metadata?.short_name || merchant.name,
    locations: locations.map((location) => ({
      id: location.id,
      name: location.name,
      slug: location.slug,
      terminal: location.metadata?.demo_terminal || "Caja 01"
    }))
  };
}

function json(res, code, body) {
  res
    .status(code)
    .setHeader("Content-Type", "application/json; charset=utf-8")
    .setHeader("Cache-Control", "no-store")
    .json(body);
}

export function createRedemptionHandler({ database = getSql, merchantSession = getMerchantPrincipal, employeeSession = getEmployeePrincipal } = {}) {
return async function handler(req, res, transaction) {
  const action = (req.query && req.query.action) || "";

  try {
    if (['persons', 'balance'].includes(action)) {
      return json(res, 410, { ok: false, error: 'Consulta retirada. Utiliza el portal autenticado de ReVale.' });
    }
    assertSameOrigin(req);
    const sql = transaction || await database();

    const protectedActions = new Set([
      "branch-requests","request-branch",
      "merchant-users","invite-user","update-user",
      "bank-account","request-bank-account","merchant-terms","merchant-settlements","settlement-detail","report-withholding",
      "reversal-requests","request-reversal","resolve-reversal",
      "transactions","reverse","consumption-document","invoice-gaps","invoice-match","create","status","invoice-recipient"
    ]);
    let principal = null;
    if (protectedActions.has(action)) {
      principal = await merchantSession(sql, req);
      if (!principal) {
        return json(res, 401, { ok: false, error: "Sesión requerida" });
      }
    }

    const ownTransaction = async (tx) => {
      const [row] = await sql.query(
        `SELECT id, merchant_id, location_id FROM revale.transactions
         WHERE id=$1 AND merchant_id=$2
           AND ($3::text IS NULL OR location_id=$3) LIMIT 1`,
        [String(tx || ''), principal.merchantId, principal.role === 'admin' ? null : principal.locationId || '__none__']);
      return row;
    };

    const requireRoles = (roles) => {
      if (!roleAllowed(principal, roles)) {
        json(res, 403, { ok: false, error: "No tienes permisos para esta acción" });
        return false;
      }
      return true;
    };

    if (["merchant-settlements","settlement-detail","report-withholding","reverse","resolve-reversal"].includes(action)) {
      await ensureSettlementTaxSchema(sql);
    }
    if(req.method==='POST'&&['reverse','resolve-reversal','report-withholding'].includes(action)&&!sql.inTransaction){
      return await financialResponse(sql,res,(tx,buffer)=>handler(req,buffer,tx));
    }

    if (req.method === "GET" && action === "merchant-config") {
      const slug = String(req.query?.merchant || "el-hornero");
      const config = await getMerchantConfig(sql, slug);
      if (!config) return json(res, 404, { ok: false, error: "Comercio no encontrado" });
      return json(res, 200, { ok: true, merchant: config });
    }

    if (req.method === "GET" && action === "branch-requests") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const rows = await sql`
        SELECT id, merchant_id, requested_by, name, address, requested_terminals, status, created_at, reviewed_at
        FROM revale.merchant_location_requests
        WHERE merchant_id = ${merchantId}
        ORDER BY created_at DESC
        LIMIT 50
      `;
      return json(res, 200, { ok: true, requests: rows });
    }

    if (req.method === "POST" && action === "request-branch") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const requestedBy = String(req.body?.requested_by || "Gerencia").slice(0, 120);
      const name = String(req.body?.name || "").trim().slice(0, 120);
      const address = String(req.body?.address || "").trim().slice(0, 240);
      const requestedTerminals = Math.max(1, Math.min(Number(req.body?.requested_terminals || 1), 50));
      if (!name) return json(res, 400, { ok: false, error: "Ingresa el nombre de la sucursal" });
      const [row] = await sql`
        INSERT INTO revale.merchant_location_requests (merchant_id, requested_by, name, address, requested_terminals)
        VALUES (${merchantId}, ${requestedBy}, ${name}, ${address || null}, ${requestedTerminals})
        RETURNING id, merchant_id, requested_by, name, address, requested_terminals, status, created_at
      `;
      return json(res, 200, { ok: true, request: row });
    }

    if (req.method === "GET" && action === "merchant-users") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const rows = await sql`
        SELECT
          mu.id,
          mu.merchant_id,
          mu.location_id,
          mu.display_name,
          mu.email,
          mu.role,
          mu.active,
          mu.invite_status,
          mu.created_at,
          mu.updated_at,
          mu.last_login_at,
          ml.name AS location_name
        FROM revale.merchant_users mu
        LEFT JOIN revale.merchant_locations ml ON ml.id = mu.location_id
        WHERE mu.merchant_id = ${merchantId}
        ORDER BY
          CASE mu.role WHEN 'admin' THEN 1 WHEN 'supervisor' THEN 2 ELSE 3 END,
          mu.display_name
      `;
      return json(res, 200, { ok: true, users: rows });
    }

    if (req.method === "POST" && action === "invite-user") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const displayName = String(req.body?.display_name || "").trim().slice(0, 120);
      const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 180);
      const role = String(req.body?.role || "cashier");
      const locationId = req.body?.location_id ? String(req.body.location_id) : null;
      if (!displayName) return json(res, 400, { ok: false, error: "Ingresa el nombre del usuario" });
      if (!email || !email.includes("@")) return json(res, 400, { ok: false, error: "Ingresa un correo válido" });
      if (!["cashier","supervisor","admin"].includes(role)) return json(res, 400, { ok: false, error: "Rol inválido" });
      if (role !== "admin" && !locationId) return json(res, 400, { ok: false, error: "Selecciona una sucursal" });

      const branchToCheck = locationId;
      if (branchToCheck) {
        const [branch] = await sql.query('SELECT id FROM revale.merchant_locations WHERE id=$1 AND merchant_id=$2 AND active=true',[branchToCheck,merchantId]);
        if (!branch) return json(res,400,{ok:false,error:'Sucursal no disponible para este comercio.'});
      }

      const userId = "merchant_user_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2,8);
      try {
        const [row] = await sql`
          INSERT INTO revale.merchant_users (
            id, merchant_id, location_id, display_name, email, role, active, invite_status, updated_at
          )
          VALUES (
            ${userId}, ${merchantId}, ${role === "admin" ? null : locationId}, ${displayName}, ${email}, ${role}, true, 'pending', now()
          )
          RETURNING id, merchant_id, location_id, display_name, email, role, active, invite_status, created_at, updated_at
        `;
        return json(res, 200, { ok: true, user: row });
      } catch (error) {
        if (String(error?.message || "").toLowerCase().includes("merchant_users_email_unique")) {
          return json(res, 409, { ok: false, error: "Ese correo ya tiene acceso a ReVale" });
        }
        throw error;
      }
    }

    if (req.method === "POST" && action === "update-user") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const userId = String(req.body?.user_id || "");
      const active = typeof req.body?.active === "boolean" ? req.body.active : null;
      const role = req.body?.role ? String(req.body.role) : null;
      const locationId = Object.prototype.hasOwnProperty.call(req.body || {}, "location_id")
        ? (req.body.location_id ? String(req.body.location_id) : null)
        : undefined;
      if (!userId) return json(res, 400, { ok: false, error: "Usuario inválido" });
      if (role && !["cashier","supervisor","admin"].includes(role)) return json(res, 400, { ok: false, error: "Rol inválido" });

      const [existing] = await sql`
        SELECT id, role, location_id, active
        FROM revale.merchant_users
        WHERE id = ${userId} AND merchant_id = ${merchantId}
        LIMIT 1
      `;
      if (!existing) return json(res, 404, { ok: false, error: "Usuario no encontrado" });

      const nextRole = role || existing.role;
      const nextLocation = nextRole === "admin"
        ? null
        : (locationId === undefined ? existing.location_id : locationId);
      if (nextRole !== "admin" && !nextLocation) {
        return json(res, 400, { ok: false, error: "Caja y Supervisor requieren una sucursal" });
      }

      const branchToCheck = nextLocation;
      if (branchToCheck) {
        const [branch] = await sql.query('SELECT id FROM revale.merchant_locations WHERE id=$1 AND merchant_id=$2 AND active=true',[branchToCheck,merchantId]);
        if (!branch) return json(res,400,{ok:false,error:'Sucursal no disponible para este comercio.'});
      }

      const [row] = await sql`
        UPDATE revale.merchant_users
        SET
          role = ${nextRole},
          location_id = ${nextLocation},
          active = COALESCE(${active}, active),
          updated_at = now()
        WHERE id = ${userId} AND merchant_id = ${merchantId}
        RETURNING id, merchant_id, location_id, display_name, email, role, active, invite_status, created_at, updated_at
      `;
      return json(res, 200, { ok: true, user: row });
    }

    if (req.method === "GET" && action === "bank-account") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const [verified] = await sql`
        SELECT id, merchant_id, bank_name, account_type, account_number, holder_name, holder_identification, status, requested_by, verified_by, verified_at, created_at, updated_at
        FROM revale.merchant_bank_accounts
        WHERE merchant_id = ${merchantId} AND status = 'verified'
        ORDER BY verified_at DESC NULLS LAST, created_at DESC
        LIMIT 1
      `;
      const [request] = await sql`
        SELECT id, merchant_id, bank_name, account_type, account_number, holder_name, holder_identification, requested_by, status, reviewed_by, reviewed_at, rejection_reason, created_at, updated_at
        FROM revale.merchant_bank_account_requests
        WHERE merchant_id = ${merchantId}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const mask = (value) => {
        const s = String(value || "");
        if (!s) return null;
        return "•••• " + s.slice(-4);
      };
      return json(res, 200, {
        ok: true,
        verified: verified ? { ...verified, account_number_masked: mask(verified.account_number), account_number: undefined } : null,
        request: request ? { ...request, account_number_masked: mask(request.account_number), account_number: undefined } : null
      });
    }

    if (req.method === "POST" && action === "request-bank-account") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const bankName = String(req.body?.bank_name || "").trim().slice(0, 120);
      const accountType = String(req.body?.account_type || "").trim().slice(0, 60);
      const accountNumber = String(req.body?.account_number || "").replace(/\s+/g, "").slice(0, 60);
      const holderName = String(req.body?.holder_name || "").trim().slice(0, 160);
      const holderIdentification = String(req.body?.holder_identification || "").replace(/\s+/g, "").slice(0, 40);
      const requestedBy = String(req.body?.requested_by || "Gerencia").trim().slice(0, 120);
      if (!bankName || !accountType || !accountNumber || !holderName || !holderIdentification) {
        return json(res, 400, { ok: false, error: "Completa todos los datos bancarios" });
      }

      const [pending] = await sql`
        SELECT id
        FROM revale.merchant_bank_account_requests
        WHERE merchant_id = ${merchantId} AND status='pending'
        LIMIT 1
      `;
      if (pending) return json(res, 409, { ok: false, error: "Ya existe una cuenta pendiente de verificación" });

      const [row] = await sql`
        INSERT INTO revale.merchant_bank_account_requests (
          merchant_id, bank_name, account_type, account_number, holder_name, holder_identification, requested_by
        )
        VALUES (
          ${merchantId}, ${bankName}, ${accountType}, ${accountNumber}, ${holderName}, ${holderIdentification}, ${requestedBy}
        )
        RETURNING id, merchant_id, bank_name, account_type, holder_name, holder_identification, requested_by, status, created_at
      `;
      return json(res, 200, { ok: true, request: row });
    }

    if (req.method === "GET" && action === "merchant-terms") {
      const merchantId = principal.merchantId;
      const [row] = await sql`
        SELECT
          id,
          merchant_id,
          discount_rate::float8 AS discount_rate,
          tax_rate::float8 AS tax_rate,
          settlement_frequency,
          settlement_weekday,
          effective_from,
          effective_until
        FROM revale.merchant_terms
        WHERE merchant_id = ${merchantId}
          AND active = true
          AND effective_from <= CURRENT_DATE
          AND (effective_until IS NULL OR effective_until >= CURRENT_DATE)
        ORDER BY effective_from DESC, id DESC
        LIMIT 1
      `;
      if (!row) return json(res, 404, { ok: false, error: "Condiciones comerciales no configuradas" });
      return json(res, 200, { ok: true, terms: row });
    }

    if (req.method === "GET" && action === "merchant-settlements") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const rows = await sql`
        SELECT
          s.id,s.period_start,s.period_end,
          s.gross_amount::float8 AS gross_amount,
          s.adjustment_amount::float8 AS adjustment_amount,
          s.fee_amount::float8 AS fee_amount,
          s.tax_amount::float8 AS tax_amount,
          s.net_amount::float8 AS net_amount,
          COALESCE(sa.adjustment_total,0)::float8 AS payout_adjustment_amount,
          (s.net_amount+COALESCE(sa.adjustment_total,0))::float8 AS transfer_amount,
          COALESCE(wh.pending_count,0)::int AS pending_withholdings,
          COALESCE(wh.verified_total,0)::float8 AS verified_withholding_amount,
          fi.id AS fee_invoice_id,fi.invoice_number,fi.status AS fee_invoice_status,
          fi.total_amount::float8 AS fee_invoice_total,
          s.currency,s.status,s.closed_at,s.scheduled_at,s.paid_at,s.payout_reference,
          mba.bank_name,mba.account_type,
          CASE WHEN mba.account_number IS NULL THEN NULL ELSE '•••• '||right(mba.account_number,4) END AS account_number_masked,
          lp.attempt_no,lp.status AS payout_status,lp.failure_reason,
          lp.amount::float8 AS payout_amount,
          rec.status AS reconciliation_status,rec.bank_reference AS reconciliation_reference
        FROM revale.settlements s
        LEFT JOIN revale.merchant_bank_accounts mba ON mba.id=s.bank_account_id
        LEFT JOIN revale.merchant_fee_invoices fi ON fi.settlement_id=s.id
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(amount),0) AS adjustment_total
          FROM revale.settlement_adjustments
          WHERE settlement_id=s.id
        ) sa ON true
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) FILTER (WHERE status='reported') AS pending_count,
            COALESCE(SUM(total_amount) FILTER (WHERE status='verified'),0) AS verified_total
          FROM revale.merchant_withholdings
          WHERE settlement_id=s.id
        ) wh ON true
        LEFT JOIN LATERAL (
          SELECT attempt_no,status,failure_reason,amount
          FROM revale.settlement_payouts
          WHERE settlement_id=s.id
          ORDER BY attempt_no DESC
          LIMIT 1
        ) lp ON true
        LEFT JOIN LATERAL (
          SELECT status,bank_reference
          FROM revale.settlement_reconciliations
          WHERE settlement_id=s.id
          ORDER BY updated_at DESC
          LIMIT 1
        ) rec ON true
        WHERE s.merchant_id=${merchantId}
        ORDER BY s.period_end DESC
        LIMIT 100
      `;
      return json(res,200,{ok:true,settlements:rows});
    }

    if (req.method === "GET" && action === "settlement-detail") {
      if (!requireRoles(["admin"])) return;
      const merchantId = principal.merchantId;
      const settlementId = String(req.query?.id || "");
      const [settlement] = await sql`
        SELECT
          s.id,s.period_start,s.period_end,
          s.gross_amount::float8 AS gross_amount,
          s.adjustment_amount::float8 AS adjustment_amount,
          s.fee_amount::float8 AS fee_amount,
          s.tax_amount::float8 AS tax_amount,
          s.net_amount::float8 AS net_amount,
          s.currency,s.status,s.closed_at,s.scheduled_at,s.paid_at,s.payout_reference,
          s.metadata,
          lp.amount::float8 AS payout_amount,lp.status AS payout_status,
          rec.status AS reconciliation_status,rec.bank_reference AS reconciliation_reference,
          rec.bank_posted_on,rec.bank_amount::float8 AS reconciliation_bank_amount,
          rec.difference_amount::float8 AS reconciliation_difference_amount,
          mba.bank_name,mba.account_type,
          CASE WHEN mba.account_number IS NULL THEN NULL ELSE '•••• '||right(mba.account_number,4) END AS account_number_masked
        FROM revale.settlements s
        LEFT JOIN revale.merchant_bank_accounts mba ON mba.id=s.bank_account_id
        LEFT JOIN LATERAL (
          SELECT amount,status
          FROM revale.settlement_payouts
          WHERE settlement_id=s.id
          ORDER BY attempt_no DESC
          LIMIT 1
        ) lp ON true
        LEFT JOIN LATERAL (
          SELECT status,bank_reference,bank_posted_on,bank_amount,difference_amount
          FROM revale.settlement_reconciliations
          WHERE settlement_id=s.id
          ORDER BY updated_at DESC
          LIMIT 1
        ) rec ON true
        WHERE s.id=${settlementId} AND s.merchant_id=${merchantId}
        LIMIT 1
      `;
      if(!settlement) return json(res,404,{ok:false,error:"Liquidación no encontrada"});
      const items = await sql`
        SELECT si.id,si.transaction_id,si.item_type,si.amount::float8 AS amount,si.metadata,si.created_at,
               t.reference,t.location_id,ml.name AS location_name
        FROM revale.settlement_items si
        LEFT JOIN revale.transactions t ON t.id=si.transaction_id
        LEFT JOIN revale.merchant_locations ml ON ml.id=t.location_id
        WHERE si.settlement_id=${settlementId}
        ORDER BY si.id
      `;
      const events = await sql`
        SELECT event_type,actor_id,payload,created_at
        FROM revale.settlement_events
        WHERE settlement_id=${settlementId}
        ORDER BY created_at
      `;
      await ensureFeeInvoiceForSettlement(sql,settlementId);
      const taxDocuments=await getSettlementTaxDocuments(sql,settlementId,merchantId);
      const payoutAdjustmentAmount=(taxDocuments.adjustments||[]).reduce((sum,x)=>sum+Number(x.amount||0),0);
      settlement.payout_adjustment_amount=Math.round((payoutAdjustmentAmount+Number.EPSILON)*100)/100;
      settlement.transfer_amount=Math.round((Number(settlement.net_amount||0)+payoutAdjustmentAmount+Number.EPSILON)*100)/100;
      return json(res,200,{ok:true,settlement,items,events,taxDocuments});
    }

    if (req.method === "POST" && action === "report-withholding") {
      if (!requireRoles(["admin"])) return;
      const merchantId=principal.merchantId;
      const settlementId=String(req.body?.settlement_id||"");
      const result=await reportMerchantWithholding(sql,{
        settlementId,
        merchantId,
        documentNumber:req.body?.document_number,
        authorizationNumber:req.body?.authorization_number,
        issuedOn:req.body?.issued_on,
        incomeTaxAmount:req.body?.income_tax_amount,
        vatWithheldAmount:req.body?.vat_withheld_amount,
        reportedBy:principal.displayName||principal.merchantUserId||"Gerencia"
      });
      if(result.code!=="ok"){
        const messages={
          not_found:"Liquidación o factura ReVale no encontrada",
          payout_locked:"La liquidación ya está programada o pagada; contacta a ReVale para registrar esta retención",
          invoice_not_issued:"ReVale aún no ha emitido la factura de comisión de esta liquidación",
          credit_note_exists:"Existe una nota de crédito asociada a esta factura; la retención debe resolverse con Finanzas ReVale",
          document_required:"Ingresa el número del comprobante de retención",
          date_required:"Ingresa la fecha de emisión",
          invalid_amount:"Ingresa un valor de retención válido",
          income_tax_exceeds_base:"La retención de renta supera la base de la factura ReVale",
          vat_exceeds_tax:"La retención de IVA supera el IVA de la factura ReVale",
          withholding_exceeds_invoice:"La retención total supera el valor de la factura ReVale",
          already_reported:"Ya existe una retención pendiente o verificada para esta factura",
          duplicate_document:"Ese comprobante de retención ya fue registrado"
        };
        return json(res,409,{ok:false,error:messages[result.code]||"No se pudo registrar la retención",detail:result});
      }
      await sql.query(
        `INSERT INTO revale.audit_events (
           merchant_id,actor_type,actor_id,action,resource_type,resource_id,metadata
         ) VALUES ($1,'merchant_user',$2,'withholding.reported','merchant_withholding',$3,$4::jsonb)`,
        [
          merchantId,
          principal.merchantUserId||principal.displayName||null,
          result.withholding.id,
          JSON.stringify({settlementId,totalAmount:result.withholding.total_amount,documentNumber:result.withholding.document_number})
        ]
      );
      return json(res,200,{ok:true,withholding:result.withholding});
    }

    if (req.method === "GET" && action === "health") {
      await sql.query('SELECT 1');
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && action === "reversal-requests") {
      if (!requireRoles(["supervisor","admin"])) return;
      const merchantId = principal.merchantId;
      const locationId = principal.role === "admin" ? null : principal.locationId;
      const rows = await sql`
        SELECT
          rr.id,
          rr.transaction_id,
          rr.merchant_id,
          rr.location_id,
          rr.requested_by,
          rr.reason,
          rr.note,
          rr.status,
          rr.reviewed_by,
          rr.reviewed_at,
          rr.created_at,
          tr.amount::float8 AS amount,
          tr.reference,
          tr.status AS transaction_status,
          ml.name AS location_name
        FROM revale.reversal_requests rr
        JOIN revale.transactions tr ON tr.id = rr.transaction_id
        LEFT JOIN revale.merchant_locations ml ON ml.id = rr.location_id
        WHERE rr.merchant_id = ${merchantId}
          AND (${locationId}::text IS NULL OR rr.location_id = ${locationId})
        ORDER BY rr.created_at DESC
        LIMIT 100
      `;
      return json(res, 200, { ok: true, requests: rows });
    }

    if (req.method === "POST" && action === "request-reversal") {
      const tx = String(req.body?.tx || "");
      if (!requireRoles(["cashier","supervisor"])) return;
      const merchantId = principal.merchantId;
      const locationId = principal.locationId;
      const requestedBy = principal.displayName;
      const reason = String(req.body?.reason || "").trim().slice(0, 120);
      const note = String(req.body?.note || "").trim().slice(0, 500);
      if (!tx || !reason) return json(res, 400, { ok: false, error: "Selecciona un motivo" });

      const [tr] = await sql`
        SELECT id, status, merchant_id, location_id
        FROM revale.transactions
        WHERE id = ${tx} AND merchant_id = ${merchantId}
          AND location_id = ${locationId}
        LIMIT 1
      `;
      if (!tr) return json(res, 404, { ok: false, error: "Transacción no encontrada" });
      if (tr.status !== "approved") return json(res, 409, { ok: false, error: "Solo se puede solicitar reverso de una transacción aprobada" });

      try {
        const [row] = await sql`
          INSERT INTO revale.reversal_requests (
            transaction_id, merchant_id, location_id, requested_by, reason, note
          )
          VALUES (
            ${tx}, ${merchantId}, ${tr.location_id || locationId}, ${requestedBy}, ${reason}, ${note || null}
          )
          RETURNING id, transaction_id, merchant_id, location_id, requested_by, reason, note, status, created_at
        `;
        await sql`
          INSERT INTO revale.transaction_events (transaction_id, event_type, payload)
          VALUES (
            ${tx},
            'reversal_requested',
            jsonb_build_object('requested_by',${requestedBy},'reason',${reason},'note',${note || null})
          )
        `;
        return json(res, 200, { ok: true, request: row });
      } catch (error) {
        if (String(error?.message || "").includes("reversal_requests_one_pending_per_tx")) {
          return json(res, 409, { ok: false, error: "Ya existe una solicitud de reverso pendiente para esta transacción" });
        }
        throw error;
      }
    }

    if (req.method === "POST" && action === "resolve-reversal") {
      if (!requireRoles(["supervisor","admin"])) return;
      const requestId = Number(req.body?.request_id || 0);
      const decision = String(req.body?.decision || "");
      const reviewedBy = principal.displayName;
      if (!requestId || !["approve","reject"].includes(decision)) {
        return json(res, 400, { ok: false, error: "Solicitud inválida" });
      }
      const [request] = await sql`
        SELECT *
        FROM revale.reversal_requests
        WHERE id = ${requestId} AND status = 'pending'
          AND merchant_id = ${principal.merchantId}
          AND (${principal.role === 'admin' ? null : principal.locationId || '__none__'}::text IS NULL OR location_id = ${principal.locationId})
        LIMIT 1
      `;
      if (!request) return json(res, 404, { ok: false, error: "Solicitud no encontrada o ya resuelta" });

      if (decision === "reject") {
        const [row] = await sql`
          UPDATE revale.reversal_requests
          SET status='rejected', reviewed_by=${reviewedBy}, reviewed_at=now()
          WHERE id=${requestId}
          RETURNING *
        `;
        await sql`
          INSERT INTO revale.transaction_events (transaction_id,event_type,payload)
          VALUES (
            ${request.transaction_id},
            'reversal_rejected',
            jsonb_build_object('reviewed_by',${reviewedBy},'request_id',${requestId})
          )
        `;
        return json(res, 200, { ok: true, request: row });
      }

      const result = await reverseCharge(
        sql,
        request.transaction_id,
        request.reason,
        request.note || "",
        reviewedBy,
        principal
      );
      if (result.code !== "ok") {
        return json(res, 409, {
          ok: false,
          error: result.code==="payout_in_progress"
            ? "El pago de esta liquidación ya está programado. Finanzas debe marcarlo como fallido antes de reversar."
            : "La transacción ya no puede reversarse",
          status: result.status,
          settlementId: result.settlementId||null
        });
      }
      await postReversalAccounting(sql,request.transaction_id,result);
      const [row] = await sql`
        UPDATE revale.reversal_requests
        SET status='approved', reviewed_by=${reviewedBy}, reviewed_at=now()
        WHERE id=${requestId}
        RETURNING *
      `;
      return json(res, 200, { ok: true, request: row, reversal: result });
    }

    if (req.method === "GET" && action === "transactions") {
      const merchant = principal.merchantId;
      const location = principal.role === "admin" ? null : principal.locationId;
      const rows = await listMerchantTransactions(sql, req.query?.limit || 50, merchant, location);
      return json(res, 200, { ok: true, transactions: rows });
    }

    if (req.method === "POST" && action === "reverse") {
      if (!requireRoles(["supervisor","admin"])) return;
      const tx = String(req.body?.tx || "");
      if (!await ownTransaction(tx)) return json(res,404,{ok:false,error:'Transacción no encontrada'});
      const reason = String(req.body?.reason || "other").slice(0,120);
      const note = String(req.body?.note || "").slice(0,500);
      const reviewedBy = principal.displayName;
      const result = await reverseCharge(sql, tx, reason, note, reviewedBy, principal);

      if (result.code === "not_found") {
        return json(res, 404, {
          message: "RVL-005",
          error: "Transacción no encontrada"
        });
      }

      if (result.code !== "ok") {
        return json(res, 409, {
          message: "RVL-013",
          error: result.code==="payout_in_progress"
            ? "El pago de esta liquidación ya está programado. Finanzas debe marcarlo como fallido antes de reversar."
            : "La transacción no puede reversarse",
          status: result.status,
          settlementId: result.settlementId||null
        });
      }

      await postReversalAccounting(sql,tx,result);

      return json(res, 200, {
        message: "RVL-000",
        response: {
          status: "success",
          error_code: "RVL-000",
          error_message: "Reversal registered successfully",
          data: {
            external_transaction_id: result.tx,
            transaction_type: result.transactionType,
            amount: result.amount,
            balance: result.newBalance
          }
        }
      });
    }

    if(action==='invoice-gaps'&&req.method==='GET'){
      if(!requireRoles(['admin','supervisor']))return;
      const {merchantGaps}=await import('../lib/revale-coverage.js');
      return json(res,200,{ok:true,...await merchantGaps(sql,principal,req.query)});
    }
    if(action==='consumption-document'&&['GET','POST'].includes(req.method)){
      if(!requireRoles(['admin','supervisor']))return;
      const {merchantDocs}=await import('../lib/revale-consumption-docs.js');
      const result=await merchantDocs(sql,principal,req.method,req.body||{});
      if(req.method==='GET'&&process.env.REVALE_INVOICE_MAIL==='enabled') {
        const {copyAddress}=await import('../lib/revale-mail-store.js');
        result.copyAddress=await copyAddress(sql,principal.merchantId,null);
      }
      return json(res,200,{ok:true,...result});
    }
    if (req.method === "POST" && action === "invoice-match") {
      const tx = String(req.body?.tx || "");
      if (!await ownTransaction(tx)) return json(res,404,{ok:false,error:'Transacción no encontrada'});
      const result = await matchInvoice(sql, tx, principal);

      if (result.code === "not_found") {
        return json(res, 404, {
          message: "RVL-005",
          error: "Transacción no encontrada"
        });
      }

      if (result.code !== "ok") {
        return json(res, 409, {
          message: "RVL-013",
          error: "La factura no puede conciliarse",
          transactionStatus: result.transactionStatus,
          invoiceStatus: result.invoiceStatus
        });
      }

      return json(res, 200, {
        ok: true,
        message: "RVL-000",
        tx: result.tx,
        invoiceStatus: result.status
      });
    }

    if (req.method === "GET" && action === "invoice-recipient") {
      if (!requireRoles(["cashier", "supervisor"])) return;
      const [recipient] = await sql.query(
        `SELECT tr.invoice_recipient, p.id, p.first_name, p.last_name, p.person_identification, p.billing_profile, p.email, p.mobile_phone
         FROM revale.transactions tr
         LEFT JOIN revale.persons p ON p.id = tr.person_id
         WHERE tr.id = $1 AND tr.merchant_id = $2 AND tr.location_id = $3
           AND tr.status = 'approved'`,
        [String(req.query?.tx || ""), principal.merchantId, principal.locationId || null]
      );
      if (!recipient) return json(res, 404, {ok:false, error:"Este cobro no está disponible para facturación."});
      let invoiceCopy=null;
      if(process.env.REVALE_INVOICE_MAIL==='enabled'&&recipient.invoice_recipient?.cedula){
        try{
          const {copyAddress}=await import('../lib/revale-mail-store.js');
          invoiceCopy=await copyAddress(sql,principal.merchantId,String(req.query.tx),process.env,principal.locationId);
        }catch{ /* A mail outage must not prevent billing an approved sale. */ }
      }
      return json(res, 200, {ok:true, ...(invoiceCopy?{invoiceCopy}:{}),source:recipient.invoice_recipient ? "transaction" : "profile",
        ...(recipient.invoice_recipient || billingFromPerson(recipient).recipient)});
    }

    if (req.method === "POST" && action === "create") {
      if (!requireRoles(["cashier","supervisor"])) return;
      const amount = Number(req.body?.amount || 0);
      const reference = String(req.body?.reference || "").slice(0, 80);
      const merchantId = principal.merchantId;
      const locationId = principal.locationId;
      const idempotencyKey = String(
        req.headers?.["x-idempotency-key"] || req.body?.idempotency_key || ""
      ).trim().slice(0, 180);

      if (!Number.isFinite(amount) || amount <= 0 || amount > 500) {
        return json(res, 400, {
          message: "RVL-010",
          error: "Monto inválido"
        });
      }

      const scope = "charge:create:" + merchantId;
      if (idempotencyKey) {
        const [existing] = await sql`
          SELECT response_code, response_body, locked_until
          FROM revale.idempotency_keys
          WHERE scope=${scope} AND idempotency_key=${idempotencyKey}
          LIMIT 1
        `;
        if (existing?.response_body) {
          return json(res, Number(existing.response_code || 200), existing.response_body);
        }

        const [lock] = await sql`
          INSERT INTO revale.idempotency_keys (
            scope, idempotency_key, locked_until, expires_at
          )
          VALUES (
            ${scope}, ${idempotencyKey}, now() + interval '30 seconds', now() + interval '24 hours'
          )
          ON CONFLICT (scope, idempotency_key) DO NOTHING
          RETURNING id
        `;

        if (!lock) {
          const [retry] = await sql`
            SELECT response_code, response_body
            FROM revale.idempotency_keys
            WHERE scope=${scope} AND idempotency_key=${idempotencyKey}
            LIMIT 1
          `;
          if (retry?.response_body) {
            return json(res, Number(retry.response_code || 200), retry.response_body);
          }
          return json(res, 409, {
            message: "RVL-016",
            error: "Este cobro ya se está procesando. Intenta nuevamente en unos segundos."
          });
        }
      }

      const row = await createCharge(
        sql,
        Math.round(amount * 100) / 100,
        reference,
        merchantId,
        locationId
      );

      if (idempotencyKey) {
        await sql`
          UPDATE revale.idempotency_keys
          SET
            response_code=200,
            response_body=${JSON.stringify(row)}::jsonb,
            locked_until=NULL
          WHERE scope=${scope} AND idempotency_key=${idempotencyKey}
        `;
      }

      return json(res, 200, row);
    }

    if (
      req.method === "GET" &&
      (action === "get" || action === "status")
    ) {
      const tx = String(req.query?.tx || "");
      const token = String(req.query?.token || "");
      const employeePrincipal = action === "get" ? await employeeSession(sql, req) : null;
      if (action === 'get' && !employeePrincipal) return json(res,401,{ok:false,error:'Inicia sesión para consultar este consumo.'});
      if (action === 'status' && !await ownTransaction(tx)) return json(res,404,{ok:false,error:'Transacción no encontrada'});
      const row = await getCharge(sql, tx, token, employeePrincipal);

      if (!row) {
        return json(res, 404, {
          message: "RVL-005",
          error: "Transacción no encontrada"
        });
      }

      return json(res, 200, row);
    }

    if (req.method === "POST" && action === "confirm") {
      const tx = String(req.body?.tx || "");
      const token = String(req.body?.token || "");
      const employeePrincipal = await employeeSession(sql, req);
      if (!employeePrincipal) {
        return json(res, 401, {
          message: "RVL-017",
          error: "Inicia sesión para confirmar este consumo"
        });
      }
      if (!employeePrincipal.benefit) {
        return json(res, 403, {
          message: "RVL-018",
          error: "No tienes un beneficio activo para realizar este consumo"
        });
      }

      const [chargeContext] = await sql.query(
        `SELECT merchant_id,location_id,amount::float8 AS amount,status
         FROM revale.transactions
         WHERE id=$1 AND public_token=$2
         LIMIT 1`,
        [tx,token]
      );
      if (!chargeContext) {
        return json(res, 404, { message:"RVL-005", error:"Transacción no encontrada" });
      }

      const result = await confirmCharge(sql, tx, token, employeePrincipal);
      if (result.code === 'billing_incomplete') return json(res,422,{code:'BILLING_PROFILE_INCOMPLETE',error:'Completa tus datos de facturación en Mi ReVale antes de confirmar el pago.'});
      if(result.code === 'rule_denied') return json(res,409,{message:'RVL-020',error:result.message,ruleDenied:true});

      if (result.code === "not_found") {
        return json(res, 404, {
          message: "RVL-005",
          error: "Transacción no encontrada"
        });
      }

      if (result.code === "expired") {
        return json(res, 410, {
          message: "RVL-015",
          error: "QR expirado"
        });
      }

      if (result.code === "insufficient_balance") {
        return json(res, 409, {
          message: "RVL-007",
          error: "Saldo insuficiente"
        });
      }

      if (result.code === "already_claimed") {
        return json(res, 409, {
          message: "RVL-019",
          error: "Esta transacción ya fue confirmada por otro beneficiario"
        });
      }

      if (result.code !== "ok") {
        return json(res, 409, {
          message: "RVL-013",
          error: "La transacción no puede confirmarse",
          status: result.code
        });
      }

      await emitAndPostAccountingEvent(sql,{
        eventType:"redemption_approved",
        sourceType:"transaction",
        sourceId:tx,
        eventKey:"approved",
        amount:chargeContext.amount,
        merchantId:chargeContext.merchant_id,
        employerId:employeePrincipal.benefit.employer_id||null,
        personId:employeePrincipal.personId,
        benefitAccountId:employeePrincipal.benefit.account_id,
        transactionId:tx,
        payload:{
          program_id:employeePrincipal.benefit.program_id,
          location_id:chargeContext.location_id,
          balance_before:result.balanceBefore,
          balance_after:result.balanceAfter
        }
      });

      return json(res, 200, {
        ok: true,
        message: "RVL-000",
        status: result.status,
        balanceBefore: result.balanceBefore,
        balanceAfter: result.balanceAfter,
        personId: result.personId,
        accountId: result.accountId,
        programId: result.programId
      });
    }

    return json(res, 405, {
      message: "RVL-009",
      error: "Acción no soportada"
    });
  } catch (error) {
    if(transaction)throw error;
    if(action==='consumption-document'&&error.code==='23505')
      return json(res,409,{ok:false,error:'La clave ya está vinculada a otro movimiento.'});
    if(error.status)return json(res,error.status,{ok:false,error:error.message});
    console.error('ReVale API error', {code:error.code || 'API_ERROR',action});
    return json(res, 500, {
      message: "RVL-013",
      error: "Error interno del servicio"
    });
  }
}

}

export default createRedemptionHandler();
