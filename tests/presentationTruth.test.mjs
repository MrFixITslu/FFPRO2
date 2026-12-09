import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {financeSyncPresentation} from '../src/utils/financeSyncPresentation.ts';
const read = p => readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('sync indicator distinguishes in-flight, failed and unsaved changes',()=>{
 assert.equal(financeSyncPresentation(true,null,true).label,'Syncing');
 assert.equal(financeSyncPresentation(false,'offline',true).label,'Save failed');
 assert.equal(financeSyncPresentation(false,null,true).label,'Unsaved');
 assert.match(financeSyncPresentation(false,null,false).description,/No pending changes reported/);
 assert.doesNotMatch(read('src/App.tsx'),/Cloud Synced|Cloud synchronized/);
});
test('explicit privacy mask never unmasks on pointer hover',()=>{
 const css=read('src/index.css');
 assert.match(css,/\.privacy-mode-enabled \.privacy-sensitive,/);
 assert.doesNotMatch(css,/\.privacy-mode-enabled[^\n]*:hover[^}]*blur\(0px\)/);
 assert.match(read('src/components/FinanceWorkspaceChrome.tsx'),/aria-pressed=\{p.privacy\}/);
 assert.match(read('src/App.tsx'),/privacy=\{privacyMode\}/);
 assert.match(read('src/utils/workspacePresentation.ts'),/No pending changes reported/);
});
test('spending guide discloses its limitation without changing calculation',()=>{
 const dash=read('src/components/Dashboard.tsx');
 assert.equal((dash.match(/Daily spending guide/g)||[]).length,2);
 assert.equal((dash.match(/Estimate excludes unpaid commitments/g)||[]).length,2);
 assert.match(dash,/Math\.max\(0, liquidFunds \/ daysUntilNextCycle\)/);
});
