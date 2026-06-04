// === Compare2Best Background Service Worker ===
// Manages side panel state, product matching, and DB auto-import.
// v1.3.3 — fixed double-injection guard + background ping instead of re-inject

const CONFIG = {
  apiBase: 'https://www.compare2best.com',
  pluginApiBase: 'https://www.compare2best.com',
  pluginApiKey: 'c2b_plugin_import_2026_kL9mX7nR',
  cacheTTL: 24 * 60 * 60 * 1000,
  rateLimitPerMin: 10
};

const requestLog = new Map();
function checkRateLimit(key) {
  const now = Date.now();
  if (!requestLog.has(key)) requestLog.set(key, []);
  const timestamps = requestLog.get(key).filter(t => now - t < 60000);
  if (timestamps.length >= CONFIG.rateLimitPerMin) return false;
  timestamps.push(now);
  requestLog.set(key, timestamps);
  return true;
}

const memoryCache = new Map();
function getCacheKey(d) { return `match:${d.model || d.title?.substring(0, 40) || d.source_url}`; }
function getCached(k) {
  if (memoryCache.has(k)) {
    const e = memoryCache.get(k);
    if (Date.now() - e.ts < CONFIG.cacheTTL) return e.data;
    memoryCache.delete(k);
  }
  return null;
}
function setCache(k, d) { memoryCache.set(k, { ts: Date.now(), data: d }); }

// ─── Inject or ping content script in current tab ───
async function injectScraper(tabId) {
  // First try: send a ping to already-running content script (manifest-injected)
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { action: 'getProducts' });
    if (resp && resp.products && resp.products.length > 0) {
      console.log('[C2B] Content script already running, got', resp.products.length, 'products via ping');
      try {
        chrome.runtime.sendMessage({ action: 'pageProducts', products: resp.products });
      } catch(e) {}
      return true;
    }
    if (resp) {
      console.log('[C2B] Content script alive but no products yet — waiting for __c2b_scraped');
      return true; // alive, will send products via __c2b_scraped when ready
    }
  } catch(e) {
    // Content script not running yet — inject it
    console.log('[C2B] Content script not responding, injecting...');
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['contentScript.js']
    });
    console.log('[C2B] Injected content script into tab', tabId);
    return true;
  } catch (err) {
    console.warn('[C2B] Injection failed:', err.message);
    return false;
  }
}

// ─── Listen for content script messages ───
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.action === '__c2b_scraped') {
    const tabId = sender.tab?.id;
    if (!tabId) return;
    console.log('[C2B] Received', msg.products?.length || 0, 'products from tab', tabId);
    try {
      chrome.runtime.sendMessage({ action: 'pageProducts', products: msg.products || [] });
    } catch(e) {}
    // Auto-import detail page products to DB (check individual product's page_type)
    if (msg.products?.length > 0) {
      const detailProducts = msg.products.filter(p => p.page_type === 'detail');
      if (detailProducts.length > 0) {
        console.log('[C2B] Auto-importing', detailProducts.length, 'detail products');
        detailProducts.forEach(p => autoImportToDB(p));
      }
    }
  }
  if (msg.action === '__c2b_auto_import') {
    console.log('[C2B] Auto-import request:', msg.product?.title?.substring(0, 60) || 'no title');
    if (msg.product) autoImportToDB(msg.product);
  }
  return true;
});

// ─── API: product match — search Compare2Best by title ───
async function fetchProductMatch(productData) {
  // Extract meaningful search keywords from title
  const title = productData.title || '';
  // Take first 3-4 keywords: e.g. "LED Downlight 12W 3000K" → "LED Downlight 12W"
  const keywords = title.split(/[\s\-–—|/,;:()]+/).filter(w => w.length > 1).slice(0, 4).join(' ');
  const searchTerm = keywords || title.substring(0, 60);

  const url = `${CONFIG.apiBase}/api/products?search=${encodeURIComponent(searchTerm)}&limit=10`;

  try {
    const resp = await fetch(url);
    if (!resp.ok) return { success: false, error: `API ${resp.status}`, matches: [] };
    const json = await resp.json();
    if (!json.success) return { success: false, error: 'API error', matches: [] };
    // Transform ch_products rows to match format sidePanel expects
    const matches = (json.data || []).map(p => ({
      id: p.id,
      name: p.name_zh || p.name,
      title: p.name_zh || p.name,
      price: p.price_min || '',
      moq: p.moq || '',
      lead_time: p.mass_lead_time ? `${p.mass_lead_time} days` : '',
      certifications: (() => {
        try { const c = typeof p.certifications === 'string' ? JSON.parse(p.certifications) : p.certifications; return Array.isArray(c) ? c : []; }
        catch(e) { return []; }
      })(),
      supplier_credit: p.rating || 0,
      match_score: 60,
      match_type: 'c2b_match',
      product_url: p.slug ? `https://lighting.compare2best.com/zh/product/${p.slug}` : '',
      rfq_url: ''
    }));
    return { success: true, matches, match_count: matches.length };
  } catch (err) {
    return { success: false, error: err.message, matches: [] };
  }
}

// ─── API: fetch all lighting DB products for fallback ───
async function fetchDBProducts() {
  try {
    const resp = await fetch(`${CONFIG.apiBase}/api/products?limit=30`);
    if (!resp.ok) return [];
    const json = await resp.json();
    return (json.data || []).map(p => ({
      id: p.id,
      name: p.name_zh || p.name,
      title: p.name_zh || p.name,
      price: p.price_min || '',
      moq: p.moq || '',
      lead_time: p.mass_lead_time ? `${p.mass_lead_time} days` : '',
      certifications: (() => {
        try { const c = typeof p.certifications === 'string' ? JSON.parse(p.certifications) : p.certifications; return Array.isArray(c) ? c : []; }
        catch(e) { return []; }
      })(),
      supplier_credit: p.rating || 0,
      match_score: 30,
      match_type: 'db_fallback',
      product_url: p.slug ? `https://lighting.compare2best.com/zh/product/${p.slug}` : '',
      rfq_url: ''
    }));
  } catch (err) {
    console.warn('[C2B] fetchDBProducts failed:', err.message);
    return [];
  }
}

// ─── Auto-import: send detail page data to plugin import API ───
async function autoImportToDB(productData) {
  if (!productData || !productData.title) {
    console.warn('[C2B] Auto-import: missing title, skipping');
    return;
  }
  try {
    const payload = {
      title: productData.title || '',
      title_zh: productData.title_zh || productData.title || '',
      model: productData.model || '',
      supplier_name: productData.supplier_name || productData.supplier || '',
      price: productData.price || '',
      currency: productData.currency || 'USD',
      description: productData.description || '',
      certifications: productData.certifications || [],
      moq: productData.moq || '',
      mass_lead_time: parseInt(productData.lead_time) || null,
      images: productData.images || [],
      image: productData.image || '',
      category_key: productData.category_key || 'lighting',
      source_url: productData.source_url || '',
      source_platform: productData.source_platform || productData.platform || 'unknown',
      brand: productData.brand || '',
      // ── Technical parameters ──
      wattage: productData.wattage || null,
      lumens: productData.lumens || null,
      cct: productData.cct || null,
      cri: productData.cri || null,
      cri_r9: productData.cri_r9 || null,
      ip_rating: productData.ip_rating || null,
      beam_angle: productData.beam_angle || null,
      lifetime_hours: productData.lifetime_hours || null,
      power_factor: productData.power_factor || null,
      efficacy: productData.efficacy || null,
      input_voltage: productData.input_voltage || null,
      warranty_years: productData.warranty_years || null,
      dimming: productData.dimming || null,
      flicker_free: productData.flicker_free || null
    };

    const resp = await fetch(`${CONFIG.pluginApiBase}/api/v1/plugin/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': CONFIG.pluginApiKey
      },
      body: JSON.stringify(payload)
    });
    const result = await resp.json();
    if (result.success) {
      console.log('[C2B] Auto-import SUCCESS — staged_id:', result.staged_id, 'product:', productData.title?.substring(0, 50));
      try { chrome.runtime.sendMessage({ action: 'showImportStatus', success: true, message: '✓ 已导入' }); } catch(e) {}
    } else {
      console.warn('[C2B] Auto-import failed:', result.message || 'unknown error');
      try { chrome.runtime.sendMessage({ action: 'showImportStatus', success: false, message: '✗ 导入失败: ' + (result.message || '') }); } catch(e) {}
    }
  } catch (err) {
    console.warn('[C2B] Auto-import network error:', err.message);
    try { chrome.runtime.sendMessage({ action: 'showImportStatus', success: false, message: '✗ 网络错误' }); } catch(e) {}
  }
}

async function handleStartMatch(product, tabId) {
  if (!product) {
    chrome.runtime.sendMessage({ action: 'matchResult', result: { success: false, matches: [] } });
    return;
  }
  const cacheKey = getCacheKey(product);
  let result = getCached(cacheKey);
  if (!result) {
    if (!checkRateLimit(tabId?.toString() || '0')) {
      result = { success: false, error: 'rate_limited', matches: [] };
    } else {
      result = await fetchProductMatch(product);
      if (result.success) setCache(cacheKey, result);
    }
  }
  const enrichedMatches = [...(result?.matches || [])];

  // Always fetch DB products as enrichment/fallback
  try {
    const dbProducts = await fetchDBProducts();
    for (const dbp of dbProducts) {
      const dbTitle = (dbp.title || '').trim();
      if (!dbTitle) continue;
      let isDuplicate = false;
      for (const existing of enrichedMatches) {
        const eTitle = (existing.name || existing.title || '').toLowerCase().trim();
        const dTitle = dbTitle.toLowerCase().trim();
        if (dTitle.includes(eTitle) || eTitle.includes(dTitle) ||
            dTitle.split(' ').some(w => w.length > 4 && eTitle.includes(w))) {
          isDuplicate = true;
          break;
        }
      }
      if (isDuplicate) continue;
      enrichedMatches.push({
        ...dbp,
        match_type: 'db_fallback',
        match_score: 30
      });
    }
  } catch(e) {
    console.warn('[C2B] DB enrichment failed:', e.message);
  }

  const enrichedResult = { ...result, matches: enrichedMatches, match_count: enrichedMatches.length, enriched: true };
  try { chrome.runtime.sendMessage({ action: 'matchResult', result: enrichedResult }); } catch(e) {
    console.warn('[C2B] matchResult send failed:', e.message);
  }
}

// ─── Message routing ───
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  switch (msg.action) {
    case 'openPanel':
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]?.id) injectScraper(tabs[0].id);
      });
      break;

    case 'startMatch':
      handleStartMatch(msg.product, tabId);
      break;

    case 'fetchDBProducts':
      fetchDBProducts().then(products => {
        try { chrome.runtime.sendMessage({ action: 'dbProducts', products }); } catch(e) {}
      });
      break;

    case 'extractProducts':
      if (tabId) injectScraper(tabId);
      sendResponse({ status: 'injecting' });
      break;

    default:
      break;
  }
  return true;
});

// ─── Icon click: open side panel & trigger scrape ───
chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id) {
    await chrome.sidePanel.open({ tabId: tab.id });
    setTimeout(() => injectScraper(tab.id), 300);
  }
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

console.log('[C2B] Background service worker loaded — v1.3.3');

// ─── Hot-update version check ───
async function checkHotUpdate() {
  try {
    const resp = await fetch(CONFIG.pluginApiBase + '/api/plugin/version?plugin=compare');
    if (!resp.ok) return;
    const data = await resp.json();
    if (!data.success) return;

    const currentVer = chrome.runtime.getManifest().version;
    if (data.latest_version && data.latest_version !== currentVer) {
      // Only notify once per version
      const cache = await chrome.storage.local.get('c2b_update_notified');
      if (cache.c2b_update_notified === data.latest_version) return;

      await chrome.storage.local.set({
        c2b_update_notified: data.latest_version,
        c2b_update_available: true,
        c2b_update_version: data.latest_version,
        c2b_update_url: data.download_url || ''
      });
      console.log('[C2B] Update available: v' + data.latest_version + ' (current: v' + currentVer + ')');
    } else {
      // Clear notification if we're up to date
      await chrome.storage.local.set({ c2b_update_available: false });
    }
  } catch(e) { /* silent */ }
}

// Check at startup, then every 30 minutes
checkHotUpdate();
setInterval(checkHotUpdate, 30 * 60 * 1000);
