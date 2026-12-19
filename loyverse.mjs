const DEFAULT_URL = 'https://api.loyverse.com/v1.0'

export function createLoyverse({ token, storeId, baseURL = DEFAULT_URL, fetcher = fetch }) {
  if (!token || !storeId) return null
  return {
    async verifyReceipt(reference, order, lines) {
      if (typeof reference!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(reference)) return null
      const url = baseURL + '/receipts/' + encodeURIComponent(reference)
      const response = await fetcher(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(12000) })
      if (response.status===404) return null
      if (!response.ok) throw new Error('Loyverse receipt lookup returned HTTP '+response.status)
      const receipt = await response.json()
      const created = Date.parse(receipt.created_at)
      if (receipt.store_id!==storeId || receipt.receipt_number!==reference || receipt.receipt_type!=='SALE' ||
        receipt.cancelled_at || !Number.isFinite(created) || created<order.created || !Array.isArray(receipt.line_items) ||
        typeof receipt.total_money!=='number' || !Number.isFinite(receipt.total_money) || receipt.total_money<0) return null
      const required = new Map()
      for (const line of lines) required.set(line.remote,(required.get(line.remote)??0)+line.quantity)
      for (const [variantId,quantity] of required) {
        const sold=receipt.line_items.filter(line=>line.variant_id===variantId)
          .reduce((sum,line)=>sum+(Number.isFinite(line.quantity)?line.quantity:0),0)
        if (sold!==quantity) return null
      }
      return { total:Math.round(receipt.total_money*100) }
    },
    async inventory() {
      const levels = new Map()
      const seen = new Set()
      let cursor
      do {
        const url = new URL(baseURL + '/inventory')
        url.searchParams.set('store_ids', storeId)
        url.searchParams.set('limit', '250')
        if (cursor) url.searchParams.set('cursor', cursor)
        const response = await fetcher(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(12000) })
        if (!response.ok) throw new Error('Loyverse inventory returned HTTP ' + response.status)
        const result = await response.json()
        if (!Array.isArray(result.inventory_levels)) throw new Error('Loyverse inventory response is missing inventory levels.')
        for (const row of result.inventory_levels) {
          if (row.store_id !== storeId) continue
          if (typeof row.variant_id !== 'string' || typeof row.in_stock !== 'number' || !Number.isFinite(row.in_stock))
            throw new Error('Loyverse returned an invalid inventory level.')
          if (levels.has(row.variant_id)) throw new Error('Loyverse returned a duplicate inventory level.')
          levels.set(row.variant_id, Math.max(0, Math.floor(row.in_stock)))
        }
        cursor = result.cursor
        if (cursor && (typeof cursor !== 'string' || seen.has(cursor) || seen.size >= 1500))
          throw new Error('Loyverse returned an invalid inventory cursor.')
        seen.add(cursor)
      } while (cursor)
      return levels
    },
  }
}

