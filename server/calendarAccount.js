// Check the identity of the actual provider token before accessing a calendar.
const READ_SCOPES=new Set(['calendar','calendar.events','calendar.readonly','calendar.events.readonly'].map(v=>'https://www.googleapis.com/auth/'+v));
const WRITE_SCOPES=new Set(['https://www.googleapis.com/auth/calendar','https://www.googleapis.com/auth/calendar.events']);
function fail(status,code,message){return Object.assign(Error(message),{status,code});}
export async function verifyCalendarAccount(accessToken,email,{write=false,transport=fetch}={}){
 const expected=typeof email==='string'?email.trim().toLowerCase():'';
 if(!expected||typeof accessToken!=='string'||!accessToken)throw fail(401,'AUTH_REQUIRED','Reconnect your Google account.');
 let response,info;
 try{
  const url=new URL('https://www.googleapis.com/oauth2/v3/tokeninfo');
  url.searchParams.set('access_token',accessToken);
  response=await transport(url,{redirect:'error',signal:AbortSignal.timeout(10000),cache:'no-store'});
  if(!response.ok)throw fail(response.status===400||response.status===401?401:502,'TOKEN_UNAVAILABLE','Google account verification unavailable. Reconnect or retry.');
  info=await response.json();
 }catch(e){if(e?.code==='TOKEN_UNAVAILABLE')throw e;throw fail(502,'TOKEN_UNAVAILABLE','Google account verification unavailable. Reconnect or retry.');}
 if(typeof info?.email!=='string'||info.email.trim().toLowerCase()!==expected||info.email_verified===false||info.email_verified==='false')
  throw fail(403,'ACCOUNT_MISMATCH','Google account does not match the signed-in account.');
 const scopes=typeof info.scope==='string'?info.scope.split(/\s+/):[];
 if(!scopes.some(scope=>(write?WRITE_SCOPES:READ_SCOPES).has(scope)))
  throw fail(403,'INSUFFICIENT_SCOPES',write?'Google Calendar write permission is required.':'Google Calendar read permission is required.');
 return {canWrite:scopes.some(scope=>WRITE_SCOPES.has(scope))};
}
