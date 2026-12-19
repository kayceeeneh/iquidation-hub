import { createHash, createHmac, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { wholesale } from './wholesale.mjs'

export const HOUR = 3600000
export const HOLD = 48 * HOUR
export const cents = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 10000000
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const hash = (value) => createHash('sha256').update(value).digest('hex')
const fixture = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)))
const colors = ['New','Open box','Good','Fair','For parts']

export function openStore(path, { demo = false, now = Date.now, taxBps = null, address = '', storeName = 'Liquidation Hub' } = {}) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;' +
    'CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY,sku TEXT UNIQUE NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,description TEXT NOT NULL,condition TEXT NOT NULL,price INTEGER NOT NULL CHECK(price>=0),stock INTEGER NOT NULL CHECK(stock>=0),photo TEXT NOT NULL DEFAULT \'\',active INTEGER NOT NULL DEFAULT 0,demo INTEGER NOT NULL DEFAULT 0,sale INTEGER NOT NULL DEFAULT 0,remote TEXT UNIQUE,synced INTEGER);' +
    'CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,request_hash TEXT UNIQUE NOT NULL,payload_hash TEXT NOT NULL,access_hash TEXT UNIQUE NOT NULL,status TEXT NOT NULL CHECK(status IN (\'pending\',\'held\',\'paid\',\'completed\',\'expired\',\'cancelled\')),created INTEGER NOT NULL,expires INTEGER NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL,phone TEXT NOT NULL,method TEXT NOT NULL,address TEXT NOT NULL,subtotal INTEGER NOT NULL,tax INTEGER,shipping INTEGER,receipt TEXT UNIQUE,tracking TEXT);' +
    'CREATE TABLE IF NOT EXISTS lines(order_id TEXT REFERENCES orders(id),product_id INTEGER REFERENCES products(id),sku TEXT NOT NULL,name TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),price INTEGER NOT NULL,PRIMARY KEY(order_id,product_id));' +
    'CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,product_id INTEGER,order_id TEXT,details TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(id),kind TEXT NOT NULL,created INTEGER NOT NULL,payload TEXT NOT NULL,UNIQUE(order_id,kind));' +
    'CREATE TABLE IF NOT EXISTS delivery(notice_id INTEGER PRIMARY KEY REFERENCES outbox(id),first_attempt INTEGER NOT NULL,last_attempt INTEGER NOT NULL,status TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS sms_delivery(notice_id INTEGER PRIMARY KEY REFERENCES outbox(id),last_attempt INTEGER NOT NULL,status TEXT NOT NULL,provider_id TEXT);' +
    'CREATE TABLE IF NOT EXISTS sms_consent(order_id TEXT PRIMARY KEY REFERENCES orders(id),phone TEXT NOT NULL,created INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS trade(id INTEGER PRIMARY KEY,company TEXT,email TEXT,phone TEXT,quantity TEXT,created INTEGER,status TEXT DEFAULT \'pending\');'
  )
  const run = (sql,...args) => db.prepare(sql).run(...args)
  const all = (sql,...args) => db.prepare(sql).all(...args)
  const one = (sql,...args) => db.prepare(sql).get(...args)
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const mode = demo ? 'demo' : 'live'
  run('INSERT OR IGNORE INTO settings VALUES (?,?)','mode',mode)
  if (one('SELECT value FROM settings WHERE key=?','mode').value !== mode) {
    db.close()
    fail(500,'Use separate database files for demo and live inventory.')
  }
  run('INSERT OR IGNORE INTO settings VALUES (?,?)','secret',randomBytes(32).toString('hex'))
  if (demo) transaction(() => {
    for (const p of fixture) {
      const inserted = run('INSERT OR IGNORE INTO products(sku,name,category,description,condition,price,stock,photo,active,demo,sale) VALUES(?,?,?,?,?,?,?,?,1,1,?)',
        p.sku,p.name,p.category,p.description,p.condition,p.price,p.stock,p.photo,+p.sale)
      if (inserted.changes) log('demo.received', Number(inserted.lastInsertRowid), null, { quantity: p.stock })
    }
  })
  const secret = one('SELECT value FROM settings WHERE key=?','secret').value
  const token = (key) => createHmac('sha256', secret).update(key).digest('hex')
  function log(kind, product, order, details={}) {
    run('INSERT INTO events(at,kind,product_id,order_id,details) VALUES(?,?,?,?,?)',now(),kind,product,order,JSON.stringify(details))
  }
  function readOrder(id) {
    const order = one('SELECT * FROM orders WHERE id=?',id)
    if (!order) return null
    const { request_hash, payload_hash, access_hash, ...record } = order
    return { ...record, lines: all('SELECT l.*,p.remote IS NOT NULL AS requires_pos_receipt FROM lines l JOIN products p ON p.id=l.product_id WHERE order_id=? ORDER BY l.sku',id) }
  }
  function notice(id, kind) {
    const order = readOrder(id)
    const secretRecord = one('SELECT request_hash,access_hash FROM orders WHERE id=?',id)
    const candidate = token(secretRecord.request_hash)
    const sms = one('SELECT phone FROM sms_consent WHERE order_id=?',id)?.phone ?? null
    const access = hash(candidate)===secretRecord.access_hash ? candidate : null
    run('INSERT OR IGNORE INTO outbox(order_id,kind,created,payload) VALUES(?,?,?,?)',id,kind,now(),
      JSON.stringify({ store: storeName, storeAddress: address, reference: id, email: order.email, sms,
        access, method: order.method, expires: order.expires, lines: order.lines, subtotal: order.subtotal, tax: order.tax, shipping: order.shipping }))
  }
  function sweep() {
    const time = now()
    for (const {id} of all("SELECT id FROM orders WHERE status IN ('held','pending') AND expires<=?",time)) {
      run("UPDATE orders SET status='expired' WHERE id=?",id)
      log('reservation.expired',null,id); notice(id,'expired')
    }
    for (const {id} of all("SELECT id FROM orders WHERE status='held' AND expires>? AND expires<=?",time,time+4*HOUR)) notice(id,'staff.expiring')
  }
  const available = 'max(0,p.stock-coalesce((SELECT sum(l.quantity) FROM lines l JOIN orders o ON o.id=l.order_id WHERE l.product_id=p.id AND (o.status=\'paid\' OR (o.status=\'held\' AND o.expires>?))),0))'
  function item(id) { return one('SELECT p.*,'+available+' available FROM products p WHERE p.id=?',now(),id) }
  function canHold(p) {
    return !p.remote || !!(p.synced && p.synced > now()-15*60000)
  }
  function catalog(staff = false) {
    return all('SELECT p.*,'+available+' available FROM products p '+(staff ? '' : 'WHERE p.active=1 ')+'ORDER BY id',now())
      .map(({ remote, synced, ...record }) => staff ? { ...record, remote, synced } : { ...record,
        stock: undefined, available: remote && (!synced || synced <= now()-15*60000) ? 0 : record.available, confirmationRequired: !demo || !!remote })
  }
  function fixed(value,max,min=1) { return typeof value === 'string' && value.trim().length >= min && value.trim().length <= max }
  function reserve(payload,key,approvedQuote=false) {
    if (!/^[a-zA-Z0-9_-]{32,100}$/.test(key ?? '')) fail(400,'A valid submission key is required.')
    if (!fixed(payload.name,100,2) || !fixed(payload.email,200) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email) ||
      !fixed(payload.phone,30) || !/^[+\d ().-]{7,30}$/.test(payload.phone) || !['pickup','shipping'].includes(payload.method) ||
      (payload.method === 'shipping' && !fixed(payload.address,400,8)) || payload.policy !== true) fail(400,'Check your contact details, delivery address and exchange policy.')
    if (!Array.isArray(payload.items) || !payload.items.length || payload.items.length>30 ||
      payload.items.some(line=>!line || !Number.isSafeInteger(line.id) || !Number.isSafeInteger(line.quantity) ||
        line.quantity<1 || line.quantity>100 || !cents(line.price)) ||
      new Set(payload.items.map(line=>line.id)).size !== payload.items.length) fail(400,'Check your basket quantities.')
    const phoneDigits = payload.phone.replace(/[^0-9]/g,'')
    const smsNumber = /^1[2-9]\d{9}$/.test(phoneDigits) ? '+'+phoneDigits : /^[2-9]\d{9}$/.test(phoneDigits) ? '+1'+phoneDigits : null
    if (payload.sms === true && !smsNumber) fail(400,'For text updates, enter a valid US mobile number.')
    if (!demo && !address) fail(503,'Reservations open after the store address is configured.')
    const reserveNow = () => {
      sweep()
      const signature = hash(JSON.stringify(payload))
      const prior = one('SELECT id,payload_hash,access_hash FROM orders WHERE request_hash=?',hash(key))
      if (prior) {
        if (prior.payload_hash !== signature) fail(409,'This submission has already been used for a different basket.')
        const current = token(hash(key))
        return { order: readOrder(prior.id), access: hash(current)===prior.access_hash ? current : token(key) }
      }
      const selection = payload.items.map(line => {
        const p = item(line.id)
        if (!p?.active || line.quantity > p.available || !canHold(p)) fail(409,(p?.name ?? 'An item')+' is no longer available in that quantity.')
        if (!approvedQuote && line.price !== p.price) fail(409,p.name+' changed price. Refresh your basket and review the new total.')
        return { p, quantity: line.quantity, price: approvedQuote ? line.price : p.price }
      })
      const subtotal = selection.reduce((sum,{price,quantity})=>sum+price*quantity,0)
      const id = 'LH-'+randomBytes(6).toString('hex').toUpperCase()
      const access = token(hash(key))
      const status = !demo || selection.some(({p})=>p.remote) ? 'pending' : 'held'
      const tax = taxBps === null || payload.method === 'shipping' ? null : Math.round(subtotal*taxBps/10000)
      run('INSERT INTO orders(id,request_hash,payload_hash,access_hash,status,created,expires,name,email,phone,method,address,subtotal,tax,shipping) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id,hash(key),signature,hash(access),status,now(),now()+HOLD,payload.name.trim(),payload.email.trim(),payload.phone.trim(),payload.method,
        payload.method === 'shipping' ? payload.address.trim() : '',subtotal,tax,payload.method === 'pickup' ? 0 : null)
      for (const {p,quantity,price} of selection) run('INSERT INTO lines VALUES(?,?,?,?,?,?)',id,p.id,p.sku,p.name,quantity,price)
      if (payload.sms === true) run('INSERT INTO sms_consent VALUES(?,?,?)',id,smsNumber,now())
      log('order.'+status,null,id); notice(id,status === 'held' ? 'confirmation' : 'request.received')
      return { order: readOrder(id), access }
    }
    return approvedQuote ? reserveNow() : transaction(reserveNow)
  }
  function updateOrder(id, operation, input, actor, verifiedReceipt) {
    transaction(sweep)
    return transaction(() => {
      const order = readOrder(id)
      if (!order) fail(404,'Order not found.')
      if (['held','pending'].includes(order.status) && order.expires <= now()) fail(409,'This reservation has expired.')
      if (!demo && ['pay','finish'].includes(operation) && order.lines.some(line=>line.requires_pos_receipt) &&
        !(operation==='finish' && order.status==='completed')) {
        if (!verifiedReceipt || verifiedReceipt.reference!==(operation==='pay'?input.receipt?.trim():order.receipt))
          fail(409,'A matching Loyverse POS receipt has to be verified first.')
        const tax = order.tax ?? input.tax
        if (order.lines.every(line=>line.requires_pos_receipt) && verifiedReceipt.total!==order.subtotal+order.shipping+tax)
          fail(409,'The Loyverse receipt amount does not match the reservation total.')
      }
      if (operation === 'confirm') {
        if (order.status !== 'pending' || input.staged !== true) fail(409,'Set aside all items and confirm a pending request.')
        for (const line of order.lines) {
          const p = item(line.product_id)
          if (!p?.active || line.quantity > p.available || !canHold(p)) fail(409,line.name+' must be available and current before confirmation.')
        }
        run("UPDATE orders SET status='held', expires=? WHERE id=?",now()+HOLD,id); notice(id,'confirmation')
      } else if (operation === 'extend') {
        if (order.status !== 'held' || !fixed(input.reason,240)) fail(409,'An active unpaid hold and a reason are required.')
        run('UPDATE orders SET expires=? WHERE id=?',Math.max(order.expires,now()+HOLD),id)
        notice(id,'extended-'+Math.max(order.expires,now()+HOLD))
      } else if (operation === 'quote') {
        if (order.status !== 'held' || order.method !== 'shipping' || !cents(input.shipping) || !cents(input.tax)) fail(409,'Enter approved delivery and sales tax amounts for an active shipping hold.')
        run('UPDATE orders SET shipping=?,tax=? WHERE id=?',input.shipping,input.tax,id)
        notice(id,'delivery.approved-'+input.shipping+'-'+input.tax)
      } else if (operation === 'pay') {
        if (order.status === 'paid' && order.receipt === input.receipt) return order
        if (order.status !== 'held' || !fixed(input.receipt,100) || order.shipping === null ||
          (order.tax === null && !cents(input.tax))) fail(409,'An active hold, approved charges, sales tax and a receipt reference are required.')
        if (one('SELECT id FROM orders WHERE receipt=?',input.receipt.trim())) fail(409,'This receipt is already attached to an order.')
        run("UPDATE orders SET status='paid',receipt=?,tax=coalesce(tax,?) WHERE id=?",input.receipt.trim(),input.tax ?? null,id)
      } else if (operation === 'finish') {
        if (order.status === 'completed') return order
        if (order.status !== 'paid' || (order.method === 'shipping' && !fixed(input.tracking,150))) fail(409,'Record payment and shipping tracking before completion.')
        for (const line of order.lines) {
          const p = item(line.product_id)
          if (!p.remote) {
            if (p.stock < line.quantity) fail(409,'Reconcile inventory before completing this order.')
            run('UPDATE products SET stock=stock-? WHERE id=?',line.quantity,p.id)
            log('stock.fulfilled',p.id,id,{quantity:line.quantity})
          } else {
            if (input.reconciled !== true) fail(409,'Verify the Loyverse receipt and run inventory sync before completing.')
            run('UPDATE products SET synced=? WHERE id=?',-now(),p.id)
            log('stock.loyverse-receipt-recorded',p.id,id,{receipt:order.receipt})
          }
        }
        run("UPDATE orders SET status='completed',tracking=? WHERE id=?",order.method === 'shipping' ? input.tracking.trim() : null,id)
        notice(id,'completed')
      } else if (operation === 'cancel') {
        if (!['pending','held'].includes(order.status) || !fixed(input.reason,240)) fail(409,'An unpaid order and a cancellation reason are required.')
        run("UPDATE orders SET status='cancelled' WHERE id=?",id); notice(id,'cancelled')
      } else fail(400,'Unknown order action.')
      log('order.'+operation,null,id, { reason: input.reason ?? undefined, actor })
      return readOrder(id)
    })
  }
  function saveProduct(data,id=null,actor) {
    if (!fixed(data.sku,40) || !/^[A-Z0-9_.-]{1,40}$/.test(data.sku) || !fixed(data.name,120) ||
      !fixed(data.category,60) || !fixed(data.description,1800) || !colors.includes(data.condition) || !cents(data.price) ||
      !(data.photo === '' || (typeof data.photo === 'string' && /^\/(?:assets\/[a-z0-9-]+|media\/upload-[a-f0-9]{24})\.webp$/.test(data.photo)))) fail(400,'Check the SKU, product details, price, and photo path.')
    return transaction(() => {
      const values = [data.sku,data.name.trim(),data.category.trim(),data.description.trim(),data.condition,data.price,data.photo,+!!data.active,+!!data.sale]
      if (one('SELECT id FROM products WHERE sku=? AND id IS NOT ?',data.sku,id)) fail(409,'SKU already exists.')
      if (id === null) id = Number(run('INSERT INTO products(sku,name,category,description,condition,price,photo,active,sale,stock,demo) VALUES(?,?,?,?,?,?,?,?,?,0,?)',...values,+demo).lastInsertRowid)
      else if (!run('UPDATE products SET sku=?,name=?,category=?,description=?,condition=?,price=?,photo=?,active=?,sale=? WHERE id=?',...values,id).changes) fail(404,'Product not found.')
      log('catalog.saved',id,null,{actor})
      return item(id)
    })
  }
  function receive(id,quantity,actor) {
    if (!Number.isSafeInteger(quantity) || quantity<1 || quantity>100000) fail(400,'Enter a positive whole quantity.')
    return transaction(() => {
      const p = item(id)
      if (!p || p.remote) fail(409,'Receive Loyverse-managed merchandise in Loyverse.')
      run('UPDATE products SET stock=stock+? WHERE id=?',quantity,id); log('stock.received',id,null,{quantity,actor})
      return item(id)
    })
  }
  function map(id,remote,actor) {
    if (!fixed(remote,100) || !/^[a-zA-Z0-9_-]+$/.test(remote)) fail(400,'Enter a Loyverse variant ID.')
    return transaction(() => {
      const p = item(id)
      if (!p || p.stock !== p.available || p.remote) fail(409,'Choose an unmapped SKU with no allocated stock.')
      if (one('SELECT id FROM products WHERE remote=?',remote)) fail(409,'That Loyverse variant already has a mapping.')
      run('UPDATE products SET remote=?,synced=NULL WHERE id=?',remote,id); log('stock.mapped',id,null,{actor})
    })
  }
  function applyLoyverse(levels, observedAt) {
    return transaction(() => {
      if (observedAt < Number(one("SELECT value FROM settings WHERE key='lastLoyverseSnapshot'")?.value ?? 0)) return {updated:0, missing:0}
      let updated=0, missing=0
      for (const p of all('SELECT id,stock,remote,synced FROM products WHERE remote IS NOT NULL')) {
        if (p.synced < 0 && -p.synced >= observedAt) continue
        if (!levels.has(p.remote)) { run('UPDATE products SET synced=NULL WHERE id=?',p.id); missing++; continue }
        const stock = levels.get(p.remote)
        run('UPDATE products SET stock=?,synced=? WHERE id=?',stock,observedAt,p.id)
        if (p.stock !== stock) log('stock.loyverse-sync',p.id,null,{from:p.stock,to:stock})
        updated++
      }
      run("INSERT INTO settings VALUES('lastLoyverseSnapshot',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(observedAt))
      return {updated,missing}
    })
  }
  function trade(payload) {
    if (![payload.company,payload.email,payload.phone,payload.quantity].every(value=>fixed(value,300)) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email.trim())) fail(400,'Complete the wholesale inquiry.')
    run('INSERT INTO trade(company,email,phone,quantity,created) VALUES(?,?,?,?,?)',payload.company.trim(),payload.email.trim(),payload.phone.trim(),payload.quantity.trim(),now())
  }
  function jobs(at) {
    run("UPDATE delivery SET status='review' WHERE status IN ('sending','retry') AND first_attempt<=?",at-23*HOUR)
    return all("SELECT o.* FROM outbox o LEFT JOIN delivery d ON d.notice_id=o.id WHERE d.notice_id IS NULL OR (d.status IN ('sending','retry') AND d.last_attempt<=?) ORDER BY o.id LIMIT 20",at-5*60000)
  }
  function beginDelivery(id,at) {
    return !!run("INSERT INTO delivery VALUES(?,?,?,'sending') ON CONFLICT(notice_id) DO UPDATE SET last_attempt=excluded.last_attempt,status='sending' WHERE delivery.status IN ('sending','retry') AND delivery.last_attempt<=? AND delivery.first_attempt>?",id,at,at,at-300000,at-23*HOUR).changes
  }
  function endDelivery(id,status,at) { run('UPDATE delivery SET status=?,last_attempt=? WHERE notice_id=?',status,at,id) }
  function smsJobs(at) {
    run("UPDATE sms_delivery SET status='review' WHERE status='sending' AND last_attempt<=?",at-120000)
    return all("SELECT o.* FROM outbox o LEFT JOIN sms_delivery d ON d.notice_id=o.id WHERE json_extract(o.payload,'$.sms') IS NOT NULL AND o.kind<>'staff.expiring' AND (d.notice_id IS NULL OR (d.status='retry' AND d.last_attempt<=?)) ORDER BY o.id LIMIT 20",at-300000)
  }
  function claimSms(id,at) {
    return !!run("INSERT INTO sms_delivery(notice_id,last_attempt,status) VALUES(?,?,'sending') ON CONFLICT(notice_id) DO UPDATE SET last_attempt=excluded.last_attempt,status='sending' WHERE sms_delivery.status='retry' AND sms_delivery.last_attempt<=?",id,at,at-300000).changes
  }
  function finishSms(id,status,at,sid=null) { run('UPDATE sms_delivery SET status=?,last_attempt=?,provider_id=? WHERE notice_id=?',status,at,sid,id) }
  const quoteKey = id => token('wholesale-order/'+id)
  const quotes = wholesale(db,{ now,transaction,item,log, reserve:(payload,id)=>reserve(payload,quoteKey(id),true),
    orderAccess:id=>token(hash(quoteKey(id))),orderInfo:readOrder })
  return { db, demo, quotes, byId:readOrder, smsJobs, claimSms, finishSms, jobs, beginDelivery, endDelivery, sweep: () => transaction(sweep), catalog, item, reserve, updateOrder, saveProduct, receive, map, applyLoyverse, trade,
    order: access => /^[0-9a-f]{64}$/.test(access) ? readOrder(one('SELECT id FROM orders WHERE access_hash=?',hash(access))?.id ?? '') : null,
    staff: () => ({ orders: all('SELECT id FROM orders ORDER BY created DESC LIMIT 150').map(order=>readOrder(order.id)),
      events: all('SELECT * FROM events ORDER BY id DESC LIMIT 35'), notices: all("SELECT o.id,o.order_id,o.kind,o.created,coalesce(d.status,'queued') status,CASE WHEN json_extract(o.payload,'$.sms') IS NOT NULL THEN coalesce(s.status,'queued') END sms FROM outbox o LEFT JOIN delivery d ON d.notice_id=o.id LEFT JOIN sms_delivery s ON s.notice_id=o.id ORDER BY o.id DESC LIMIT 40"),
      trade: all('SELECT * FROM trade ORDER BY id DESC LIMIT 60') }),
    close: () => db.close() }
}

