const main = document.querySelector('#main')
const page = new URL(location.href)
const params = page.searchParams
const escape = (value) => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const money = value => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100)
const date = (time) => new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:site.timeZone}).format(time)
const image = (url,alt,eager=false) => url
  ? '<img src="'+escape(url)+'" alt="'+escape(alt)+'" '+(eager?'fetchpriority="high"':'loading="lazy"')+
    (/^\/assets\/demo-\d+\.webp$/.test(url)?' srcset="'+escape(url.replace('.webp','-320.webp'))+' 320w, '+escape(url)+' 640w" sizes="(max-width: 680px) 46vw, 320px"':'')+'>'
  : '<div class="placeholder">Photo pending</div>'
const field = (name,label,type='text',value='',extra='') => '<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+escape(value)+'" '+extra+'></label>'
const button = (name,style='primary') => '<button class="'+style+'">'+name+'</button>'
const policy = 'All sales final · Exchanges within 10 days'
const brand = '<a class="brand" href="/"><span class="brand-mark" aria-hidden="true">LH</span>Liquidation Hub</a>'
const section = (title,description='') => '<header class="page-head"><h1>'+escape(title)+'</h1>'+(description?'<p>'+escape(description)+'</p>':'')+'</header>'
const read = (key,fallback) => { try {return JSON.parse(localStorage.getItem(key))??fallback} catch {return fallback} }
const write = (key,value) => localStorage.setItem(key,JSON.stringify(value))
const categoryImages = [
  ['Home & Kitchen','home-kitchen'],['Electronics','electronics'],['Furniture','furniture'],['Tools','tools']
]
let site = { demo:true,timeZone:'America/New_York' }
let products = []
let catalogProblem = ''
let basket = read('lh-basket',[])
let staffData

async function api(path, data, opts={}) {
  const init = data === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}
  const response = await fetch(path, { cache:'no-store',...init,...opts,headers:{...init.headers,...opts.headers} })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.message),{status:response.status})
  return result
}

function header() {
  document.querySelector('#header').innerHTML = '<header class="header"><div class="shell"><div class="nav-main">'+brand+
    '<form class="search-bar" action="/shop" role="search"><input name="q" aria-label="Search products" maxlength="120" placeholder="Search products, categories, or SKU" value="'+escape(params.get('q'))+'"><button aria-label="Search">⌕</button></form>'+
    '<a class="basket" href="/cart">Basket <span class="count">'+basket.reduce((sum,line)=>sum+line.quantity,0)+'</span></a></div>'+
    '<nav class="nav-links" aria-label="Main navigation"><a href="/shop">Shop all</a><a href="/#categories">Categories</a><a href="/shop?filter=clearance">Clearance</a><a href="/shop?filter=one">Almost gone</a><a href="/how-it-works">How reservations work</a><a href="/wholesale">Wholesale</a><a href="/contact">Visit & contact</a><a href="/track">Track order</a></nav></div></header>'
  document.querySelector('#footer').innerHTML = '<footer class="footer"><div class="shell split">'+brand+'<nav class="row" aria-label="Footer"><a href="/about">About</a><a href="/faq">FAQ</a><a href="/policies">Exchange policy</a><a href="/admin">Staff workspace</a></nav></div></footer>'
}

function card(p) {
  const status = p.available===0?'Sold out':p.confirmationRequired?'Staff confirmation':p.available===1?'Only 1 left':p.available<=3?'Low stock':'In stock'
  return '<article class="product"><a href="/products/'+p.id+'" tabindex="-1" aria-hidden="true">'+image(p.photo,'')+'</a>'+
    '<div class="product-body"><div class="tags">'+(p.demo?'<span class="tag">Demo</span>':'')+
    (p.sale?'<span class="tag orange">Clearance</span>':'')+'<span class="tag '+(p.available===1?'orange':p.available>0?'green':'')+'">'+status+'</span></div>'+
    '<h3><a href="/products/'+p.id+'">'+escape(p.name)+'</a></h3><p class="meta muted">'+escape(p.condition)+' · '+escape(p.sku)+'</p><div class="price">'+money(p.price)+'</div>'+
    '<a class="button secondary" href="/products/'+p.id+'">View product</a></div></article>'
}

function home() {
  const featured = products.filter(p=>p.available>0 && p.sale).slice(0,4)
  return '<div class="shell hero-wrap"><section class="hero">'+image('/assets/warehouse.webp','',true)+
    '<div class="hero-copy"><div class="eyebrow">Liquidation warehouse</div><h1>Warehouse finds worth picking up.</h1><p>Shop home and kitchen, electronics, tools and more. Reserve available items for 48 hours and pay when you collect.</p>'+
    '<div class="row"><a class="button gold" href="/shop">Shop available inventory</a><a class="button secondary" href="/how-it-works">How reservations work</a></div></div></section>'+
    '<div class="benefits"><div><strong>48-hour hold</strong><br><small>From the time your reservation is confirmed</small></div><div><strong>Pay at the warehouse</strong><br><small>No online payment at checkout</small></div><div><strong>Need delivery?</strong><br><small>Get a staff-confirmed quote</small></div></div></div>'+
    '<section class="shell block" id="categories"><div class="split"><h2>Shop by department</h2><a href="/shop">All departments</a></div>'+
    '<div class="categories">'+categoryImages.map(([label,file])=>'<a class="category" href="/shop?category='+encodeURIComponent(label)+'">'+image('/assets/'+file+'.webp','')+'<span>'+escape(label)+'</span></a>').join('')+'</div></section>'+
    (featured.length?'<section class="shell block"><div class="split"><h2>Warehouse deals</h2><a href="/shop?filter=clearance">Shop clearance</a></div><div class="grid">'+featured.map(card).join('')+'</div></section>':'')+
    (catalogProblem?'<div class="shell"><p class="alert">'+escape(catalogProblem)+' <a class="text-link" href="/shop">Try the shop</a></p></div>':'')
}

function options(values,selected) {
  return values.map(value=>'<option'+(selected===value?' selected':'')+'>'+escape(value)+'</option>').join('')
}
function namedOptions(values,selected) {
  return values.map(([value,name])=>'<option value="'+escape(value)+'"'+(selected===value?' selected':'')+'>'+escape(name)+'</option>').join('')
}
function shop() {
  const q=(params.get('q')??'').trim().toLowerCase()
  const category=params.get('category')??''
  const filter=params.get('filter')??''
  const condition=params.get('condition')??''
  const sort=params.get('sort')??''
  const list=products.filter(p=>(!category||p.category===category)&&(!condition||p.condition===condition)&&
    (!q||[p.name,p.sku,p.description,p.category].join(' ').toLowerCase().includes(q))&&
    (filter==='one'?p.available===1:filter==='clearance'?p.sale&&p.available>0:filter==='stock'?p.available>0:true))
  if (sort==='price-low') list.sort((a,b)=>a.price-b.price)
  if (sort==='price-high') list.sort((a,b)=>b.price-a.price)
  if (sort==='new') list.sort((a,b)=>b.id-a.id)
  const totalPages=Math.max(1,Math.ceil(list.length/16))
  const current=Math.max(1,Math.min(totalPages,Number(params.get('page'))||1))
  const linkPage=n=>{const p=new URLSearchParams(params);p.set('page',n);return '/shop?'+escape(p.toString())}
  return '<div class="shell">'+section(category||'Shop the warehouse',site.demo?'Demo merchandise · Sample prices and stock':'Reserve available merchandise for pickup or staff-arranged delivery.')+
    '<form class="panel filters" action="/shop">'+field('q','Search','search',params.get('q'),'maxlength="120"')+
    '<label>Department<select name="category"><option value="">All departments</option>'+options([...new Set(products.map(p=>p.category))].sort(),category)+'</select></label>'+
    '<label>Availability<select name="filter">'+namedOptions([['','Any'],['stock','In stock'],['one','Only 1 left'],['clearance','Clearance']],filter)+'</select></label>'+
    '<label>Condition<select name="condition"><option value="">Any condition</option>'+options(site.conditions,condition)+'</select></label>'+
    '<label>Sort<select name="sort">'+namedOptions([['','Recommended'],['new','Newest'],['price-low','Price: low to high'],['price-high','Price: high to low']],sort)+'</select></label><div class="wide row">'+button('Apply filters')+'<a href="/shop">Clear filters</a></div></form>'+
    (catalogProblem?'<div class="alert">'+escape(catalogProblem)+' <a href="/shop" class="text-link">Retry</a></div>':
      list.length?'<p class="muted">'+list.length+' products</p><div class="grid">'+list.slice((current-1)*16,current*16).map(card).join('')+'</div>':
      '<div class="panel">No products match these filters. <a class="text-link" href="/shop">Browse all products</a>.</div>')+
    (totalPages>1?'<nav class="page-nav row" aria-label="Product pages">'+(current>1?'<a class="button secondary" href="'+linkPage(current-1)+'">Previous</a>':'')+
      '<span>Page '+current+' of '+totalPages+'</span>'+(current<totalPages?'<a class="button secondary" href="'+linkPage(current+1)+'">Next</a>':'')+'</nav>':'')+'</div>'
}
function product(p) {
  if (!p) return '<div class="shell">'+section('Product unavailable',catalogProblem||'Browse the shop for available merchandise.')+'<a class="button" href="/shop">Shop all products</a></div>'
  const availability=p.available===0?'Sold out':p.available===1?'Only 1 left in stock':p.available+' available'
  return '<div class="shell block"><p><a class="text-link" href="/shop">Shop</a> / <a href="/shop?category='+encodeURIComponent(p.category)+'">'+escape(p.category)+'</a></p><div class="detail">'+
    '<div class="detail-image">'+(p.photo?'<a href="'+escape(p.photo)+'" aria-label="View full-size photo">'+image(p.photo,p.name,true)+'</a>':image('',''))+'</div><section>'+
    '<div class="tags">'+(p.demo?'<span class="tag">Demo product</span>':'')+(p.sale?'<span class="tag orange">Clearance</span>':'')+'</div><h1>'+escape(p.name)+'</h1><p class="muted">'+escape(p.sku)+'</p>'+
    '<p class="price">'+money(p.price)+'</p><p><strong>'+availability+'</strong></p><p>'+escape(p.description)+'</p><p><strong>Condition</strong> · '+escape(p.condition)+'</p>'+
    (p.confirmationRequired?'<p class="alert">Staff confirm stock and set the merchandise aside before your 48-hour hold begins.</p>':'')+
    (p.available?'<form id="add" class="stack" data-id="'+p.id+'">'+field('quantity','Quantity','number',1,'required min="1" max="'+Math.min(100,p.available)+'"')+'<div class="row">'+button('Add to basket')+'<a class="button secondary" href="/cart">View basket</a></div><p class="notice" id="added" role="status"></p></form>':'<p>Purchasing is unavailable for this item.</p>')+
    '<p><a class="text-link" href="/how-it-works">Reservation and pickup information</a></p><p class="muted">'+policy+'</p></section></div></div>'
}
function cart() {
  const chosen=basket.map(line=>({p:products.find(p=>p.id===line.id),...line}))
  if (!chosen.length) return '<div class="shell">'+section('Your basket','Add merchandise to start a reservation.')+'<a class="button" href="/shop">Shop products</a></div>'
  const issues=chosen.some(({p,quantity})=>!p||p.available<quantity)
  return '<div class="shell">'+section('Reserve your basket','Choose pickup or request staff-arranged shipping. Payment is arranged with the store.')+
    '<div class="columns"><section class="panel"><h2>Merchandise</h2>'+
    chosen.map(line=>'<div class="order-line"><div><strong>'+escape(line.p?.name??'Unavailable product')+'</strong><p class="meta">'+line.quantity+' × '+(line.p?money(line.p.price):'Unavailable')+'</p>'+
      (line.p?.available?'<form class="row" data-quantity="'+line.id+'">'+field('quantity','Quantity','number',line.quantity,'required min="1" max="'+Math.min(100,line.p.available)+'"')+button('Update quantity','secondary')+'</form>':'')+
      '</div><button class="secondary" data-remove="'+line.id+'">Remove</button></div>').join('')+
    '<p><strong>Subtotal '+money(chosen.reduce((sum,{p,quantity})=>sum+(p?.price??0)*quantity,0))+'</strong></p>'+
    (issues?'<p class="alert">Remove unavailable items or update quantities from the product page.</p>':'')+'</section>'+
    '<section class="panel"><h2>Contact and fulfillment</h2><form class="stack" id="reserve">'+field('name','Full name','text','','required autocomplete="name"')+
    field('email','Email','email','','required autocomplete="email"')+field('phone','Phone','tel','','required autocomplete="tel"')+
    '<label>Fulfillment<select name="method"><option value="pickup">Warehouse pickup</option><option value="shipping">Request shipping or delivery</option></select></label>'+
    '<label id="delivery-details" hidden>Delivery address<textarea name="address" autocomplete="street-address"></textarea></label><p id="shipping-note" hidden>Staff will confirm shipping costs and tax before collecting payment.</p>'+
    '<label class="choice"><input type="checkbox" name="policy" required> I accept the store policy. '+policy+'.</label>'+
    smsConsent()+'<div class="alert" role="alert" id="form-error"></div><button class="primary" '+(issues?'disabled':'')+'>Submit reservation request</button></form></section></div></div>'
}

function orderDetail(order) {
  const minutes = Math.max(0,Math.ceil((order.expires-Date.now())/60000))
  const countdown = Math.floor(minutes/60)+' hr '+(minutes%60)+' min remaining'
  const status = {pending:'Awaiting staff confirmation',held:'Reserved',paid:'Paid · Awaiting fulfillment',completed:'Completed',cancelled:'Canceled',expired:'Expired'}[order.status]
  return '<div class="panel prose"><div class="tags"><span class="tag green">'+status+'</span></div><h2>'+escape(order.id)+'</h2>'+
    (order.status==='pending'?'<p>Staff will confirm the stock before your 48-hour hold begins.</p>':
      order.status==='held'?'<p>Reserved until <strong>'+escape(date(order.expires))+'</strong> · '+escape(countdown)+'</p>':'')+
    '<p>'+escape(order.method==='pickup'?'Warehouse pickup':'Staff-arranged shipping or delivery')+'</p>'+
    (order.method==='pickup' && site.address?'<p>'+escape(site.address)+'</p>':'')+
    '<ul>'+order.lines.map(line=>'<li>'+line.quantity+' × '+escape(line.name)+' · '+money(line.price*line.quantity)+'</li>').join('')+'</ul>'+
    '<p>Merchandise subtotal <strong>'+money(order.subtotal)+'</strong><br>Sales tax '+(order.tax===null?'Pending':money(order.tax))+
    '<br>Shipping '+(order.shipping===null?'Pending staff approval':money(order.shipping))+
    (order.shipping!==null && order.tax!==null?'<br>Total <strong>'+money(order.subtotal+order.tax+order.shipping)+'</strong>':'')+'</p>'+
    (order.tracking?'<p>Tracking · '+escape(order.tracking)+'</p>':'')+'</div>'
}
async function tracking() {
  const access=location.hash.slice(1)
  if (/^[a-f0-9]{64}$/.test(access)) {
    try {
      return '<div class="shell">'+section('Order status','Save this private link to check the order again.')+orderDetail(await api('/api/track/'+access))+'</div>'
    } catch(error) {return '<div class="shell">'+section('Order status')+'<p class="alert">'+escape(error.message)+'</p></div>'}
  }
  return '<div class="shell">'+section('Track an order','Use the private link on your reservation confirmation.')+
    '<form class="panel prose stack" id="lookup">'+field('link','Private order link','text','','required')+button('Open order')+'<div class="alert" role="alert" id="form-error"></div></form></div>'
}

function info() {
  const pages={
    '/how-it-works':['How reservations work','Add merchandise to your basket and submit your contact details. Confirmed holds last 48 hours. Pay and collect at the warehouse or arrange shipping and payment with staff. Items on a request that still needs staff confirmation are held only after staff confirms them.'],
    '/pickup':['Warehouse pickup','Bring your order reference when you collect. Check your order for the exact pickup deadline. Staff record payment and handoff at collection.'],
    '/delivery':['Shipping and delivery','Choose shipping or delivery in your basket. Staff will confirm availability, shipping costs and payment arrangements. Tracking appears on the order when recorded.'],
    '/about':['About Liquidation Hub','Liquidation Hub is a single-warehouse marketplace for general merchandise, including kitchen goods, electronics, furniture, tools, and bulk stock. Product listings show item condition and availability.'],
    '/policies':['Store policies',policy+'. Product pages describe condition, defects or included accessories. The store can confirm exchange eligibility and collection arrangements.'],
    '/faq':['Frequently asked questions','A confirmed reservation lasts 48 hours. Guests can reserve items and track their order using a private link. Shipping and delivery are arranged with staff.'],
    '/contact':['Visit and contact the warehouse',site.address||'Pickup details are provided by the store when a visit is arranged.'],
  }
  if(pathname()==='/wholesale') return '<div class="shell">'+section('Wholesale inquiries','Tell us what you need and the quantity you are looking for.')+
    '<form id="trade" class="panel stack prose">'+field('company','Business name','text','','required')+field('email','Business email','email','','required')+
    field('phone','Phone','tel','','required')+field('quantity','Requested products and quantities','text','','required')+button('Send inquiry')+'<div class="alert" id="form-error" role="status"></div></form></div>'
  const [title,body]=pages[pathname()]??['Explore Liquidation Hub','Browse the shop to find available merchandise.']
  return '<div class="shell">'+section(title)+'<div class="panel prose"><p>'+escape(body)+'</p>'+
    (site.supportPhone?'<p>Phone · '+escape(site.supportPhone)+'</p>':'')+(site.supportEmail?'<p>Email · '+escape(site.supportEmail)+'</p>':'')+
    '<div class="row"><a class="button" href="/shop">Browse the shop</a><a class="button secondary" href="/contact">Contact information</a></div></div></div>'
}
function pathname(){return location.pathname}
function productForm(p={}) {
  const id=p.id??''
  return '<form id="product-editor" class="stack" data-id="'+id+'"><h3>'+ (id?'Edit product':'Add product')+'</h3>'+
    field('sku','SKU','text',p.sku,'required maxlength="40"')+field('name','Name','text',p.name,'required maxlength="120"')+
    field('category','Department','text',p.category,'required maxlength="60"')+'<label>Condition<select name="condition">'+options(site.conditions,p.condition)+'</select></label>'+
    '<label>Description<textarea name="description" rows="3" maxlength="1800" required>'+escape(p.description)+'</textarea></label>'+
    field('price','Price (USD)','number',p.price===undefined?'':(p.price/100).toFixed(2),'required min="0" step=".01"')+
    field('photo','Photo path','text',p.photo,'placeholder="/assets/demo-1.webp"')+'<label>Upload a WebP product photo<input type="file" name="photoFile" accept="image/webp"></label>'+
    '<label class="choice"><input name="active" type="checkbox" '+(p.active?'checked':'')+'> Publish in shop</label><label class="choice"><input name="sale" type="checkbox" '+(p.sale?'checked':'')+'> Clearance</label>'+button('Save product')+'</form>'
}
function orderTools(o) {
  const form=(operation,label,fields='')=>'<form class="panel stack" data-operation="'+operation+'" data-order="'+o.id+'">'+fields+button(label,'secondary')+'</form>'
  return '<details><summary>'+escape(o.id)+' · '+escape(o.name)+' · '+escape(o.status)+' · '+escape(o.method)+'</summary>'+
    orderDetail(o)+'<p>'+escape(o.email)+' · '+escape(o.phone)+(o.address?'<br>'+escape(o.address):'')+'</p>'+
    (can('orders')&&o.status==='pending'?form('confirm','Confirm 48-hour reservation','<label class="choice"><input type="checkbox" name="staged" required> All merchandise is physically set aside from walk-in stock</label>'):'')+
    (can('delivery')&&o.status==='held'&&o.method==='shipping'?form('quote','Save approved shipping charges',field('shipping','Approved shipping (cents)','number',o.shipping,'required min="0"')+field('tax','Sales tax (cents)','number',o.tax,'required min="0"')):'')+
    (can('orders')&&o.status==='held'?form('pay','Record payment',field('receipt','Receipt reference','text','','required')+(o.tax===null?field('tax','Sales tax (cents)','number','','required min="0"'):''))+
      form('extend','Extend hold',field('reason','Reason','text','','required')):'')+
    (can('orders')&&['held','pending'].includes(o.status)?form('cancel','Cancel and release',field('reason','Reason','text','','required')):'')+
    (can('orders')&&o.status==='paid'?form('finish',o.method==='pickup'?'Confirm pickup':'Record shipment',(o.method==='shipping'?field('tracking','Carrier and tracking','text','','required'):'')+
      (o.lines.some(line=>line.requires_pos_receipt)?'<label class="choice"><input type="checkbox" name="reconciled" required> Loyverse receipt and stock verified</label>':'')):'')+'</details>'
}

function can(permission) { return staffData.actor.permissions.includes(permission) }
const staffRoles = {owner:'Owner',manager:'Manager',inventory:'Inventory',fulfillment:'Fulfillment',sales:'Sales'}
const staffPermissions = {
  catalog:['Product catalog','Add, edit and publish products'],
  inventory:['Inventory','Receive stock and manage Loyverse sync'],
  orders:['Reservations and orders','Confirm holds, record payments and complete orders'],
  delivery:['Shipping quotes','View shipping orders and set approved charges'],
  wholesale:['Wholesale','Manage buyers, tier pricing and quotes'],
  audit:['Activity log','Review warehouse and order activity'],
  accounts:['Manage staff','Create users and control staff access']
}
const staffActions = {
  'staff.created':'Account created','staff.profile':'Profile edited','staff.role':'Access saved',
  'staff.enable':'Account enabled','staff.disable':'Account disabled','staff.reset':'Password reset',
  'staff.sessions':'Sessions ended','staff.password-changed':'Password changed'
}
const smsConsent = () => site.smsAvailable ? '<label class="choice"><input type="checkbox" name="sms"> Send reservation updates by text. Message and data rates may apply. Reply STOP to opt out.</label>' : ''
function passwordForm(id='password-change') {
  return '<form id="'+id+'" method="post" class="stack prose">'+field('current','Current password','password','','required maxlength="128" autocomplete="current-password"')+
    field('password','New password','password','','required minlength="14" maxlength="128" autocomplete="new-password"')+button('Change password')+'</form>'
}
const roleOptions = role => namedOptions(staffData.roles.map(key=>[key,staffRoles[key]]),role)
const staffUsernameRules = 'required minlength="3" maxlength="48" pattern="[A-Za-z0-9_.\\-]{3,48}" autocapitalize="none" spellcheck="false"'
const temporaryPasswordRules = 'required minlength="14" maxlength="128" autocomplete="new-password"'
function permissionTags(keys) {
  return keys.length ? '<div class="tags">'+keys.map(key=>'<span class="tag">'+staffPermissions[key][0]+'</span>').join('')+'</div>' : '<p class="meta muted">Account settings only</p>'
}
function staffAccount(user, open) {
  const {id,username,name,role,active,temporary,customPermissions,permissions,lastSignIn}=user
  const status=active?(temporary?'Password setup pending':'Active'):'Disabled'
  const actionForm=(action,body)=>'<form method="post" class="stack staff-action" data-account="'+id+'"><input type="hidden" name="action" value="'+action+'">'+body+'</form>'
  const checks=Object.entries(staffPermissions).filter(([key])=>key!=='accounts').map(([key,[title,detail]])=>
    '<label class="choice staff-permission"><input type="checkbox" name="permission" value="'+key+'" '+(permissions.includes(key)?'checked':'')+
    '><span>'+title+'<small>'+detail+'</small></span></label>').join('')
  return '<details class="staff-account" data-account-search="'+escape((name+' '+username+' '+staffRoles[role]+' '+status).toLowerCase())+'" '+(open===id?'open':'')+
    '><summary><span class="staff-user"><strong>'+escape(name)+'</strong><small>@'+escape(username)+'</small></span>'+
    '<span class="tag">'+staffRoles[role]+'</span><span class="tag '+(active?(temporary?'orange':'green'):'')+'">'+status+'</span></summary>'+
    '<div class="staff-account-body"><p class="meta muted">Last sign-in '+(lastSignIn?escape(date(lastSignIn)):'pending')+'</p>'+permissionTags(permissions)+
    (role==='owner'?'<p class="meta muted">Use <a class="text-link" href="#staff-password">My account</a> to change the owner password.</p>':
      '<div class="staff-account-forms">'+
      actionForm('profile','<h4>Profile</h4>'+field('name','Display name','text',name,'required maxlength="100"')+
        field('username','Username','text',username,staffUsernameRules+' autocomplete="off"')+button('Save profile','secondary'))+
      actionForm('role','<h4>Role and permissions</h4><label>Role<select name="role">'+roleOptions(role)+'</select></label>'+
        '<label>Access type<select name="access">'+namedOptions([['preset','Use role permissions'],['custom','Select individual permissions']],customPermissions?'custom':'preset')+'</select></label>'+
        '<fieldset class="staff-permissions" '+(customPermissions?'':'hidden disabled')+'><legend>Allowed actions</legend>'+checks+'</fieldset>'+
        button('Save permissions','secondary'))+
      actionForm('reset','<h4>Password reset</h4>'+field('password','New temporary password','password','',temporaryPasswordRules)+button('Reset staff password','secondary'))+
      '<div class="stack staff-action"><h4>Account access</h4><p class="meta muted">Ending sessions signs this staff member out on every device.</p>'+
      actionForm('sessions',button('End all sessions','secondary'))+
      actionForm(active?'disable':'enable',button(active?'Disable account':'Enable account','secondary'))+'</div></div>')+'</div></details>'
}
function accountTools(open) {
  const {accounts,rolePermissions,staffActivity}=staffData
  const presets=Object.entries(rolePermissions).map(([role,keys])=>'<div><dt>'+staffRoles[role]+'</dt><dd>'+permissionTags(keys)+'</dd></div>').join('')
  return '<section class="panel staff-management" id="staff-accounts" aria-labelledby="staff-accounts-heading">'+
    '<h2 id="staff-accounts-heading">Manage users &amp; permissions</h2><p class="muted">Search staff by name, username, role, or status. Changes to access or passwords end active sessions.</p>'+
    '<p class="alert" id="account-message" role="status"></p><div class="staff-directory">'+
    '<div><h3>Staff directory <span class="tag">'+accounts.length+'</span></h3><label class="field">Find staff<input id="account-search" type="search" placeholder="Name, username, role or status"></label>'+
    accounts.map(user=>staffAccount(user,open)).join('')+'<p id="staff-no-matches" class="muted" hidden>No staff match your search.</p></div>'+
    '<form method="post" class="stack staff-create panel" id="staff-create"><h3>Add staff member</h3>'+
    field('name','Staff display name','text','','required maxlength="100"')+
    field('username','New staff username','text','',staffUsernameRules+' autocomplete="off" placeholder="e.g. jordan.r"')+
    '<label>Staff role<select name="role">'+roleOptions('inventory')+'</select></label>'+
    field('password','Temporary password','password','',temporaryPasswordRules)+
    '<p class="meta muted">Use at least 14 characters. The staff member chooses a new password at first sign-in.</p>'+button('Create staff account')+'</form></div>'+
    '<details class="staff-reference"><summary>Default role permissions</summary><dl class="staff-role-list">'+presets+'</dl></details>'+
    '<details class="staff-reference"><summary>Recent staff account activity</summary>'+
    (staffActivity.length?'<ul class="staff-history">'+staffActivity.map(event=>{
      const details=JSON.parse(event.details)
      return '<li><strong>'+escape(staffActions[event.kind]??event.kind)+'</strong><span>'+
        escape((details.username??details.staffId)+' · by '+(details.actor??'System'))+'</span><time datetime="'+new Date(event.at).toISOString()+'">'+escape(date(event.at))+'</time></li>'
    }).join('')+'</ul>':'<p class="muted">No account activity yet.</p>')+'</details></section>'
}
function wholesaleTools() {
  const tierOptions=tier=>options(['standard','volume'],tier)
  const buyers=staffData.trade.filter(t=>t.status==='approved')
  const products=staffData.tradeProducts.map(p=>[String(p.id),p.sku+' · '+p.name])
  const productOptions=namedOptions([['','Select product'],...products])
  const quoteRows='<div id="quote-rows" class="stack">'+quoteRow(productOptions,1)+'</div><button type="button" class="secondary" data-add-quote-line>Add quote line</button>'
  return '<section class="panel" id="staff-wholesale"><h2>Wholesale inquiries</h2><div id="trade-link"></div>'+
    (staffData.trade.length?staffData.trade.map(t=>'<details><summary>'+escape(t.company+' · '+t.email+' · '+t.phone+' · '+t.quantity+' · '+t.status)+'</summary>'+
    '<form data-review="'+t.id+'" class="panel stack"><input type="hidden" name="action" value="approve"><label>Buyer tier<select name="tier">'+tierOptions(t.tier)+'</select></label>'+
    field('minimum','Minimum order (USD)','number',t.minimum===null?0:(t.minimum/100).toFixed(2),'required min="0" step=".01"')+button(t.status==='approved'?'Save and rotate private link':'Approve and create private link','secondary')+'</form>'+
    (t.status==='approved'?'<form data-review="'+t.id+'"><input type="hidden" name="action" value="revoke">'+button('Revoke wholesale access','secondary')+'</form>':'')+'</details>').join(''):'<p>No inquiries yet.</p>')+
    '<div class="columns block"><form id="tier-price" class="panel stack"><h3>Wholesale price breaks</h3><label>Product<select required name="productId">'+productOptions+'</select></label>'+
    '<label>Pricing tier<select name="tier">'+tierOptions('standard')+'</select></label>'+field('minimum','Minimum units','number',1,'required min="1" max="100"')+
    field('price','Unit price (USD)','number','','required min="0" step=".01"')+button('Save price break')+
    '<ul>'+staffData.wholesalePrices.map(p=>'<li>'+escape(p.sku+' · '+p.tier+' · '+p.minimum+'+ at '+money(p.price))+'</li>').join('')+'</ul></form>'+
    '<form id="issue-quote" class="panel stack"><h3>Issue a quote</h3><label>Approved business<select name="applicationId" required>'+
    namedOptions([['','Select business'],...buyers.map(t=>[String(t.id),t.company])])+'</select></label>'+quoteRows+
    field('days','Quote valid for (days)','number',7,'required min="1" max="30"')+
    '<button class="primary" '+(buyers.length?'':'disabled')+'>Issue wholesale quote</button></form></div>'+
    '<h3>Quotes</h3>'+staffData.quotes.map(q=>'<details><summary>'+escape(q.id+' · '+q.status+' · '+money(q.subtotal))+'</summary>'+
    '<p>Valid until '+escape(date(q.expires))+'</p><ul>'+q.lines.map(l=>'<li>'+escape(l.sku+' · '+l.quantity+' × '+money(l.price))+'</li>').join('')+'</ul>'+
    (q.status==='open'?'<form data-withdraw="'+q.id+'">'+button('Withdraw quote','secondary')+'</form>':'')+'</details>').join('')+'</section>'
}
function quoteRow(productOptions,number) {
  return '<div class="row"><label>Quote product '+number+'<select name="product" required>'+productOptions+'</select></label>'+
    field('units','Units for line '+number,'number',1,'required min="1" max="100"')+
    (number>1?'<button type="button" class="secondary" data-remove-quote-line>Remove line</button>':'')+'</div>'
}
async function tradePortal() {
  const access=location.hash.slice(1)
  const opening='<div class="shell">'+section('Wholesale quote portal')
  if(!/^[a-f0-9]{64}$/.test(access)) return opening+'<p>Open the private link provided by Liquidation Hub after wholesale approval.</p><a class="button" href="/wholesale">Apply for wholesale</a></div>'
  try {
    const result=await api('/api/wholesale/portal',undefined,{headers:{Authorization:'Bearer '+access}})
    return opening+'<p><strong>'+escape(result.company)+'</strong> · '+escape(result.tier)+' tier · Minimum '+money(result.minimum)+'</p>'+
      (result.quotes.length?result.quotes.map(q=>'<article class="panel prose"><h2>'+escape(q.id)+'</h2><p>'+escape(q.status)+' · Offer expires '+escape(date(q.expires))+'</p>'+
      '<ul>'+q.lines.map(line=>'<li>'+escape(line.name)+' · '+line.quantity+' × '+money(line.price)+'</li>').join('')+'</ul><p><strong>Merchandise subtotal '+money(q.subtotal)+'</strong></p>'+
      (q.orderAccess?'<a class="button" href="/track#'+q.orderAccess+'">Track reservation</a>':q.status==='open'?'<form class="stack" data-accept="'+q.id+'">'+
      '<label>Fulfillment<select name="method"><option value="pickup">Warehouse pickup</option><option value="shipping">Request shipping or delivery</option></select></label>'+
      '<label data-trade-address hidden>Delivery address<textarea name="address"></textarea></label>'+smsConsent()+
      '<label class="choice"><input type="checkbox" name="policy" required> I accept the store policy. '+policy+'.</label>'+
      button('Accept quote and request reservation')+'<div class="alert" data-quote-error role="alert"></div></form>':'')+'</article>').join(''):'<p>No quotes have been issued yet.</p>')+'</div>'
  } catch(error) { return opening+'<p class="alert">'+escape(error.message)+'</p></div>' }
}

function dashboard(selected, openAccount) {
  const logout='<form id="logout">'+button('Sign out','secondary')+'</form>'
  if (staffData.actor.temporary) return '<div class="shell">'+section('Set your staff password','Choose a new password before using the staff workspace.')+
    passwordForm()+'<p class="alert" id="staff-message" role="status"></p>'+logout+'</div>'
  const editing=staffData.products.find(p=>p.id===selected)
  const actor=staffData.actor
  return '<div class="shell">'+section('Staff workspace',site.demo?'Demo store · Changes are saved to local demo inventory.':'Inventory, reservations, and fulfillment')+
    '<div class="staff-toolbar"><div><strong>'+escape(actor.name)+'</strong> <span class="tag">'+staffRoles[actor.role]+'</span>'+
    '<p class="meta muted">@'+escape(actor.username)+'</p></div>'+logout+
    '<nav class="row staff-nav" aria-label="Staff workspace">'+
    (can('catalog')||can('inventory')?'<a href="#staff-stock">Products</a>':'')+(can('orders')||can('delivery')?'<a href="#staff-orders">Orders</a>':'')+
    (can('inventory')?'<a href="#staff-sync">Loyverse</a>':'')+(can('audit')||can('orders')?'<a href="#staff-journal">Activity</a>':'')+
    (can('wholesale')?'<a href="#staff-wholesale">Wholesale</a>':'')+(can('accounts')?'<a href="#staff-accounts">Manage users &amp; permissions</a>':'')+
    '<a href="#staff-password">My account</a></nav></div><p class="alert" id="staff-message" role="status"></p>'+
    (can('catalog')||can('inventory')?'<section class="block" id="staff-stock"><h2>Product catalog</h2><div class="staff-tools"><div class="panel staff-list"><div class="split"><h3>Products</h3>'+(can('catalog')?'<button class="secondary" data-edit="">Add product</button>':'')+'</div>'+
    '<label class="field">Filter by name or SKU<input id="staff-search" type="search" placeholder="Search staff catalog"></label>'+
    staffData.products.map(p=>'<div class="staff-line" data-staff-row="'+escape((p.name+' '+p.sku).toLowerCase())+'"><div class="row"><div class="staff-img">'+image(p.photo,'')+'</div><div><h3>'+escape(p.name)+'</h3><p class="meta">'+escape(p.sku)+' · '+p.stock+' physical · '+p.available+' available · '+(p.active?'Published':'Draft')+'</p></div></div><button class="secondary" data-edit="'+p.id+'">'+(can('catalog')?'Edit':'Manage stock')+'</button></div>').join('')+'</div>'+
    '<div class="panel" id="editor">'+(can('catalog')?productForm(editing):'<h3>Warehouse stock</h3>')+(editing && can('inventory')?'<hr><form class="stack" data-receive="'+editing.id+'">'+field('quantity','Receive units','number','','required min="1"')+button('Post stock receipt','secondary')+'</form>'+
      '<p class="meta muted">'+(editing.remote?'Loyverse mapping: '+escape(editing.remote):'')+'</p>'+
      (!editing.remote?'<form class="stack" data-map="'+editing.id+'">'+field('remote','Loyverse variant ID','text','','required')+button('Map variant','secondary')+'</form>':''):'')+'</div></div></section>':'')+
    (can('orders')||can('delivery')?'<section class="panel" id="staff-orders"><h2>'+(can('orders')?'Reservation orders':'Shipping orders')+'</h2>'+
    (staffData.orders.length?staffData.orders.map(orderTools).join(''):'<p>No reservations yet.</p>')+'</section>':'')+
    (can('inventory')?'<section class="panel" id="staff-sync"><h2>Loyverse stock sync</h2><p>'+ (staffData.loyverse?'Connected configuration. Sync mapped variant balances.':'No live Loyverse connection configured.')+'</p>'+
    (staffData.lastSyncError?'<p class="alert">'+escape(staffData.lastSyncError)+'</p>':'')+
    (staffData.loyverse?'<form id="sync">'+button('Sync stock now')+'</form>':'')+'</section>':'')+
    (can('audit')||can('orders')?'<section class="panel" id="staff-journal"><h2>Activity and notification queue</h2><p>Delivery requires a configured notification provider.</p>'+
    '<ul>'+staffData.notices.map(n=>'<li>'+escape(n.order_id+' · '+n.kind+' · Email: '+n.status+(n.sms?' · SMS: '+n.sms:'')+' · '+date(n.created))+'</li>').join('')+'</ul><h3>Stock and order activity</h3><ul>'+
    staffData.events.map(e=>'<li>'+escape(e.kind)+' · '+escape(JSON.parse(e.details).actor??'System')+' · '+escape(e.order_id??e.product_id??'')+' · '+escape(date(e.at))+'</li>').join('')+'</ul></section>':'')+
    (can('wholesale')?wholesaleTools():'')+(can('accounts')?accountTools(openAccount):'')+
    '<section class="panel" id="staff-password"><h2>My account</h2><h3>Your permissions</h3>'+permissionTags(actor.permissions)+
    '<h3>Change your password</h3>'+passwordForm()+'</section></div>'
}
async function staff(selected, openAccount) {
  document.title='Staff workspace | Liquidation Hub'
  try { staffData=await api('/api/staff/dashboard'); return dashboard(selected,openAccount) }
  catch(error) {
    staffData=null
    if(error.status!==401) return '<div class="shell">'+section('Staff workspace unavailable','Reload to try connecting to the staff workspace.')+
      '<a class="button" href="/admin">Reload workspace</a></div>'
    document.title='Staff sign-in | Liquidation Hub'
    return '<div class="shell staff-entry"><div class="staff-entry-photo">'+image('/assets/warehouse.webp','',true)+'</div>'+
      '<section class="staff-entry-content"><p class="eyebrow">Liquidation Hub</p>'+section('Staff sign-in','Use your individual staff account to open the warehouse workspace.')+
      '<form id="login" method="post" class="stack">'+field('username','Staff username','text','','required maxlength="48" autocomplete="username" autocapitalize="none" spellcheck="false"')+
      field('password','Staff password','password','','required maxlength="128" autocomplete="current-password"')+
      button('Sign in')+'<div class="alert" role="alert" id="form-error"></div></form>'+
      '<p class="meta muted">Need access or a password reset? Contact the store owner.</p></section></div>'
  }
}
function alert(message,id='form-error'){
  const el=document.getElementById(id)
  if(el){el.textContent=message;el.scrollIntoView({block:'nearest'})}
}
async function render(selected, openAccount) {
  header()
  const route=pathname()
  if(route==='/') main.innerHTML=home()
  else if(route==='/shop') main.innerHTML=shop()
  else if(route==='/cart') main.innerHTML=cart()
  else if(route==='/track') main.innerHTML=await tracking()
  else if(route==='/trade') main.innerHTML=await tradePortal()
  else if(route==='/admin') main.innerHTML=await staff(selected,openAccount)
  else if(route.startsWith('/products/')) {const p=products.find(p=>p.id===Number(route.split('/').at(-1)));main.innerHTML=product(p);if(p) document.title=p.name+' | Liquidation Hub'}
  else main.innerHTML=info()
}
main.addEventListener('click',event=>{
  const target=event.target.closest('button')
  if(!target) return
  if(target.hasAttribute('data-add-quote-line')) {
    const rows=document.getElementById('quote-rows')
    if(rows.children.length<30) rows.insertAdjacentHTML('beforeend',quoteRow(rows.querySelector('select').innerHTML,rows.children.length+1))
  } else if(target.hasAttribute('data-remove-quote-line')) {
    target.closest('.row').remove()
  } else if(target.hasAttribute('data-remove')){
    basket=basket.filter(line=>line.id!==Number(target.dataset.remove));write('lh-basket',basket);void render()
  } else if(target.hasAttribute('data-edit')) {
    main.innerHTML=dashboard(Number(target.dataset.edit))
    document.getElementById('editor').scrollIntoView({block:'start'})
  }
})
main.addEventListener('input',event=>{
  if(event.target.id==='staff-search') for(const row of main.querySelectorAll('[data-staff-row]')) row.hidden=!row.dataset.staffRow.includes(event.target.value.toLowerCase())
  if(event.target.id==='account-search') {
    const search=event.target.value.trim().toLowerCase()
    const rows=[...main.querySelectorAll('[data-account-search]')]
    for(const row of rows) row.hidden=!row.dataset.accountSearch.includes(search)
    document.getElementById('staff-no-matches').hidden=rows.some(row=>!row.hidden)
  }
})
main.addEventListener('change',event=>{
  if(event.target.form?.dataset.account && event.target.name==='access') {
    const permissions=event.target.form.querySelector('fieldset')
    permissions.hidden=permissions.disabled=event.target.value!=='custom'
  }
  if(event.target.form?.dataset.accept && event.target.name==='method') {
    const address=event.target.form.querySelector('[data-trade-address]')
    address.hidden=event.target.value!=='shipping'
    address.querySelector('textarea').required=!address.hidden
  }
  if(event.target.form?.id==='reserve'&&event.target.name==='method'){
    const shipping=event.target.value==='shipping'
    for(const id of ['delivery-details','shipping-note']) document.getElementById(id).hidden=!shipping
    document.querySelector('[name=address]').required=shipping
  }
})
main.addEventListener('submit',async event=>{
  const form=event.target
  if(form.hasAttribute('action')) return
  event.preventDefault()
  const data=Object.fromEntries(new FormData(form))
  const submit=event.submitter
  if (submit) submit.disabled=true
  const isAdmin=pathname()==='/admin'&&form.id!=='login'
  const isAccount=form.id==='staff-create'||!!form.dataset.account
  try{
    if(form.id==='add'){
      const id=Number(form.dataset.id),quantity=Number(data.quantity)
      basket=[...basket.filter(line=>line.id!==id),{id,quantity}];write('lh-basket',basket)
      document.getElementById('added').textContent=quantity+' in your basket.'
      header()
    } else if(form.dataset.quantity){
      const id=Number(form.dataset.quantity)
      basket=basket.map(line=>line.id===id?{id,quantity:Number(data.quantity)}:line)
      write('lh-basket',basket);await render()
    } else if(form.id==='reserve'){
      const items=basket.map(({id,quantity})=>({id,quantity,price:products.find(p=>p.id===id)?.price}))
      const payload={name:data.name,email:data.email,phone:data.phone,method:data.method,address:data.address,policy:!!data.policy,sms:!!data.sms,items}
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)))
      const signature = Array.from(new Uint8Array(digest)).join('.')
      const attempt=read('lh-attempt',null)
      const key=attempt?.signature===signature?attempt.key:crypto.randomUUID()
      write('lh-attempt',{key,signature})
      const result=await api('/api/reservations',payload,{headers:{'Idempotency-Key':key}})
      write('lh-basket',[]);localStorage.removeItem('lh-attempt');location.href='/track#'+result.access
    } else if(form.id==='lookup'){
      const key=String(data.link).trim().split('#').at(-1)
      if(!/^[0-9a-f]{64}$/.test(key)) throw new Error('Enter the private link from your confirmation.')
      location.hash=key;await render()
    } else if(form.id==='trade'){
      await api('/api/wholesale',data);form.reset();alert('Your inquiry was saved.')
    } else if(form.dataset.accept){
      const result=await api('/api/wholesale/quotes/'+form.dataset.accept+'/accept',{...data,policy:!!data.policy,sms:!!data.sms},
        {headers:{Authorization:'Bearer '+location.hash.slice(1)}})
      location.href='/track#'+result.access
    } else if(form.id==='password-change'){
      await api('/api/staff/password',data);await render();alert('Password changed. Sign in with your new password.')
    } else if(isAccount){
      if(data.action==='role') data.permissions=data.access==='custom'?new FormData(form).getAll('permission'):null
      const saved=await api('/api/staff/accounts'+(form.dataset.account?'/'+form.dataset.account:''),data)
      await render(undefined,saved.id)
      const messages={role:'Staff permissions saved.',profile:'Staff profile saved.',reset:'Temporary password set. Staff sessions ended.',
        sessions:'Staff sessions ended.',enable:'Staff account enabled.',disable:'Staff account disabled.'}
      alert(messages[data.action]??'Staff account updated.','account-message')
    } else if(form.dataset.review){
      const result=await api('/api/staff/wholesale/applications/'+form.dataset.review,{...data,minimum:Math.round(Number(data.minimum)*100)})
      await render()
      if(result.access){
        const link=new URL('/trade#'+result.access,location.origin).href
        const area=document.getElementById('trade-link')
        area.innerHTML='<p class="alert">Share this private link with the approved buyer. <a class="text-link" href="'+escape(link)+'">Open buyer portal</a></p>'+field('tradeLink','Private buyer link','url',link,'readonly')
        area.scrollIntoView({block:'center'})
      } else alert('Wholesale access revoked.','staff-message')
    } else if(form.id==='tier-price'){
      await api('/api/staff/wholesale/price',{id:Number(data.productId),tier:data.tier,minimum:Number(data.minimum),price:Math.round(Number(data.price)*100)})
      await render();alert('Price break saved.','staff-message')
    } else if(form.id==='issue-quote'){
      const list=new FormData(form), units=list.getAll('units')
      const items=list.getAll('product').map((id,index)=>({id:Number(id),quantity:Number(units[index])}))
      const result=await api('/api/staff/wholesale/quotes',{applicationId:Number(data.applicationId),days:Number(data.days),items})
      await render();alert('Quote '+result.id+' issued.','staff-message')
    } else if(form.dataset.withdraw){
      await api('/api/staff/wholesale/quotes/'+form.dataset.withdraw+'/withdraw',{});await render();alert('Quote withdrawn.','staff-message')
    } else if(form.id==='login'){
      await api('/api/staff/login',data);await render()
    } else if(form.id==='logout'){
      await api('/api/staff/logout',{});await render()
    } else if(form.id==='product-editor'){
      const id=Number(form.dataset.id)
      let photo=data.photo
      if(data.photoFile?.size){
        const result=await api('/api/staff/photo',undefined,{method:'POST',headers:{'Content-Type':'image/webp'},body:data.photoFile})
        photo=result.photo
      }
      const saved=await api('/api/staff/products'+(id?'/'+id:''),{...data,photo,photoFile:undefined,price:Math.round(Number(data.price)*100),active:!!data.active,sale:!!data.sale})
      await render(saved.id);alert('Product saved.','staff-message')
    } else if(form.dataset.receive || form.dataset.map){
      const id=Number(form.dataset.receive||form.dataset.map)
      await api('/api/staff/products/'+id+(form.dataset.receive?'/receive':'/map'),form.dataset.receive?{quantity:Number(data.quantity)}:{remote:data.remote})
      await render(id);alert('Inventory updated.','staff-message')
    } else if(form.id==='sync'){
      const result=await api('/api/staff/sync',{})
      await render();alert(result.updated+' variants updated · '+result.missing+' missing from the snapshot.','staff-message')
    } else if(form.dataset.operation){
      for(const key of ['shipping','tax']) if(data[key]!==undefined) data[key]=Number(data[key])
      data.staged=!!data.staged;data.reconciled=!!data.reconciled
      await api('/api/staff/orders/'+form.dataset.order+'/'+form.dataset.operation,data)
      await render();alert('Order updated.','staff-message')
    }
  }catch(error){
    if(form.dataset.accept) form.querySelector('[data-quote-error]').textContent=error.message
    else if(isAdmin && error.status===401 && form.id!=='password-change') {
      await render()
      alert('Your staff session ended. Sign in again.')
    } else alert(error.message,isAccount?'account-message':isAdmin?'staff-message':'form-error')
  }
  finally {if(submit) submit.disabled=false}
})
try{site=await api('/api/site')}catch{site.conditions=['New','Open box','Good','Fair','For parts']}
try{products=await api('/api/catalog')}catch{catalogProblem='Inventory is temporarily unavailable.'}
await render()


if (pathname()==='/track') {
  setInterval(()=>{
    if (/^#[a-f0-9]{64}$/.test(location.hash) && !document.hidden) void render()
  },15000)
}
