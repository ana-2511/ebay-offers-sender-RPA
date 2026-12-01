/* VirVentures eBay Offer Sender — content script
 * Runs on https://www.ebay.com/sh/lst/*  (Seller Hub > Listings > Active)
 *
 * Reads a job from chrome.storage.local, walks the offer-eligible rows,
 * opens each listing's "Send offers" dialog, sets
 *     Type      = Offer amount
 *     Amount    = the row's Previous Price (from the CSV)
 *     Duration  = 30 days
 * and sends. Writes progress + a per-SKU result log back to storage.
 *
 * Selectors below were read off the live Seller Hub DOM. If eBay changes
 * its markup, adjust SEL and nothing else should need to move.
 */

const SEL = {
  rowCheckbox: 'input[name="shui-dt-check"]',       // .value === item number
  skuCell: '.shui-dt-column__listingSKU',
  priceCell: '.shui-dt-column__price',
  titleCell: '.shui-dt-column__title',
  sendOffersRowBtn: '.primary-action__button',
  dialog: '.lightbox-dialog',
  nativeSelect: 'select.listbox__native',
  textbox: 'input.textbox__control',
  primaryBtn: 'button.btn--primary',
  tertiaryBtn: 'button.btn--tertiary',
  closeBtn: '.lightbox-dialog__close',
  pageSizeSelect: 'select',
};

const DISCOUNT_TYPE = 'OFFER_AMOUNT';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txt = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();

let ABORT = false;
let RUNNING = false;

/* ---------- framework-safe value setting -------------------------------- */
/* eBay's inputs are controlled components; assigning .value directly does
   not notify them. Go through the native prototype setter, then fire the
   events the component is listening for. */
function setNativeValue(el, value) {
  const proto = Object.getPrototypeOf(el);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function realClick(el) {
  if (!el) return false;
  try {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.focus();
  } catch (e) {}

  // One activation only: dispatching click AND calling click() submits twice.
  el.click();
  return true;
}

async function waitFor(fn, timeout = 15000, step = 250, ignoreAbort = false) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (ABORT && !ignoreAbort) throw new Error('aborted');
    const v = fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

/* ---------- dialog helpers ---------------------------------------------- */
function openDialog() {
  const dialogs = [...document.querySelectorAll('.lightbox-dialog, dialog, [role="dialog"], .lightbox-dialog__window')];
  return dialogs.find((d) => {
    if (d.hidden || d.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(d);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (d.offsetWidth <= 0 && d.offsetHeight <= 0) return false;
    const t = txt(d);
    return /send offers/i.test(t) && (/discount/i.test(t) || /interested buyer/i.test(t) || /offer amount/i.test(t) || /eligible/i.test(t));
  });
}

function isVisible(el) {
  return !!el && !el.closest('[hidden], [aria-hidden="true"]') &&
    el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== 'hidden';
}

function dialogLoading(d) {
  return [...d.querySelectorAll('[aria-busy="true"], [role="progressbar"], [aria-label="Loading"], img[alt="Loading"], svg[aria-label="Loading"]')]
    .some(isVisible);
}

function dialogParts(d) {
  const selects = [...d.querySelectorAll('select, select.listbox__native')];
  const typeSel = selects.find((s) => [...s.options].some((o) => o.value === DISCOUNT_TYPE || /offer\s*amount/i.test(o.text)));
  const durSel = selects.find((s) => [...s.options].some((o) => o.value === '30' || /30\s*day/i.test(o.text)));
  const amount = d.querySelector('[data-testid="discount-value-input"] input') ||
    [...d.querySelectorAll('input[aria-label*="amount" i], input[name*="amount" i], input.textbox__control, .textbox input')].find(isVisible);
  const buttons = [...d.querySelectorAll('button')];
  const send = buttons.find((b) => /^send offers?$/i.test(txt(b)));
  const cancel = buttons.find((b) => /^cancel$/i.test(txt(b)));
  return { typeSel, durSel, amount, send, cancel, close: d.querySelector(SEL.closeBtn) };
}

function checkEligibility(d) {
  const text = txt(d);
  // Read the actual eligible tab, never the "eligible" inside "Not eligible".
  const eligible = d.querySelector('[data-testid="filter-eligible"]');
  const mElig = (eligible ? txt(eligible) : text.replace(/\bnot\s+eligible\s*\(\s*\d+\s*\)/gi, ''))
    .match(/\beligible\s*\(\s*(\d+)\s*\)/i);
  if (mElig) return Number(mElig[1]) > 0;
  // Check for "X interested buyer(s)"
  const mBuyers = text.match(/(\d+)\s+interested\s+buyer/i);
  if (mBuyers) {
    return parseInt(mBuyers[1], 10) > 0;
  }
  // Check for tab "Eligible (X)"
  // Check if explicitly marked "Not eligible (1)" without eligible
  const mNotElig = text.match(/\bnot\s+eligible\s*\(\s*(\d+)\s*\)/i);
  if (mNotElig && parseInt(mNotElig[1], 10) > 0) {
    if (!mElig || parseInt(mElig[1], 10) === 0) return false;
  }
  return null; // Unknown is not evidence that a listing is ineligible.
}

async function waitForOfferForm() {
  let ineligibleSince = 0;
  return waitFor(() => {
    const d = openDialog();
    if (!d || dialogLoading(d)) { ineligibleSince = 0; return null; }
    const p = dialogParts(d);
    if (p.amount?.disabled || p.typeSel?.disabled) { ineligibleSince = 0; return null; }
    if (checkEligibility(d) === false) {
      // Give asynchronous eligibility counts time to settle.
      ineligibleSince ||= Date.now();
      return Date.now() - ineligibleSince >= 3000 ? { dialog: d, ineligible: true } : null;
    }
    ineligibleSince = 0;
    return p.amount && isVisible(p.amount) && !p.amount.disabled && !p.amount.readOnly &&
      p.typeSel && !p.typeSel.disabled && p.durSel && !p.durSel.disabled
      ? { dialog: d, ineligible: false } : null;
  }, 25000);
}

async function chooseOption(select, value) {
  if (!select) throw new Error('Offer type or duration control not found');
  if (select.value === value) return;
  if (![...select.options].some(o => o.value === value)) throw new Error(`Unsupported offer option: ${value}`);
  // Current eBay renders custom listboxes with a hidden native select.
  const wrapper = select.closest('.listbox-button');
  const button = wrapper?.querySelector('button[aria-haspopup="listbox"]');
  if (button) {
    realClick(button);
    const index = [...select.options].findIndex(o => o.value === value);
    const option = await waitFor(() => {
      const options = [...wrapper.querySelectorAll('[role="option"]')];
      return isVisible(options[index]) && options[index];
    }, 5000);
    if (!option) throw new Error('Offer dropdown did not open');
    realClick(option);
  } else {
    setNativeValue(select, value);
  }
  await sleep(300);
}

async function closeDialog() {
  const d = openDialog();
  if (!d) return;
  const p = dialogParts(d);
  realClick(p.cancel || p.close);
  await waitFor(() => !openDialog(), 6000, 250, true);
  if (openDialog()) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(600);
  }
}

/* ---------- row scanning ------------------------------------------------ */
function findWatcherColIndex() {
  const ths = [...document.querySelectorAll('table thead th')];
  return ths.findIndex((th) => /watch/i.test(txt(th)));
}

function scanRows() {
  const out = [];
  const watcherColIdx = findWatcherColIndex();

  for (const tr of document.querySelectorAll('table tbody tr')) {
    const cb = tr.querySelector(SEL.rowCheckbox);
    if (!cb || !cb.value) continue;

    let watcherCell = tr.querySelector('.shui-dt-column__watchers, .shui-dt-column__watcher, [class*="watch" i]');
    if (!watcherCell && watcherColIdx > -1) {
      const tds = [...tr.children];
      if (watcherColIdx < tds.length) {
        watcherCell = tds[watcherColIdx];
      }
    }

    let watchers = '0';
    if (watcherCell) {
      const parsed = txt(watcherCell).replace(/[^\d]/g, '');
      if (parsed !== '') watchers = parsed;
    }

    out.push({
      el: tr,
      item: String(cb.value).trim(),
      sku: txt(tr.querySelector(SEL.skuCell)),
      title: txt(tr.querySelector(SEL.titleCell)).slice(0, 150),
      priceText: txt(tr.querySelector(SEL.priceCell)),
      watchers: watchers,
    });
  }
  return out;
}

function currentPriceOf(row) {
  const m = (row.priceText || '').match(/\$\s*([\d,]+\.\d{2})/);
  return m ? parseFloat(m[1].replace(/,/g, '')) : null;
}

/* ---------- the per-listing offer ---------------------------------------- */
async function sendOfferFor(row, target, cfg) {
  const base = { SKU: row.sku, 'Item number': row.item, Title: row.title,
                 'Offer amount': target.offer.toFixed(2) };

  const current = currentPriceOf(row);
  if (current != null) base['Current Price'] = current.toFixed(2);

  // eBay refuses offers less than 5% below the live price.
  if (current != null) {
    const disc = (current - target.offer) / current;
    if (disc < 0.05) {
      return { ...base, Status: 'NOT SENT',
        Reason: `discount too low (live price $${current.toFixed(2)}, needs >=5% off, i.e. $${(current * 0.95).toFixed(2)} or less)` };
    }
  }

  if (openDialog()) throw new Error('Close the existing offer dialog before starting');
  const btn = [...row.el.querySelectorAll('button, a, [role="button"], .primary-action__button')]
    .find((b) => /^send offers?$/i.test(txt(b)) && isVisible(b) && !b.disabled);
  if (!btn) {
    return { ...base, Status: 'NOT SENT', Reason: 'no Send offers button on this row (not offer-eligible)' };
  }

  realClick(btn);
  let d = await waitFor(openDialog, 15000);
  if (!d) return { ...base, Status: 'ERROR', Reason: 'offer dialog did not open after clicking button' };

  const ready = await waitForOfferForm();
  if (!ready) {
    await closeDialog();
    return { ...base, Status: 'ERROR', Reason: 'Offer dialog opened but the editable form did not finish loading (25 seconds)' };
  }
  d = ready.dialog;
  if (ready.ineligible) {
    await closeDialog();
    return { ...base, Status: 'NOT SENT', Reason: 'Not offer-eligible (no interested buyers on the listing)' };
  }

  const p = dialogParts(d);
  if (!p.amount) {
    await closeDialog();
    return { ...base, Status: 'ERROR', Reason: 'Offer amount input not found in dialog' };
  }

  await chooseOption(p.typeSel, DISCOUNT_TYPE);

  // Set the offer amount
  const p2 = dialogParts(openDialog() || d);
  setNativeValue(p2.amount, target.offer.toFixed(2));
  await sleep(400);

  await chooseOption(dialogParts(openDialog() || d).durSel, String(target.duration || 30));

  // Read the amount back before committing
  const p3 = dialogParts(openDialog() || d);
  if (p3.typeSel?.value !== DISCOUNT_TYPE || p3.durSel?.value !== String(target.duration || 30)) {
    await closeDialog();
    return { ...base, Status: 'ERROR', Reason: 'Offer type or duration did not match the CSV after filling' };
  }
  const gotAmount = parseFloat(String(p3.amount?.value || '').replace(/[^0-9.]/g, ''));
  if (isNaN(gotAmount) || Math.abs(gotAmount - target.offer) > 0.02) {
    await closeDialog();
    return { ...base, Status: 'ERROR',
      Reason: `field check failed (expected $${target.offer.toFixed(2)}, got "${p3.amount?.value}")` };
  }

  if (cfg.dryRun) {
    await sleep(1500); // Give user a moment to see the filled dialog
    await closeDialog();
    return { ...base, Status: 'DRY RUN', Reason: `would send $${target.offer.toFixed(2)} for ${target.duration || 30} days` };
  }

  if (!p3.send || p3.send.disabled) {
    await closeDialog();
    return { ...base, Status: 'NOT SENT', Reason: 'Send offers button disabled in dialog' };
  }

  if (ABORT) throw new Error('Stopped before sending');
  realClick(p3.send);
  const closed = await waitFor(() => !openDialog(), 25000);
  if (!closed) {
    const errText = txt(openDialog()).slice(0, 200);
    await closeDialog();
    return { ...base, Status: 'NOT SENT', Reason: `eBay rejected: ${errText || 'dialog stayed open'}` };
  }
  return { ...base, Status: 'SENT', Reason: `$${target.offer.toFixed(2)} for ${target.duration || 30} days` };
}

/* ---------- the run ------------------------------------------------------ */
async function setPageSize() {
  const sel = [...document.querySelectorAll(SEL.pageSizeSelect)]
    .find((s) => [...s.options].map((o) => o.value).join(',') === '25,50,100,200');
  if (sel && sel.value !== '200') { setNativeValue(sel, '200'); await sleep(4000); }
}

const MAX_PAGES = 50;   // safety net; a run should stop on the last page long before this

async function run() {
  const { job, config } = await chrome.storage.local.get(['job', 'config']);
  if (!job || !job.length) { await setState({ running: false, error: 'No CSV loaded.' }); return; }
  const cfg = Object.assign({ dryRun: true, delayMs: 2500 }, config || {});

  ABORT = false;
  const results = [];
  await setState({ running: true, done: 0, total: job.length, error: '', results: [], page: 1 });

  await setPageSize();

  // index the CSV by item number, and by SKU as a fallback
  const byItem = new Map(), bySku = new Map();
  for (const t of job) {
    if (t.item) byItem.set(String(t.item).trim(), t);
    if (t.sku) bySku.set(String(t.sku).trim().toUpperCase(), t);
  }

  // every distinct CSV row we still hope to find, so we can stop turning pages early
  const wanted = new Set(job.map((t) => t.item || t.sku));
  const seen = new Set();
  let pageNum = 1, stoppedBecause = '';

  // Walk forward through the listing pages. `seen` is keyed on item/SKU, so a
  // listing that appears on more than one page is only ever offered once.
  while (!ABORT) {
    await setState({ running: true, done: results.length, total: job.length, results, page: pageNum });
    await sleep(600);

    for (const row of scanRows()) {
      if (ABORT) break;
      const target = byItem.get(row.item) || bySku.get((row.sku || '').toUpperCase());
      if (!target) continue;                     // listing not in this CSV
      const key = target.item || target.sku;
      if (seen.has(key)) continue;               // already handled on this or an earlier page
      seen.add(key);

      let res;
      try {
        res = await sendOfferFor(row, target, cfg);
      } catch (e) {
        res = { SKU: row.sku, 'Item number': row.item, Title: row.title,
                'Offer amount': target.offer.toFixed(2), Status: 'ERROR', Reason: String(e.message || e) };
        await closeDialog();
      }
      results.push(res);
      await setState({ running: true, done: results.length, total: job.length, results, page: pageNum });
      await sleep(cfg.delayMs);
    }

    if (ABORT) break;
    if (seen.size >= wanted.size) break;         // every CSV row matched; nothing left to look for
    if (pageNum >= MAX_PAGES) { stoppedBecause = `hit the ${MAX_PAGES} page limit`; break; }

    const nextBtn = findNextButton();
    if (!nextBtn) break;                         // last page

    // re-read the rows now: sending an offer can re-render or drop a row
    const firstItemBefore = scanRows()[0]?.item;
    realClick(nextBtn);
    const turned = await waitFor(() => {
      const r = scanRows();
      return r.length > 0 && r[0]?.item !== firstItemBefore;
    }, 15000);
    // a failed page turn keeps everything already done and reports where it stopped
    if (!turned) { stoppedBecause = `page ${pageNum + 1} did not load in time`; break; }

    pageNum++;
    await sleep(1500);
  }

  // anything in the CSV we never found on the pages we actually reached
  const reason = ABORT ? 'run stopped before this listing was reached'
    : stoppedBecause ? `not reached: ${stoppedBecause} (searched ${pageNum} page(s))`
    : `listing not found on any of the ${pageNum} page(s) searched (check the "Send offers - eligible" filter)`;
  for (const t of job) {
    const key = t.item || t.sku;
    if (seen.has(key)) continue;
    results.push({ SKU: t.sku, 'Item number': t.item, Title: '', 'Offer amount': Number(t.offer).toFixed(2),
      Status: 'NOT SENT', Reason: reason });
  }

  await setState({ running: false, done: results.length, total: job.length, results,
                   page: pageNum, finishedAt: Date.now() });
}

async function setState(patch) {
  const { state } = await chrome.storage.local.get('state');
  await chrome.storage.local.set({ state: Object.assign({}, state || {}, patch) });
}

/* ---------- scraper ------------------------------------------------------ */
function findNextButton() {
  const selectors = [
    'a.pagination__next',
    'button.pagination__next',
    'a[aria-label="Next page"]',
    'button[aria-label="Next page"]',
    'a[aria-label*="next page" i]',
    'button[aria-label*="next page" i]',
    'a[aria-label="Go to next search page"]',
    'button[aria-label="Go to next search page"]',
    '.pagination__navigation--next',
    '[data-test-id="pagination-next"]'
  ];
  for (const s of selectors) {
    const el = document.querySelector(s);
    if (el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.classList.contains('disabled')) {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const text = txt(el).toLowerCase();
      if (aria.includes('next') || text.includes('next') || el.classList.contains('pagination__next')) {
        return el;
      }
    }
  }
  return null;
}

async function scrapeListings(opts = { allPages: true, onlyEligible: true }) {
  ABORT = false;
  const seenItems = new Set();
  const allRows = [];

  await setScrapeState({ running: true, message: 'Checking page size...', done: 0, items: [] });
  try {
    await setPageSize();
  } catch (e) {
    console.warn('Could not set page size:', e);
  }

  let pageNum = 1;
  while (!ABORT) {
    await setScrapeState({
      running: true,
      message: `Scanning page ${pageNum}...`,
      done: allRows.length,
      items: allRows
    });

    await sleep(600);
    const rows = scanRows();
    let pageAdded = 0;

    for (const r of rows) {
      if (seenItems.has(r.item)) continue;

      const btn = r.el.querySelector(SEL.sendOffersRowBtn);
      const isEligible = !!(btn && /send offers?/i.test(txt(btn)));

      if (opts.onlyEligible && !isEligible) {
        continue;
      }

      const price = currentPriceOf(r);
      seenItems.add(r.item);
      allRows.push({
        sku: r.sku || '',
        item: r.item || '',
        title: r.title || '',
        price: price != null ? price.toFixed(2) : '',
        watchers: r.watchers || '0',
        eligible: isEligible
      });
      pageAdded++;
    }

    await setScrapeState({
      running: true,
      message: `Page ${pageNum}: captured ${pageAdded} eligible (${allRows.length} total so far).`,
      done: allRows.length,
      items: allRows
    });

    if (!opts.allPages || ABORT) break;

    const nextBtn = findNextButton();
    if (!nextBtn) {
      break;
    }

    const firstItemBefore = rows[0]?.item;
    realClick(nextBtn);

    const turned = await waitFor(() => {
      const newRows = scanRows();
      return newRows.length > 0 && newRows[0]?.item !== firstItemBefore;
    }, 15000);

    if (!turned) {
      break;
    }

    pageNum++;
    await sleep(1500);
  }

  await setScrapeState({
    running: false,
    message: `Scraping complete. Found ${allRows.length} listings across ${pageNum} page(s).`,
    done: allRows.length,
    items: allRows,
    finishedAt: Date.now()
  });

  return allRows;
}

async function setScrapeState(patch) {
  const { scrapeState } = await chrome.storage.local.get('scrapeState');
  await chrome.storage.local.set({ scrapeState: Object.assign({}, scrapeState || {}, patch) });
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.type === 'START') {
    if (RUNNING) { reply({ ok: false, error: 'An offer run is already in progress.' }); return; }
    RUNNING = true;
    run().catch(async e => {
      await closeDialog().catch(() => {});
      await setState({ running: false, error: String(e.message || e) });
    }).finally(() => { RUNNING = false; });
    reply({ ok: true });
  }
  if (msg?.type === 'STOP') { ABORT = true; reply({ ok: true }); }
  if (msg?.type === 'SCRAPE') {
    scrapeListings(msg.opts || { allPages: true, onlyEligible: true })
      .then((items) => reply({ ok: true, items }))
      .catch((err) => reply({ ok: false, error: err.message }));
    return true;
  }
  if (msg?.type === 'PING') {
    reply({ ok: true, version: chrome.runtime.getManifest().version, rows: scanRows().length, url: location.pathname });
  }
  return true;
});
