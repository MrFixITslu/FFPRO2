const fs = require('node:fs');
const path = require('node:path');
const {createCanvas,loadImage} = require('@napi-rs/canvas');
async function generatePwaIcons(root=path.resolve(__dirname,'..')) {
  const source=fs.readFileSync(path.join(root,'src/assets/logo.ts'),'utf8');
  const match=source.match(/export const APP_LOGO_ICON = "data:image\/svg\+xml;base64,([^"]+)"/);
  if(!match) throw new Error('Existing FFPRO icon not found');
  const image=await loadImage(Buffer.from(match[1],'base64'));
  if(image.width!==image.height) throw new Error('Square brand icon required');
  for(const [name,size,maskable] of [['favicon.png',192,false],['app-icon-512.png',512,false],['app-icon-maskable-512.png',512,true]]) {
    const canvas=createCanvas(size,size),ctx=canvas.getContext('2d');
    const drawSize=maskable?Math.floor(size*0.55):size;
    const inset=(size-drawSize)/2;
    if(maskable){ctx.fillStyle='#ffffff';ctx.fillRect(0,0,size,size);}
    ctx.drawImage(image,inset,inset,drawSize,drawSize);
    fs.writeFileSync(path.join(root,'public',name),canvas.toBuffer('image/png'));
  }
}
module.exports={generatePwaIcons};
if(require.main===module)generatePwaIcons().catch(e=>{console.error(e);process.exitCode=1});
