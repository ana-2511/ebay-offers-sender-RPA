/* VirVentures eBay Offer Sender & Scraper — popup */

const $ = (id) => document.getElementById(id);

// Version label always mirrors the manifest.
document.addEventListener('DOMContentLoaded', () => {
  const el = $('ver');
  if (el) el.textContent = chrome.runtime.getManifest().version;
});

/* ---------- CSV parsing (quoted fields, embedded commas/newlines) -------- */
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  text = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    }
    // A double quote only OPENS a quoted field at the start of a field.
    // Anywhere else it is literal data -- an inch mark, e.g. 12" Fan or
    // 50"x22"x7". Toggling quote mode there makes the parser treat every
    // following newline as field content and silently merge rows together.
    else if (c === '"' && field === '') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

const ALIASES = {
  sku:   ['sku', 'custom label (sku)', 'custom label', 'seller sku'],
  item:  ['item number', 'item id', 'itemid', 'listing id'],
  offer: ['offer amount', 'previous price', 'offer price'],
  dur:   ['offer duration (days)', 'duration', 'offer duration'],
  flag:  ['flag', 'status'],
};

function indexOfAny(header, names) {
  const norm = header.map((h) => String(h).trim().toLowerCase());
  for (const n of names) { const i = norm.indexOf(n); if (i > -1) return i; }
  return -1;
}

function buildJob(text) {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('empty file');
  // eBay templates lead with a #INFO line
  const start = String(rows[0][0] || '').trim().startsWith('#INFO') ? 1 : 0;
  const header = rows[start];
  const iSku = indexOfAny(header, ALIASES.sku);
  const iItem = indexOfAny(header, ALIASES.item);
  const iOffer = indexOfAny(header, ALIASES.offer);
  const iDur = indexOfAny(header, ALIASES.dur);
  const iFlag = indexOfAny(header, ALIASES.flag);

  if (iOffer < 0) throw new Error('no "Offer amount" or "Previous Price" column found');
  if (iSku < 0 && iItem < 0) throw new Error('no SKU or Item number column found');

  const job = [], skipped = [], invalid = [], malformed = [];
  const width = header.length;
  const body = rows.slice(start + 1);
  for (const r of body) {
    const label = String(r[iSku > -1 ? iSku : iItem] || '').trim() || '(blank)';
    if (r.length !== width) malformed.push(label);
    const offer = parseFloat(String(r[iOffer] || '').replace(/[$,]/g, ''));
    if (!isFinite(offer) || offer <= 0) { invalid.push(label); continue; }
    const flag = iFlag > -1 ? String(r[iFlag] || '').trim() : '';
    const entry = {
      sku: iSku > -1 ? String(r[iSku] || '').trim() : '',
      item: iItem > -1 ? String(r[iItem] || '').trim() : '',
      offer,
      duration: iDur > -1 ? parseInt(r[iDur], 10) || 30 : 30,
    };
    // rows the calculator already flagged as un-sendable stay out of the run
    if (/reject|too low|floor/i.test(flag)) { skipped.push(entry.sku || entry.item); continue; }
    job.push(entry);
  }
  return { job, skipped, invalid, malformed, total: body.length };
}

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

/* ---------- 1. scraper wiring --------------------------------------------- */
function downloadScrapedCSV(items) {
  const cols = ['Custom label (SKU)', 'Item number', 'Title', 'Current Price', 'Watchers', 'TBP'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(',')].concat(
    items.map((r) => [
      esc(r.sku),
      esc(r.item),
      esc(r.title),
      esc(r.price),
      esc(r.watchers || '0'),
      '' // TBP left blank for the user's cost sheet
    ].join(','))
  ).join('\n');

  const stamp = new Date().toISOString().slice(0, 10);
  chrome.downloads.download({
    url: 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv),
    filename: `ebay-eligible-skus-${stamp}.csv`,
    saveAs: true,
  });
}

$('btnScrape').addEventListener('click', async () => {
  const t = await activeTab();
  if (!t || !/ebay\.com\/sh\/lst\//.test(t.url || '')) {
    $('scrapeStatus').textContent = 'Open Seller Hub > Listings > Active in this tab first.';
    return;
  }

  // Ensure content script is injected if not already running
  try {
    await chrome.tabs.sendMessage(t.id, { type: 'PING' });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] });
    await new Promise((r) => setTimeout(r, 400));
  }

  $('btnScrape').disabled = true;
  $('btnScrape').textContent = 'Scraping...';
  $('scrapeStatus').textContent = 'Starting scrape...';

  try {
    const resp = await chrome.tabs.sendMessage(t.id, {
      type: 'SCRAPE',
      opts: {
        allPages: $('scrapeAll').checked,
        onlyEligible: $('scrapeOnlyEligible').checked,
      },
    });

    if (resp && resp.ok && resp.items?.length) {
      downloadScrapedCSV(resp.items);
      $('scrapeStatus').textContent = `Exported ${resp.items.length} eligible SKUs to CSV!`;
    } else if (resp && resp.ok && !resp.items?.length) {
      $('scrapeStatus').textContent = 'No eligible listings found on page.';
    } else {
      $('scrapeStatus').textContent = 'Scrape failed: ' + (resp?.error || 'Unknown error');
    }
  } catch (err) {
    $('scrapeStatus').textContent = 'Error: ' + err.message;
  } finally {
    $('btnScrape').disabled = false;
    $('btnScrape').textContent = 'Scrape & Download CSV';
  }
});

/* ---------- 2. offers CSV loader wiring ------------------------------------ */
$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const { job, skipped, invalid, malformed, total } = buildJob(await f.text());
    await chrome.storage.local.set({ job, state: { running: false, done: 0, total: job.length, results: [] } });
    const lost = total - job.length - skipped.length;
    $('loaded').textContent = `${job.length} of ${total} rows loaded from ${f.name}` +
      (skipped.length ? ` (${skipped.length} skipped: flagged in the CSV)` : '') +
      (lost > 0 ? ` -- WARNING: ${lost} row(s) dropped` +
        (malformed.length ? `, ${malformed.length} malformed` : '') +
        (invalid.length ? `, first: ${invalid[0]}` : '') + '. Check the CSV.' : '');
    $('start').disabled = job.length === 0;
  } catch (err) {
    $('loaded').textContent = 'Could not read that file: ' + err.message;
    $('start').disabled = true;
  }
});

/* ---------- content-script handshake -------------------------------------- */
/* Pings the page. If nothing answers, injects content.js and pings again.
 * A re-injection into a frame that already has the script throws a
 * redeclaration error ("Identifier 'SEL' has already been declared"); that is
 * harmless, so the ping is retried either way before giving up. */
async function ensureContentScript(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {}
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch {}
  for (let i = 0; i < 3; i++) {
    try {
      return await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('The offer script did not respond on this tab');
}

/* ---------- 3. send offers wiring ----------------------------------------- */
$('start').addEventListener('click', async () => {
  const t = await activeTab();
  if (!t || !/ebay\.com\/sh\/lst\//.test(t.url || '')) {
    $('status').textContent = 'Open Seller Hub > Listings > Active in this tab first.';
    return;
  }
  await chrome.storage.local.set({
    config: { dryRun: $('dry').checked, delayMs: parseInt($('delay').value, 10) || 2500 },
  });
  try {
    const pageVersion = await ensureContentScript(t.id);
    const want = chrome.runtime.getManifest().version;
    if (pageVersion?.version !== want) {
      throw new Error(
        `An older offer script is still loaded (page ${pageVersion?.version || 'unknown'}, extension ${want})`
      );
    }
    const response = await chrome.tabs.sendMessage(t.id, { type: 'START' });
    if (!response?.ok) throw new Error(response?.error || 'The offer run could not start');
    $('status').textContent = $('dry').checked ? 'Dry run started.' : 'Sending offers...';
  } catch (err) {
    $('status').textContent = `${err.message}. Reload the Seller Hub tab and try again.`;
  }
});

$('stop').addEventListener('click', async () => {
  const t = await activeTab();
  try { await chrome.tabs.sendMessage(t.id, { type: 'STOP' }); } catch {}
  $('status').textContent = 'Stopping after current listing...';
  $('scrapeStatus').textContent = 'Stopping scrape...';
});

$('dl').addEventListener('click', async () => {
  const { state } = await chrome.storage.local.get('state');
  const rows = state?.results || [];
  if (!rows.length) { $('status').textContent = 'Nothing to download yet.'; return; }
  const cols = ['SKU', 'Offer amount', 'Item number', 'Status', 'Reason', 'Title', 'Current Price'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(',')].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(','))).join('\n');
  const stamp = new Date().toISOString().slice(0, 10);
  chrome.downloads.download({
    url: 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv),
    filename: `ebay-send-offers-results-${stamp}.csv`,
    saveAs: true,
  });
});

/* ---------- live progress ------------------------------------------------- */
function render(state) {
  if (!state) return;
  const { done = 0, total = 0, results = [], running, error } = state;
  $('fill').style.width = total ? `${Math.round((done / total) * 100)}%` : '0';

  const tally = results.reduce((a, r) => { a[r.Status] = (a[r.Status] || 0) + 1; return a; }, {});
  const parts = Object.entries(tally).map(([k, v]) => `${v} ${k.toLowerCase()}`);
  $('status').textContent = error ? error
    : running ? `Working... ${done} of ${total}${state.page ? ` (page ${state.page})` : ''}. ${parts.join(', ')}`
    : done ? `Finished. ${parts.join(', ')}.` : 'Idle.';

  if (results.length) {
    $('log').style.display = 'block';
    $('tbl').innerHTML = results.slice(-60).reverse().map((r) => {
      const cls = r.Status === 'SENT' ? 'SENT' : r.Status === 'ERROR' ? 'ERROR'
        : r.Status === 'DRY RUN' ? 'DRY' : 'NOT';
      return `<tr><td class="st ${cls}">${r.Status}</td><td>${r.SKU || r['Item number']}<br>
        <span class="muted">${(r.Reason || '').slice(0, 90)}</span></td></tr>`;
    }).join('');
  }
  $('start').disabled = !!running;
}

chrome.storage.local.get(['state', 'job', 'scrapeState']).then(({ state, job, scrapeState }) => {
  if (job?.length) { $('loaded').textContent = `${job.length} listings loaded.`; $('start').disabled = false; }
  if (scrapeState?.message) { $('scrapeStatus').textContent = scrapeState.message; }
  render(state);
});

chrome.storage.onChanged.addListener((ch) => {
  if (ch.state) render(ch.state.newValue);
  if (ch.scrapeState?.newValue?.message) {
    $('scrapeStatus').textContent = ch.scrapeState.newValue.message;
  }
});

/* ---------- Metabase price calculation and independent downloads -------- */
let importedListings = null;
let pricingResult = null;
let pricingRunning = false;
function parseListings(text) {
  const rows=parseCSV(text);
  const start=rows[0]?.[0]?.startsWith('#INFO') ? 1 : 0;
  const header=rows[start] || [];
  const indices={sku:indexOfAny(header,ALIASES.sku),item:indexOfAny(header,ALIASES.item),
    price:indexOfAny(header,['current price','start price','original price','list price','price']),
    title:indexOfAny(header,['title','listing title']),watchers:indexOfAny(header,['watchers']),
    category:indexOfAny(header,['category name']),site:indexOfAny(header,['listing site']),currency:indexOfAny(header,['currency'])};
  if(['sku','item','price'].some(k=>indices[k]<0)) throw new Error('Scraped CSV must contain SKU, Item number and Current Price columns.');
  const items=rows.slice(start+1).map(row=>Object.fromEntries(Object.entries(indices).map(([k,i])=>[k,i<0?'':String(row[i] ?? '').trim()])));
  if(!items.length) throw new Error('The scraped CSV has no listings.');
  return items;
}
async function showPricingSource() {
  const {scrapeState}=await chrome.storage.local.get('scrapeState');
  $('pricingSource').textContent=importedListings ? `${importedListings.length} listings from imported CSV.` :
    scrapeState?.items?.length ? `${scrapeState.items.length} listings from last scrape${scrapeState.running ? ' (still running)' : ''}.` : 'No scrape saved yet. Scrape above or import a scraped CSV.';
}
$('pricingFile').addEventListener('change',async e=>{
  try { importedListings=parseListings(await e.target.files[0].text()); await showPricingSource(); }
  catch(err) {importedListings=null;$('pricingFile').value='';$('pricingStatus').textContent=err.message;await showPricingSource();}
});
$('useScraped').addEventListener('click',()=>{importedListings=null;$('pricingFile').value='';showPricingSource();});
function renderPricing(state,result) {
  pricingRunning=!!state?.running;
  pricingResult=result || null;
  $('calculate').disabled=pricingRunning;
  $('pricingFile').disabled=pricingRunning;
  $('useScraped').disabled=pricingRunning;
  $('btnScrape').disabled=pricingRunning;
  const s=state?.summary;
  $('pricingStatus').textContent=state?.error || (state?.message || 'Ready to calculate.') +
    (s ? ` ${s.total} total: ${s.recalculated} recalculated, ${s.mapHeld} MAP-held, ${s.otherHeld} other unchanged.` : '') +
    (result?.fetchedAt ? ` Data fetched ${new Date(result.fetchedAt).toLocaleString()}.` : '');
  $('comparisonDownload').disabled=pricingRunning || !pricingResult;
  $('templateDownload').disabled=pricingRunning || !pricingResult?.summary.recalculated;
  $('offersDownload').disabled=pricingRunning || !pricingResult?.summary.recalculated;
}
$('calculate').addEventListener('click',async()=>{
  const password=$('mbPassword').value;
  if(!password) {$('pricingStatus').textContent='Enter your Metabase password for this lookup.';return;}
  $('calculate').disabled=true;
  try {
    const responsePromise=chrome.runtime.sendMessage({type:'CALCULATE_PRICES',username:$('mbUser').value,password,
      ...(importedListings ? {items:importedListings} : {})});
    $('mbPassword').value='';
    const response=await responsePromise;
    if(!response?.ok) throw new Error(response?.error || 'Could not start calculation. Reload the extension.');
  } catch(err) {$('pricingStatus').textContent=err.message;$('calculate').disabled=false;}
});
for(const [id,kind,name] of [['comparisonDownload','comparison','master-comparison'],['templateDownload','template','eBay-edit-price-quantity-template'],['offersDownload','offers','offers']]) {
  $(id).addEventListener('click',async()=>{
    if(!pricingResult || pricingRunning) return;
    const files=Pricing.exportFiles(pricingResult);
    const stamp=pricingResult.fetchedAt.replace(/[:.]/g,'-');
    try {
      await chrome.downloads.download({url:'data:text/csv;charset=utf-8,'+encodeURIComponent(files[kind]),filename:`${name}-${stamp}.csv`,saveAs:true});
    } catch(err) {$('pricingStatus').textContent=`Download failed: ${err.message}`;}
  });
}
async function refreshPricing() {
  const {pricingState,pricingResult}=await chrome.storage.local.get(['pricingState','pricingResult']);
  renderPricing(pricingState,pricingResult);
}
chrome.storage.onChanged.addListener(ch=>{
  if(ch.pricingState || ch.pricingResult) refreshPricing();
  if(ch.scrapeState) showPricingSource();
});
showPricingSource();
refreshPricing();
