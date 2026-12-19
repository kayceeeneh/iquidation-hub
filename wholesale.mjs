import { createHash, randomBytes } from 'node:crypto'
import { cents, fail } from './store.mjs'

const tiers = ['standard','volume']
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const byToken = value => createHash('sha256').update(value).digest('hex')
const tokenFormat = /^[a-f0-9]{64}$/

export function wholesale(db,{now,transaction,item,log,reserve,orderAccess,orderInfo}) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS trade_accounts(application_id INTEGER PRIMARY KEY REFERENCES trade(id),tier TEXT NOT NULL CHECK(tier IN ('standard','volume')),minimum INTEGER NOT NULL CHECK(minimum>=0),access_hash TEXT UNIQUE NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS trade_prices(product_id INTEGER REFERENCES products(id),tier TEXT NOT NULL CHECK(tier IN ('standard','volume')),min_quantity INTEGER NOT NULL CHECK(min_quantity>0),price INTEGER NOT NULL CHECK(price>=0),PRIMARY KEY(product_id,tier,min_quantity));" +
    "CREATE TABLE IF NOT EXISTS trade_quotes(id TEXT PRIMARY KEY,application_id INTEGER NOT NULL REFERENCES trade_accounts(application_id),created INTEGER NOT NULL,expires INTEGER NOT NULL,subtotal INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('open','accepted','withdrawn')),order_id TEXT UNIQUE REFERENCES orders(id));" +
    'CREATE TABLE IF NOT EXISTS trade_quote_lines(quote_id TEXT REFERENCES trade_quotes(id),product_id INTEGER REFERENCES products(id),name TEXT NOT NULL,sku TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),price INTEGER NOT NULL CHECK(price>=0),PRIMARY KEY(quote_id,product_id));'
  )
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const one=(sql,...args)=>db.prepare(sql).get(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  const audit=(kind,actor,details)=>log(kind,null,null,{...details,actor})
  function summary(id) {
    const quote=one('SELECT id,application_id AS applicationId,created,expires,subtotal,status,order_id AS orderId FROM trade_quotes WHERE id=?',id)
    if (!quote) return null
    if (quote.status==='open' && quote.expires <= now()) quote.status='expired'
    return {...quote,lines:all('SELECT product_id AS id,name,sku,quantity,price FROM trade_quote_lines WHERE quote_id=? ORDER BY sku',id)}
  }
  function account(access) {
    if (!tokenFormat.test(access ?? '')) fail(404,'Wholesale link not found.')
    const row=one("SELECT t.id,t.company,t.email,t.phone,a.tier,a.minimum FROM trade t JOIN trade_accounts a ON a.application_id=t.id WHERE t.status='approved' AND a.access_hash=?",byToken(access))
    if(!row) fail(404,'Wholesale link not found.')
    return row
  }
  function review(id,data,actor) {
    if(!Number.isSafeInteger(id) || !['approve','revoke'].includes(data.action)) fail(400,'Choose an application action.')
    return transaction(()=>{
      const row=one('SELECT * FROM trade WHERE id=?',id)
      if(!row) fail(404,'Application not found.')
      if(data.action==='revoke') {
        run("UPDATE trade SET status='revoked' WHERE id=?",id)
        run("UPDATE trade_quotes SET status='withdrawn' WHERE application_id=? AND status='open'",id)
        audit('wholesale.revoked',actor,{applicationId:id})
        return {status:'revoked'}
      }
      if(!tiers.includes(data.tier) || !cents(data.minimum) || !EMAIL.test(row.email)) fail(400,'Choose a tier and minimum order value for a valid business email.')
      const access=randomBytes(32).toString('hex')
      run('INSERT INTO trade_accounts VALUES(?,?,?,?) ON CONFLICT(application_id) DO UPDATE SET tier=excluded.tier,minimum=excluded.minimum,access_hash=excluded.access_hash',
        id,data.tier,data.minimum,byToken(access))
      run("UPDATE trade SET status='approved' WHERE id=?",id)
      audit('wholesale.approved',actor,{applicationId:id,tier:data.tier,minimum:data.minimum})
      return {status:'approved',access}
    })
  }
  function setPrice(data,actor) {
    if(!Number.isSafeInteger(data.id) || !tiers.includes(data.tier) || !Number.isSafeInteger(data.minimum) || data.minimum<1 ||
      data.minimum>100 || !cents(data.price)) fail(400,'Enter a product, tier, quantity break, and valid unit price.')
    return transaction(()=>{
      if(!item(data.id)) fail(404,'Product not found.')
      run('INSERT INTO trade_prices VALUES(?,?,?,?) ON CONFLICT(product_id,tier,min_quantity) DO UPDATE SET price=excluded.price',
        data.id,data.tier,data.minimum,data.price)
      audit('wholesale.price',actor,{productId:data.id,tier:data.tier,minimum:data.minimum,price:data.price})
      return {saved:true}
    })
  }
  function pricing() {
    return all('SELECT product_id AS id,p.sku,p.name,w.tier,w.min_quantity AS minimum,w.price FROM trade_prices w JOIN products p ON p.id=w.product_id ORDER BY p.sku,w.tier,w.min_quantity')
  }
  function issue(data,actor) {
    if(!Number.isSafeInteger(data.applicationId) || !Number.isSafeInteger(data.days) || data.days<1 || data.days>30 ||
      !Array.isArray(data.items) || data.items.length<1 || data.items.length>30 ||
      data.items.some(line=>!line || !Number.isSafeInteger(line.id) || !Number.isSafeInteger(line.quantity) || line.quantity<1 || line.quantity>100) ||
      new Set(data.items.map(line=>line.id)).size!==data.items.length) fail(400,'Provide distinct products, quantities and an expiry in days.')
    return transaction(()=>{
      const trade=one("SELECT a.* FROM trade_accounts a JOIN trade t ON t.id=a.application_id WHERE t.status='approved' AND t.id=?",data.applicationId)
      if (!trade) fail(409,'Approve the wholesale account before issuing a quote.')
      const rows=data.items.map(line=>{
        const p=item(line.id)
        const price=one('SELECT price FROM trade_prices WHERE product_id=? AND tier=? AND min_quantity<=? ORDER BY min_quantity DESC LIMIT 1',
          line.id,trade.tier,line.quantity)
        if(!p?.active || !price) fail(409,'A product is unpublished or has no qualifying price for this tier and quantity.')
        return {id:p.id,name:p.name,sku:p.sku,quantity:line.quantity,price:price.price}
      })
      const total=rows.reduce((sum,row)=>sum+row.price*row.quantity,0)
      if(total<trade.minimum) fail(409,'The quote is below the account minimum.')
      const id='LHQ-'+randomBytes(8).toString('hex').toUpperCase()
      run("INSERT INTO trade_quotes VALUES(?,?,?,?,?,'open',NULL)",id,data.applicationId,now(),now()+data.days*86400000,total)
      for(const row of rows) run('INSERT INTO trade_quote_lines VALUES(?,?,?,?,?,?)',id,row.id,row.name,row.sku,row.quantity,row.price)
      audit('wholesale.quote-issued',actor,{quote:id,applicationId:data.applicationId})
      return summary(id)
    })
  }
  function withdraw(id,actor) {
    if(!run("UPDATE trade_quotes SET status='withdrawn' WHERE id=? AND status='open'",id).changes) fail(409,'Only an open quote can be withdrawn.')
    audit('wholesale.quote-withdrawn',actor,{quote:id})
    return {status:'withdrawn'}
  }
  function portal(access) {
    const buyer=account(access)
    return {company:buyer.company,tier:buyer.tier,minimum:buyer.minimum,
      quotes:all('SELECT id FROM trade_quotes WHERE application_id=? ORDER BY created DESC LIMIT 100',buyer.id).map(({id})=>{
        const {applicationId,orderId,...quote}=summary(id)
        return {...quote,orderAccess:orderId ? orderAccess(id) : null}
      })}
  }
  function accept(access,id,data) {
    return transaction(()=>{
      const buyer=account(access)
      const quote=summary(id)
      if(!quote || quote.applicationId!==buyer.id) fail(404,'Quote not found.')
      if(quote.status==='accepted') return {order:orderInfo(quote.orderId),access:orderAccess(id)}
      if(quote.status!=='open') fail(409,'This quote has expired or been withdrawn.')
      const result=reserve({name:buyer.company,email:buyer.email,phone:buyer.phone,method:data.method,address:data.address,
        policy:data.policy,sms:data.sms,items:quote.lines.map(({id,quantity,price})=>({id,quantity,price}))},id)
      run("UPDATE trade_quotes SET status='accepted',order_id=? WHERE id=?",result.order.id,id)
      audit('wholesale.quote-accepted',null,{quote:id,orderId:result.order.id})
      return result
    })
  }
  return {review,setPrice,pricing,issue,withdraw,portal,accept,quotes:()=>all('SELECT id FROM trade_quotes ORDER BY created DESC LIMIT 150').map(({id})=>summary(id)),
    applications:()=>all('SELECT t.*,a.tier,a.minimum FROM trade t LEFT JOIN trade_accounts a ON a.application_id=t.id ORDER BY created DESC LIMIT 100')}
}

