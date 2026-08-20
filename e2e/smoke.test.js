'use strict';
const assert = require('assert');
const fs = require('fs'); const path = require('path'); const {spawn}=require('child_process');
const http = require('http');
const root=path.join(__dirname,'..'); const db=path.join(root,'data','db.json'); const backup=db+'.test-backup';
if(fs.existsSync(backup)) fs.unlinkSync(backup); if(fs.existsSync(db)) fs.copyFileSync(db,backup);
function req(port, pathName, method='GET', body, cookie='', csrf=''){
  return new Promise((resolve,reject)=>{const data=body===undefined?null:JSON.stringify(body);const r=http.request({hostname:'127.0.0.1',port,path:pathName,method,headers:{...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}: {})}},res=>{let raw='';res.on('data',c=>raw+=c);res.on('end',()=>{let j={};try{j=JSON.parse(raw)}catch{};resolve({status:res.statusCode,headers:res.headers,body:j})})});r.on('error',reject);if(data)r.write(data);r.end()})}
(async()=>{
  const child=spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PACAS_ADMIN_PIN:'1234',PORT:'38765',NODE_ENV:'test'},stdio:['ignore','pipe','pipe']});
  try{
    await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error('server timeout')),5000);child.stdout.on('data',d=>{if(String(d).includes('running')){clearTimeout(t);resolve();}});child.stderr.on('data',d=>process.stderr.write(d));});
    let r=await req(38765,'/api/auth/unlock','POST',{pin:'1234'}); assert.equal(r.status,200); const cookie=(r.headers['set-cookie']||[])[0].split(';')[0], csrf=r.body.csrf;
    r=await req(38765,'/api/commands/inventory','POST',{action:'create',item:{code:'TEST1',category:'Camisas',productName:'Prueba',quantity:10,cost:100,price:200,branch:'Principal',stockAlert:2,quality:3,status:'Disponible'}},cookie,csrf); assert.equal(r.status,200);
    r=await req(38765,'/api/commands/sale','POST',{items:[{pacaId:r.body.item.id,qty:2}],discountPct:10,credit:false,payments:[],paymentMethod:'Efectivo'},cookie,csrf); assert.equal(r.status,200); assert.equal(r.body.sale.total,360);
    const saleId=r.body.sale.id; r=await req(38765,'/api/commands/refund','POST',{saleId,qty:1,reason:'test'},cookie,csrf); assert.equal(r.status,200); assert.equal(r.body.refund.amount,180);
    r=await req(38765,'/api/commands/layaway','POST',{pacaId:r.body.state.inventory.find(x=>x.code==='TEST1').id,qty:2,down:100},cookie,csrf); assert.equal(r.status,200);
    console.log('Smoke tests OK');
  } finally { child.kill('SIGTERM'); await new Promise(r=>setTimeout(r,200)); if(fs.existsSync(backup)){fs.copyFileSync(backup,db);fs.unlinkSync(backup);} }
})().catch(e=>{console.error(e);process.exitCode=1});
