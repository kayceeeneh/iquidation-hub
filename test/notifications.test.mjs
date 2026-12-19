import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { openStore } from '../store.mjs'
import { createNotifier } from '../notifications.mjs'

test('notification retries preserve a stable idempotency key and private order link',async t=>{
  let time=1800000000000
  const store=openStore(':memory:',{demo:true,now:()=>time})
  t.after(()=>store.close())
  const lamp=store.catalog().find(p=>p.sku==='DEMO-002')
  const {access}=store.reserve({name:'Test Shopper',email:'shopper@example.test',phone:'212-555-0100',method:'pickup',policy:true,
    items:[{id:lamp.id,quantity:1,price:lamp.price}]},randomUUID())
  const sent=[]
  const deliver=createNotifier({store,key:'fixture-key',from:'store@example.test',staffEmail:'staff@example.test',
    origin:'https://example.test',timeZone:'America/New_York',clock:()=>time,fetcher:async(url,init)=>{
      assert.equal(url,'https://api.resend.com/emails')
      sent.push(init)
      return new Response('{}',{status:sent.length===1?429:200})
    }})
  await deliver()
  await deliver()
  assert.equal(sent.length,1)
  time+=300001
  await deliver()
  await deliver()
  assert.equal(sent.length,2)
  assert.equal(sent[0].headers['Idempotency-Key'],sent[1].headers['Idempotency-Key'])
  assert.equal(sent[0].body,sent[1].body)
  assert.ok(JSON.parse(sent[0].body).text.includes('https://example.test/track#'+access))
  assert.equal(store.staff().notices[0].status,'accepted')
})

