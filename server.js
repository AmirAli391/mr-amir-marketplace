const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const { pool, initDb } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be configured');
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) throw new Error('SESSION_SECRET must be configured in production');
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

const corsOrigins = new Set(String(process.env.CORS_ORIGINS || 'https://localhost').split(',').map(v=>v.trim()).filter(Boolean));
app.use((req,res,next)=>{
  const origin=req.headers.origin;
  if(origin && corsOrigins.has(origin)){
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Credentials','true');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
  }
  if(req.method==='OPTIONS') return res.sendStatus(origin && corsOrigins.has(origin) ? 204 : 403);
  next();
});
app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:true}));
app.use(session({
  store: new pgSession({ pool, tableName:'user_sessions', createTableIfMissing:true }),
  secret: process.env.SESSION_SECRET || 'local-development-only-secret-change-me',
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true,sameSite:process.env.NODE_ENV==='production'?'none':'lax',secure:process.env.NODE_ENV==='production',maxAge:7*24*60*60*1000}
}));
app.use(express.static(require('path').join(__dirname,'public')));
app.get('/',(req,res)=>res.sendFile(require('path').join(__dirname,'index.html')));

const safe = u => u && ({id:u.id,name:u.name,email:u.email,role:u.role});
async function auth(req,res,next){
  try {
    if(!req.session.userId) return res.status(401).json({error:'ابتدا وارد شوید'});
    const result=await pool.query('SELECT id,name,email,role FROM users WHERE id=$1',[req.session.userId]);
    if(!result.rowCount) return res.status(401).json({error:'نشست نامعتبر'});
    req.user=result.rows[0]; next();
  } catch(e){next(e);}
}
function admin(req,res,next){if(req.user.role!=='admin')return res.status(403).json({error:'دسترسی مدیر لازم است'});next();}
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
async function expirePendingOrders(client){
  const expired=await client.query("SELECT id FROM orders WHERE status='pending_payment' AND reserved_until IS NOT NULL AND reserved_until<=now() FOR UPDATE SKIP LOCKED");
  for(const order of expired.rows){
    const lines=await client.query("SELECT product_id, SUM(quantity)::int AS quantity FROM order_items WHERE order_id=$1 AND product_id IS NOT NULL GROUP BY product_id",[order.id]);
    for(const line of lines.rows) await client.query("UPDATE products SET stock=stock+$2 WHERE id=$1",[line.product_id,line.quantity]);
    await client.query("UPDATE orders SET status='expired' WHERE id=$1 AND status='pending_payment'",[order.id]);
    await client.query("UPDATE payment_attempts SET status='failed' WHERE order_id=$1 AND status='pending'",[order.id]);
  }
}


app.post('/api/register',asyncRoute(async(req,res)=>{
  const name=String(req.body.name||'').trim().slice(0,100);
  const email=String(req.body.email||'').trim().toLowerCase().slice(0,254);
  const password=String(req.body.password||'');
  if(!name||!/^\S+@\S+\.\S+$/.test(email)||password.length<8)return res.status(400).json({error:'نام، ایمیل معتبر و رمز حداقل ۸ کاراکتری لازم است'});
  const hash=await bcrypt.hash(password,12);
  try{
    const role=process.env.ADMIN_EMAIL&&email===process.env.ADMIN_EMAIL.toLowerCase()?'admin':'customer';
    const {rows}=await pool.query('INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role',[name,email,hash,role]);
    req.session.userId=rows[0].id;res.json({user:safe(rows[0])});
  }catch(e){if(e.code==='23505')return res.status(409).json({error:'این ایمیل قبلاً ثبت شده است'});throw e;}
}));
app.post('/api/login',asyncRoute(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  const {rows}=await pool.query('SELECT * FROM users WHERE email=$1',[email]);
  if(!rows[0]||!(await bcrypt.compare(String(req.body.password||''),rows[0].password_hash)))return res.status(401).json({error:'ایمیل یا رمز نادرست است'});
  req.session.userId=rows[0].id;res.json({user:safe(rows[0])});
}));
app.post('/api/logout',(req,res)=>req.session.destroy(err=>{if(err)return res.status(500).json({error:'خروج انجام نشد'});res.clearCookie('connect.sid');res.json({ok:true});}));
app.get('/api/me',asyncRoute(async(req,res)=>{
  if(!req.session.userId)return res.json({user:null});
  const {rows}=await pool.query('SELECT id,name,email,role FROM users WHERE id=$1',[req.session.userId]);
  res.json({user:safe(rows[0])});
}));
app.get('/api/products',asyncRoute(async(req,res)=>{
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await expirePendingOrders(client);
    const {rows}=await client.query("SELECT p.id,p.name,p.category,p.price,p.stock,u.name AS seller,p.seller_id AS \"sellerId\" FROM products p JOIN users u ON u.id=p.seller_id WHERE p.approved=true AND p.active=true AND p.stock>0 ORDER BY p.created_at DESC");
    await client.query('COMMIT');
    res.json(rows);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.post('/api/seller-request',auth,asyncRoute(async(req,res)=>{
  if(['seller','admin'].includes(req.user.role))return res.json({ok:true,message:'حساب شما دسترسی فروشندگی دارد'});
  const businessName=String(req.body.businessName||'').trim().slice(0,100);
  const province=String(req.body.province||'').trim().slice(0,60);
  const city=String(req.body.city||'').trim().slice(0,60);
  const phone=String(req.body.phone||'').trim().slice(0,25);
  if(!businessName||!province||!city||!phone)return res.status(400).json({error:'نام کسب‌وکار، استان، شهر و شماره تماس را کامل کنید'});
  await pool.query("INSERT INTO seller_requests(user_id,business_name,province,city,phone) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) WHERE status='pending' DO NOTHING",[req.user.id,businessName,province,city,phone]);
  res.json({ok:true,message:'درخواست فروشندگی ثبت شد و پس از بررسی مدیر نتیجه اعلام می‌شود'});
}));
app.post('/api/products',auth,asyncRoute(async(req,res)=>{
  if(!['seller','admin'].includes(req.user.role))return res.status(403).json({error:'ابتدا باید فروشنده تأییدشده باشید'});
  const name=String(req.body.name||'').trim().slice(0,160),category=String(req.body.category||'').trim().slice(0,80);
  const price=Number(req.body.price),stock=Number(req.body.stock);
  if(!name||!category||!Number.isSafeInteger(price)||price<=0||!Number.isSafeInteger(stock)||stock<0)return res.status(400).json({error:'اطلاعات کالا معتبر نیست'});
  const {rows}=await pool.query('INSERT INTO products(name,category,price,stock,seller_id,approved) VALUES($1,$2,$3,$4,$5,false) RETURNING *',[name,category,price,stock,req.user.id]);
  res.json({ok:true,product:rows[0],message:'کالا برای تأیید مدیر ارسال شد'});
}));
app.post('/api/orders',auth,asyncRoute(async(req,res)=>{
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!items.length||items.length>50)return res.status(400).json({error:'سبد خرید خالی یا نامعتبر است'});
  const quantities=new Map();
  for(const item of items){
    const id=Number(item.id),qty=Number(item.qty);
    if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(qty)||qty<1||qty>100)return res.status(400).json({error:'تعداد یا شناسه کالا نامعتبر است'});
    quantities.set(id,(quantities.get(id)||0)+qty);
  }
  if([...quantities.values()].some(q=>q>100))return res.status(400).json({error:'تعداد یک کالا بیش از حد مجاز است'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await expirePendingOrders(client);
    const lines=[];let total=0;
    for(const [productId,qty] of quantities){
      const {rows}=await client.query('SELECT p.id,p.name,p.price,p.stock,p.seller_id,u.name AS seller FROM products p JOIN users u ON u.id=p.seller_id WHERE p.id=$1 AND p.approved=true AND p.active=true FOR UPDATE OF p',[productId]);
      const p=rows[0];if(!p||p.stock<qty)throw Object.assign(new Error('کالا موجود نیست یا موجودی کافی ندارد'),{status:400});
      const stock=await client.query('UPDATE products SET stock=stock-$2 WHERE id=$1 AND stock>=$2 RETURNING id',[productId,qty]);
      if(!stock.rowCount)throw Object.assign(new Error('موجودی کالا تغییر کرده است؛ سبد را تازه‌سازی کنید'),{status:409});
      lines.push({productId:p.id,name:p.name,qty,unitPrice:p.price,seller:p.seller,sellerId:p.seller_id});total+=Number(p.price)*qty;
    }
    if(!Number.isSafeInteger(total)||total<=0)throw Object.assign(new Error('مبلغ سفارش معتبر نیست'),{status:400});
    const {rows}=await client.query("INSERT INTO orders(user_id,total_amount,currency,status,reserved_until) VALUES($1,$2,'IRT','pending_payment',now()+interval '30 minutes') RETURNING id,total_amount,status,created_at,reserved_until",[req.user.id,total]);
    for(const line of lines)await client.query('INSERT INTO order_items(order_id,product_id,seller_id,product_name,quantity,unit_price) VALUES($1,$2,$3,$4,$5,$6)',[rows[0].id,line.productId,line.sellerId,line.name,line.qty,line.unitPrice]);
    await client.query('COMMIT');
    res.json({ok:true,order:{id:rows[0].id,items:lines,total:Number(rows[0].total_amount),status:rows[0].status,createdAt:rows[0].created_at,reservedUntil:rows[0].reserved_until},message:'موجودی کالا برای ۳۰ دقیقه رزرو شد. سفارش را در این مهلت پرداخت کنید.'});
  }catch(e){await client.query('ROLLBACK');res.status(e.status||500).json({error:e.status?e.message:'ثبت سفارش انجام نشد'});}
  finally{client.release();}
}));

function zarinpalConfig(){
  const merchantId=process.env.ZARINPAL_MERCHANT_ID;
  const appBase=String(process.env.APP_BASE_URL||process.env.RENDER_EXTERNAL_URL||'').replace(/\/+$/,'');
  if(!merchantId)throw new Error('ZARINPAL_MERCHANT_ID is not configured');
  if(!appBase)throw new Error('APP_BASE_URL is not configured');
  const parsed=new URL(appBase);
  if(process.env.NODE_ENV==='production'&&parsed.protocol!=='https:')throw new Error('APP_BASE_URL must use HTTPS in production');
  const sandbox=process.env.ZARINPAL_SANDBOX==='true';
  return {
    merchantId, appBase,
    apiBase:sandbox?'https://sandbox.zarinpal.com':'https://payment.zarinpal.com',
    startPay:sandbox?'https://sandbox.zarinpal.com/pg/StartPay/':'https://www.zarinpal.com/pg/StartPay/'
  };
}
async function zarinpalPost(url,body){
  const response=await fetch(url,{
    method:'POST',
    headers:{'Content-Type':'application/json','Accept':'application/json'},
    body:JSON.stringify(body),
    signal:AbortSignal.timeout(15000)
  });
  if(!response.ok)throw new Error('ZarinPal HTTP '+response.status);
  return response.json();
}
app.post('/api/orders/:id/pay',auth,asyncRoute(async(req,res)=>{
  const orderId=Number(req.params.id);
  if(!Number.isSafeInteger(orderId)||orderId<1)return res.status(400).json({error:'شناسه سفارش نامعتبر است'});
  const config=zarinpalConfig();
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await expirePendingOrders(client);
    const orderResult=await client.query(
      "SELECT id,user_id,total_amount,currency,status FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [orderId,req.user.id]
    );
    const order=orderResult.rows[0];
    if(!order){await client.query('ROLLBACK');return res.status(404).json({error:'سفارش پیدا نشد'});}
    if(order.status==='paid'){await client.query('ROLLBACK');return res.status(409).json({error:'این سفارش قبلاً پرداخت شده است'});}
    if(order.status!=='pending_payment'||order.currency!=='IRT'){
      await client.query('ROLLBACK');
      return res.status(400).json({error:'وضعیت یا واحد پول سفارش برای پرداخت معتبر نیست'});
    }
    const pending=await client.query(
      "SELECT authority FROM payment_attempts WHERE order_id=$1 AND status='pending' ORDER BY id DESC LIMIT 1",
      [order.id]
    );
    if(pending.rowCount){
      await client.query('COMMIT');
      return res.json({paymentUrl:config.startPay+encodeURIComponent(pending.rows[0].authority)});
    }
    const amountToman=Number(order.total_amount);
    const amountRial=amountToman*10;
    if(!Number.isSafeInteger(amountToman)||!Number.isSafeInteger(amountRial)||amountRial<10000){
      await client.query('ROLLBACK');
      return res.status(400).json({error:'مبلغ سفارش برای درگاه معتبر نیست'});
    }
    const callbackUrl=config.appBase+'/api/payments/zarinpal/callback';
    const gateway=await zarinpalPost(config.apiBase+'/pg/v4/payment/request.json',{
      merchant_id:config.merchantId,
      amount:amountRial,
      currency:'IRR',
      description:'پرداخت سفارش شماره '+order.id+' در Mr.Amir',
      callback_url:callbackUrl,
      metadata:{email:req.user.email,order_id:String(order.id)}
    });
    if(gateway?.data?.code!==100||!gateway.data.authority){
      await client.query('ROLLBACK');
      console.error('ZarinPal request rejected for order',order.id,'code',gateway?.data?.code);
      return res.status(502).json({error:'درخواست پرداخت از زرین‌پال پذیرفته نشد. کمی بعد دوباره تلاش کنید.'});
    }
    await client.query(
      "INSERT INTO payment_attempts(order_id,user_id,authority,amount_toman,amount_rial,status) VALUES($1,$2,$3,$4,$5,'pending')",
      [order.id,req.user.id,gateway.data.authority,amountToman,amountRial]
    );
    await client.query('COMMIT');
    res.json({paymentUrl:config.startPay+encodeURIComponent(gateway.data.authority)});
  }catch(e){
    await client.query('ROLLBACK');
    throw e;
  }finally{client.release();}
}));
app.get('/api/payments/zarinpal/callback',asyncRoute(async(req,res)=>{
  const config=zarinpalConfig();
  const authority=String(req.query.Authority||'').trim().slice(0,64);
  const status=String(req.query.Status||'');
  const resultUrl=(state,orderId)=>config.appBase+'/?payment='+encodeURIComponent(state)+(orderId?'&order='+encodeURIComponent(orderId):'');
  if(!authority)return res.redirect(resultUrl('failed'));
  const found=await pool.query(
    'SELECT id,order_id,amount_rial,status FROM payment_attempts WHERE authority=$1',
    [authority]
  );
  const payment=found.rows[0];
  if(!payment)return res.redirect(resultUrl('failed'));
  if(payment.status==='paid')return res.redirect(resultUrl('success',payment.order_id));
  if(status!=='OK'){
    const cancelClient=await pool.connect();
    try{
      await cancelClient.query('BEGIN');
      const lockedOrder=await cancelClient.query("SELECT id,status FROM orders WHERE id=$1 FOR UPDATE",[payment.order_id]);
      const lockedPayment=await cancelClient.query("SELECT id,status FROM payment_attempts WHERE id=$1 FOR UPDATE",[payment.id]);
      if(lockedOrder.rows[0]?.status==='pending_payment'){
        const lines=await cancelClient.query("SELECT product_id,SUM(quantity)::int AS quantity FROM order_items WHERE order_id=$1 AND product_id IS NOT NULL GROUP BY product_id",[payment.order_id]);
        for(const line of lines.rows)await cancelClient.query("UPDATE products SET stock=stock+$2 WHERE id=$1",[line.product_id,line.quantity]);
        await cancelClient.query("UPDATE orders SET status='cancelled',reserved_until=NULL WHERE id=$1",[payment.order_id]);
      }
      if(lockedPayment.rows[0]?.status==='pending')await cancelClient.query("UPDATE payment_attempts SET status='failed' WHERE id=$1",[payment.id]);
      await cancelClient.query('COMMIT');
    }catch(e){await cancelClient.query('ROLLBACK');throw e;}finally{cancelClient.release();}
    return res.redirect(resultUrl('cancelled',payment.order_id));
  }
  let verification;
  try{
    verification=await zarinpalPost(config.apiBase+'/pg/v4/payment/verify.json',{
      merchant_id:config.merchantId,
      amount:Number(payment.amount_rial),
      authority
    });
  }catch(e){
    console.error('ZarinPal verification request failed for payment',payment.id,e.message);
    return res.redirect(resultUrl('verification_error',payment.order_id));
  }
  const code=verification?.data?.code;
  if(code!==100&&code!==101){
    await pool.query("UPDATE payment_attempts SET status='failed' WHERE id=$1 AND status='pending'",[payment.id]);
    console.error('ZarinPal verification rejected for payment',payment.id,'code',code);
    return res.redirect(resultUrl('failed',payment.order_id));
  }
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const locked=await client.query('SELECT id,order_id,status FROM payment_attempts WHERE id=$1 FOR UPDATE',[payment.id]);
    if(!locked.rowCount){await client.query('ROLLBACK');return res.redirect(resultUrl('failed',payment.order_id));}
    if(locked.rows[0].status!=='paid'){
      const orderLock=await client.query("SELECT id,status FROM orders WHERE id=$1 FOR UPDATE",[payment.order_id]);
      await client.query(
        "UPDATE payment_attempts SET status='paid',ref_id=COALESCE($2,ref_id),verified_at=now() WHERE id=$1",
        [payment.id,verification?.data?.ref_id?String(verification.data.ref_id):null]
      );
      if(orderLock.rows[0]?.status==='pending_payment'){
        await client.query("UPDATE orders SET status='paid',reserved_until=NULL WHERE id=$1",[payment.order_id]);
      }else{
        await client.query("UPDATE orders SET status='refund_required',reserved_until=NULL WHERE id=$1",[payment.order_id]);
        console.error('Payment verified after inventory reservation ended; manual refund required for order',payment.order_id);
      }
    }
    await client.query('COMMIT');
    return res.redirect(resultUrl('success',payment.order_id));
  }catch(e){
    await client.query('ROLLBACK');
    throw e;
  }finally{client.release();}
}));

app.get('/api/admin/overview',auth,admin,asyncRoute(async(req,res)=>{
  const [users,products,orders,sellerRequests,payouts]=await Promise.all([
    pool.query('SELECT id,name,email,role FROM users ORDER BY id DESC'),
    pool.query('SELECT p.*,u.name AS seller FROM products p JOIN users u ON u.id=p.seller_id ORDER BY p.id DESC'),
    pool.query('SELECT * FROM orders ORDER BY id DESC'),
    pool.query('SELECT * FROM seller_requests ORDER BY id DESC'),
    pool.query('SELECT * FROM payout_requests ORDER BY id DESC')
  ]);
  res.json({users:users.rows,products:products.rows,orders:orders.rows,sellerRequests:sellerRequests.rows,payouts:payouts.rows});
}));
app.post('/api/admin/sellers/:id/approve',auth,admin,asyncRoute(async(req,res)=>{
  const client=await pool.connect();try{await client.query('BEGIN');
    const u=await client.query("UPDATE users SET role='seller' WHERE id=$1 RETURNING id",[req.params.id]);
    if(!u.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'کاربر پیدا نشد'});}
    await client.query("UPDATE seller_requests SET status='approved',reviewed_at=now() WHERE user_id=$1 AND status='pending'",[req.params.id]);
    await client.query('COMMIT');res.json({ok:true});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.post('/api/admin/products/:id/approve',auth,admin,asyncRoute(async(req,res)=>{
  const r=await pool.query('UPDATE products SET approved=true WHERE id=$1 RETURNING id',[req.params.id]);
  if(!r.rowCount)return res.status(404).json({error:'کالا پیدا نشد'});res.json({ok:true});
}));
app.post('/api/admin/payouts/:id/mark-paid',auth,admin,asyncRoute(async(req,res)=>{
  const payoutId=Number(req.params.id);
  const reference=String(req.body.providerReference||'').trim().slice(0,160);
  if(!Number.isSafeInteger(payoutId)||payoutId<1||!reference)return res.status(400).json({error:'شناسه درخواست و شماره پیگیری انتقال بانکی لازم است'});
  const result=await pool.query("UPDATE payout_requests SET status='paid',provider_reference=$2,processed_at=now() WHERE id=$1 AND status='pending' RETURNING id,amount,status,provider_reference,processed_at",[payoutId,reference]);
  if(!result.rowCount)return res.status(409).json({error:'درخواست پیدا نشد یا قبلاً پردازش شده است'});
  res.json({ok:true,payout:result.rows[0],message:'وضعیت درخواست ثبت شد؛ این عملیات انتقال بانکی انجام نمی‌دهد.'});
}));
app.post('/api/seller/payout-requests',auth,asyncRoute(async(req,res)=>{
  if(req.user.role!=='seller')return res.status(403).json({error:'این بخش مخصوص فروشندگان تأییدشده است'});
  const amount=Number(req.body.amount);
  if(!Number.isSafeInteger(amount)||amount<=0)return res.status(400).json({error:'مبلغ درخواست معتبر نیست'});
  const commission=Math.min(50,Math.max(0,Number(process.env.PLATFORM_COMMISSION_PERCENT||10)));
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",['seller-payout-'+req.user.id]);
    const balance=await client.query(`
      SELECT GREATEST(
        COALESCE((SELECT SUM(oi.quantity*oi.unit_price*(100-$2)/100) FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.seller_id=$1 AND o.status='paid'),0)
        - COALESCE((SELECT SUM(amount) FROM payout_requests WHERE seller_id=$1 AND status IN ('pending','paid')),0),
      0) AS available
    `,[req.user.id,commission]);
    const available=Number(balance.rows[0].available);
    if(amount>available){await client.query('ROLLBACK');return res.status(400).json({error:'موجودی قابل تسویه کافی نیست. فقط سفارش‌های پرداخت‌شده در محاسبه لحاظ می‌شوند.'});}
    const {rows}=await client.query("INSERT INTO payout_requests(seller_id,amount,status) VALUES($1,$2,'pending') RETURNING id,amount,status,created_at",[req.user.id,amount]);
    await client.query('COMMIT');
    res.status(201).json({ok:true,payout:rows[0],message:'درخواست تسویه ثبت شد؛ انتقال بانکی تا اتصال ارائه‌دهنده تسویه انجام نمی‌شود.'});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.get('/health',asyncRoute(async(req,res)=>{await pool.query('SELECT 1');res.json({ok:true,app:'Mr.Amir',database:'connected'});}));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'خطای داخلی سرور'});});

const dbReady=initDb().then(()=>{if(process.env.CLOUDFLARE_WORKER!=='true')app.listen(PORT,'0.0.0.0',()=>console.log('Mr.Amir API listening on '+PORT));}).catch(err=>{console.error('Database initialization failed:',err);if(process.env.CLOUDFLARE_WORKER!=='true')process.exit(1);throw err;});
module.exports={app,dbReady};
