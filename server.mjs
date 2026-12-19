import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, createReadStream, statSync, writeFileSync } from 'node:fs'
import { join, resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openStore, fail } from './store.mjs'
import { createLoyverse } from './loyverse.mjs'
import { createNotifier, createSmsNotifier } from './notifications.mjs'
import { staffAccounts } from './staff.mjs'

const publicDir = new URL('./public/',import.meta.url)
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp','.woff2':'font/woff2'}
const conditions = ['New','Open box','Good','Fair','For parts']
const sections = ['pickup','delivery','faq','about','policies','contact','wholesale','trade','shop','track','admin','cart','how-it-works']

async function input(req, limit=32000) {
  let bytes = 0
  const chunks = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes>limit) fail(413,'Request is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function app({ store, password, ownerUsername, loyverse, config, media, notify, secure = false, clock = Date.now }) {
  const accounts = staffAccounts(store.db, {initialUser:ownerUsername,initialPassword:password,clock,demo:store.demo})
  const attempts = new Map()
  const index = readFileSync(new URL('index.html',publicDir))
  let syncing
  let lastSyncError = ''
  async function sync() {
    if (!loyverse) fail(503,'Loyverse credentials and a store ID are required.')
    if (syncing) return syncing
    const observedAt = clock()
    syncing = loyverse.inventory().then(levels => {
      const result = store.applyLoyverse(levels, observedAt)
      lastSyncError = ''
      return result
    }).catch(error => { lastSyncError = error.message; fail(502,'Unable to reconcile inventory with Loyverse.') })
      .finally(() => { syncing = undefined })
    return syncing
  }
  const server = createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'")
    const json = (status,value) => {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify(value))
    }
    try {
      const {pathname} = new URL(req.url,'http://localhost')
      const method = req.method
      const session = req.headers.cookie?.match(/(?:^|;\s*)lh_staff=([a-f0-9]{64})(?:;|$)/)?.[1]
      const actor = pathname.startsWith('/api/staff/') ? accounts.session(session) : null
      const authorize = permission => {
        const current=accounts.session(session)
        if(!current) fail(401,'Sign in to the staff workspace.')
        if(!accounts.can(current,permission)) fail(403,'This account does not have access to that action.')
      }
      if (method !== 'GET' && method !== 'HEAD') {
        const origin = req.headers.origin
        if (origin && origin !== (secure ? 'https://' : 'http://')+req.headers.host) fail(403,'Request origin rejected.')
        if (req.headers['sec-fetch-site'] === 'cross-site') fail(403,'Request origin rejected.')
      }
      const body = async () => {
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) fail(415,'Expected JSON.')
        try {
          const value = JSON.parse(await input(req))
          if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400,'Expected an object.')
          return value
        } catch (error) { if (error.status) throw error; fail(400,'Invalid JSON.') }
      }
      if (pathname === '/api/catalog' && method==='GET') return json(200,store.catalog())
      if (pathname === '/api/site' && method==='GET') return json(200,{...config,demo:store.demo,conditions})
      if (pathname === '/api/health' && method==='GET') { store.db.prepare('SELECT 1').get(); return json(200,{status:'ok'}) }
      if (pathname === '/api/reservations' && method==='POST') return json(201,store.reserve(await body(),req.headers['idempotency-key']))
      if (pathname.startsWith('/api/track/') && method==='GET') {
        store.sweep()
        const order = store.order(pathname.slice(11))
        if (!order) fail(404,'Order link not found.')
        delete order.email; delete order.phone; delete order.address; delete order.receipt
        return json(200,order)
      }
      if (pathname === '/api/wholesale' && method==='POST') { store.trade(await body()); return json(201,{received:true}) }
      const tradeAccess = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
      if (pathname === '/api/wholesale/portal' && method==='GET') return json(200,store.quotes.portal(tradeAccess))
      const acceptQuote = /^\/api\/wholesale\/quotes\/(LHQ-[0-9A-F]{16})\/accept$/.exec(pathname)
      if (acceptQuote && method==='POST') return json(201,store.quotes.accept(tradeAccess,acceptQuote[1],await body()))
      if (pathname === '/api/staff/login' && method==='POST') {
        const ip = req.socket.remoteAddress
        const time = clock()
        for (const [key,entry] of attempts) if (entry.until<=time) attempts.delete(key)
        let attempt = attempts.get(ip)
        if (!attempt) { attempt={ count:0,until:time+60000 }; attempts.set(ip,attempt) }
        if (++attempt.count>12) fail(429,'Wait a moment before trying again.')
        const data = await body()
        const {token,staff}=accounts.authenticate(data.username,data.password)
        attempts.delete(ip)
        res.setHeader('Set-Cookie','lh_staff='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800'+(secure?'; Secure':''))
        return json(200,{signedIn:true,staff})
      }
      if (pathname.startsWith('/api/staff/')) {
        if (!actor) fail(401,'Sign in to the staff workspace.')
        if (pathname === '/api/staff/password' && method==='POST') {
          const data=await body()
          const current=accounts.session(session)
          if(!current) fail(401,'Sign in to the staff workspace.')
          accounts.changePassword(current,data)
          res.setHeader('Set-Cookie','lh_staff=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(secure?'; Secure':''))
          return json(200,{signedIn:false})
        }
        if (pathname === '/api/staff/logout' && method==='POST') {
          accounts.logout(session); res.setHeader('Set-Cookie','lh_staff=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(secure?'; Secure':''))
          return json(200,{signedIn:false})
        }
        if (pathname === '/api/staff/dashboard' && method==='GET') {
          if(actor.temporary) return json(200,{actor})
          store.sweep()
          const data = store.staff()
          const allowed = permission => accounts.can(actor,permission)
          const orders=allowed('orders')?data.orders:allowed('delivery')?data.orders.filter(order=>order.method==='shipping'):[]
          return json(200,{ actor, orders, events:allowed('audit')?data.events.filter(event=>!event.kind.startsWith('staff.')):[],
            notices:allowed('orders')?data.notices:[], products:allowed('catalog')||allowed('inventory') ?store.catalog(true):[],
            tradeProducts:allowed('wholesale')?store.catalog().filter(p=>p.active):[],
            trade:allowed('wholesale')?store.quotes.applications():[], wholesalePrices:allowed('wholesale')?store.quotes.pricing():[],
            quotes:allowed('wholesale')?store.quotes.quotes():[], accounts:allowed('accounts')?accounts.list():[], roles:accounts.roles,
            rolePermissions:allowed('accounts')?accounts.rolePermissions:undefined, staffActivity:allowed('accounts')?accounts.activity():undefined,
            loyverse:allowed('inventory')&&!!loyverse,lastSyncError:allowed('inventory')?lastSyncError:'' })
        }
        if (pathname === '/api/staff/accounts' && method==='POST') { const data=await body(); authorize('accounts'); return json(201,accounts.create(data,actor)) }
        const accountId = /^\/api\/staff\/accounts\/(\d+)$/.exec(pathname)?.[1]
        if (accountId && method==='POST') { const data=await body(); authorize('accounts'); return json(200,accounts.manage(Number(accountId),data,actor)) }
        if (pathname === '/api/staff/wholesale/price' && method==='POST') { const data=await body(); authorize('wholesale'); return json(200,store.quotes.setPrice(data,actor.username)) }
        if (pathname === '/api/staff/wholesale/quotes' && method==='POST') { const data=await body(); authorize('wholesale'); return json(201,store.quotes.issue(data,actor.username)) }
        const application = /^\/api\/staff\/wholesale\/applications\/(\d+)$/.exec(pathname)?.[1]
        if (application && method==='POST') { const data=await body(); authorize('wholesale'); return json(200,store.quotes.review(Number(application),data,actor.username)) }
        const withdraw = /^\/api\/staff\/wholesale\/quotes\/(LHQ-[0-9A-F]{16})\/withdraw$/.exec(pathname)?.[1]
        if (withdraw && method==='POST') { authorize('wholesale'); return json(200,store.quotes.withdraw(withdraw,actor.username)) }
        if (pathname === '/api/staff/sync' && method==='POST') { authorize('inventory'); return json(200,await sync()) }
        if (pathname === '/api/staff/photo' && method==='POST') {
          authorize('catalog')
          if (!media || req.headers['content-type'] !== 'image/webp') fail(415,'Upload a WebP photo.')
          const content = await input(req,2*1024*1024)
          authorize('catalog')
          if (content.length<22 || content.toString('ascii',0,4)!=='RIFF' ||
            content.toString('ascii',8,12)!=='WEBP' || content.readUInt32LE(4)+8!==content.length)
            fail(400,'The file is not a valid WebP container.')
          const filename = 'upload-'+randomBytes(12).toString('hex')+'.webp'
          writeFileSync(join(media,filename),content,{flag:'wx'})
          return json(201,{photo:'/media/'+filename})
        }
        if (pathname === '/api/staff/products' && method==='POST') { const data=await body(); authorize('catalog'); return json(201,store.saveProduct(data,null,actor.username)) }
        const product = /^\/api\/staff\/products\/(\d+)(?:\/(receive|map))?$/.exec(pathname)
        if (product && method==='POST') {
          const id = Number(product[1]), data = await body()
          authorize(product[2] ? 'inventory' : 'catalog')
          if (product[2]==='receive') return json(200,store.receive(id,data.quantity,actor.username))
          if (product[2]==='map') { store.map(id,data.remote,actor.username); return json(200,{mapped:true}) }
          return json(200,store.saveProduct(data,id,actor.username))
        }
        const order = /^\/api\/staff\/orders\/(LH-[0-9A-F]{12})\/(confirm|extend|cancel|quote|pay|finish)$/.exec(pathname)
        if (order && method==='POST') {
          const permission=order[2]==='quote'?'delivery':'orders'
          const data = await body()
          authorize(permission)
          const record = store.byId(order[1])
          let verified
          if(!store.demo && order[2]==='confirm' && record?.lines.some(line=>line.requires_pos_receipt)) await sync()
          if (!store.demo && record && ['pay','finish'].includes(order[2]) && record.status!=='completed') {
            const mapped = record.lines.map(line=>({quantity:line.quantity,remote:store.item(line.product_id)?.remote})).filter(line=>line.remote)
            if (mapped.length) {
              if (!loyverse) fail(503,'Connect Loyverse before recording payment or fulfillment for mapped items.')
              const reference = order[2]==='pay' ? (typeof data.receipt==='string'?data.receipt.trim():null) : record.receipt
              const result=await loyverse.verifyReceipt(reference,record,mapped).catch(()=>fail(502,'Loyverse receipt verification is unavailable.'))
              if (!result) fail(409,'Loyverse has no matching sale receipt from the configured register store.')
              if (order[2]==='finish') await sync()
              verified={reference,total:result.total}
            }
          }
          authorize(permission)
          return json(200,store.updateOrder(order[1],order[2],data,actor.username,verified))
        }
      }
      if (pathname.startsWith('/api/') || !['GET','HEAD'].includes(method)) fail(404,'Page not found.')
      if (pathname.startsWith('/track') || pathname.startsWith('/admin') || pathname.startsWith('/cart') || pathname==='/trade' || store.demo) res.setHeader('X-Robots-Tag','noindex')
      if (pathname === '/robots.txt') {
        res.writeHead(200,{'Content-Type':'text/plain'})
        return res.end(store.demo?'User-agent: *\nDisallow: /\n':'User-agent: *\nDisallow: /admin\nDisallow: /track\nDisallow: /cart\nDisallow: /trade\nDisallow: /api\n')
      }
      if (pathname==='/' || sections.includes(pathname.slice(1)) || /^\/products\/\d+$/.test(pathname)) {
        res.writeHead(200,{'Content-Type':MIME['.html'],'Cache-Control':'no-cache'})
        return res.end(method==='HEAD'?undefined:index)
      }
      if (['/app.js','/style.css'].includes(pathname) || /^\/assets\/[a-z0-9-]+\.(webp|woff2)$/.test(pathname) || /^\/media\/upload-[0-9a-f]{24}\.webp$/.test(pathname)) {
        const path = pathname.startsWith('/media/') && media ? join(media,pathname.slice(7)) : new URL('.'+pathname,publicDir)
        let size
        try { size = statSync(path).size } catch { fail(404,'File not found.') }
        res.writeHead(200,{'Content-Type':MIME[extname(pathname)],'Content-Length':size,'Cache-Control':pathname==='/app.js'||pathname==='/style.css'?'no-cache':'public, max-age=300'})
        if (method==='HEAD') return res.end()
        return createReadStream(path).on('error',()=>res.destroy()).pipe(res)
      }
      return json(404,{message:'Page not found.'})
    } catch(error) {
      if (!res.headersSent) json(error.status ?? 500,{message:error.status?error.message:'The service is temporarily unavailable.'})
      if (!error.status) console.error(error.code ?? error.name)
    }
  })
  const timer = setInterval(()=>{
    try { store.sweep() } catch(error) { console.error(error.code ?? error.name) }
    if (notify) void notify().catch(error=>console.error(error.code ?? error.name))
  },30000)
  timer.unref()
  const poll = loyverse ? setInterval(()=>void sync().catch(()=>{}), 5*60000) : null
  poll?.unref()
  server.on('close',()=>{ clearInterval(timer); if(poll) clearInterval(poll) })
  return { server, sync }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env
  const demo = env.DEMO_MODE !== '0'
  const folder = resolve(env.DATA_DIR || 'data')
  const media = join(folder,'media')
  mkdirSync(media,{recursive:true})
  const host = env.HOST || '127.0.0.1'
  const secure = env.PUBLIC_HTTPS === '1'
  const external = !['127.0.0.1','localhost','::1'].includes(host)
  if (external && (demo || !secure)) fail(500,'External binding requires live mode behind HTTPS.')
  const config = { address:env.STORE_ADDRESS ?? '', name:env.STORE_NAME || 'Liquidation Hub', timeZone:env.STORE_TZ || 'America/New_York',
    supportEmail:env.SUPPORT_EMAIL ?? '', supportPhone:env.SUPPORT_PHONE ?? '' }
  new Intl.DateTimeFormat('en-US',{timeZone:config.timeZone}).format()
  const taxBps = env.SALES_TAX_BPS ? Number(env.SALES_TAX_BPS) : demo ? 825 : null
  if (taxBps !== null && (!Number.isSafeInteger(taxBps) || taxBps<0 || taxBps>10000)) fail(500,'Invalid tax configuration.')
  const store = openStore(join(folder,(demo?'demo':'live')+'.sqlite'),{demo,taxBps,address:config.address,storeName:config.name})
  const loyverse = demo ? null : createLoyverse({token:env.LOYVERSE_TOKEN,storeId:env.LOYVERSE_STORE_ID})
  const origin = env.PUBLIC_ORIGIN
  const canNotify = !demo && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin ?? '')
  const email = canNotify && env.RESEND_API_KEY && env.EMAIL_FROM
    ? createNotifier({store,key:env.RESEND_API_KEY,from:env.EMAIL_FROM,origin,staffEmail:env.STAFF_ALERT_EMAIL,timeZone:config.timeZone}) : null
  const sms = canNotify && env.TWILIO_ACCOUNT_SID && env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET && env.TWILIO_MESSAGING_SERVICE_SID
    ? createSmsNotifier({store,accountSid:env.TWILIO_ACCOUNT_SID,apiKey:env.TWILIO_API_KEY_SID,secret:env.TWILIO_API_KEY_SECRET,
      serviceSid:env.TWILIO_MESSAGING_SERVICE_SID,origin,timeZone:config.timeZone}) : null
  const notify = email || sms ? async () => { await Promise.all([email?.(),sms?.()]) } : null
  const { server,sync } = app({store,config:{...config,smsAvailable:demo||!!sms},media,loyverse,notify,ownerUsername:env.STAFF_OWNER_USERNAME || 'owner',
    password:env.STAFF_BOOTSTRAP_PASSWORD || env.STAFF_PASSWORD || (demo?'liquidation-demo-staff':null),secure})
  if (external && !store.db.prepare("SELECT id FROM staff_users WHERE role='owner' AND active=1").get()) fail(500,'Create the owner account before opening external access.')
  server.listen(Number(env.PORT || 43182),host,()=>{console.log('Liquidation Hub: http://'+host+':'+server.address().port);if(loyverse) void sync().catch(()=>{})})
}

