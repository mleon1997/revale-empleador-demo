// Dedicated Cloudflare Email Worker. No read access to any other account or mailbox.
import {Webhook} from 'standardwebhooks';
import {Buffer} from 'node:buffer';
export default {
  async email(message,env){
    const to=message.to.toLowerCase();
    if(!/^xml\+rv-[a-f0-9]{22}(?:\.[a-f0-9]{22})?@facturas\.revale\.app$/.test(to))
      return message.setReject('Dirección de recepción inválida.');
    if(message.rawSize>2850000)return message.setReject('Adjunta únicamente el XML. El correo supera 2,85 MB.');
    const raw=Buffer.from(await new Response(message.raw).arrayBuffer());
    const payload=JSON.stringify({type:'invoice.received',to,envelopeFrom:message.from,mime:raw.toString('base64')});
    const webhook=new Webhook(env.REVALE_INVOICE_GATEWAY_SECRET);
    const id=crypto.randomUUID(),when=new Date();
    const res=await fetch('https://comercios.revale.app/api/invoice-mail',{
      method:'POST',redirect:'error',body:payload,headers:{'content-type':'application/json',
        'webhook-id':id,'webhook-timestamp':String(Math.floor(+when/1000)),
        'webhook-signature':webhook.sign(id,when,payload)}
    });
    if(!res.ok)throw Error('ReVale could not accept this delivery');
  }
};
