import { createLoyverse } from '../loyverse.mjs'

const token=process.env.LOYVERSE_TOKEN
const storeId=process.env.LOYVERSE_STORE_ID
const variant=process.env.LOYVERSE_TEST_VARIANT_ID
const validId=value=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value??'')
if (!token || !validId(storeId) || !validId(variant)) {
  console.error('Set LOYVERSE_TOKEN, LOYVERSE_STORE_ID, and LOYVERSE_TEST_VARIANT_ID for the isolated test store.')
  process.exitCode=1
} else {
  try {
    const response=await fetch('https://api.loyverse.com/v1.0/stores/'+storeId,{
      headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000)
    })
    if (!response.ok) throw new Error('Store lookup failed with HTTP '+response.status+'.')
    const store=await response.json()
    if (store.id!==storeId || store.deleted_at) throw new Error('The configured test store is unavailable.')
    const levels=await createLoyverse({token,storeId}).inventory()
    if (!levels.has(variant)) throw new Error('The test variant has no inventory level in the configured store.')
    console.log('Read-only test-store check passed. Test variant on hand: '+levels.get(variant)+'.')
    console.log('The register race and stock staging procedure still require physical testing.')
  } catch (error) {
    console.error(error.message)
    process.exitCode=1
  }
}

