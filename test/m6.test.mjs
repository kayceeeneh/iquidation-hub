import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { openStore, HOLD } from '../store.mjs'
import { app } from '../server.mjs'
import { createSmsNotifier } from '../notifications.mjs'
import { createLoyverse } from '../loyverse.mjs'

const buyer={company:'Sample Trade',email:'trade@example.test',phone:'212-555-0100',quantity:'2 units'}
const customer={name:'Sample Buyer',email:'buyer@example.test',phone:'212-555-0100',method:'pickup',policy:true}
const fixture=(store,sku)=>store.catalog().find(p=>p.sku===sku)
const codes = prefix => prefix+'1'.repeat(32)

test('named staff sessions enforce roles and a forced password change, then revoke on disable',async t=>{
  const store=openStore(':memory:',{demo:true})
  t.after(()=>store.close())
  const {server}=app({store,config:{timeZone:'America/New_York'},password:'bootstrap-owner-password'})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const post=(path,data,cookie)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(data)})
  const cookie=r=>r.headers.get('set-cookie').split(';')[0]
  const owner=cookie(await post('/api/staff/login',{username:'owner',password:'bootstrap-owner-password'}))
  const response=await post('/api/staff/accounts',{username:'intake',name:'Inventory Staff',role:'inventory',password:'temporary-intake-password'},owner)
  assert.equal(response.status,201)
  const person=await response.json()
  assert.equal('password' in person,false)
  assert.equal(person.temporary,true)
  const temp=cookie(await post('/api/staff/login',{username:'intake',password:'temporary-intake-password'}))
  const temporary=await (await fetch(origin+'/api/staff/dashboard',{headers:{cookie:temp}})).json()
  assert.equal(temporary.actor.temporary,true)
  assert.equal(temporary.products,undefined)
  assert.equal((await post('/api/staff/products/1/receive',{quantity:4},temp)).status,403)
  assert.equal((await post('/api/staff/password',{current:'temporary-intake-password',password:'chosen-intake-password'},temp)).status,200)
  assert.equal((await fetch(origin+'/api/staff/dashboard',{headers:{cookie:temp}})).status,401)
  const intake=cookie(await post('/api/staff/login',{username:'intake',password:'chosen-intake-password'}))
  assert.equal((await post('/api/staff/products/1/receive',{quantity:4},intake)).status,200)
  assert.equal((await post('/api/staff/accounts',{username:'fake'},intake)).status,403)
  assert.equal((await post('/api/staff/wholesale/price',{id:1},intake)).status,403)
  const dashboard=await (await fetch(origin+'/api/staff/dashboard',{headers:{cookie:intake}})).json()
  assert.deepEqual(dashboard.orders,[])
  assert.deepEqual(dashboard.trade,[])
  assert.equal(dashboard.actor.username,'intake')
  assert.equal(JSON.parse(store.staff().events.find(e=>e.kind==='stock.received').details).actor,'intake')
  assert.equal((await post('/api/staff/accounts/'+person.id,{action:'disable'},owner)).status,200)
  assert.equal((await post('/api/staff/products/1/receive',{quantity:4},intake)).status,401)
  assert.equal((await post('/api/staff/login',{username:'intake',password:'chosen-intake-password'})).status,401)
})

test('owner manages staff profiles and custom permissions while protected access and session revocation hold',async t=>{
  const store=openStore(':memory:',{demo:true})
  t.after(()=>store.close())
  const {server}=app({store,config:{timeZone:'America/New_York'},password:'bootstrap-owner-password'})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const post=(path,data,cookie)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(data)})
  const cookie=response=>response.headers.get('set-cookie').split(';')[0]
  const signin=(username,password)=>post('/api/staff/login',{username,password})
  const dashboard=session=>fetch(origin+'/api/staff/dashboard',{headers:{cookie:session}})
  const owner=cookie(await signin('owner','bootstrap-owner-password'))
  const created=await post('/api/staff/accounts',{username:'orders-team',name:'Order Desk',role:'fulfillment',password:'temporary-desk-password'},owner)
  assert.equal(created.status,201)
  const {id}=await created.json()
  const manage=data=>post('/api/staff/accounts/'+id,data,owner)
  const firstSession=cookie(await signin('orders-team','temporary-desk-password'))
  assert.equal((await post('/api/staff/password',{current:'temporary-desk-password',password:'permanent-desk-password'},firstSession)).status,200)
  assert.equal((await manage({action:'role',role:'owner'})).status,400)
  assert.equal((await manage({action:'role',role:'sales',permissions:['accounts']})).status,400)
  assert.equal((await manage({action:'profile',name:'Order Desk',username:'OWNER'})).status,409)

  const oldSession=cookie(await signin('orders-team','permanent-desk-password'))
  const changed=await manage({action:'role',role:'sales',permissions:['inventory','inventory']})
  assert.equal(changed.status,200)
  assert.equal((await dashboard(oldSession)).status,401)
  const newSession=cookie(await signin('orders-team','permanent-desk-password'))
  const view=await (await dashboard(newSession)).json()
  assert.deepEqual(view.actor.permissions,['inventory'])
  assert.equal(view.actor.customPermissions,true)
  assert.equal(view.staffActivity,undefined)
  assert.deepEqual(view.accounts,[])
  assert.equal((await post('/api/staff/accounts/'+id,{action:'role',role:'manager'},newSession)).status,403)
  assert.equal((await post('/api/staff/wholesale/price',{},newSession)).status,403)
  assert.equal((await post('/api/staff/products/1/receive',{quantity:1},newSession)).status,200)

  assert.equal((await manage({action:'profile',name:'Warehouse Counter',username:'front.counter'})).status,200)
  assert.equal((await dashboard(newSession)).status,401)
  assert.equal((await signin('orders-team','permanent-desk-password')).status,401)
  const renamedSession=cookie(await signin('FRONT.COUNTER','permanent-desk-password'))
  assert.equal((await manage({action:'sessions'})).status,200)
  assert.equal((await dashboard(renamedSession)).status,401)

  const preset=await manage({action:'role',role:'fulfillment',permissions:null})
  assert.deepEqual((await preset.json()).permissions,['orders','delivery'])
  assert.equal((await manage({action:'disable'})).status,200)
  assert.equal((await signin('front.counter','permanent-desk-password')).status,401)
  assert.equal((await manage({action:'reset',password:'replacement-desk-password'})).status,200)
  assert.equal((await manage({action:'enable'})).status,200)
  assert.equal((await signin('front.counter','permanent-desk-password')).status,401)
  const resetSession=cookie(await signin('front.counter','replacement-desk-password'))
  assert.equal((await (await dashboard(resetSession)).json()).actor.temporary,true)

  const admin=await (await dashboard(owner)).json()
  assert.equal(admin.accounts.find(account=>account.id===id).name,'Warehouse Counter')
  assert.equal(typeof admin.accounts.find(account=>account.id===id).lastSignIn,'number')
  assert.equal(admin.rolePermissions.owner.includes('accounts'),true)
  assert.equal(admin.staffActivity.some(event=>event.kind==='staff.reset'),true)
  assert.equal(JSON.stringify(admin).includes('replacement-desk-password'),false)
  const ownerId=admin.actor.id
  assert.equal((await post('/api/staff/accounts/'+ownerId,{action:'disable'},owner)).status,404)
})

test('wholesale tiers and account minimums produce private, expiring quotes and one stock hold',t=>{
  let now=1800000000000
  const store=openStore(':memory:',{demo:true,now:()=>now})
  t.after(()=>store.close())
  store.trade(buyer)
  store.trade({...buyer,company:'Another Trade',email:'other@example.test'})
  const p=fixture(store,'DEMO-001')
  const [second,first]=store.quotes.applications()
  const account=store.quotes.review(first.id,{action:'approve',tier:'volume',minimum:3000},'owner')
  const other=store.quotes.review(second.id,{action:'approve',tier:'standard',minimum:1000},'owner')
  store.quotes.setPrice({id:p.id,tier:'volume',minimum:1,price:2000},'owner')
  store.quotes.setPrice({id:p.id,tier:'volume',minimum:2,price:1500},'owner')
  store.quotes.setPrice({id:p.id,tier:'standard',minimum:1,price:2200},'owner')
  assert.throws(()=>store.quotes.issue({applicationId:first.id,days:1,items:[{id:p.id,quantity:1}]},'owner'),{status:409})
  const data={applicationId:first.id,days:1,items:[{id:p.id,quantity:2}]}
  const quote=store.quotes.issue(data,'owner')
  const expires=store.quotes.issue(data,'owner')
  assert.equal(quote.subtotal,3000)
  assert.equal(store.item(p.id).available,p.available)
  assert.throws(()=>store.quotes.accept(other.access,quote.id,{method:'pickup',policy:true}),{status:404})
  assert.equal(store.quotes.portal(account.access).quotes.length,2)
  store.quotes.setPrice({id:p.id,tier:'volume',minimum:2,price:1800},'owner')
  const result=store.quotes.accept(account.access,quote.id,{method:'pickup',policy:true,sms:true})
  assert.equal(result.order.expires-now,HOLD)
  assert.equal(result.order.subtotal,3000)
  assert.equal(result.order.lines[0].price,1500)
  assert.equal(store.order(result.access).id,result.order.id)
  assert.equal(store.quotes.accept(account.access,quote.id,{method:'pickup',policy:true}).order.id,result.order.id)
  assert.equal(store.item(p.id).available,p.available-2)
  assert.throws(()=>store.reserve({...customer,items:[{id:p.id,quantity:1,price:1500}]},randomUUID()),{status:409})
  now+=86400000
  assert.throws(()=>store.quotes.accept(account.access,expires.id,{method:'pickup',policy:true}),{status:409})
  store.quotes.review(first.id,{action:'revoke'},'owner')
  assert.throws(()=>store.quotes.portal(account.access),{status:404})
  assert.equal(store.order(result.access).status,'held')
})

test('SMS is opt-in, uses Twilio parameters and does not resend an ambiguous request',async t=>{
  let now=1800000000000
  const store=openStore(':memory:',{demo:true,now:()=>now})
  t.after(()=>store.close())
  const p=fixture(store,'DEMO-001')
  const payload={...customer,items:[{id:p.id,quantity:1,price:p.price}]}
  store.reserve(payload,randomUUID())
  const opted=store.reserve({...payload,sms:true},randomUUID())
  const needsReview=store.reserve({...payload,sms:true},randomUUID())
  const sent=[]
  const send=createSmsNotifier({store,accountSid:codes('AC'),apiKey:codes('SK'),secret:'fixture-secret',serviceSid:codes('MG'),
    origin:'https://example.test',timeZone:'America/New_York',clock:()=>now,fetcher:async(url,init)=>{
      assert.equal(url,'https://api.twilio.com/2010-04-01/Accounts/'+codes('AC')+'/Messages.json')
      assert.equal(init.body.get('To'),'+12125550100')
      assert.equal(init.body.get('MessagingServiceSid'),codes('MG'))
      sent.push(init.body.get('Body'))
      if(init.body.get('Body').includes(needsReview.order.id)) throw new Error('fixture timeout')
      return Response.json({sid:codes('SM')})
    }})
  await Promise.all([send(),send()])
  assert.equal(sent.length,2)
  assert.ok(sent.some(body=>body.includes('/track#'+opted.access)))
  assert.equal(store.staff().notices.find(row=>row.order_id===needsReview.order.id).sms,'review')
  assert.equal(store.staff().notices.find(row=>row.order_id===opted.order.id).sms,'accepted')
  now+=360000
  await send()
  assert.equal(sent.length,2)
})

test('Loyverse receipt verification enforces store, variant, quantity, sale type and timestamp',async()=>{
  const now=1800000000000
  const receipt={receipt_number:'STORE-0001',store_id:'demo-store',receipt_type:'SALE',cancelled_at:null,
    total_money:15,created_at:new Date(now+1000).toISOString(),line_items:[{variant_id:'v1',quantity:2}]}
  const order={created:now}
  const items=[{remote:'v1',quantity:2}]
  const api=createLoyverse({token:'fixture-token',storeId:'demo-store',fetcher:async url=>{
    assert.equal(url,'https://api.loyverse.com/v1.0/receipts/STORE-0001')
    return Response.json(receipt)
  }})
  assert.deepEqual(await api.verifyReceipt('STORE-0001',order,items),{total:1500})
  assert.equal(await api.verifyReceipt('STORE-0001',order,[{remote:'v1',quantity:1}]),null)
  assert.equal(await api.verifyReceipt('STORE-0001',{created:now+1500},items),null)
  receipt.store_id='different'
  assert.equal(await api.verifyReceipt('STORE-0001',order,items),null)
  receipt.store_id='demo-store'
  receipt.receipt_type='REFUND'
  assert.equal(await api.verifyReceipt('STORE-0001',order,items),null)
})


test('live-mode mapped request refreshes stock before confirmation and rejects a missing POS receipt',async t=>{
  const store=openStore(':memory:',{address:'Test warehouse',taxBps:0})
  t.after(()=>store.close())
  const p=store.saveProduct({sku:'ONE-POS-UNIT',name:'Single test unit',category:'Tools',description:'Test register fixture.',
    condition:'New',price:1500,photo:'',active:true})
  store.map(p.id,'variant-1')
  let stock=1, receipt=null
  const loyverse={
    inventory:async()=>new Map([['variant-1',stock]]),
    verifyReceipt:async()=>receipt,
  }
  const {server,sync}=app({store,loyverse,config:{timeZone:'America/New_York'},password:'test-live-owner-password'})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const post=(path,data,cookie)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(data)})
  await sync()
  const order=store.reserve({...customer,items:[{id:p.id,quantity:1,price:1500}]},randomUUID()).order
  assert.equal(order.status,'pending')
  const signIn=await post('/api/staff/login',{username:'owner',password:'test-live-owner-password'})
  const cookie=signIn.headers.get('set-cookie').split(';')[0]
  const operate=(action,data)=>post('/api/staff/orders/'+order.id+'/'+action,data,cookie)
  stock=0
  assert.equal((await operate('confirm',{staged:true})).status,409)
  assert.equal(store.byId(order.id).status,'pending')
  stock=1
  assert.equal((await operate('confirm',{staged:true})).status,200)
  assert.equal(store.item(p.id).available,0)
  assert.equal((await operate('pay',{receipt:'POS-ONE'})).status,409)
  receipt={total:1599}
  assert.equal((await operate('pay',{receipt:'POS-ONE'})).status,409)
  receipt={total:1500}
  assert.equal((await operate('pay',{receipt:'POS-ONE'})).status,200)
  stock=0
  assert.equal((await operate('finish',{reconciled:true})).status,200)
  assert.equal(store.byId(order.id).status,'completed')
  assert.equal(store.item(p.id).stock,0)
})
