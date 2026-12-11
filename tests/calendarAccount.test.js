import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyCalendarAccount} from '../server/calendarAccount.js';
const read='https://www.googleapis.com/auth/calendar.readonly';
const write='https://www.googleapis.com/auth/calendar.events';
const transport=(info)=>async(_url,options)=>{assert.equal(options.redirect,'error');return {ok:true,json:async()=>info};};
test('calendar provider account and scope verified for read/write independently',async()=>{
 const opts={transport:transport({email:'synthetic@example.test',scope:read})};
 assert.deepEqual(await verifyCalendarAccount('fixture','SYNTHETIC@example.test',opts),{canWrite:false});
 await assert.rejects(verifyCalendarAccount('fixture','other@example.test',opts),{code:'ACCOUNT_MISMATCH',status:403});
 await assert.rejects(verifyCalendarAccount('fixture','synthetic@example.test',{...opts,write:true}),{code:'INSUFFICIENT_SCOPES',status:403});
 assert.deepEqual(await verifyCalendarAccount('fixture','synthetic@example.test',{write:true,transport:transport({email:'synthetic@example.test',scope:write})}),{canWrite:true});
 await assert.rejects(verifyCalendarAccount('fixture','synthetic@example.test',{transport:transport({email:'synthetic@example.test',email_verified:false,scope:write})}),{code:'ACCOUNT_MISMATCH'});
 await assert.rejects(verifyCalendarAccount('fixture','synthetic@example.test',{transport:async()=>({ok:false,status:503})}),{status:502,code:'TOKEN_UNAVAILABLE'});
});
