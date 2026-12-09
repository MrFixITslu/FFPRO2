import {projectCostSummaryInTransaction} from './tiquetProjectCosts.js';
import {PlanningContractError} from './tiquetPlanningContract.js';
const unavailable=()=>({commercialPortfolioStatus:'unavailable',commercialProjectCount:null,commercialVerifiedProjectCount:null,commercialPendingProjectCount:null,commercialReconciliationRequiredCount:null,commercialVerifiedRevenueXcdMinor:null,commercialVerifiedCostXcdMinor:null,commercialVerifiedMarginXcdMinor:null,commercialVerifiedRevenueUsdMinor:null,commercialVerifiedCostUsdMinor:null,commercialVerifiedMarginUsdMinor:null});
const safeAdd=(a,b)=>{const total=a+b;if(!Number.isSafeInteger(total))throw Error('Portfolio amount exceeds supported range');return total};
export async function commercialPortfolio(pool,organizationId,userId){
 // Only the authenticated Hub organisation's exact finance owner may access
 // this portfolio; personal and other-tenant summaries never inherit it.
 if(typeof organizationId!=='string'||!organizationId||typeof userId!=='string'||!userId)throw new PlanningContractError('PORTFOLIO_SCOPE','Commercial portfolio unavailable',403);
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await tx.query("SET LOCAL statement_timeout = '1500ms'");
  const owners=(await tx.query('SELECT id FROM users WHERE hub_organization_id=$1 AND hub_finance_owner=TRUE LIMIT 2',[organizationId])).rows;
  if(owners.length!==1||owners[0].id!==userId)throw new PlanningContractError('PORTFOLIO_SCOPE','Commercial portfolio unavailable',403);
  const links=(await tx.query('SELECT project_id FROM tiquet_planning_links WHERE organization_id=$1 ORDER BY project_id LIMIT 101',[organizationId])).rows;
  if(links.length>100){await tx.query('ROLLBACK');return unavailable()}
  const result={...unavailable(),commercialPortfolioStatus:'complete',commercialProjectCount:links.length,commercialVerifiedProjectCount:0,commercialPendingProjectCount:0,commercialReconciliationRequiredCount:0};
  const start=Date.now();
  for(const link of links){
   if(Date.now()-start>2500){await tx.query('ROLLBACK');return unavailable()}
   let summary;
   try{summary=await projectCostSummaryInTransaction(tx,link.project_id,userId)}
   catch(error){
    if(!(error instanceof PlanningContractError)||![404,409].includes(error.status))throw error;
    result.commercialReconciliationRequiredCount++;continue;
   }
   if(summary.state!=='verified'||summary.marginMinor===null){result.commercialPendingProjectCount++;continue}
   const suffix=summary.currency==='XCD'?'Xcd':summary.currency==='USD'?'Usd':null;
   if(!suffix||![summary.recognizedRevenueMinor,summary.actualCostMinor,summary.marginMinor].every(Number.isSafeInteger))throw Error('Invalid verified commercial summary');
   result.commercialVerifiedProjectCount++;
   for(const [name,amount] of [['Revenue',summary.recognizedRevenueMinor],['Cost',summary.actualCostMinor],['Margin',summary.marginMinor]]){
    const key='commercialVerified'+name+suffix+'Minor';result[key]=safeAdd(result[key]??0,amount);
   }
  }
  if(result.commercialVerifiedProjectCount!==links.length)result.commercialPortfolioStatus='partial';
  await tx.query('COMMIT');return result;
 }catch(error){try{await tx.query('ROLLBACK')}catch{}if(error instanceof PlanningContractError&&error.code==='PORTFOLIO_SCOPE')throw error;return unavailable()}finally{tx.release()}
}
