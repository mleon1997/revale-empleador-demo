import {Webhook} from 'standardwebhooks';
import {getSql} from '../lib/revale-db.js';
import {sha} from '../lib/revale-audit-store.js';
import {mailOn,cleanSender} from '../lib/revale-mail-store.js';
import {readMessage} from '../lib/revale-mail-mime.js';
import {routing,ingest} from '../lib/revale-mail-match.js';

export function mailHandler({env=process.env,database=getSql,consult}={}){
  return async function handler(req,res){
    const done=code=>{res.statusCode=code;res.end();};
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='POST')return done(405);
    if(!mailOn(env))return done(503);
    if(!req.headers['webhook-id']||!req.headers['webhook-timestamp']||!req.headers['webhook-signature'])return done(401);
    if(Number(req.headers['content-length'])>3900000)return done(413);
    let event;
    try{
      const chunks=[];let bytes=0;
      for await(const chunk of req){
        bytes+=Buffer.byteLength(chunk);if(bytes>3900000)return done(413);
        chunks.push(Buffer.from(chunk));
      }
      const payload=Buffer.concat(chunks).toString('utf8');
      event=new Webhook(env.REVALE_INVOICE_GATEWAY_SECRET).verify(payload,req.headers);
    }catch{return done(401);}
    if(event?.type!=='invoice.received'||typeof event.to!=='string'||typeof event.envelopeFrom!=='string'||typeof event.mime!=='string')return done(400);
    const raw=Buffer.from(event.mime,'base64');
    if(!raw.length||raw.length>2850000)return done(413);
    try{
      const msg=await readMessage(raw).catch(()=>({reason:'invalid'}));
      const sql=await database(),box=await routing(sql,env,[event.to],msg.from);
      if(!box)return done(204);
      // In addition to the allowlist, require an aligned envelope from the dedicated mail router.
      const senderDomain=cleanSender(msg.from).split('@')[1],bounceDomain=cleanSender(event.envelopeFrom).split('@')[1];
      if(!senderDomain||!bounceDomain||(senderDomain!==bounceDomain&&!bounceDomain.endsWith('.'+senderDomain)))box.allowed=false;
      const fingerprint=sha(event.to.toLowerCase()+'|'+sha(raw));
      // The signed envelope identifies the destination. No message body, URL, file name or subject controls a query.
      const parts=box.allowed&&msg.items?msg.items:[{reason:msg.reason||'blocked'}];
      for(const [i,item] of parts.entries())
        await ingest(sql,env,box,fingerprint,String(i),item.xml,item.reason,consult);
      return done(204);
    }catch(e){return done(e.status===429?429:503);}
  };
}
export default mailHandler();
