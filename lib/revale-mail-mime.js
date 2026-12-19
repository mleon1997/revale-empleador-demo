import PostalMime from 'postal-mime';
import {TextDecoder} from 'node:util';
export async function readMessage(raw){
  if(!raw.length||raw.length>2850000)return {reason:'large'};
  const email=await PostalMime.parse(raw,{maxNestingDepth:8,maxRfc822NestingDepth:1,maxHeadersSize:48000,
    rfc822Attachments:true,attachmentEncoding:'arraybuffer'});
  const parts=email.attachments.filter(a=>/\.xml$/i.test(a.filename||'')||['text/xml','application/xml'].includes(a.mimeType));
  const from=email.from?.address;
  if(!parts.length||parts.length>3)return {from,reason:parts.length?'excess':'no_xml'};
  const items=parts.map(a=>{
    if(a.content.byteLength>1500000)return {reason:'large'};
    try{return {xml:new TextDecoder('utf-8',{fatal:true}).decode(a.content)};}catch{return {reason:'invalid'};}
  });
  return {from,items};
}
