import {useEffect,useRef,useState} from 'react';
import {googleCalendarService} from '../services/googleCalendarService';
import {CalendarItem} from '../types';
import {mergeAndDeduplicateCalendarItems} from '../utils/calendarUtils';

export function useGoogleCalendarSync(items:CalendarItem[],update:(items:CalendarItem[])=>void,userId?:string|null,userEmail?:string|null){
 const [isSyncing,setIsSyncing]=useState(false);
 const [lastSyncedAt,setLastSyncedAt]=useState<string|null>(null);
 const [syncError,setSyncError]=useState<string|null>(null);
 const [isConnected,setIsConnected]=useState(false);
 const scope=JSON.stringify([userId||null,userEmail?.trim().toLowerCase()||null]);
 const current=useRef({scope,items,update});current.current={scope,items,update};
 const action=useRef<()=>Promise<void>>(async()=>{});
 useEffect(()=>{
  let active=true,busy=false,last=0;
  const controller=new AbortController();
  const valid=()=>active&&!controller.signal.aborted&&current.current.scope===scope;
  setIsSyncing(false);setIsConnected(false);setLastSyncedAt(null);setSyncError(null);
  if(!userId||!userEmail)return()=>{active=false;controller.abort();};
  const expected=userEmail.trim().toLowerCase();
  const sync=async()=>{
   if(!valid()||busy)return;
   busy=true;setIsSyncing(true);setSyncError(null);
   try{
    const status=await googleCalendarService.getStatus(userId,controller.signal);
    if(!valid())return;
    if(!status.connected||!status.hasCalendarScope||status.userEmail?.trim().toLowerCase()!==expected){setIsConnected(false);return;}
    const result=await googleCalendarService.fetchEvents(undefined,undefined,undefined,userId,controller.signal);
    if(!valid())return;
    if(!result.ok||!Array.isArray(result.events)||result.account?.trim().toLowerCase()!==expected)throw Error('Calendar account could not be verified');
    current.current.update(mergeAndDeduplicateCalendarItems(current.current.items,result.events));
    last=Date.now();setLastSyncedAt(new Date(last).toISOString());setIsConnected(true);
   }catch(e){if(valid()){setSyncError(e instanceof Error?e.message:'Calendar sync unavailable');setIsConnected(false);}}
   finally{busy=false;if(valid())setIsSyncing(false);}
  };
  action.current=sync;
  const visible=()=>{if(document.visibilityState==='visible'&&Date.now()-last>30000)void sync();};
  void sync();
  const timer=setInterval(visible,4*60*1000);
  // Preserve the daily 06:00 Saint Lucia refresh while this account is open.
  // Saint Lucia uses UTC-4 year-round; this is not a background server job.
  let morningTimer:ReturnType<typeof setTimeout>;
  const scheduleMorning=()=>{
   const now=new Date(),next=new Date(now);
   next.setUTCHours(10,0,0,0);
   if(next.getTime()<=now.getTime())next.setUTCDate(next.getUTCDate()+1);
   morningTimer=setTimeout(()=>{if(valid()){void sync();scheduleMorning();}},next.getTime()-now.getTime());
  };
  scheduleMorning();
  window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;controller.abort();clearInterval(timer);clearTimeout(morningTimer);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);action.current=async()=>{};};
 },[scope,userId,userEmail]);
 return {isSyncing,lastSyncedAt,syncError,isConnected,syncNow:()=>action.current()};
}
