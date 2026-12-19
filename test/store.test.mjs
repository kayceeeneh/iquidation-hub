import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { openStore, HOLD, HOUR } from '../store.mjs'
import { createLoyverse } from '../loyverse.mjs'
import { app } from '../server.mjs'

function setup(t) {
  let time = 1800000000000
  const store=openStore(':memory:',{ demo:true, now:()=>time, taxBps:825 })
  t.after(()=>store.close())
  const sample=store.catalog().find(product=>product.sku==='DEMO-002')
  const data={ name:'Demo Buyer',email:'buyer@example.test',phone:'212-555-0100',method:'pickup',policy:true,
    items:[{id:sample.id,quantity:1,price:sample.price}] }
  return { store,sample,data,tick:n=>{time+=n},clock:()=>time }
}

test('demo inventory and realistic quantity transitions match the 48-hour ledger',t=>{
  const {store,sample,data,tick,clock}=setup(t)
  assert.equal(store.catalog().length,30)
  assert.equal(new Set(store.catalog().map(p=>p.photo)).size,30)
  assert.equal(store.catalog().find(p=>p.sku==='DEMO-004').available,0)
  const key=randomUUID()
  const {order,access}=store.reserve(data,key)
  assert.equal(order.expires-clock(),HOLD)
  assert.equal(store.reserve(data,key).order.id,order.id)
  assert.equal(store.order(access).id,order.id)
  assert.equal(store.order('a'.repeat(64)),null)
  assert.equal(store.item(sample.id).available,0)
  assert.throws(()=>store.reserve(data,randomUUID()),{status:409})
  tick(HOLD-HOUR)
  store.sweep()
  assert.ok(store.staff().notices.some(n=>n.kind==='staff.expiring'))
  tick(HOUR-1)
  store.sweep()
  assert.equal(store.order(access).status,'held')
  tick(1)
  store.sweep()
  store.sweep()
  assert.equal(store.order(access).status,'expired')
  assert.equal(store.item(sample.id).available,1)
  assert.equal(store.staff().notices.filter(n=>n.kind==='expired').length,1)
  assert.throws(()=>store.updateOrder(order.id,'pay',{receipt:'R-100'}),{status:409})
})

test('pickup, shipping, extension, cancellation, pricing and stock receipt',t=>{
  const {store,sample,data,clock,tick}=setup(t)
  const p=store.saveProduct({sku:'QA-01',name:'Demo bowl',category:'Home & Kitchen',description:'White ceramic bowl.',
    condition:'New',price:800,photo:'/assets/demo-26.webp',active:false})
  assert.equal(store.catalog().some(item=>item.id===p.id),false)
  store.saveProduct({...p,active:true},p.id)
  store.receive(p.id,8)
  assert.equal(store.catalog().find(item=>item.id===p.id).available,8)

  assert.throws(()=>store.reserve({...data,items:[{...data.items[0],price:11}]},randomUUID()),{status:409})
  const key=randomUUID()
  const {order}=store.reserve(data,key)
  assert.throws(()=>store.reserve({...data,name:'Another Buyer'},key),{status:409})
  tick(HOUR)
  assert.equal(store.updateOrder(order.id,'extend',{reason:'Pickup moved'}).expires,clock()+HOLD)
  store.updateOrder(order.id,'pay',{receipt:'PICKUP-01'})
  tick(HOLD)
  store.sweep()
  assert.equal(store.item(sample.id).available,0)
  store.updateOrder(order.id,'finish',{})
  store.updateOrder(order.id,'finish',{})
  assert.equal(store.item(sample.id).stock,0)
  store.receive(sample.id,2)
  const shipping=store.reserve({...data,method:'shipping',address:'100 Main Street, NY'},randomUUID()).order
  assert.equal(shipping.shipping,null)
  assert.throws(()=>store.updateOrder(shipping.id,'pay',{receipt:'DELIVERY-2'}),{status:409})
  store.updateOrder(shipping.id,'quote',{shipping:700,tax:100})
  store.updateOrder(shipping.id,'pay',{receipt:'DELIVERY-2'})
  assert.throws(()=>store.updateOrder(shipping.id,'finish',{}),{status:409})
  assert.equal(store.updateOrder(shipping.id,'finish',{tracking:'Demo Carrier / TRACK-001'}).tracking,'Demo Carrier / TRACK-001')
  const cancelled=store.reserve(data,randomUUID()).order
  store.updateOrder(cancelled.id,'cancel',{reason:'Customer requested cancellation'})
  assert.equal(store.item(sample.id).available,1)
})

test('Loyverse tenant filtering, pagination, stale balances and staff-controlled holds',async t=>{
  const {store,sample,data,clock,tick}=setup(t)
  store.map(sample.id,'variant-a')
  assert.equal(store.catalog().find(p=>p.id===sample.id).available,0)
  let page=0
  const fixture=createLoyverse({token:'fixture-token',storeId:'store-a',fetcher:async(url,options)=>{
    assert.equal(url.pathname,'/v1.0/inventory')
    assert.equal(url.searchParams.get('store_ids'),'store-a')
    assert.equal(options.headers.Authorization,'Bearer fixture-token')
    page++
    if(page===1)return Response.json({inventory_levels:[{store_id:'store-b',variant_id:'variant-a',in_stock:500}],cursor:'b'})
    assert.equal(url.searchParams.get('cursor'),'b')
    return Response.json({inventory_levels:[{store_id:'store-a',variant_id:'variant-a',in_stock:1}]})
  }})
  const levels=await fixture.inventory()
  assert.equal(page,2)
  assert.deepEqual(store.applyLoyverse(levels,clock()),{updated:1,missing:0})
  const first=store.reserve(data,randomUUID())
  const second=store.reserve(data,randomUUID())
  assert.equal(first.order.status,'pending')
  assert.equal(store.item(sample.id).available,1)
  store.updateOrder(first.order.id,'confirm',{staged:true})
  assert.throws(()=>store.updateOrder(second.order.id,'confirm',{staged:true}),{status:409})
  store.updateOrder(first.order.id,'pay',{receipt:'POS-123'})
  assert.throws(()=>store.updateOrder(first.order.id,'finish',{}),{status:409})
  store.updateOrder(first.order.id,'finish',{reconciled:true})
  assert.equal(store.catalog().find(p=>p.id===sample.id).available,0)
  tick(1000)
  store.applyLoyverse(new Map([['variant-a',0]]),clock())
  assert.equal(store.applyLoyverse(levels,clock()-1000).updated,0)
  assert.equal(store.item(sample.id).stock,0)
  tick(1000)
  store.applyLoyverse(levels,clock())
  tick(16*60000)
  assert.equal(store.catalog().find(p=>p.id===sample.id).available,0)
  const invalid=createLoyverse({token:'fixture-token',storeId:'store-a',fetcher:async()=>Response.json({inventory_levels:[],cursor:'repeat'})})
  await assert.rejects(invalid.inventory(),/invalid inventory cursor/)
})

test('HTTP protects staff and serializes competing last-unit reservations',async t=>{
  const {store,data}=setup(t)
  const {server}=app({store,config:{timeZone:'America/New_York'},password:'test-staff-password'})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const get=(path,opts)=>fetch(origin+path,opts)
  const post=(path,data,headers={})=>get(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)})
  assert.equal((await get('/shop')).status,200)
  assert.equal((await get('/api/staff/dashboard')).status,401)
  assert.equal((await get('/assets/demo-1.webp')).headers.get('content-type'),'image/webp')
  const login=await post('/api/staff/login',{username:'owner',password:'test-staff-password'})
  assert.equal(login.status,200)
  const cookie=login.headers.get('set-cookie').split(';')[0]
  assert.equal((await get('/api/staff/dashboard',{headers:{cookie}})).status,200)
  const competing=await Promise.all([0,1].map(()=>post('/api/reservations',data,{'Idempotency-Key':randomUUID()})))
  assert.deepEqual(competing.map(r=>r.status).sort(),[201,409])
  const result=await competing.find(r=>r.status===201).json()
  const track=await (await get('/api/track/'+result.access)).json()
  assert.equal(track.status,'held')
  assert.equal('email' in track,false)
  assert.equal((await get('/api/track/'+'b'.repeat(64))).status,404)
  assert.equal((await post('/api/staff/orders/'+track.id+'/cancel',{reason:'Done'},{cookie,Origin:'https://example.test'})).status,403)
  assert.equal((await post('/api/staff/orders/'+track.id+'/cancel',{reason:'Done'},{cookie})).status,200)
})

