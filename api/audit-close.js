import {timingSafeEqual} from 'node:crypto';
import {getSql} from '../lib/revale-db.js';
import {auditContext,loadPeriod,precedingMonth} from '../lib/revale-audit-data.js';
import {monthOriginal} from '../lib/revale-audit-files.js';
import {ensureAudit} from '../lib/revale-audit-store.js';

export async function closeMonths(sql,env,month=precedingMonth()){
  await ensureAudit(sql);
  const companies=await sql.query('SELECT id FROM revale.employers WHERE active=true ORDER BY id');
  let done=0,failed=0;
  for(const {id} of companies){
    try{
      const c=auditContext({employerId:id,employerUserId:'monthly-close',role:'finance'},env,{month});
      const d=await loadPeriod(sql,c);
      await monthOriginal(sql,c,d);
      done++;
    }catch{failed++;}
  }
  return {month,done,failed};
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store');
  const expected=Buffer.from('Bearer '+process.env.CRON_SECRET);
  const provided=Buffer.from(req.headers.authorization||'');
  if(req.method!=='GET'||!process.env.CRON_SECRET||provided.length!==expected.length||!timingSafeEqual(expected,provided))
    return res.status(401).json({ok:false});
  const sql=await getSql();
  const {retryMail}=await import('../lib/revale-mail-match.js');
  const {dailyCoverage}=await import('../lib/revale-coverage-daily.js');
  // Do not let a failed mail retry or a failed monthly PDF suppress another job.
  const retried=await retryMail(sql,process.env).then(()=>true,()=>false);
  const [coverage,result]=await Promise.all([
    dailyCoverage(sql,process.env).catch(()=>({error:true})),
    closeMonths(sql,process.env).catch(()=>({failed:1}))
  ]);
  const failed=result.failed||!retried||coverage.error||coverage.failed;
  return res.status(failed?503:200).json({...result,retried,coverage});
}
