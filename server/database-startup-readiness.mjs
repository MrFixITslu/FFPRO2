// Retry only a read-only readiness probe. Schema/data writes run once afterwards.
const transientCodes=new Set(["ECONNREFUSED","ECONNRESET","ETIMEDOUT","EAI_AGAIN","57P03","53300","08006"]);
export async function waitForDatabaseConnection(pool,{attempts=5,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(!Number.isInteger(attempts)||attempts<1||attempts>5)throw Error("Database readiness retry budget invalid.");
 for(let attempt=1;attempt<=attempts;attempt++){
  try{await pool.query("SELECT 1");return;}
  catch(error){
   const transient=transientCodes.has(error?.code)||error?.message==="Connection terminated due to connection timeout"||error?.message==="timeout exceeded when trying to connect";
   if(!transient||attempt===attempts)throw error;
   await sleep(Math.min(attempt*1000,2000));
  }
 }
}
