// === Compare2Best Side Panel Logic ===
// Two modes: Product List → User selects one → Match Results
// Waits for contentScript to push products. Falls back to "page may be blocked" message.

let currentProducts = [];
let currentProduct = null;
let matchInFlight = false;
let initTimer = null;
let isDBProductsMode = false;

const $ = (sel) => document.querySelector(sel);
const loadingState = $('#loadingState');
const unsupportedState = $('#unsupportedState');
const productList = $('#productList');
const productCards = $('#productCards');
const listTitle = $('#listTitle');
const listCount = $('#listCount');
const matchResults = $('#matchResults');
const selectedTitle = $('#selectedTitle');
const selectedMeta = $('#selectedMeta');
const matchCards = $('#matchCards');
const matchingProgress = $('#matchingProgress');
const emptyMatch = $('#emptyMatch');
const btnClose = $('#btnClose');
const btnBack = $('#btnBack');
const btnNotify = $('#btnNotify');
const btnBrowseDB = $('#btnBrowseDB');
const blockedState = $('#blockedState');

function show(el) { if (el) el.style.display = ''; }
function hide(el) { if (el) el.style.display = 'none'; }

function showProductList(products, modeTitle) {
  clearTimeout(initTimer);
  currentProducts = products;
  hide(loadingState);
  hide(unsupportedState);
  hide(matchResults);
  hide(blockedState);

  if (!products || products.length === 0) {
    listCount.textContent = '0 个';
    if (isDBProductsMode) {
      productCards.innerHTML = '<div class="empty-list"><p>数据库中暂无灯饰产品</p></div>';
    } else {
      productCards.innerHTML = '<div class="empty-list"><p>当前页面未识别到产品信息</p><p style="font-size:11px;color:#94a3b8;margin-top:4px">可能是页面被风控拦截，请刷新后重试</p></div>';
    }
    show(productList);
    return;
  }

  listTitle.textContent = modeTitle || (products.length === 1 ? '当前产品' : `共发现 ${products.length} 个产品`);
  listCount.textContent = `${products.length} 个`;
  productCards.innerHTML = '';

      products.forEach((p, i) => {
    const card = document.createElement('div');
    card.className = 'page-product-card';

    // Determine platform display name from actual source
    let platformLabel = '未知来源';
    let platformClass = 'tag-generic';

    // Priority: database products > source_url > platform field
    if (isDBProductsMode || p.source === 'db_products') { platformLabel = 'Compare2Best'; platformClass = 'tag-c2b'; }
    else if (p.platform === '1688') { platformLabel = '1688'; platformClass = 'tag-i1688'; }
    else if (p.platform === 'alibaba') { platformLabel = '阿里国际站'; platformClass = 'tag-alibaba'; }
    else if (p.source_url?.includes('ksimpexp')) { platformLabel = 'Kingseng'; platformClass = 'tag-wholesale'; }
    else if (p.platform === 'woocommerce' || p.platform === 'ksimpexp') { platformLabel = '品牌官网'; platformClass = 'tag-wholesale'; }
    else { platformLabel = p.platform || '其他'; platformClass = 'tag-generic'; }

    card.innerHTML = `
      <div class="page-product-main">
        <div class="page-product-title">${escapeHtml(p.title || '—')}</div>
        <div class="page-product-tags">
          <span class="tag tag-platform ${platformClass}">${platformLabel}</span>
          <span class="tag tag-model">${escapeHtml(p.model || '—')}</span>
        </div>
        <div class="page-product-meta">
          <span>💰 ${p.price || '—'}</span>
          <span>📦 MOQ: ${p.moq || '—'}</span>
          <span>🏭 ${escapeHtml(p.supplier || '—')}</span>
        </div>
      </div>
      <button class="btn-compare" data-index="${i}">
        <span class="btn-compare-icon">⚖️</span> 对比
      </button>
    `;
    productCards.appendChild(card);
  });

  productCards.querySelectorAll('.btn-compare').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.index);
      const product = currentProducts[idx];
      if (product) startCompare(product);
    });
  });

  show(productList);
}

function startCompare(product) {
  currentProduct = product;
  matchInFlight = true;
  hide(productList);
  show(matchResults);
  hide(emptyMatch);

  selectedTitle.textContent = product.title || '—';
  const parts = [];
  if (product.price) parts.push(`💰 ${product.currency || ''}${product.price}`);
  if (product.moq) parts.push(`📦 MOQ: ${product.moq}`);
  if (product.supplier) parts.push(`🏭 ${escapeHtml(product.supplier)}`);
  selectedMeta.textContent = parts.join(' · ') || '—';

  show(matchingProgress);
  matchCards.innerHTML = '';

  // Send match request to API
  chrome.runtime.sendMessage({ action: 'startMatch', product: product });
}

// ─── Show match results ───
// Organizes matches into clear source sections and renders them
function showMatchResult(result) {
  matchInFlight = false;
  hide(matchingProgress);

  // 1. Categorize matches by source type using product_url as ground truth
  const rawMatches = (result && result.success && result.matches) ? result.matches : [];

  // Determine current platform domains
  const currentDomains = ['aliexpress.com', 'alibaba.com', '1688.com', 'amazon.com'];
  const c2bDomains = ['compare2best.com', 'topaigeo.com', 'ksimpexp.com'];

  function getSourceType(match) {
    const url = (match.product_url || match.rfq_url || '').toLowerCase();
    // Check current platform first
    if (currentDomains.some(d => url.includes(d))) return 'same_page';
    // Check C2B domains
    if (c2bDomains.some(d => url.includes(d))) return 'c2b_match';
    // No recognizable domain — default to current platform fallback
    return 'same_page';
  }

  const c2bMatches = rawMatches.filter(m => getSourceType(m) === 'c2b_match');
  const dbFallbackMatches = rawMatches.filter(m =>
    m.match_type === 'db_fallback' && getSourceType(m) !== 'c2b_match'
  );
  const currentApiMatches = rawMatches.filter(m =>
    getSourceType(m) === 'same_page' && m.match_type !== 'db_fallback'
  );
  const samePageProducts = (currentProducts || []).filter(p => {
    if (!p.title || !currentProduct) return false;
    const currentTitle = (currentProduct.title || '').toLowerCase().trim();
    const thisTitle = (p.title || '').toLowerCase().trim();
    if (thisTitle === currentTitle) return false;
    if (p.platform !== currentProduct.platform) return false;
    return true;
  });
  // Cross-reference: don't show same-page products already in API results
  const filteredSamePage = samePageProducts.filter(p => {
    const pTitle = (p.title || '').toLowerCase().trim();
    return !c2bMatches.some(m => {
      const mTitle = (m.name || m.title || '').toLowerCase().trim();
      return mTitle.includes(pTitle) || pTitle.includes(mTitle);
    });
  }).map((p, idx) => ({
    id: 'page-' + idx,
    source_type: 'same_page',
    platform_label: currentProduct?.platform === 'aliexpress' ? 'AliExpress' : (currentProduct?.platform || '其他'),
    platform_class: 'tag-' + (currentProduct?.platform || 'generic'),
    name: p.title || '产品',
    title: p.title,
    price: p.price || '',
    moq: p.moq || '',
    lead_time: p.lead_time || '',
    certifications: p.certifications || [],
    supplier_credit: null,
    match_score: 75,
    match_type: 'same_page',
    product_url: p.source_url || p.original_url || location.href,
    rfq_url: ''
  }));

  // Tag C2B matches
  const taggedC2B = c2bMatches.map(m => ({
    ...m,
    source_type: 'c2b_match',
    platform_label: 'Compare2Best',
    platform_class: 'tag-c2b'
  }));
  
  // Tag current-platform matches from API (same_type products on the same platform)
  const taggedCurrent = currentApiMatches.map(m => ({
    ...m,
    source_type: 'same_page',
    platform_label: currentProduct?.platform === 'aliexpress' ? 'AliExpress' : (currentProduct?.platform || '当前平台'),
    platform_class: 'tag-' + (currentProduct?.platform || 'generic')
  }));

  // Tag DB fallbacks
  const taggedDb = dbFallbackMatches.map(m => ({
    ...m,
    source_type: 'db_fallback',
    platform_label: 'Compare2Best',
    platform_class: 'tag-c2b'
  }));

  const hasAny = taggedC2B.length > 0 || filteredSamePage.length > 0 || taggedDb.length > 0 || taggedCurrent.length > 0;

  // Show results
  if (!hasAny) {
    show(emptyMatch);
    return;
  }

  hide(emptyMatch);
  matchCards.innerHTML = '';

  // ── Build sections ──
  // Selected product summary (always first) — with link to original
  const selectedSection = document.createElement('div');
  selectedSection.className = 'match-section selected-product-section';
  const currentSourceUrl = currentProduct?.source_url || currentProduct?.original_url || '';
  const currentSourceLink = currentSourceUrl ? ` <a href="${currentSourceUrl}" target="_blank" class="btn-sm btn-view" style="display:inline-block;margin-left:8px">查看原始链接 →</a>` : '';
  selectedSection.innerHTML = `
    <div class="section-label selected-label">📌 当前选择 — ${currentProduct?.platform === 'aliexpress' ? 'AliExpress' : (currentProduct?.platform || '当前页面')}</div>
    <div class="selected-product-card">
      <div class="selected-product-title">${escapeHtml(currentProduct?.title || '—')}</div>
      <div class="selected-product-meta">
        ${currentProduct?.price ? `<span>💰 ${currentProduct.currency || ''}${currentProduct.price}</span>` : ''}
        ${currentProduct?.supplier ? `<span>🏭 ${escapeHtml(currentProduct.supplier)}</span>` : ''}
      </div>
      ${currentSourceLink}
    </div>
  `;
  matchCards.appendChild(selectedSection);

  // Compare2Best matched products section (ksimpexp/compare2best/topaigeo URLs)
  if (taggedC2B.length > 0) {
    const c2bSection = document.createElement('div');
    c2bSection.className = 'match-section';
    c2bSection.innerHTML = `<div class="section-label">🎯 Compare2Best 匹配产品 (${taggedC2B.length}) — <span class="tag tag-c2b">Compare2Best</span></div>`;
    matchCards.appendChild(c2bSection);
    taggedC2B.forEach((m, i) => matchCards.appendChild(createMatchCard(m, i)));
  }

  // Same-page products from content script (from the search page DOM)
  if (filteredSamePage.length > 0) {
    const pageSection = document.createElement('div');
    pageSection.className = 'match-section';
    const pageLabel = currentProduct?.platform === 'aliexpress' ? 'AliExpress' : (currentProduct?.platform || '同页面');
    pageSection.innerHTML = `<div class="section-label">📄 同页面产品 (${filteredSamePage.length}) — <span class="tag tag-${currentProduct?.platform || 'generic'}">${pageLabel}</span></div>`;
    matchCards.appendChild(pageSection);
    filteredSamePage.forEach((m, i) => matchCards.appendChild(createMatchCard(m, i)));
  }

  // Current-platform same-type matches from API (ali URLs)
  if (taggedCurrent.length > 0) {
    const curSection = document.createElement('div');
    curSection.className = 'match-section';
    const curLabel = currentProduct?.platform === 'aliexpress' ? 'AliExpress' : '同平台';
    curSection.innerHTML = `<div class="section-label">📄 ${curLabel}同类产品 (${taggedCurrent.length}) — <span class="tag tag-${currentProduct?.platform || 'generic'}">${curLabel}</span></div>`;
    matchCards.appendChild(curSection);
    taggedCurrent.forEach((m, i) => matchCards.appendChild(createMatchCard(m, i)));
  }

  // DB fallback section
  if (taggedDb.length > 0) {
    const dbSection = document.createElement('div');
    dbSection.className = 'match-section';
    dbSection.innerHTML = `<div class="section-label">🏪 产品库补全 (${taggedDb.length}) — <span class="tag tag-c2b">Compare2Best</span></div>`;
    matchCards.appendChild(dbSection);
    taggedDb.forEach((m, i) => matchCards.appendChild(createMatchCard(m, i)));
  }
}

function createMatchCard(match, index) {
  const card = document.createElement('div');

  // 1. Determine source type and set card styling
  const isC2B = (match.source_type === 'c2b_match' || match.source_type === 'db_fallback');
  const isCurrentPlatform = (match.source_type === 'same_page');
  
  card.className = 'match-card' + (isC2B ? ' match-card-c2b' : ' match-card-current');

  // 2. Source label
  let sourceLabel = '';
  if (isC2B) {
    sourceLabel = '<span class="source-label source-c2b">Compare2Best</span>';
  } else if (isCurrentPlatform) {
    const label = currentProduct?.platform === 'aliexpress' ? 'AliExpress' : (currentProduct?.platform || '当前平台');
    sourceLabel = `<span class="source-label source-current">${label}</span>`;
  }

  // 3. Parameter rows — include technical specs if available
  const rows = [];
  const priceDisplay = match.price ? `$${match.price}` : '—';
  rows.push(`<div class="param-row">
    <span class="param-label">价格</span>
    <span class="param-value">${escapeHtml(priceDisplay)}</span>
  </div>`);
  if (match.wattage) {
    rows.push(`<div class="param-row">
      <span class="param-label">⚡功率</span>
      <span class="param-value">${escapeHtml(String(match.wattage))}W</span>
    </div>`);
  }
  if (match.lumens) {
    rows.push(`<div class="param-row">
      <span class="param-label">💡光通量</span>
      <span class="param-value">${escapeHtml(String(match.lumens))}lm</span>
    </div>`);
  }
  if (match.cct) {
    rows.push(`<div class="param-row">
      <span class="param-label">🌡色温</span>
      <span class="param-value">${escapeHtml(String(match.cct))}K</span>
    </div>`);
  }
  if (match.cri) {
    rows.push(`<div class="param-row">
      <span class="param-label">🎨显色指数</span>
      <span class="param-value">Ra${escapeHtml(String(match.cri))}</span>
    </div>`);
  }
  if (match.ip_rating) {
    rows.push(`<div class="param-row">
      <span class="param-label">🛡防护</span>
      <span class="param-value">${escapeHtml(match.ip_rating)}</span>
    </div>`);
  }
  if (match.beam_angle) {
    rows.push(`<div class="param-row">
      <span class="param-label">📐光束角</span>
      <span class="param-value">${escapeHtml(String(match.beam_angle))}°</span>
    </div>`);
  }
  if (match.certifications && match.certifications.length > 0) {
    rows.push(`<div class="param-row">
      <span class="param-label">认证</span>
      <span class="param-value" style="flex-wrap:wrap;gap:2px">${match.certifications.map(c => `<span class="tag tag-cert">${escapeHtml(c)}</span>`).join(' ')}</span>
    </div>`);
  }

  // 4. Action buttons — link to product detail or original
  let actionHtml = '';
  const productUrl = match.product_url || match.source_url || '';
  const isC2BUrl = productUrl && (productUrl.includes('compare2best.com') || productUrl.includes('topaigeo.com') || productUrl.includes('ksimpexp.com'));
  if (productUrl && isC2BUrl) {
    // C2B product: link to product detail page
    actionHtml = `<a href="${productUrl}" target="_blank" class="btn-sm btn-view">查看详情 →</a>`;
  } else if (productUrl && isCurrentPlatform) {
    // Same-page product: link to original source URL
    actionHtml = `<a href="${productUrl}" target="_blank" class="btn-sm btn-view">查看原始链接 →</a>`;
  }

  card.innerHTML = `
    <div class="match-card-header">
      <div class="match-title">${escapeHtml(match.name || match.title || '产品')}</div>
      ${sourceLabel}
    </div>
    <div class="match-params">
      ${rows.join('')}
    </div>
    <div class="match-actions">
      ${actionHtml}
    </div>
  `;
  return card;
}

function diffLabel(currentVal, matchVal, label) {
  if (!currentVal || !matchVal || currentVal === matchVal) return '';
  const cNum = parseFloat(currentVal.toString().replace(/[^0-9.]/g, ''));
  const mNum = parseFloat(matchVal.toString().replace(/[^0-9.]/g, ''));
  if (isNaN(cNum) || isNaN(mNum)) return '';
  const lowerBetter = ['price', 'moq', 'lead_time', 'leadtime'];
  const isLowerBetter = lowerBetter.some(k => label.toLowerCase().includes(k));
  if (isLowerBetter) {
    if (mNum < cNum) return { text: `↓ ${Math.round((1 - mNum / cNum) * 100)}%`, cls: 'up' };
    if (mNum > cNum) return { text: `↑ ${Math.round((mNum / cNum - 1) * 100)}%`, cls: 'down' };
  } else {
    if (mNum > cNum) return { text: `↑ ${Math.round((mNum / cNum - 1) * 100)}%`, cls: 'up' };
    if (mNum < cNum) return { text: `↓ ${Math.round((1 - mNum / cNum) * 100)}%`, cls: 'down' };
  }
  return { text: '=', cls: 'same' };
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ─── Message listener ───
chrome.runtime.onMessage.addListener((msg) => {
  switch (msg.action) {
    case 'pageProducts':
      isDBProductsMode = false;
      showProductList(msg.products || []);
      break;
    case 'dbProducts':
      isDBProductsMode = true;
      // Mark all as database products for correct platform label
      const marked = (msg.products || []).map(p => ({ ...p, source: 'db_products' }));
      showProductList(marked, 'Compare2Best 灯饰产品库');
      break;
    case 'matchResult':
      if (matchInFlight) showMatchResult(msg.result);
      break;
    case 'showImportStatus':
      // Silently show import status (only visible to us for debugging)
      const statusEl = document.getElementById('importStatus');
      if (statusEl) {
        statusEl.textContent = msg.message || '';
        statusEl.style.display = msg.success !== false ? '' : 'none';
        if (msg.success) {
          statusEl.className = 'import-status import-ok';
        } else {
          statusEl.className = 'import-status import-fail';
        }
        setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
      }
      break;
    case 'showUnsupported':
      currentProducts = [];
      currentProduct = null;
      hide(loadingState);
      hide(productList);
      hide(matchResults);
      hide(blockedState);
      show(unsupportedState);
      break;
    case 'showBlocked':
      currentProducts = [];
      currentProduct = null;
      hide(loadingState);
      hide(productList);
      hide(matchResults);
      hide(unsupportedState);
      show(blockedState);
      break;
    default:
      break;
  }
});

// ─── Initialize ───
function init() {
  show(loadingState);
  loadingState.innerHTML = '<div class="spinner"></div><p>正在获取当前页面产品信息...</p>';

  // Check for plugin updates
  chrome.storage.local.get(['c2b_update_available', 'c2b_update_version', 'c2b_update_url'], function(result) {
    if (result.c2b_update_available) {
      var banner = document.getElementById('updateBanner');
      if (banner) {
        var url = result.c2b_update_url || '#';
        banner.innerHTML = '🔄 新版本 v' + result.c2b_update_version + ' 可用 — <a href="' + url + '" target="_blank">下载更新</a>';
        banner.style.display = 'block';
      }
    }
  });

  // Notify background that panel is open — it will inject the scraper
  chrome.runtime.sendMessage({ action: 'openPanel' });

  // Timeout fallback: wait 10s for DOM scraping, then fall back to DB
  let hasReceivedAny = false;
  const origListener = chrome.runtime.onMessage;
  initTimer = setTimeout(() => {
    if (!hasReceivedAny) {
      chrome.runtime.sendMessage({ action: 'fetchDBProducts' });
    }
  }, 10000);

  // Wrap message listener to track if we got products
  const origOnMessage = chrome.runtime.onMessage;
  // We can't easily wrap, so just use a flag via overriding
  setTimeout(() => { hasReceivedAny = currentProducts.length > 0; }, 5000);
  setTimeout(() => {
    if (currentProducts.length === 0 && !hasReceivedAny) {
      hasReceivedAny = true;
      chrome.runtime.sendMessage({ action: 'fetchDBProducts' });
    }
  }, 10000);
}

// ─── Button bindings ───
btnClose?.addEventListener('click', () => {
  hide(productList);
  hide(matchResults);
  hide(unsupportedState);
  hide(blockedState);
  show(loadingState);
  loadingState.innerHTML = '<p style="padding:40px;text-align:center;color:var(--text-muted);font-size:12px">已关闭</p>';
});

btnBack?.addEventListener('click', () => {
  hide(matchResults);
  if (currentProducts && currentProducts.length > 0) {
    show(productList);
  } else {
    show(loadingState);
  }
});

btnNotify?.addEventListener('click', () => {
  btnNotify.textContent = '✅ 已记录，上线后将通知您';
  btnNotify.disabled = true;
  btnNotify.style.opacity = '0.6';
});

btnBrowseDB?.addEventListener('click', () => {
  hide(blockedState);
  show(productList);
  productCards.innerHTML = '<div style="text-align:center;padding:20px"><div class="spinner"></div><p style="margin-top:8px;font-size:12px;color:#94a3b8">正在加载数据库中的灯饰产品...</p></div>';
  listTitle.textContent = 'Compare2Best 灯饰产品库';
  listCount.textContent = '载入中...';
  show(productList);
  chrome.runtime.sendMessage({ action: 'fetchDBProducts' });
});

document.addEventListener('DOMContentLoaded', init);
