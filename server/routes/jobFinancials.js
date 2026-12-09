import {Router} from '../http.js';
import {requireAuth} from '../middleware/requireAuth.js';
import {realPool} from '../db.js';
import {projectCostSummary} from '../tiquetProjectCosts.js';
import {PlanningContractError} from '../tiquetPlanningContract.js';
export const jobFinancialsRouter=Router();
jobFinancialsRouter.get('/:id/job-financials',requireAuth,async(req,res)=>{
 try{
  const s=await projectCostSummary(realPool,req.params.id,req.user.id);
  const {totals}=s;
  return res.json({ok:true,summary:{configured:true,currency:s.currency,budgetMinor:s.budgetMinor,agreedValueMinor:s.agreedValueMinor,depositMinor:s.depositMinor,actualCostMinor:s.actualCostMinor,profitMinor:s.marginMinor,marginPercent:s.marginPercent,varianceMinor:s.budgetMinor===null?null:s.budgetMinor-s.actualCostMinor,byCategory:{materials:totals.materials,labour:totals.labour,contractor:totals.contractors,expense:totals.expenses,overhead:totals.overheads}},ledger:null,review:s});
 }catch(e){if(e instanceof PlanningContractError)return res.status(e.status).json({error:e.message,code:e.code});return res.status(503).json({error:'Project financials temporarily unavailable.'})}
});
jobFinancialsRouter.post('/:id/job-financials',requireAuth,(_req,res)=>res.status(409).json({error:'Use the authorised finance review workflow. Legacy ledger writes are disabled.'}));
