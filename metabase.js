/* Only the configured Metabase host is contacted. Credentials stay in memory. */
(function(root) {
  'use strict';
  const BASE = 'https://metabase.amiventuresinc.us';
  async function request(path, {session,body,method = 'POST',fetchImpl = fetch} = {}) {
    let response;
    try {
      response = await fetchImpl(BASE+path,{method,credentials:'omit',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json',...(session ? {'X-Metabase-Session':session} : {})},
        ...(body ? {body:JSON.stringify(body)} : {}),signal:AbortSignal.timeout(25000)});
    } catch {
      throw new Error('Metabase connection failed or timed out. Check your connection and extension site access, then retry.');
    }
    if (!response.ok) throw new Error(response.status===401 ? 'Metabase login failed or session expired. Check your credentials.' :
      response.status===403 ? 'This Metabase account cannot access the inventory query.' : `Metabase request failed (HTTP ${response.status}).`);
    if (response.status===204) return {};
    const data = await response.json();
    if (data.error || data.status==='failed') throw new Error('Metabase could not complete the inventory query. No output was generated.');
    return data;
  }
  function queryFor(skus) {
    // Escape both backslashes (MySQL) and SQL quotes. Never interpolate column/table names.
    return 'SELECT sku, tbp, MAP FROM products WHERE sku IN (' + skus.map(s=>"'"+s.replace(/\\/g,'\\\\').replace(/'/g,"''")+"'").join(', ') + ')';
  }
  async function fetchProducts({username,password,items,onProgress = async()=>{},fetchImpl = fetch}) {
    const skus = [...new Set(items.map(r=>String(r.sku || '').trim()).filter(Boolean))];
    if (!skus.length) throw new Error('No SKU values were found.');
    if (!username?.trim() || !password) throw new Error('Enter your Metabase username and password.');
    let session;
    try {
      await onProgress('Signing in to Metabase…');
      const login = await request('/api/session',{body:{username:username.trim(),password},fetchImpl});
      session = login.id;
      password = null;
      if (!session) throw new Error('Metabase did not return a login session.');
      const db = await request('/api/database/7',{session,method:'GET',fetchImpl});
      if (String(db.name).toLowerCase() !== 'vv_live_inv') throw new Error('Metabase database 7 is not VV_live_Inv. No query was run.');
      const lookup = Object.create(null);
      for(let i=0;i<skus.length;i+=100) {
        await onProgress(`Fetching current TBP and MAP: ${Math.min(i+100,skus.length)} of ${skus.length} SKUs…`);
        const result = await request('/api/dataset',{session,body:{database:7,type:'native',native:{query:queryFor(skus.slice(i,i+100))}},fetchImpl});
        const cols = result.data?.cols?.map(c=>String(c.name).toLowerCase());
        if (!cols || !['sku','tbp','map'].every(c=>cols.includes(c)) || !Array.isArray(result.data.rows)) throw new Error('Metabase returned an unexpected inventory format.');
        if (result.data.rows_truncated || result.rows_truncated) throw new Error('Metabase truncated the results. No output was generated.');
        for(const row of result.data.rows) {
          const key = String(row[cols.indexOf('sku')] ?? '').trim().toUpperCase();
          if (lookup[key]) {lookup[key].duplicate=true;continue;}
          lookup[key]={tbp:row[cols.indexOf('tbp')],map:row[cols.indexOf('map')]};
        }
      }
      return lookup;
    } finally {
      if(session) await request('/api/session',{method:'DELETE',session,body:{session_id:session},fetchImpl}).catch(()=>{});
    }
  }
  const api={fetchProducts,queryFor};
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.Metabase=api;
})(globalThis);
