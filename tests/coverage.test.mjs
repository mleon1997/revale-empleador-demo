import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {employerFixture} from './employer-fixture.mjs';
import {manageCoverage} from '../lib/revale-coverage-admin.js';
import {dailyCoverage,mailReady,message} from '../lib/revale-coverage-daily.js';
import {merchantGaps,coverageDDL,localDay,period,stageOf} from '../lib/revale-coverage.js';

const {sql,db}=await employerFixture();
after(()=>db.close());
const admin={adminUserId:'a',role:'superadmin'},ops={adminUserId:'b',role:'ops'};
const live={REVALE_MODE:'live'}, demo={REVALE_MODE:'demo'};
const mailing={...live,REVALE_COVERAGE_MAIL:'enabled',REVALE_COVERAGE_SEND_KEY:'mock',
  REVALE_COVERAGE_FROM:'notices@revale.example',REVALE_COVERAGE_OPS:'ops@revale.example'};
const merchant='merchant_el_hornero', user={merchantId:merchant,role:'admin'};
const contact={merchant,op:'contact',address:'store@example.test',confirmed:true};
const when=h=>new Date(Date.parse('2099-02-01T06:15Z')+h*3600000);
const info=(query={},at=when(0),actor=admin)=>manageCoverage(sql,actor,'GET',query,live,at);
const verify=async(tx,kind='invoice')=>sql.query(`INSERT INTO revale.consumption_documents
  (scope,employer_id,merchant_id,transaction_id,kind,access_key,number,total_cents,verified_at,xml,digest,registered_by)
  VALUES ('live','employer_demo_revale',$1,$2,$3,$4,'N',1000,now(),'<test/>','d','tester')
  ON CONFLICT(scope,transaction_id,kind) DO UPDATE SET verified_at=now(),xml='<test/>',digest='d',total_cents=1000`,
  [merchant,tx,kind,tx+kind]);

test('Quito cutoff, thresholds and migration',async()=>{
  assert.equal(localDay(new Date('2027-01-01T04:59Z')),'2026-12-31');
  assert.equal(period('7',when(0)),'2099-01-26T00:00:00-05:00');
  assert.deepEqual([23,24,47,48,71,72,110].map(stageOf),[0,24,24,48,48,72,72]);
  assert.ok((await readFile('db/migrations/20261225_invoice_coverage.sql','utf8')).includes(coverageDDL));
});
test('demo advances without touching the database or any provider',async()=>{
  const show=(step,fixed='')=>manageCoverage(null,ops,'GET',{step,fixed},demo);
  const start=await show(0);
  assert.equal(start.totals.total,55);
  assert.equal(start.totals.verified,52);
  assert.equal(start.totals.notes,1);
  assert.equal(start.history.length,0);
  const later=await show(2,'RV-EJ-101.1');
  assert.deepEqual(later.history.filter(x=>x.merchant_id==='bistro').map(x=>x.first_count+x.second_count),[1,2]);
  const end=await show(3,'RV-EJ-101.1,RV-EJ-102.2,RV-EJ-103.3,RV-EJ-104.3');
  assert.equal(end.totals.percent,100);
  assert.equal(end.totals.pending,0);
  assert.equal(end.history[0].escalated,2);
  await assert.rejects(show(1,'T1.0'),{status:400});
  await assert.rejects(manageCoverage(null,admin,'POST',contact,demo),{status:403});
  for(const env of [{...mailing,...demo},{...mailing,VERCEL_ENV:'preview'}]){
    assert.equal(mailReady(env),false);
    assert.equal((await dailyCoverage(null,env,when(0),()=>assert.fail())).sample,true);
  }
  assert.equal(mailReady({...live,RESEND_API_KEY:'mock',REVALE_COVERAGE_MAIL:'enabled',REVALE_COVERAGE_FROM:mailing.REVALE_COVERAGE_FROM}),false);
});
test('only superadmin can confirm recipients, scoped merchant and operations access',async()=>{
  await assert.rejects(info({},when(0),user),{status:403});
  await assert.rejects(manageCoverage(sql,ops,'POST',contact,live),{status:403});
  await assert.rejects(manageCoverage(sql,admin,'POST',{...contact,address:'a@a.co,b@b.co'},live),{status:400});
  await assert.rejects(manageCoverage(sql,admin,'POST',{...contact,confirmed:false},live),{status:400});
  await manageCoverage(sql,admin,'POST',contact,live);
  assert.equal((await info({merchant})).address,contact.address);
  assert.equal((await info({merchant},when(0),ops)).address,undefined);
  await assert.rejects(merchantGaps(sql,{...user,role:'cashier'},{},live),{status:403});
  await assert.rejects(merchantGaps(sql,{...user,role:'supervisor'},{},live),{status:403});
  assert.equal((await merchantGaps(sql,{...user,role:'supervisor',locationId:'l2'},{},live)).remaining,0);
  assert.equal((await merchantGaps(sql,user,{merchant:'other'},live)).remaining,4);
  assert.equal((await merchantGaps(null,user,{},demo)).remaining,2);
  assert.equal((await merchantGaps(null,user,{step:'2',fixed:'RV-EJ-102.1'},demo)).remaining,1);
});
test('cutoff detects never received, registered only, reversed, unpaid and verified separately',async()=>{
  await db.exec(`DELETE FROM revale.transactions WHERE id='PRIVATE';
    UPDATE revale.transactions SET approved_at='2099-02-01T06:15Z',reversed_at=CASE WHEN status='reversed' THEN '2099-02-02T06:15Z'::timestamptz END;
    INSERT INTO revale.consumption_documents(scope,employer_id,merchant_id,transaction_id,kind,access_key,number,registered_by)
      VALUES('live','employer_demo_revale','merchant_el_hornero','T3','invoice','key','N','actor');
    INSERT INTO revale.settlements(id,merchant_id,period_start,period_end,status) VALUES('paid','merchant_el_hornero',now()-interval '1 day',now(),'paid');
    INSERT INTO revale.settlement_items(settlement_id,transaction_id,item_type,amount) VALUES('paid','T1','consumption',10);`);
  const initial=await info({},when(23));
  assert.equal(initial.totals.first,0);
  assert.equal(initial.totals.missing,3);
  assert.equal(initial.totals.notes,0);
  const due=await info({merchant,unpaid:'1'},when(24));
  assert.equal(due.remaining,2);
  assert.equal(due.rows.find(r=>r.kind==='invoice').registered,true);
  assert.equal(due.rows.some(r=>r.tx==='T1'),false);
  assert.equal((await info({days:'7'},when(240))).totals.percent,null);
  await assert.rejects(info({days:-2}),{status:400});
  await assert.rejects(info({merchant,offset:-1}),{status:400});
});
test('one digest per day, separate escalation, no repeated alerts after verification, no payment changes',async()=>{
  const sent=[];
  const sender=async (env,d,to)=>{sent.push({d,to});return 'mock-'+sent.length;};
  const run=h=>dailyCoverage(sql,mailing,when(h),sender);
  await run(0);
  assert.equal(sent.length,0);
  await run(24);await run(24);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,contact.address);
  assert.equal(sent[0].d.first_count,2);
  assert.doesNotMatch(message(sent[0].d).text,/T1|T3|Andrea|171234/);
  assert.equal((await info({},when(24))).history.find(r=>r.merchant_id!==merchant).state,'portal');
  await verify('T1');
  await run(48);
  assert.equal(sent.length,2);
  assert.equal(sent[1].d.first_count,1);
  assert.equal(sent[1].d.second_count,1);
  await verify('T3');
  await run(72);
  assert.equal(sent.length,4);
  assert.equal(sent.find(r=>r.d.target==='ops').d.escalated,1);
  await verify('T3','note');
  await run(96);
  assert.equal(sent.length,4);
  assert.equal((await info({},when(96))).totals.escalated,1);
  assert.equal((await info({merchant},when(96))).remaining,0);
  assert.equal((await sql.query('SELECT status FROM revale.settlements'))[0].status,'paid');
  assert.equal((await sql.query('SELECT * FROM revale.ledger_entries')).length,0);
});
test('same-day retry, stale batch suppression, portal-only mode and no backfill spam',async()=>{
  const add=async(id,h)=>sql.query(`INSERT INTO revale.transactions(id,program_id,person_id,merchant_id,location_id,amount,status,approved_at)
    VALUES($1,'program_demo_food','luis',$2,'l1',10,'approved',$3)`,[id,merchant,when(h).toISOString()]);
  await add('X',96);
  let calls=0;
  const mock=async()=>{if(++calls===1)throw Error('offline');return 'ack';};
  assert.equal((await dailyCoverage(sql,mailing,when(120),mock)).failed,1);
  assert.equal((await dailyCoverage(sql,mailing,when(120),mock)).accepted,1);
  assert.equal((await dailyCoverage(sql,mailing,when(120),mock)).accepted,0);
  assert.equal(calls,2);
  await dailyCoverage(sql,mailing,when(144),async()=>{throw Error('offline');});
  await verify('X');
  assert.equal((await dailyCoverage(sql,mailing,when(144),mock)).skipped,1);
  assert.equal(calls,2);
  await add('Y',144);
  await dailyCoverage(sql,live,when(168),mock);
  assert.equal(calls,2);
  await dailyCoverage(sql,mailing,when(264),mock);
  assert.deepEqual((await sql.query("SELECT stage FROM revale.coverage_events WHERE tx='Y' ORDER BY stage")).map(r=>r.stage),[24,72]);
  assert.equal(calls,3);
});
test('outbound delivery uses the dedicated key, retries on transient responses with an identical idempotency key and no sale data',async t=>{
  const calls=[];
  assert.equal(mailReady({...mailing,VERCEL_ENV:'development'}),false);
  await sql.query(`INSERT INTO revale.transactions(id,program_id,person_id,merchant_id,location_id,amount,status,approved_at)
    VALUES('REMOTE-TEST','program_demo_food','luis',$1,'l1',10,'approved',$2)`,[merchant,when(264).toISOString()]);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options});
    if(calls.length===1)return new Response('',{status:503});
    return Response.json({id:'ok'});
  });
  assert.equal((await dailyCoverage(sql,mailing,when(288))).accepted,1);
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,'https://api.resend.com/emails');
  assert.equal(calls[0].options.headers.Authorization,'Bearer mock');
  assert.match(calls[0].options.headers['Idempotency-Key'],/^rv-coverage\//);
  assert.deepEqual(calls[0].options.headers,calls[1].options.headers);
  assert.deepEqual(JSON.parse(calls[0].options.body).to,[contact.address]);
  assert.doesNotMatch(calls[0].options.body,/REMOTE-TEST|luis|TEST002|<test\/>/i);
});
