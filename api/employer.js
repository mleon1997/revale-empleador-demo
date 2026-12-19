import {archiveOrder} from '../lib/revale-audit-store.js';
import {issueCertificates,certificateResponse} from '../lib/revale-certificates.js';
import { demoAllowed, listDemoOrders, createDemoOrder, demoDetail, advanceDemoOrder } from '../lib/revale-demo-orders.js';
import { paymentOrder, sendPaymentOrder } from '../lib/revale-payment-order.js';
import { bonusTemplate, previewBonuses, submitBonuses } from '../lib/revale-bulk-funding.js';
import { ensureTransferReports, listBatchReports, submitReport, reportFile, sendProof } from '../lib/revale-transfer-reports.js';
import { getSql } from '../lib/revale-db.js';
import { assertSameOrigin } from '../lib/revale-security.js';
import { getEmployerPrincipal } from '../lib/revale-auth.js';
import { ensureFundingTreasurySchema } from '../lib/revale-admin-funding.js';
import { ensureOnboardingSchema, previewEmployees, importEmployees, issueEmployeeInvite } from '../lib/revale-onboarding.js';
import { ensureEmployerGovernanceSchema, team, inviteTeamMember, updateTeamMember, approvalPolicy, updateApprovalPolicy, approvalInbox, approvalDetail, approvalSummary, decideFunding } from '../lib/revale-employer-governance.js';
import { overview, programs, employees, funding, fundingDetail, report, requestFunding, removeEmployee, updateEnrollment,
  updateProgram, saveRules, upsertRule, merchantPresentation, capabilities, problem } from '../lib/revale-employer.js';

function json(res,status,body){return res.status(status).setHeader('Content-Type','application/json; charset=utf-8').setHeader('Cache-Control','private, no-store').json(body);}
export function createEmployerHandler({database=getSql,authenticate=getEmployerPrincipal,paymentEnv=process.env,ensureSchema=async sql=>{await ensureFundingTreasurySchema(sql);await ensureOnboardingSchema(sql);await ensureEmployerGovernanceSchema(sql);}}={}) {
  return async function handler(req,res) {
    try {
      assertSameOrigin(req);
      const sql=await database(),principal=await authenticate(sql,req);
      if(!principal)return json(res,401,{ok:false,error:'Inicia sesión en ReVale Empresas.'});
      await ensureSchema(sql);
      const action=String(req.query?.action||'overview');
      const can=capabilities(principal);
      const simulate=demoAllowed(principal,paymentEnv);
      if(action.startsWith('audit-')){
        const {auditHandler}=await import('../lib/revale-audit.js');
        return await auditHandler(sql,principal,paymentEnv,req,res);
      }
      if(action.startsWith('demo-')&&!simulate)throw problem(403,'Solo disponible para el administrador de la demo.');
      const requireCapability=key=>{if(!can[key])throw problem(403,'Tu rol no permite realizar esta acción.');};
      if(req.method==='GET') {
        const offset=Math.min(100000,Math.max(0,Math.floor(Number(req.query?.offset)||0)));
        if(action==='certificate-pdf'||action==='certificate-check'){
          requireCapability('requestFunding');
          return await certificateResponse(sql,principal,paymentEnv,simulate,String(req.query?.code||''),res,action==='certificate-pdf');
        }
        if(action==='demo-orders')return json(res,200,{ok:true,...await listDemoOrders(sql,principal,paymentEnv,offset)});
        if(['demo-detail','demo-order','demo-pdf'].includes(action)){
          const detail=await demoDetail(sql,principal,paymentEnv,String(req.query.id||''));
          if(action==='demo-pdf')return await sendPaymentOrder(res,detail.order,req.query.revision,await archiveOrder(sql,principal,paymentEnv,String(req.query.id),detail.order));
          return json(res,200,{ok:true,...(action==='demo-order'?{order:detail.order}:detail)});
        }
        if(action==='dashboard') {
          const [base,funds,merchants,policy,approvals]=await Promise.all([overview(sql,principal,paymentEnv),funding(sql,principal.employerId),sql.query('SELECT id,name,slug FROM revale.merchants WHERE active=true ORDER BY name'),approvalPolicy(sql,principal.employerId),approvalSummary(sql,principal)]);
          const simulation=simulate?await listDemoOrders(sql,principal,paymentEnv):null;
          return json(res,200,{ok:true,...base,simulation,fundingList:funds,policy,approvals,merchants:merchants.map(r=>merchantPresentation(principal,r))});
        }
        if(action==='overview')return json(res,200,{ok:true,...await overview(sql,principal,paymentEnv)});
        if(action==='programs')return json(res,200,{ok:true,programs:await programs(sql,principal.employerId)});
        if(action==='employees')return json(res,200,{ok:true,employees:await employees(sql,principal.employerId,req.query?.program_id||null)});
        if(action==='bonus-template') {
          requireCapability('requestFunding');
          const data=await bonusTemplate(sql,principal,req.query);
          return res.status(200).setHeader('Cache-Control','private, no-store')
            .setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
            .setHeader('Content-Disposition','attachment; filename="ReVale-Bonos.xlsx"')
            .setHeader('X-Content-Type-Options','nosniff').send(data);
        }
        if(action==='funding')return json(res,200,{ok:true,...await funding(sql,principal.employerId,offset)});
        if(action==='transfer-proof'){
          requireCapability('reportTransfer');await ensureTransferReports(sql);
          return sendProof(res,await reportFile(sql,String(req.query.id||''),principal.employerId),req.query.id);
        }
        if(action==='payment-order' || action==='payment-order-pdf'){
          requireCapability('requestFunding');
          await ensureTransferReports(sql);
          const order=await paymentOrder(sql,principal,String(req.query?.id||''),paymentEnv);
          const archived=await archiveOrder(sql,principal,paymentEnv,String(req.query.id),order);
          if(action==='payment-order-pdf')return await sendPaymentOrder(res,order,req.query?.revision,archived);
          return json(res,200,{ok:true,order});
        }
        if(action==='funding-detail'){
          const id=String(req.query?.id||''), detail=await fundingDetail(sql,principal.employerId,id);
          await ensureTransferReports(sql);
          const [reports,order,approval,certificates]=await Promise.all([
            listBatchReports(sql,principal.employerId,id),
            can.requestFunding && ['awaiting_transfer','partial_funding'].includes(detail.batch.progress)
              ? paymentOrder(sql,principal,id,paymentEnv) : null,
            approvalDetail(sql,principal,id),
            can.requestFunding&&detail.receipts.length?issueCertificates(sql,principal.employerId,id,paymentEnv):[]
          ]);
          await archiveOrder(sql,principal,paymentEnv,id,order);
          return json(res,200,{ok:true,...detail,approval,payment_order:order,certificates,
            pending_reported:reports.filter(r=>r.status==='pending').reduce((n,r)=>n+Math.round(100*r.amount),0)/100,
            transfer_reports:can.reportTransfer?reports:[]});
        }
        if(action==='team')return json(res,200,{ok:true,members:await team(sql,principal),policy:await approvalPolicy(sql,principal.employerId)});
        if(action==='approvals')return json(res,200,{ok:true,...await approvalInbox(sql,principal,req.query)});
        if(action==='reports')return json(res,200,{ok:true,...await report(sql,principal,req.query,paymentEnv)});
        if(action==='merchant-catalog') {
          const rows=await sql.query('SELECT id,name,slug FROM revale.merchants WHERE active=true ORDER BY name');
          return json(res,200,{ok:true,merchants:rows.map(r=>merchantPresentation(principal,r))});
        }
        if(action==='rules') {
          const [program]=await sql.query('SELECT id FROM revale.benefit_programs WHERE id=$1 AND employer_id=$2',[String(req.query?.program_id||''),principal.employerId]);
          if(!program)throw problem(404,'Programa no encontrado.');
          const rules=await sql.query('SELECT id,rule_type,rule_value,priority,active FROM revale.benefit_rules WHERE program_id=$1 AND active=true ORDER BY priority,id',[program.id]);
          return json(res,200,{ok:true,rules});
        }
      }
      if(req.method==='POST') {
        if(action==='demo-submit-excel'||action==='demo-submit-manual'){
          return json(res,200,{ok:true,...await createDemoOrder(sql,principal,paymentEnv,req.body||{},action==='demo-submit-excel')});
        }
        if(action==='demo-advance')return json(res,200,{ok:true,...await advanceDemoOrder(sql,principal,paymentEnv,req.body||{})});
        if(action==='report-transfer'){
          requireCapability('reportTransfer');await ensureTransferReports(sql);
          return json(res,201,{ok:true,report:await submitReport(sql,principal,req.body||{})});
        }
        if(action==='invite-team'){requireCapability('manageTeam');return json(res,200,{ok:true,invitation:await inviteTeamMember(sql,principal,req.body||{})});}
        if(action==='update-team'){requireCapability('manageTeam');return json(res,200,{ok:true,member:await updateTeamMember(sql,principal,req.body||{})});}
        if(action==='update-approval-policy'){requireCapability('managePolicy');return json(res,200,{ok:true,policy:await updateApprovalPolicy(sql,principal,req.body||{})});}
        if(action==='decide-funding'){if(req.body?.decision!=='cancel')requireCapability('approveFunding');else requireCapability('requestFunding');return json(res,200,{ok:true,...await decideFunding(sql,principal,req.body||{})});}
        if(action==='preview-employees'){requireCapability('manageEmployees');return json(res,200,{ok:true,...await previewEmployees(sql,principal,req.body||{})});}
        if(action==='import-employees'){requireCapability('manageEmployees');return json(res,200,{ok:true,...await importEmployees(sql,principal,req.body||{})});}
        if(action==='invite-employee'){requireCapability('manageEmployees');return json(res,200,{ok:true,...await issueEmployeeInvite(sql,principal,req.body||{})});}
        if(action==='preview-bonuses'){requireCapability('requestFunding');return json(res,200,{ok:true,...await previewBonuses(sql,principal,req.body||{})});}
        if(action==='submit-bonuses'){requireCapability('requestFunding');return json(res,200,{ok:true,...await submitBonuses(sql,principal,req.body||{})});}
        if(action==='request-funding'){requireCapability('requestFunding');return json(res,200,{ok:true,...await requestFunding(sql,principal,req.body||{})});}
        if(action==='remove-employee'){requireCapability('manageEmployees');return json(res,200,{ok:true,...await removeEmployee(sql,principal,req.body||{})});}
        if(action==='update-enrollment'){requireCapability('manageEmployees');return json(res,200,{ok:true,enrollment:await updateEnrollment(sql,principal,req.body||{})});}
        if(action==='update-program'){requireCapability('manageBenefits');return json(res,200,{ok:true,program:await updateProgram(sql,principal,req.body||{})});}
        if(action==='upsert-rule'){requireCapability('manageBenefits');return json(res,200,{ok:true,rule:await upsertRule(sql,principal,req.body||{})});}
        if(action==='save-rules'){requireCapability('manageBenefits');return json(res,200,{ok:true,program:await saveRules(sql,principal,req.body||{})});}
      }
      return json(res,405,{ok:false,error:'Acción no soportada.'});
    } catch(error) {
      if(['40001','40P01','23505'].includes(error.code))error=problem(409,'Otra persona actualizó este registro o el acceso ya existe. Revisa los datos e intenta nuevamente.');
      if(!error.status)console.error('ReVale employer API error',{action:req.query?.action,code:error.code||'INTERNAL'});
      return json(res,error.status||500,{ok:false,error:error.status?error.message:'No pudimos completar la operación. Intenta nuevamente.'});
    }
  };
}
export default createEmployerHandler();
