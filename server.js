const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be configured in production');
}
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
const DB = path.join(__dirname, 'data.json');

function load() {
  if (!fs.existsSync(DB)) fs.writeFileSync(DB, JSON.stringify({
    users: [], products: [
      {id:1,name:'هدفون بی‌سیم',category:'دیجیتال',price:1850000,stock:12,seller:'Mr.Amir',approved:true},
      {id:2,name:'ساعت هوشمند',category:'دیجیتال',price:2400000,stock:8,seller:'Mr.Amir',approved:true},
      {id:3,name:'کیف روزمره',category:'مد و پوشاک',price:890000,stock:10,seller:'Mr.Amir',approved:true},
      {id:4,name:'کفش اسپرت',category:'مد و پوشاک',price:1750000,stock:7,seller:'Mr.Amir',approved:true},
      {id:5,name:'چراغ دکوراتیو',category:'خانه و زندگی',price:650000,stock:15,seller:'Mr.Amir',approved:true},
      {id:6,name:'ماگ سرامیکی',category:'خانه و زندگی',price:290000,stock:20,seller:'Mr.Amir',approved:true},
      {id:7,name:'کتاب آموزشی',category:'کتاب و آموزش',price:320000,stock:30,seller:'Mr.Amir',approved:true},
      {id:8,name:'کوله‌پشتی',category:'لوازم جانبی',price:990000,stock:9,seller:'Mr.Amir',approved:true}
    ], orders: [], sellerRequests: []
  }, null, 2));
  return JSON.parse(fs.readFileSync(DB, 'utf8'));
}
let db = load();
function save(){ fs.writeFileSync(DB, JSON.stringify(db,null,2)); }
app.use(express.json());
app.use(express.urlencoded({extended:true}));
app.use(session({secret:process.env.SESSION_SECRET || 'local-development-only-secret-change-me',resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production'}}));
app.use(express.static(path.join(__dirname,'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const safe = u => u && ({id:u.id,name:u.name,email:u.email,role:u.role});
function auth(req,res,next){ if(!req.session.userId) return res.status(401).json({error:'ابتدا وارد شوید'}); req.user=db.users.find(u=>u.id===req.session.userId); if(!req.user) return res.status(401).json({error:'نشست نامعتبر'}); next(); }
function admin(req,res,next){ if(req.user.role!=='admin') return res.status(403).json({error:'دسترسی مدیر لازم است'}); next(); }

app.post('/api/register', async (req,res)=>{
  const {name,email,password}=req.body;
  if(!name || !email || !password || password.length<8) return res.status(400).json({error:'نام، ایمیل و رمز حداقل ۸ کاراکتری لازم است'});
  if(db.users.some(u=>u.email.toLowerCase()===email.toLowerCase())) return res.status(409).json({error:'این ایمیل قبلاً ثبت شده است'});
  const user={id:Date.now(),name,email,password:await bcrypt.hash(password,10),role:'customer'};
  db.users.push(user); save(); req.session.userId=user.id; res.json({user:safe(user)});
});
app.post('/api/login', async (req,res)=>{
  const u=db.users.find(x=>x.email.toLowerCase()===String(req.body.email||'').toLowerCase());
  if(!u || !(await bcrypt.compare(req.body.password||'',u.password))) return res.status(401).json({error:'ایمیل یا رمز نادرست است'});
  req.session.userId=u.id; res.json({user:safe(u)});
});
app.post('/api/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/me',(req,res)=>{const u=db.users.find(x=>x.id===req.session.userId);res.json({user:safe(u)});});
app.get('/api/products',(req,res)=>res.json(db.products.filter(p=>p.approved)));
app.post('/api/seller-request',auth,(req,res)=>{
  if(req.user.role==='seller'||req.user.role==='admin') return res.json({ok:true,message:'حساب شما دسترسی فروشندگی دارد'});
  const businessName=String(req.body.businessName||'').trim().slice(0,100);
  const province=String(req.body.province||'').trim().slice(0,60);
  const city=String(req.body.city||'').trim().slice(0,60);
  const phone=String(req.body.phone||'').trim().slice(0,25);
  if(!businessName||!province||!city||!phone) return res.status(400).json({error:'نام کسب‌وکار، استان، شهر و شماره تماس را کامل کنید'});
  if(!db.sellerRequests.some(x=>x.userId===req.user.id&&x.status==='pending')) db.sellerRequests.push({id:Date.now(),userId:req.user.id,name:businessName,province,city,phone,status:'pending',createdAt:new Date().toISOString()});
  save(); res.json({ok:true,message:'درخواست فروشندگی شما ثبت شد و پس از بررسی مدیر نتیجه اعلام می‌شود'});
});
app.post('/api/products',auth,(req,res)=>{
  if(!['seller','admin'].includes(req.user.role)) return res.status(403).json({error:'ابتدا باید فروشنده تأییدشده باشید'});
  const {name,category,price,stock}=req.body;
  if(!name||!category||Number(price)<=0||Number(stock)<0) return res.status(400).json({error:'اطلاعات کالا کامل نیست'});
  const p={id:Date.now(),name,category,price:Number(price),stock:Number(stock),seller:req.user.name,sellerId:req.user.id,approved:false};
  db.products.push(p);save();res.json({ok:true,product:p,message:'کالا برای تأیید مدیر ارسال شد'});
});
app.post('/api/orders',auth,(req,res)=>{
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!items.length) return res.status(400).json({error:'سبد خرید خالی است'});
  let total=0, lines=[];
  for(const item of items){const p=db.products.find(x=>x.id===Number(item.id)&&x.approved);const qty=Math.max(1,Math.floor(Number(item.qty)||1));if(!p||p.stock<qty)return res.status(400).json({error:'کالا موجود نیست یا موجودی کافی ندارد'});lines.push({productId:p.id,name:p.name,qty,unitPrice:p.price,seller:p.seller});total+=p.price*qty;}
  for(const line of lines){const p=db.products.find(x=>x.id===line.productId);p.stock-=line.qty;}
  const order={id:Date.now(),userId:req.user.id,items:lines,total,status:'demo-unpaid',createdAt:new Date().toISOString()};
  db.orders.push(order);save();res.json({ok:true,order,message:'سفارش آزمایشی ثبت شد؛ پرداخت واقعی فعال نیست'});
});
app.get('/api/admin/overview',auth,admin,(req,res)=>res.json({users:db.users.map(safe),products:db.products,orders:db.orders,sellerRequests:db.sellerRequests}));
app.post('/api/admin/sellers/:id/approve',auth,admin,(req,res)=>{
  const u=db.users.find(x=>x.id===Number(req.params.id));if(!u)return res.status(404).json({error:'کاربر پیدا نشد'});
  u.role='seller';db.sellerRequests=db.sellerRequests.filter(x=>x.userId!==u.id);save();res.json({ok:true});
});
app.post('/api/admin/products/:id/approve',auth,admin,(req,res)=>{
  const p=db.products.find(x=>x.id===Number(req.params.id));if(!p)return res.status(404).json({error:'کالا پیدا نشد'});
  p.approved=true;save();res.json({ok:true});
});
app.get('/health',(req,res)=>res.json({ok:true,app:'Mr.Amir'}));
app.listen(PORT,'0.0.0.0',()=>console.log(`Mr.Amir running on ${PORT}`));
