'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = __dirname;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_BODY = 1_000_000;
const MAX_IMPORT = 5_000_000;

const ROLE = process.env.PACAS_ROLE === 'cajero' || process.env.PACAS_ROLE === 'lector' ? process.env.PACAS_ROLE : 'admin';
const ADMIN_PIN = process.env.PACAS_ADMIN_PIN || '';
const COOKIE = 'pacas_session';
const sessions = new Map();

const ROLE_PERMS = {
  admin: new Set(['inventory.read','inventory.write','sales.read','sales.write','customers.read','customers.write','suppliers.read','suppliers.write','layaways.read','layaways.write','promotions.read','promotions.write','reports.read','cash.read','cash.write','settings.write','backup.read','ai.use','audit.read']),
  cajero: new Set(['inventory.read','sales.read','sales.write','customers.read','customers.write','layaways.read','layaways.write','promotions.read','reports.read','cash.read','cash.write','ai.use']),
  lector: new Set(['inventory.read','sales.read','customers.read','reports.read','ai.use'])
};

function isoNow() { return new Date().toISOString(); }
function localDate() {
  const tz = process.env.PACAS_TIMEZONE || 'America/Mexico_City';
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function id() { return crypto.randomUUID(); }
function money(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
function clampInt(v, min, max) { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; }
function clampNum(v, min, max) { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; }
function safeText(v, max = 200) { return typeof v === 'string' ? v.trim().slice(0, max) : ''; }
function sameOrigin(req) { const origin = req.headers.origin; return !origin || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`; }

function initialDb() {
  return {
    version: 4,
    createdAt: isoNow(),
    updatedAt: isoNow(),
    user: { id: 'owner', name: process.env.PACAS_USER_NAME || 'Administrador', email: process.env.PACAS_USER_EMAIL || '' },
    categories: ['Camisas','Pantalones','Chamarras','Vestidos','Zapatos','Accesorios'],
    branches: ['Principal','Sucursal 1'],
    inventory: [],
    sales: [],
    history: [],
    suppliers: [],
    customers: [],
    promotions: [],
    layaways: [],
    notifications: [],
    settings: { stockAlertThreshold: 5, themeMode: 'dark', themeAccent: 'violet', themeFont: 'inter', themeTextSize: 'medium', compactMode: false },
    cashOpen: {},
    cashClosures: []
  };
}

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(initialDb(), null, 2));
let db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));

function saveDb() {
  db.updatedAt = isoNow();
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(pin, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPin(pin, stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  const actual = crypto.scryptSync(pin, salt, 64).toString('hex');
  const a = Buffer.from(actual, 'hex'); const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
let pinHash = process.env.PACAS_ADMIN_PIN_HASH || '';
if (!pinHash && ADMIN_PIN) pinHash = hashPin(ADMIN_PIN);
if (!pinHash) {
  const generated = String(crypto.randomInt(100000, 999999));
  pinHash = hashPin(generated);
  console.warn(`PACAS_ADMIN_PIN no configurado. PIN inicial generado: ${generated}`);
}

function parseCookies(header='') {
  return Object.fromEntries(header.split(';').map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf('='); return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
function sessionFrom(req) {
  const token = parseCookies(req.headers.cookie || '')[COOKIE];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s || s.expiresAt < Date.now()) { sessions.delete(token); return null; }
  s.expiresAt = Date.now() + SESSION_TTL_MS;
  return { token, ...s };
}
function requireAuth(req, res, perm) {
  const s = sessionFrom(req);
  if (!s) { json(res, 401, { error: 'No autenticado' }); return null; }
  if (perm && !ROLE_PERMS[s.role]?.has(perm)) { json(res, 403, { error: 'Permiso insuficiente' }); return null; }
  const csrf = req.headers['x-csrf-token'];
  if (req.method !== 'GET' && req.method !== 'HEAD' && csrf !== s.csrf) { json(res, 403, { error: 'CSRF token inválido' }); return null; }
  return s;
}
function setSession(res, role) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  sessions.set(token, { role, csrf, expiresAt: Date.now() + SESSION_TTL_MS });
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure=${process.env.NODE_ENV === 'production'}; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}`);
  return { csrf, role };
}
function clearSession(req, res) {
  const token = parseCookies(req.headers.cookie || '')[COOKIE];
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}
function json(res, status, body, headers={}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY', 'Referrer-Policy':'no-referrer', 'Permissions-Policy':'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self' https://cdn.tailwindcss.com; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", ...headers });
  res.end(data);
}
function text(res, status, body, contentType='text/plain; charset=utf-8', headers={}) {
  res.writeHead(status, { 'Content-Type': contentType, 'X-Content-Type-Options':'nosniff', ...headers }); res.end(body);
}
function readBody(req, max=MAX_BODY) {
  return new Promise((resolve,reject)=>{
    let size=0; const chunks=[];
    req.on('data', c => { size += c.length; if(size > max) { reject(new Error('Payload demasiado grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', ()=>{ const raw=Buffer.concat(chunks).toString('utf8'); if(!raw) return resolve({}); try { resolve(JSON.parse(raw)); } catch { reject(new Error('JSON inválido')); } });
    req.on('error',reject);
  });
}

function validateInventoryItem(x) {
  if (!x || typeof x !== 'object') return 'item inválido';
  if (!safeText(x.code, 80)) return 'código requerido';
  if (clampInt(x.quantity, 0, 1_000_000) === null) return 'cantidad inválida';
  if (clampNum(x.cost, 0, 1e9) === null) return 'costo inválido';
  if (clampNum(x.price, 0, 1e9) === null) return 'precio inválido';
  if (!safeText(x.category, 80)) return 'categoría requerida';
  return null;
}
function validateDbShape(candidate) {
  const arrays = ['categories','branches','inventory','sales','history','suppliers','customers','promotions','layaways','notifications'];
  for (const k of arrays) if (!Array.isArray(candidate[k])) return `Entidad ${k} inválida`;
  for (const i of candidate.inventory) { const e = validateInventoryItem(i); if(e) return `Inventario: ${e}`; }
  if (!candidate.settings || typeof candidate.settings !== 'object') return 'settings inválido';
  return null;
}
function appendAudit(s, action, details, meta={}) {
  db.history.unshift({ id:id(), timestamp:isoNow(), date:localDate(), action, details:safeText(details,500), userId:'owner', role:s.role, ...meta });
  if (db.history.length > 5000) db.history.length = 5000;
}
function productById(pacaId) { return db.inventory.find(i => String(i.id) === String(pacaId)); }
function calculateSale(lines, discountPct, credit, payments) {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 100) throw new Error('Items de venta inválidos');
  const normalized=[]; let base=0; let cost=0; let qty=0;
  for(const line of lines){
    const p=productById(line.pacaId); if(!p) throw new Error('Producto inexistente');
    const q=clampInt(line.qty,1,100000); if(q===null) throw new Error('Cantidad inválida');
    if(p.quantity < q) throw new Error(`Stock insuficiente para ${p.code}`);
    const price=money(p.price); base += price*q; cost += money(p.cost)*q; qty += q;
    normalized.push({ pacaId:p.id, code:p.code, name:p.productName||p.category, price, qty:q, category:p.category, branch:p.branch });
  }
  const dp=clampNum(discountPct,0,100); if(dp===null) throw new Error('Descuento inválido');
  const manual=money(base*dp/100);
  const total=money(Math.max(0, base-manual));
  const payTotal=Array.isArray(payments) ? money(payments.reduce((a,p)=>a+Math.max(0,Number(p.amount)||0),0)) : 0;
  const paidNow=credit ? Math.min(total,payTotal) : total;
  if (!credit && payments.length && Math.abs(payTotal-total)>0.01) throw new Error('El pago no coincide con el total');
  const remaining=money(total-paidNow);
  return { normalized, base, manual, total, cost:money(cost), qty, paidNow, remaining };
}

async function handle(req,res) {
  if (!sameOrigin(req)) return json(res,403,{error:'Origen no permitido'});
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname=url.pathname;

  if(req.method==='GET' && pathname==='/api/auth/status'){
    const s=sessionFrom(req); return json(res,200,{authenticated:!!s, role:s?.role||null, csrf:s?.csrf||null, state:s?db:null});
  }
  if(req.method==='POST' && pathname==='/api/auth/unlock'){
    const body=await readBody(req, 20_000); const pin=String(body.pin||'');
    if(!/^\d{4,12}$/.test(pin) || !verifyPin(pin,pinHash)) return json(res,401,{error:'PIN incorrecto'});
    const session=setSession(res,ROLE); return json(res,200,{ok:true,...session,state:db});
  }
  if(req.method==='POST' && pathname==='/api/auth/logout'){
    const s=requireAuth(req,res); if(!s) return; clearSession(req,res); return json(res,200,{ok:true});
  }
  if(req.method==='POST' && pathname==='/api/auth/change-pin'){
    const s=requireAuth(req,res,'settings.write'); if(!s) return;
    const body=await readBody(req,20_000); const current=String(body.current||''); const next=String(body.next||'');
    if(!verifyPin(current,pinHash)) return json(res,400,{error:'PIN actual incorrecto'});
    if(!/^\d{4,12}$/.test(next)) return json(res,400,{error:'El PIN debe tener 4-12 dígitos'});
    pinHash=hashPin(next); appendAudit(s,'SEGURIDAD','PIN modificado'); saveDb(); return json(res,200,{ok:true});
  }

  const s = requireAuth(req,res);
  if(!s) return;

  if(req.method==='GET' && pathname==='/api/state') return json(res,200,{state:db,role:s.role,csrf:s.csrf});
  if(req.method==='POST' && pathname==='/api/ai'){
    if(!ROLE_PERMS[s.role].has('ai.use')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req,50_000); const q=safeText(body.query,2000); if(!q) return json(res,400,{error:'Consulta requerida'});
    if(!process.env.OPENAI_API_KEY) return json(res,200,{answer:'La IA del servidor no está configurada. Puedes usar las consultas locales del sistema.'});
    const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),15000);
    try{
      const prompt = `Eres asistente de un POS de Pacas Americanas. Responde solo con los datos suministrados y no inventes. Datos: ${JSON.stringify({inventory:db.inventory.map(x=>({code:x.code,quantity:x.quantity,price:x.price,cost:x.cost,category:x.category})),sales:db.sales.slice(0,200),customers:db.customers.map(c=>({name:c.name,balance:c.balance||0}))})}`;
      const rr=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${process.env.OPENAI_API_KEY}`},body:JSON.stringify({model:process.env.OPENAI_MODEL||'gpt-4.1-mini',input:[{role:'system',content:prompt},{role:'user',content:q}],max_output_tokens:300}),signal:controller.signal});
      const data=await rr.json(); if(!rr.ok) return json(res,502,{error:'Proveedor IA no disponible'});
      const answer=data.output_text || data.output?.flatMap(x=>x.content||[]).map(x=>x.text||'').join('') || 'No se obtuvo respuesta.';
      appendAudit(s,'IA','Consulta al asistente',{query:q}); saveDb(); return json(res,200,{answer:safeText(answer,5000)});
    }catch(e){ return json(res,502,{error:'Error comunicando con IA'}); } finally { clearTimeout(timer); }
  }

  const entityMatch=pathname.match(/^\/api\/state\/([a-zA-Z]+)$/);
  if(req.method==='PUT' && entityMatch){
    const entity=entityMatch[1];
    const allowed = new Set(['categories','branches','user','suppliers','customers','promotions','notifications','settings']);
    if(!allowed.has(entity)) return json(res,403,{error:'Entidad protegida: usa una operación de dominio'});
    if(!ROLE_PERMS[s.role].has(entity==='suppliers'?'suppliers.write':entity==='customers'?'customers.write':entity==='promotions'?'promotions.write':'settings.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const value=body.value;
    if(entity==='settings'){ if(!value || typeof value!=='object') return json(res,400,{error:'settings inválido'}); db.settings={...db.settings,...value}; }
    else if(!Array.isArray(value) && ['categories','branches','suppliers','customers','promotions','notifications'].includes(entity)) return json(res,400,{error:'Formato inválido'});
    else db[entity]=value;
    appendAudit(s,'CONFIG',`Actualización de ${entity}`); saveDb(); return json(res,200,{ok:true,state:db});
  }

  if(req.method==='POST' && pathname==='/api/commands/inventory'){
    if(!ROLE_PERMS[s.role].has('inventory.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const action=body.action;
    if(action==='create'){
      const item=body.item||{}; const err=validateInventoryItem(item); if(err) return json(res,400,{error:err});
      if(db.inventory.some(x=>x.code.toLowerCase()===item.code.toLowerCase())) return json(res,409,{error:'Código duplicado'});
      const now={...item,id:id(),quantity:Number(item.quantity),cost:money(item.cost),price:money(item.price),status:'Disponible'};
      db.inventory.push(now); appendAudit(s,'CREACIÓN',`Paca ${now.code} registrada`,{code:now.code}); saveDb(); return json(res,200,{item:now,state:db});
    }
    if(action==='update'){
      const item=body.item||{}; const idx=db.inventory.findIndex(x=>String(x.id)===String(item.id)); if(idx<0) return json(res,404,{error:'Paca no encontrada'});
      const err=validateInventoryItem(item); if(err) return json(res,400,{error:err});
      if(db.inventory.some((x,i)=>i!==idx && x.code.toLowerCase()===item.code.toLowerCase())) return json(res,409,{error:'Código duplicado'});
      db.inventory[idx]={...db.inventory[idx],...item,quantity:Number(item.quantity),cost:money(item.cost),price:money(item.price)}; appendAudit(s,'EDICIÓN',`Paca ${db.inventory[idx].code} modificada`); saveDb(); return json(res,200,{item:db.inventory[idx],state:db});
    }
    if(action==='delete'){
      const idx=db.inventory.findIndex(x=>String(x.id)===String(body.id)); if(idx<0) return json(res,404,{error:'No encontrada'});
      const [removed]=db.inventory.splice(idx,1); if(db.sales.some(sale=>sale.pacaId===removed.id)) return json(res,409,{error:'No se puede eliminar una paca con ventas históricas'});
      appendAudit(s,'ELIMINACIÓN',`Paca ${removed.code} eliminada`); saveDb(); return json(res,200,{state:db});
    }
    if(action==='restock'){
      const p=productById(body.id); const qty=clampInt(body.qty,1,1_000_000); const cost=clampNum(body.cost,0,1e9); if(!p||qty===null||cost===null) return json(res,400,{error:'Reposición inválida'});
      const supplierId=body.supplierId||null; const oldQty=p.quantity; p.cost=money(((oldQty*p.cost)+(qty*cost))/(oldQty+qty)); p.quantity+=qty; p.supplierId=supplierId; appendAudit(s,'COMPRA',`Reposición de ${qty} x ${p.code}`); saveDb(); return json(res,200,{state:db});
    }
    return json(res,400,{error:'Acción desconocida'});
  }

  if(req.method==='POST' && pathname==='/api/commands/sale'){
    if(!ROLE_PERMS[s.role].has('sales.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const customerId=body.customerId||null; const customer=customerId?db.customers.find(c=>String(c.id)===String(customerId)):null; if(customerId&&!customer)return json(res,400,{error:'Cliente inexistente'});
    const calc=calculateSale(body.items,body.discountPct||0,!!body.credit,body.payments||[]);
    const branch=calc.normalized[0].branch;
    if(body.credit && !customer) return json(res,400,{error:'Cliente requerido para crédito'});
    for(const l of calc.normalized){ const p=productById(l.pacaId); p.quantity-=l.qty; }
    const sale={id:id(),timestamp:isoNow(),date:localDate(),time:new Date().toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'}),pacaId:calc.normalized[0].pacaId,code:calc.normalized[0].code,productName:calc.normalized[0].name,category:calc.normalized[0].category,quantity:calc.qty,total:calc.total,subtotal:money(calc.base),discount:calc.manual,costSnapshot:calc.cost,branch,paymentMethod:body.paymentMethod||'Efectivo',payments:body.payments||[],credit:!!body.credit,customerId,paidNow:calc.paidNow,remaining:calc.remaining,employee:db.user.name,items:calc.normalized,refundedQty:0,refunds:[]};
    db.sales.unshift(sale);
    if(customer && calc.remaining>0) customer.balance=money((customer.balance||0)+calc.remaining);
    appendAudit(s,'VENTA',`Venta ${sale.code} por ${calc.total.toFixed(2)}`,{saleId:sale.id,total:sale.total}); saveDb(); return json(res,200,{sale,state:db});
  }

  if(req.method==='POST' && pathname==='/api/commands/refund'){
    if(!ROLE_PERMS[s.role].has('sales.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const sale=db.sales.find(x=>String(x.id)===String(body.saleId)); if(!sale)return json(res,404,{error:'Venta no encontrada'});
    const qty=clampInt(body.qty,1,Math.max(1,sale.quantity-(sale.refundedQty||0))); if(qty===null)return json(res,400,{error:'Cantidad inválida'});
    const reason=safeText(body.reason,300);
    const ratio=qty/sale.quantity; const amount=money((sale.total||0)*ratio); const cost=money((sale.costSnapshot||0)*ratio);
    for(const line of sale.items||[{pacaId:sale.pacaId,qty:sale.quantity,code:sale.code,category:sale.category,name:sale.productName,price:sale.total/sale.quantity}]){
      const lineQty=Math.min(qty,line.qty); const p=productById(line.pacaId); if(p) p.quantity+=lineQty; else db.inventory.push({id:id(),code:line.code,productName:line.name,category:line.category,quality:3,quantity:lineQty,cost:cost/qty,price:line.price,branch:sale.branch,stockAlert:5,status:'Disponible'});
      break;
    }
    sale.refundedQty=(sale.refundedQty||0)+qty; sale.refunds=sale.refunds||[]; sale.refunds.push({id:id(),timestamp:isoNow(),date:localDate(),qty,amount,reason,userId:'owner'});
    if(sale.credit && sale.customerId){ const c=db.customers.find(x=>String(x.id)===String(sale.customerId)); if(c)c.balance=money(Math.max(0,(c.balance||0)-amount)); }
    appendAudit(s,'DEVOLUCIÓN',`Devolución de ${qty} u. de ${sale.code}: ${amount.toFixed(2)}`); saveDb(); return json(res,200,{refund:{qty,amount,cost},state:db});
  }

  if(req.method==='POST' && pathname==='/api/commands/layaway'){
    if(!ROLE_PERMS[s.role].has('layaways.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const p=productById(body.pacaId); const qty=clampInt(body.qty,1,100000); const down=clampNum(body.down||0,0,1e9); if(!p||qty===null||down===null)return json(res,400,{error:'Apartado inválido'});
    const reserved=db.layaways.filter(x=>x.status==='open'&&String(x.pacaId)===String(p.id)).reduce((a,x)=>a+x.qty,0); if(p.quantity-reserved<qty)return json(res,409,{error:'Stock disponible insuficiente considerando apartados'});
    if(down>money(p.price*qty)) return json(res,400,{error:'Anticipo inválido'});
    const lw={id:id(),customerId:body.customerId||null,pacaId:p.id,code:p.code,name:p.productName||p.category,qty,price:p.price,total:money(qty*p.price),paid:down,status:'open',created:localDate(),due:safeText(body.due,20)};
    db.layaways.unshift(lw); if(down>0) appendAudit(s,'CAJA',`Anticipo de apartado ${lw.code}: ${down.toFixed(2)}`); appendAudit(s,'APARTADO',`Apartado ${lw.code} x ${qty}`); saveDb(); return json(res,200,{layaway:lw,state:db});
  }
  if(req.method==='POST' && pathname==='/api/commands/layaway/settle'){
    if(!ROLE_PERMS[s.role].has('layaways.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const lw=db.layaways.find(x=>String(x.id)===String(body.id)); if(!lw||lw.status!=='open')return json(res,404,{error:'Apartado no encontrado'}); const p=productById(lw.pacaId); if(!p||p.quantity<lw.qty)return json(res,409,{error:'Stock insuficiente'});
    const remaining=money(lw.total-lw.paid); p.quantity-=lw.qty; lw.status='settled'; lw.settledAt=localDate();
    const sale={id:id(),timestamp:isoNow(),date:localDate(),time:new Date().toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'}),pacaId:p.id,code:p.code,productName:p.productName||null,category:p.category,quantity:lw.qty,total:lw.total,subtotal:lw.total,discount:0,costSnapshot:money(lw.qty*p.cost),branch:p.branch,paymentMethod:'Apartado',layawayId:lw.id,customerId:lw.customerId,paidNow:lw.paid,remaining,credit:remaining>0,employee:db.user.name,items:[{pacaId:p.id,code:p.code,name:p.productName||p.category,price:p.price,qty:lw.qty,category:p.category,branch:p.branch}],refundedQty:0,refunds:[]};
    db.sales.unshift(sale); if(remaining>0&&lw.customerId){const c=db.customers.find(x=>String(x.id)===String(lw.customerId));if(c)c.balance=money((c.balance||0)+remaining);} appendAudit(s,'VENTA',`Apartado ${lw.code} liquidado`); saveDb(); return json(res,200,{sale,state:db});
  }
  if(req.method==='POST' && pathname==='/api/commands/layaway/cancel'){
    if(!ROLE_PERMS[s.role].has('layaways.write')) return json(res,403,{error:'Sin permiso'});
    const body=await readBody(req); const lw=db.layaways.find(x=>String(x.id)===String(body.id)); if(!lw||lw.status!=='open')return json(res,404,{error:'Apartado no encontrado'}); lw.status='cancelled'; lw.cancelledAt=localDate(); appendAudit(s,'APARTADO',`Apartado ${lw.code} cancelado${lw.paid?` con anticipo ${lw.paid}`:''}`); saveDb(); return json(res,200,{state:db});
  }

  if(req.method==='POST' && pathname==='/api/commands/cash/open'){
    if(!ROLE_PERMS[s.role].has('cash.write'))return json(res,403,{error:'Sin permiso'}); const body=await readBody(req); const amount=clampNum(body.amount,0,1e9); if(amount===null)return json(res,400,{error:'Monto inválido'}); const d=localDate(); db.cashOpen[d]=money(amount); appendAudit(s,'CAJA',`Fondo inicial ${amount.toFixed(2)}`); saveDb(); return json(res,200,{state:db});
  }
  if(req.method==='POST' && pathname==='/api/commands/cash/close'){
    if(!ROLE_PERMS[s.role].has('cash.write'))return json(res,403,{error:'Sin permiso'}); const body=await readBody(req); const d=safeText(body.date,20)||localDate(); const close={id:id(),date:d,timestamp:isoNow(),declared:clampNum(body.declared,0,1e9),userId:'owner'}; db.cashClosures.unshift(close); appendAudit(s,'CAJA',`Corte de caja ${d}`); saveDb(); return json(res,200,{state:db});
  }

  if(req.method==='GET' && pathname==='/api/export') { if(!ROLE_PERMS[s.role].has('backup.read'))return json(res,403,{error:'Sin permiso'}); appendAudit(s,'EXPORTACIÓN','Respaldo JSON generado'); saveDb(); return json(res,200,{backup:{version:db.version,exportedAt:isoNow(),state:db}}); }
  if(req.method==='POST' && pathname==='/api/import') { if(!ROLE_PERMS[s.role].has('settings.write'))return json(res,403,{error:'Sin permiso'}); const body=await readBody(req,MAX_IMPORT); const incoming=body.state; const err=validateDbShape(incoming||{}); if(err)return json(res,400,{error:err}); db={...incoming,version:4,updatedAt:isoNow()}; appendAudit(s,'IMPORTACIÓN','Respaldo validado e importado'); saveDb(); return json(res,200,{state:db}); }

  return json(res,404,{error:'Ruta no encontrada'});
}

function serveStatic(req,res){
  const url=new URL(req.url,`http://${req.headers.host}`); let file=url.pathname==='/'?'/index.html':url.pathname;
  if(file.includes('..')) return text(res,400,'Bad request');
  const abs=path.join(PUBLIC_DIR,file);
  if(!abs.startsWith(PUBLIC_DIR)) return text(res,403,'Forbidden');
  fs.stat(abs,(err,st)=>{ if(err||!st.isFile()) return text(res,404,'Not found'); const ext=path.extname(abs); const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.ico':'image/x-icon'}; res.writeHead(200,{ 'Content-Type':types[ext]||'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control': ext==='.html'?'no-cache':'public, max-age=31536000, immutable','Content-Security-Policy': "default-src 'self' https://cdn.tailwindcss.com; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self' https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" }); fs.createReadStream(abs).pipe(res); });
}

const server=http.createServer(async(req,res)=>{ try { if(req.url.startsWith('/api/')) await handle(req,res); else serveStatic(req,res); } catch(e) { console.error(e); if(!res.headersSent) json(res,500,{error:'Error interno'}); else res.destroy(); } });
server.listen(PORT,HOST,()=>console.log(`Pacas Americanas server running on http://${HOST}:${PORT}`));
