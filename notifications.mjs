const titles = {
  confirmation:'Reservation confirmed', 'request.received':'Reservation request received',
  expired:'Reservation expired', cancelled:'Reservation canceled', completed:'Order completed',
  'staff.expiring':'Reservation expires soon',
}
const dollars = cents => (cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'})

export function createNotifier({store,key,from,origin,staffEmail,timeZone,fetcher=fetch,clock=Date.now}) {
  const format = new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone})
  let active = false
  return async function deliver() {
    if (active) return
    active = true
    try {
      for (const job of store.jobs(clock())) {
        const data = JSON.parse(job.payload)
        const staff = job.kind === 'staff.expiring'
        const to = staff ? staffEmail : data.email
        if(!to) { if(store.beginDelivery(job.id,clock())) store.endDelivery(job.id,'review',clock()); continue }
        const title = titles[job.kind] ?? (job.kind.startsWith('extended-') ? 'Reservation extended' : 'Delivery charges approved')
        const lines = data.lines.map(line => line.quantity+' × '+line.name+' · '+dollars(line.price*line.quantity))
        const charges = ['Merchandise: '+dollars(data.subtotal), 'Sales tax: '+(data.tax===null?'pending':dollars(data.tax)),
          'Shipping: '+(data.shipping===null?'pending staff approval':dollars(data.shipping))]
        if (data.tax!==null && data.shipping!==null) charges.push('Total: '+dollars(data.subtotal+data.tax+data.shipping))
        const timing = ['confirmation','staff.expiring'].includes(job.kind)||job.kind.startsWith('extended-')
          ? 'Hold deadline: '+format.format(data.expires)+' ('+timeZone+')' : ''
        const instructions = data.method==='pickup' ? 'Pay at the warehouse and bring your order reference for pickup.' :
          'Contact the store to confirm delivery and payment arrangements.'
        const link = data.access ? new URL('/track#'+data.access,origin).href : ''
        const text = [data.store, title+' · '+data.reference, ...lines,...charges,timing,
          ...(staff?[]:[instructions,data.storeAddress,link])].filter(Boolean).join('\n')
        if (!store.beginDelivery(job.id,clock())) continue
        try {
          const response = await fetcher('https://api.resend.com/emails',{
            method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',
              'Idempotency-Key':'liquidation-'+data.reference+'-'+job.id},
            body:JSON.stringify({from,to:[to],subject:title+' · '+data.reference,text}), signal:AbortSignal.timeout(12000)
          })
          if (response.ok) store.endDelivery(job.id,'accepted',clock())
          else if (response.status===429 || response.status>=500) store.endDelivery(job.id,'retry',clock())
          else store.endDelivery(job.id,'review',clock())
        } catch { store.endDelivery(job.id,'retry',clock()) }
      }
    } finally { active=false }
  }
}


export function createSmsNotifier({store,accountSid,apiKey,secret,serviceSid,origin,timeZone,fetcher=fetch,clock=Date.now}) {
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid) || !/^SK[0-9a-f]{32}$/i.test(apiKey) || !/^MG[0-9a-f]{32}$/i.test(serviceSid) || !secret)
    throw new Error('Configure valid Twilio account, API key, and messaging service credentials.')
  const auth = 'Basic '+Buffer.from(apiKey+':'+secret).toString('base64')
  const format = new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone})
  const endpoint = 'https://api.twilio.com/2010-04-01/Accounts/'+accountSid+'/Messages.json'
  return async function sendTexts(){
    for (const notice of store.smsJobs(clock())) {
      const data=JSON.parse(notice.payload)
      if (!store.claimSms(notice.id,clock())) continue
      const title=titles[notice.kind] ?? (notice.kind.startsWith('extended-')?'Reservation extended':'Delivery charges approved')
      const deadline=notice.kind==='confirmation'||notice.kind.startsWith('extended-')
        ? ' Hold until '+format.format(data.expires)+'.' : ''
      const link=data.access?' '+new URL('/track#'+data.access,origin).href:''
      const params=new URLSearchParams({To:data.sms,MessagingServiceSid:serviceSid,
        Body:data.store+': '+title+' for '+data.reference+'.'+deadline+link+' Reply STOP to opt out.'})
      try {
        const response=await fetcher(endpoint,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/x-www-form-urlencoded'},
          body:params,signal:AbortSignal.timeout(12000)})
        if(response.ok) {
          const sent=await response.json()
          const sid=/^SM[0-9a-f]{32}$/i.test(sent.sid??'')?sent.sid:null
          store.finishSms(notice.id,sid?'accepted':'review',clock(),sid)
        } else store.finishSms(notice.id,response.status===429?'retry':'review',clock())
      } catch {
        // A timed-out POST can have been accepted. Hold it for reconciliation instead of resending.
        store.finishSms(notice.id,'review',clock())
      }
    }
  }
}
