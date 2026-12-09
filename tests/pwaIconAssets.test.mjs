import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url));
const pngSize=b=>{assert.equal(b.subarray(0,8).toString('hex'),'89504e470d0a1a0a');return [b.readUInt32BE(16),b.readUInt32BE(20)]};
test('installed FFPRO app icons match actual declared dimensions',()=>{
 const m=JSON.parse(read('public/manifest.json'));
 assert.deepEqual(m.icons.map(i=>[i.src,i.sizes,i.purpose]),[['/brand/official/v1/ffpro-192.png','192x192','any'],['/brand/official/v1/ffpro-512.png','512x512','any']]);
 for(const i of m.icons){const name=i.src.split('?')[0];const [w,h]=pngSize(read('public'+name));assert.equal(i.sizes,w+'x'+h);assert.equal(w,h);}
 // The retained official manifest has no maskable entry. Track that separately;
 // preserve the legacy maskable asset without claiming current install acceptance.
 assert.deepEqual(pngSize(read('public/app-icon-maskable-512.png')),[512,512]);
 assert.deepEqual(pngSize(read('public/logo.png')),[820,240]);
});
test('browser, home screen, notifications and badge use square assets',()=>{
 const html=read('index.html').toString(),sw=read('public/sw.js').toString(),badge=read('src/services/badgeService.ts').toString();
 assert.match(html,/rel="icon"[^>]+ffpro-32\.png\?v=badge-v2/);
 assert.match(html,/rel="apple-touch-icon"[^>]+href="\/brand\/official\/v1\/ffpro-192\.png"/);
 assert.doesNotMatch(html,/rel="icon"[^>]+logo\.png/);
 assert.match(sw,/icon: '\/app-icon-512\.png'/);
 assert.match(badge,/originalFaviconHref: string = '\/brand\/official\/v1\/ffpro-64\.png\?v=badge-v2'/);
});
