importScripts('pricing.js','metabase.js');
let busy = false;
// A terminated browser/worker must not leave a permanently running progress bar.
const initialized = chrome.storage.local.get('pricingState').then(async ({pricingState}) => {
  if(pricingState?.running) await chrome.storage.local.set({pricingState:{running:false,error:'Calculation was interrupted. Enter your password and retry.'},pricingResult:null});
});
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(msg?.type!=='CALCULATE_PRICES') return;
  if(sender.id!==chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) {
    reply({ok:false,error:'Open the extension to calculate prices.'}); return;
  }
  if(busy) {reply({ok:false,error:'A calculation is already running.'});return;}
  busy=true;
  (async()=>{
    await initialized;
    const {scrapeState}=await chrome.storage.local.get('scrapeState');
    const items=msg.items ?? (scrapeState?.running ? null : scrapeState?.items);
    if(!Array.isArray(items)||!items.length) throw new Error('Finish scraping listings or import a scraped CSV first.');
    await chrome.storage.local.set({pricingResult:null,pricingState:{running:true,message:'Starting Metabase lookup…'}});
    reply({ok:true});
    const lookup=await Metabase.fetchProducts({username:msg.username,password:msg.password,items,
      onProgress:message=>chrome.storage.local.set({pricingState:{running:true,message}})});
    msg.password=null;
    const result={...Pricing.calculate(items,lookup),fetchedAt:new Date().toISOString()};
    await chrome.storage.local.set({pricingResult:result,pricingState:{running:false,message:'Files ready. Download and review the comparison before uploading prices to eBay.',summary:result.summary}});
  })().catch(async error=>{
    const message=error.message || 'Calculation failed. Please retry.';
    reply({ok:false,error:message});
    await chrome.storage.local.set({pricingResult:null,pricingState:{running:false,error:message}});
  }).finally(()=>{msg.password=null;busy=false;});
  return true;
});
