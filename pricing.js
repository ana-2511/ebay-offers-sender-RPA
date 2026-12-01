/* Shared, offline pricing and CSV exports. No credentials or network access. */
(function (root) {
  'use strict';
  const INFO = '#INFO,Version=1.0.0,Template= eBay-active-revise-price-quantity-download_US,,,,,,,,,,,';
  const TEMPLATE = ['Action','Category name','Item number','Title','Listing site','Currency','Start price','TBP','Previous Price','Relationship','Relationship details','Custom label (SKU)','Start price','TBP'];
  const MASTER = ['SKU','Item number','Title','Watchers','Current Price','TBP','MAP','Base Profit %','New Profit %','New List Price','Status','Flag / Notes'];
  const OFFERS = ['SKU','Item number','Title','TBP','Original price','Base profit %','New price','New profit %','Offer amount','Offer duration (days)','Discount off new price %','Flag'];
  function decimal(value) {
    const text = String(value ?? '').trim().replace(/[$,]/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
    const [a,b = ''] = text.split('.');
    return {n: BigInt(a + b), d: 10n ** BigInt(b.length)};
  }
  function fixed(n, d, places = 2) {
    if (d <= 0n) throw new Error('Invalid calculation denominator');
    const negative = n < 0n; n = negative ? -n : n;
    const scale = 10n ** BigInt(places);
    const rounded = (n * scale * 2n + d) / (2n * d);
    const text = rounded.toString().padStart(places + 1, '0');
    return `${negative && rounded ? '-' : ''}${places ? text.slice(0,-places) + '.' + text.slice(-places) : text}`;
  }
  const money = p => p ? fixed(p.n,p.d) : '';
  const csv = rows => rows.map(row => row.map(v => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s;
  }).join(',')).join('\r\n') + '\r\n';

  function calculate(items, lookup) {
    if (!Array.isArray(items) || !items.length) throw new Error('Scrape listings or import a scraped CSV first.');
    const counts = new Map();
    items.forEach(r => {const key = String(r.item || '').trim(); if(key) counts.set(key,(counts.get(key)||0)+1);});
    const rows = items.map(item => {
      const sku = String(item.sku || '').trim(), id = String(item.item || '').trim();
      const meta = lookup[sku.toUpperCase()];
      const p = decimal(item.price), t = decimal(meta?.tbp), map = decimal(meta?.map);
      const valid = p?.n > 0n && t?.n > 0n;
      const pn = valid ? 84n*p.n*t.d - 100n*t.n*p.d : 0n;
      const pd = valid ? p.n*t.d : 1n;
      const base = valid ? fixed(pn,pd,6) : '';
      const r = {sku,item:id,title:String(item.title || '').replace(/\s*Buy It Now\s*·\s*\d+.*$/i,''),
        watchers:String(item.watchers ?? '0'),category:item.category || '',site:item.site || 'US',currency:item.currency || 'USD',
        price:p ? money(p) : String(item.price ?? ''),tbp:meta?.tbp ?? '',map:meta?.map ?? '',
        base,newProfit:base,newPrice:p ? money(p) : '',status:'',note:''};
      function hold(status,note) {r.status=status;r.note=note;return r;}
      if (map?.n > 0n) return hold('HELD_MAP_RESTRICTION',`MAP active (${meta.map}): price and profit unchanged`);
      if (!sku || !id || counts.get(id)>1) return hold('INVALID_ID','Missing SKU/item number or duplicate item number; unchanged');
      if (meta?.duplicate) return hold('AMBIGUOUS_SKU','Multiple Metabase product rows for this SKU; unchanged');
      if (!map || map.n !== 0n) return hold('MISSING_OR_INVALID_MAP','Only confirmed MAP = 0 can be repriced; unchanged');
      if (!t || t.n <= 0n) return hold('MISSING_TBP','Missing or invalid TBP; unchanged');
      if (!p || p.n <= 0n) return hold('INVALID_PRICE','Missing or invalid current price; unchanged');
      if (pn <= 0n) return hold('NONPOSITIVE_PROFIT','Profit is zero or negative; doubling would not increase price; unchanged');
      const denominator = 200n*t.n*p.d - 84n*p.n*t.d;
      if (denominator <= 0n) return hold('ERROR_MARGIN','Doubled profit plus commission leaves no room in the price; unchanged');
      r.newPrice = fixed(100n*t.n*p.n,denominator);
      r.newProfit = fixed(2n*pn,pd,6);
      if (r.newPrice === r.price) {r.newProfit=base;return hold('UNCHANGED_ROUNDING','Calculated price rounds to the current price');}
      r.status = 'RECALCULATED'; r.note = 'OK: Profit doubled; final price rounded to cents';
      const np = decimal(r.newPrice);
      r.discount = fixed(100n*(np.n*p.d-p.n*np.d),np.n*p.d);
      r.offerFlag = (np.n*p.d-p.n*np.d)*100n < 5n*np.n*p.d ? 'reject: discount below 5%' :
        pn*10n < 35n*pd ? 'below 3.5% profit floor' : 'OK';
      return r;
    });
    const revised = rows.filter(r=>r.status==='RECALCULATED');
    const summary = {total:rows.length,recalculated:revised.length,mapHeld:rows.filter(r=>r.status==='HELD_MAP_RESTRICTION').length,
      otherHeld:rows.filter(r=>!['RECALCULATED','HELD_MAP_RESTRICTION'].includes(r.status)).length};
    return {rows,summary};
  }
  function exportFiles(result) {
    const rows = result.rows, revised = rows.filter(r=>r.status==='RECALCULATED');
    return {
      comparison:csv([MASTER,...rows.map(r=>[r.sku,r.item,r.title,r.watchers,r.price,r.tbp,r.map,r.base,r.newProfit,r.newPrice,r.status,r.note])]),
      template:INFO+'\r\n'+csv([TEMPLATE,...revised.map(r=>['Revise',r.category,r.item,r.title,r.site,r.currency,r.newPrice,r.tbp,r.price,'','',r.sku,r.newPrice,r.tbp])]),
      offers:csv([OFFERS,...revised.map(r=>[r.sku,r.item,r.title,r.tbp,r.price,r.base,r.newPrice,r.newProfit,r.price,30,r.discount,r.offerFlag])])
    };
  }
  const api = {calculate,exportFiles,TEMPLATE,MASTER,OFFERS,INFO};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Pricing = api;
})(globalThis);
