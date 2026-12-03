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

app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:true}));
app.use(session({
  store: new pgSession({ pool, tableName:'user_sessions', createTableIfMissing:true }),
  secret: process.env.SESSION_SECRET || 'local-development-only-secret-change-me',
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:7*24*60*60*1000}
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
  const {rows}=await pool.query("SELECT p.id,p.name,p.category,p.price,p.stock,u.name AS seller,p.seller_id AS \"sellerId\" FROM products p JOIN users u ON u.id=p.seller_id WHERE p.approved=true AND p.active=true ORDER BY p.created_at DESC");
  res.json(rows);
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
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const lines=[];let total=0;
    for(const item of items){
      const qty=Math.floor(Number(item.qty));
      if(!Number.isSafeInteger(qty)||qty<1||qty>100)throw Object.assign(new Error('تعداد کالا نامعتبر است'),{status:400});
      const {rows}=await client.query('SELECT p.id,p.name,p.price,p.stock,p.seller_id,u.name AS seller FROM products p JOIN users u ON u.id=p.seller_id WHERE p.id=$1 AND p.approved=true AND p.active=true FOR UPDATE OF p',[Number(item.id)]);
      const p=rows[0];if(!p||p.stock<qty)throw Object.assign(new Error('کالا موجود نیست یا موجودی کافی ندارد'),{status:400});
      lines.push({productId:p.id,name:p.name,qty,unitPrice:p.price,seller:p.seller,sellerId:p.seller_id});total+=Number(p.price)*qty;
    }
    const {rows}=await client.query("INSERT INTO orders(user_id,total_amount,currency,status) VALUES($1,$2,'IRR','pending_payment') RETURNING id,total_amount,status,created_at",[req.user.id,total]);
    for(const line of lines)await client.query('INSERT INTO order_items(order_id,product_id,seller_id,product_name,quantity,unit_price) VALUES($1,$2,$3,$4,$5,$6)',[rows[0].id,line.productId,line.sellerId,line.name,line.qty,line.unitPrice]);
    await client.query('COMMIT');
    res.json({ok:true,order:{id:rows[0].id,items:lines,total:Number(rows[0].total_amount),status:rows[0].status,createdAt:rows[0].created_at},message:'سفارش ثبت شد؛ برای پرداخت باید درگاه بانکی متصل شود.'});
  }catch(e){await client.query('ROLLBACK');res.status(e.status||500).json({error:e.status?e.message:'ثبت سفارش انجام نشد'});}
  finally{client.release();}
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

initDb().then(()=>app.listen(PORT,'0.0.0.0',()=>console.log('Mr.Amir API listening on '+PORT))).catch(err=>{console.error('Database initialization failed:',err);process.exit(1);});
