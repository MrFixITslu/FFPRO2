import {createHash,createHmac} from 'node:crypto';
import {hubManagedSessionExpired} from './hubManagedSessionPolicy.js';

export function createFinanceSessionStatusChecker({hubUrl,secret,transport=fetch,now=Date.now}) {
  const url=new URL('/api/platform/session/status',hubUrl);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||typeof secret!=='string'||secret.length<32) throw Error('FFPRO Hub session verification not configured securely');
  return async ({hubSessionId,organizationId,scopedUserId})=>{
    if(typeof hubSessionId!=='string'||!/^[a-f0-9]{64}$/.test(hubSessionId)||!organizationId||!scopedUserId)return false;
    const body=JSON.stringify({product:'ffpro',hubSessionId,organizationId,scopedUserId});
    const timestamp=String(now());
    const signature=createHmac('sha256',secret).update(['POST',url.pathname,timestamp,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
    try {
      const response=await transport(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(3500),headers:{
        'content-type':'application/json','x-v79-service-id':'v79-ffpro','x-v79-timestamp':timestamp,'x-v79-signature':signature
      }});
      return response.ok && (await response.json())?.active===true;
    }catch{return false;}
  };
}
export function createFinanceSessionVerifier(check) {
  return async session=>{
    if(!session?.hubManaged||hubManagedSessionExpired(session)||typeof session.hubSessionId!=='string'||!/^[a-f0-9]{64}$/.test(session.hubSessionId)||!session.hubOrganizationId||!session.hubUserId)return false;
    try{return await check({hubSessionId:session.hubSessionId,organizationId:session.hubOrganizationId,scopedUserId:session.hubUserId})===true && !hubManagedSessionExpired(session);}
    catch{return false;}
  };
}
