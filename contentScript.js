// === Compare2Best Content Script — Reliable DOM Scraper ===
// Two extraction modes:
//   1. Multi-product (search/list pages) — extracts cards from DOM
//   2. Single product (detail pages) — extracts current product
// Starts immediately and retries until products are found.

(function() {
  // Prevent double injection (manifest auto-injects + background may call executeScript)
  if (window.__C2B_INJECTED) { console.log('[C2B] Already injected, skipping duplicate'); return; }
  window.__C2B_INJECTED = true;

  const PLATFORM = detectPlatform();
  let sentHashes = new Set(); // deduplicate

  // ─── Config ───
  const MAX_RETRIES = 25;        // poll up to ~12.5s (25 × 500ms)
  const RETRY_INTERVAL = 500;    // ms
  const INITIAL_DELAY = 1000;    // wait 1s before first scrape

  // ─── Detected products buffer ───
  let foundProducts = [];

  // ─── Detect platform ───
  function detectPlatform() {
    const h = location.hostname;
    if (h.includes('aliexpress')) return 'aliexpress';
    if (h.includes('alibaba')) return 'alibaba';
    if (h.includes('amazon')) return 'amazon';
    if (h.includes('made-in-china')) return 'madeinchina';
    if (h.includes('globalsources')) return 'globalsources';
    return 'generic';
  }

  // ─── Quick hash for dedup ───
  function hashProduct(p) {
    let s = (p.title || '') + (p.price || '') + (p.image || '');
    let hash = 0;
    for (let i = 0; i < s.length; i++) {
      hash = ((hash << 5) - hash) + s.charCodeAt(i);
      hash |= 0;
    }
    return hash;
  }

  // ─── Send products to background ───
  function sendProducts(products) {
    if (!products || products.length === 0) return;
    // Dedup by hash
    const unique = products.filter(p => {
      const h = hashProduct(p);
      if (sentHashes.has(h)) return false;
      sentHashes.add(h);
      return true;
    });
    if (unique.length === 0) return;

    console.log('[C2B] Sending', unique.length, 'products to background');
    chrome.runtime.sendMessage({
      action: '__c2b_scraped',
      products: unique,
      platform: PLATFORM,
      url: location.href,
      title: document.title
    });
  }

  // ─── MODE 1: Multi-product (search/list pages) ───
  // Each platform has its own scraper due to different DOM structures
  function scrapeMultiProductPage() {
    const products = [];

    if (PLATFORM === 'alibaba') {
      return scrapeAlibabaListPage();
    }
    if (PLATFORM === 'aliexpress') {
      return scrapeAliexpressListPage();
    }
    if (PLATFORM === 'amazon') {
      return scrapeAmazonListPage();
    }
    if (PLATFORM === 'madeinchina') {
      return scrapeMadeInChinaListPage();
    }
    if (PLATFORM === 'globalsources') {
      return scrapeGlobalSourcesListPage();
    }
    // Generic fallback
    return scrapeGenericListPage();
  }

  // ─── Alibaba search results ───
  // DOM verified: product cards have a[href*="/product-detail/"] with h2 inside
  function scrapeAlibabaListPage() {
    const products = [];
    let count = 0;
    const seen = new Set();
    const links = document.querySelectorAll('a[href*="/product-detail/"]');

    for (const link of links) {
      if (count >= 30) break;
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;

      // Only accept links with an h2 (title link, not image link)
      const heading = link.querySelector('h2, h3');
      let title = heading?.textContent?.trim() || '';
      if (!title || title.length < 5) continue;
      seen.add(href);

      // Container
      const card = link.closest('[class*="gallery"], [class*="card"], li, div[class]')
        || link.parentElement;

      // Image: first product image, not logo/icon
      let image = '';
      const imgs = (card || link).querySelectorAll('img');
      for (const img of imgs) {
        const src = img.getAttribute('src') || '';
        const w = img.getAttribute('width');
        if ((w && parseInt(w) < 50) || src.includes('logo') || src.includes('.svg')) continue;
        image = src.startsWith('//') ? 'https:' + src : src;
        break;
      }

      // Price: $ sign in card text
      let price = '';
      const cardText = (card || link).textContent || '';
      const dm = cardText.match(/[$]([0-9,.]+)/);
      if (dm) price = dm[1].replace(/,/g, '');

      // MOQ
      let moq = '';
      const mm = cardText.match(/MOQ[\s:]*([0-9,.]+)/i);
      if (mm) moq = mm[1];

      const fullUrl = href.startsWith('http') ? href :
        (href.startsWith('//') ? 'https:' + href : location.protocol + '//' + location.host + (href.startsWith('/') ? href : '/' + href));

      products.push({
        platform: 'alibaba', source_url: fullUrl, original_url: location.href,
        title: title.substring(0, 200), model: (title.match(/[A-Z]{2,}[\-\s]?\d{2,}[A-Z0-9\-]*/) || [''])[0],
        price: price, image: image, moq: moq, lead_time: '', certifications: [],
        supplier: '', category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── AliExpress search results ───
  function scrapeAliexpressListPage() {
    const products = [];
    let count = 0;
    const seen = new Set();
    const links = document.querySelectorAll('a[href*="/item/"]');
    // Same pattern as Alibaba but for /item/ links
    for (const link of links) {
      if (count >= 30) break;
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;
      const heading = link.querySelector('h2, h3, [class*="title"]');
      let title = heading?.textContent?.trim() || link.textContent?.trim() || '';
      if (!title || title.length < 5) continue;
      seen.add(href);
      const card = link.closest('[class*="card"], [class*="item"], li, div[class]') || link.parentElement;
      let image = '';
      const imgs = (card || link).querySelectorAll('img');
      for (const img of imgs) {
        const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
        if (!src || src.includes('.svg')) continue;
        image = src.startsWith('//') ? 'https:' + src : src; break;
      }
      let price = '';
      const ct = (card || link).textContent || '';
      const dm = ct.match(/[$]([0-9,.]+)/);
      if (dm) price = dm[1].replace(/,/g, '');
      const fullUrl = href.startsWith('http') ? href : (href.startsWith('//') ? 'https:' + href : location.protocol + '//' + location.host + (href.startsWith('/') ? href : '/' + href));
      products.push({
        platform: 'aliexpress', source_url: fullUrl, original_url: location.href,
        title: title.substring(0, 200), model: (title.match(/[A-Z]{2,}[\-\s]?\d{2,}[A-Z0-9\-]*/) || [''])[0],
        price: price, image: image, moq: '', lead_time: '', certifications: [],
        supplier: '', category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── Amazon search results ───
  function scrapeAmazonListPage() {
    const products = [];
    const cards = document.querySelectorAll('[data-component-type="s-search-result"]');
    let count = 0;
    for (const card of cards) {
      if (count >= 30) break;
      const titleEl = card.querySelector('h2 a, h2 span');
      let title = titleEl?.textContent?.trim() || '';
      if (!title || title.length < 5) continue;
      let price = '';
      const wholeEl = card.querySelector('.a-price-whole');
      const fractionEl = card.querySelector('.a-price-fraction');
      if (wholeEl) {
        price = wholeEl.textContent?.trim() || '';
        if (fractionEl) price += '.' + (fractionEl.textContent?.trim() || '00');
      }
      const priceNum = (price.match(/[\d.]+/) || [''])[0];
      const img = card.querySelector('img[class*="s-image"]');
      const image = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
      const link = card.querySelector('a[href*="/dp/"], a[href*="/gp/product/"]');
      const productUrl = link?.href || location.href;
      products.push({
        platform: 'amazon', source_url: productUrl, original_url: location.href,
        title: title.substring(0, 200), model: (title.match(/[A-Z]{2,}[\-\s]?\d{2,}[A-Z0-9\-]*/) || [''])[0],
        price: priceNum, image: image, moq: '', lead_time: '', certifications: [],
        supplier: '', category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── Made-in-China search results ───
  function scrapeMadeInChinaListPage() {
    const products = [];
    const links = document.querySelectorAll('a[href*="/product/"]');
    let count = 0;
    const seen = new Set();
    for (const link of links) {
      if (count >= 15) break;
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;
      const title = link.textContent?.trim() || link.getAttribute('title') || '';
      if (!title || title.length < 5) continue;
      seen.add(href);
      const card = link.closest('li, div[class], tr') || link;
      const img = card.querySelector('img');
      const priceEl = card.querySelector('[class*="price"]');
      const fullUrl = href.startsWith('http') ? href : (href.startsWith('//') ? 'https:' + href : location.protocol + '//' + location.host + (href.startsWith('/') ? href : '/' + href));
      products.push({
        platform: 'madeinchina', source_url: fullUrl, original_url: location.href,
        title: title.substring(0, 200), model: '',
        price: (priceEl?.textContent?.match(/[\d,.]+/) || [''])[0].replace(/,/g, ''),
        image: img?.getAttribute('src') || '', moq: '', lead_time: '', certifications: [],
        supplier: '', category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── Global Sources search results ───
  function scrapeGlobalSourcesListPage() {
    const products = [];
    const links = document.querySelectorAll('a[href*="/product/"]');
    let count = 0;
    const seen = new Set();
    for (const link of links) {
      if (count >= 15) break;
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;
      const title = link.textContent?.trim() || link.getAttribute('title') || '';
      if (!title || title.length < 5) continue;
      seen.add(href);
      const card = link.closest('li, div[class], tr') || link;
      const img = card.querySelector('img');
      const priceEl = card.querySelector('[class*="price"]');
      const fullUrl = href.startsWith('http') ? href : (href.startsWith('//') ? 'https:' + href : location.protocol + '//' + location.host + (href.startsWith('/') ? href : '/' + href));
      products.push({
        platform: 'globalsources', source_url: fullUrl, original_url: location.href,
        title: title.substring(0, 200), model: '',
        price: (priceEl?.textContent?.match(/[\d,.]+/) || [''])[0].replace(/,/g, ''),
        image: img?.getAttribute('src') || '', moq: '', lead_time: '', certifications: [],
        supplier: '', category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── Generic fallback ───
  function scrapeGenericListPage() {
    const products = [];
    const seen = new Set();
    let count = 0;
    const links = document.querySelectorAll('a[href*="/product/"], a[href*="/item/"], a[href*="/offer/"]');
    for (const link of links) {
      if (count >= 15) break;
      const href = link.getAttribute('href');
      if (!href || seen.has(href)) continue;
      const title = link.textContent?.trim() || link.getAttribute('title') || '';
      if (!title || title.length < 5) continue;
      seen.add(href);
      const card = link.closest('li, div[class], tr') || link;
      const img = card.querySelector('img');
      const fullUrl = href.startsWith('http') ? href : (href.startsWith('//') ? 'https:' + href : location.protocol + '//' + location.host + (href.startsWith('/') ? href : '/' + href));
      products.push({
        platform: PLATFORM, source_url: fullUrl, original_url: location.href,
        title: title.substring(0, 200), model: '', price: '', image: img?.getAttribute('src') || '',
        moq: '', lead_time: '', certifications: [], supplier: '',
        category: 'lighting', currency: 'USD', page_type: 'list', source: 'dom_fallback'
      });
      count++;
    }
    return products;
  }

  // ─── MODE 2: Single product (detail page) ───
  // Extracts from Alibaba/1688/AliExpress/Amazon product detail pages
  function scrapeDetailPage() {
    // Check if this looks like a product detail page
    const url = location.href.toLowerCase();
    const isDetail = url.includes('/product/') || url.includes('/offer/') || url.includes('/item/');
    const bodyText = document.body?.textContent?.toLowerCase() || '';
    if (!isDetail && !bodyText.includes('product details') && !bodyText.includes('specifications') && !bodyText.includes('moq')) {
      return [];
    }

    const title = document.title.replace(/ [|–-].*$/, '').trim()
      || document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
    if (!title || title.length < 8) return [];

    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
    const ogPrice = document.querySelector('meta[property="product:price:amount"]')?.getAttribute('content') || '';
    const h1 = document.querySelector('h1')?.textContent?.trim() || '';
    const bestTitle = ogTitle || h1 || title;

    // Price: try multiple selectors specific to Alibaba detail pages
    const priceSelectors = [
      '[class*="price-area"]', '[class*="sale-price"]', '[itemprop="price"]',
      '[class*="offer-price"]', '[class*="price-range"]', '[class*="final-price"]',
      '.price', '[class*="price-val"]'
    ];
    let price = '';
    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        price = el.textContent?.trim() || el.getAttribute('content') || '';
        if (price) break;
      }
    }
    const priceNum = (price.match(/[\d,.]+/) || [ogPrice])[0]?.replace(/,/g, '') || ogPrice;

    // Supplier
    const supplierSelectors = [
      '[class*="supplier-name"]', '[class*="company-name"]',
      '[class*="shop-name"]', '[class*="store-name"]', '[class*="vendor-info"]'
    ];
    let supplier = '';
    for (const sel of supplierSelectors) {
      const el = document.querySelector(sel);
      if (el) supplier = el.textContent?.trim() || '';
      if (supplier) break;
    }

    // MOQ / Min Order
    let moq = '';
    const moqSelectors = [
      '[class*="min-order"]', '[class*="moq"]', '[class*="quantity"]',
      '[class*="min-quantity"]'
    ];
    for (const sel of moqSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = el.textContent?.trim() || '';
        const num = text.match(/[\d,]+/);
        if (num) { moq = num[0]; break; }
      }
    }

    // Lead time / Delivery
    let lead_time = '';
    const leadSelectors = [
      '[class*="lead-time"]', '[class*="delivery-time"]',
      '[class*="shipping-time"]'
    ];
    for (const sel of leadSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        lead_time = el.textContent?.trim() || '';
        if (lead_time) break;
      }
    }

    // Certifications
    let certifications = [];
    const certSelectors = [
      '[class*="certification"] span', '[class*="standard"] span',
      '[class*="certificate"] span', '[class*="cert-icon"]'
    ];
    for (const sel of certSelectors) {
      const els = document.querySelectorAll(sel);
      if (els.length > 0) {
        els.forEach(el => {
          const text = el.textContent?.trim() || '';
          if (text && text.length < 20) certifications.push(text);
        });
        break;
      }
    }
    // Also extract from title: common certs in title
    const titleUpper = bestTitle.toUpperCase();
    ['UL','CE','FCC','ROHS','DLC','ETL','CCC','TUV','GS','SAA','ISO','CB','SASO','BS'].forEach(k => {
      if (titleUpper.includes(k) && !certifications.includes(k)) certifications.push(k);
    });

    // Model/SKU
    let model = '';
    const skuSelectors = [
      '[itemprop="sku"]', '[class*="sku"]', '[class*="model"]',
      '[class*="model-no"]', '[class*="product-code"]'
    ];
    for (const sel of skuSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        model = el.textContent?.trim() || el.getAttribute('content') || '';
        if (model) break;
      }
    }
    const modelMatch = bestTitle.match(/[A-Z]{2,}[\-\s]?\d{2,}[A-Z0-9\-]*/);
    if (!model && modelMatch) model = modelMatch[0];

    // Image — try multiple strategies
    let image = '';
    // Strategy 1: og:image meta
    image = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
    // Strategy 2: first large product image
    if (!image) {
      const allImgs = document.querySelectorAll('img');
      for (const img of allImgs) {
        const src = img.src || img.getAttribute('data-src') || '';
        if (!src || src.includes('icon') || src.includes('logo') || src.includes('avatar')) continue;
        if (img.naturalWidth > 200 || img.width > 200) { image = src; break; }
      }
    }
    // Strategy 3: any img with product in class/id
    if (!image) {
      const img = document.querySelector('img[src*="alicdn"], img[src*="ae01"], img[src*="ae-pic"], img[id*="main"]');
      if (img) image = img.src || img.getAttribute('data-src') || '';
    }
    // Collect all product images for array
    const allProductImgs = [];
    if (image) allProductImgs.push(image);
    // Also grab any additional gallery images
    document.querySelectorAll('img[src*="alicdn"], img[src*="ae01"], img[src*="ae-pic"]').forEach(img => {
      const src = img.src || img.getAttribute('data-src') || '';
      if (src && !allProductImgs.includes(src) && img.naturalWidth > 100) allProductImgs.push(src);
    });

    // ─── Extract technical parameters ───
    const params = extractDetailParams();

    return [{
      platform: PLATFORM,
      source_url: location.href,
      title: bestTitle.substring(0, 200),
      model: model || '',
      price: priceNum,
      image: image,
      images: allProductImgs,
      moq: moq,
      lead_time: lead_time,
      certifications: certifications,
      supplier: supplier,
      category: 'lighting',
      currency: 'USD',
      page_type: 'detail',
      source: 'dom_fallback',
      // ── Technical parameters ──
      wattage: params.wattage || null,
      lumens: params.lumens || null,
      cct: params.cct || null,
      cri: params.cri || null,
      cri_r9: params.cri_r9 || null,
      ip_rating: params.ip_rating || null,
      beam_angle: params.beam_angle || null,
      input_voltage: params.input_voltage || null,
      power_factor: params.power_factor || null,
      efficacy: params.efficacy || null,
      lifetime_hours: params.lifetime_hours || null,
      warranty_years: params.warranty_years || null,
      dimming: params.dimming || null,
      flicker_free: params.flicker_free || null
    }];
  }

  // ─── Extract technical parameters from detail page DOM ───
  // Strategy: text fallback first (most reliable across all platforms),
  // then DOM scanning, then JSON-LD as bonus.
  function extractDetailParams() {
    const result = {};
    const fullText = (document.body?.textContent || '') + ' ' + (document.title || '');

    // ═══════════════════════════════════════════════
    // STEP 1: Full-page text regex (ALWAYS works)
    // ═══════════════════════════════════════════════
    
    // Wattage: "12W", "12 Watt", "Power:12W", "12 watts", "12w"
    let m = fullText.match(/(?:power|wattage|watt|功率|瓦)[\s:]*(\d+(?:\.\d+)?)\s*W\b/i)
          || fullText.match(/(\d+(?:\.\d+)?)\s*W(?:att|atts)?\b/i)
          || fullText.match(/(\d+(?:\.\d+)?)\s*瓦/i);
    if (m && !result.wattage) { const v = parseFloat(m[1]); if (v >= 1 && v <= 2000) result.wattage = v; }

    // Lumens: "1200lm", "1200 lumens", "Luminous Flux:1200lm"
    m = fullText.match(/(?:lumen|luminous\s*flux|lm|光通量|流明)[\s:]*(\d[\d,]*)\s*(?:lm|lumen|lumens)?\b/i)
     || fullText.match(/(\d[\d,]*)\s*(?:lm|lumen|lumens)\b/i);
    if (m && !result.lumens) { const v = parseInt(m[1].replace(/,/g, '')); if (v >= 50 && v <= 200000) result.lumens = v; }

    // CCT: "3000K", "Color Temperature: 3000K", "4000 K", "3000-6500K"
    m = fullText.match(/(?:cct|color\s*temp|色温|kelvin)[\s:]*(\d{4})\s*K\b/i)
     || fullText.match(/(\d{4})\s*K\b/);
    if (m && !result.cct) { const v = parseInt(m[1]); if (v >= 1500 && v <= 10000) result.cct = v; }

    // CRI: "CRI>90", "CRI ≥ 90", "Ra>80", "CRI(Ra):90"
    m = fullText.match(/(?:CRI|Ra|显色|rendering\s*index)[\s:>()≥]*(\d{2,3})/i);
    if (m && !result.cri) { const v = parseInt(m[1]); if (v >= 50 && v <= 100) result.cri = v; }

    // CRI R9: "R9>50"
    m = fullText.match(/R[\s-]?9[\s:>()≥]*(\d+)/i);
    if (m && !result.cri_r9) result.cri_r9 = parseInt(m[1]);

    // IP Rating: "IP65", "IP 65", "IP65/IP67"
    m = fullText.match(/(?:IP|防护|protection\s*class|ingress)[\s:]*(\d{2})/i)
     || fullText.match(/\bIP\s*(\d{2})\b/i);
    if (m && !result.ip_rating) result.ip_rating = 'IP' + m[1];

    // Beam angle: "24°", "120°", "Beam Angle: 60 degree"
    m = fullText.match(/(?:beam\s*angle|光束角|angle)[\s:]*(\d{2,3})\s*(?:°|deg|degree)?/i)
     || fullText.match(/(\d{2,3})\s*(?:°|deg|degree)/);
    if (m && !result.beam_angle) { const v = parseInt(m[1]); if (v >= 8 && v <= 180) result.beam_angle = v; }

    // Input Voltage: "AC 220V", "110-240V", "Input Voltage:220V", "AC85-265V"
    m = fullText.match(/(?:input\s*voltage|voltage|电压|rated\s*voltage)[\s:]*([\d.\-]+\s*V)/i)
     || fullText.match(/(?:AC|DC)\s*([\d.\-]+\s*V)/i);
    if (m && !result.input_voltage) result.input_voltage = m[1].trim();

    // Power Factor: "PF>0.9", "PF 0.95", "Power Factor: 0.9"
    m = fullText.match(/(?:PF|power\s*factor|功率因数)[\s:>()≥]*(\d*\.?\d+)/i);
    if (m && !result.power_factor) { const v = parseFloat(m[1]); if (v > 0 && v <= 1) result.power_factor = v; }

    // Efficacy: "100 lm/W", "Efficacy: 120lm/w"
    m = fullText.match(/(?:efficacy|光效|efficiency)[\s:]*(\d+)\s*lm\/w/i)
     || fullText.match(/(\d+)\s*lm\/w/i);
    if (m && !result.efficacy) { const v = parseInt(m[1]); if (v >= 20 && v <= 250) result.efficacy = v; }

    // Lifetime: "50000 hours", "50,000 hrs", "Lifetime:50000H"
    m = fullText.match(/(?:life|寿命|lifespan|lifetime|l70)[\s:]*(\d[\d,]*)\s*(?:hours|hrs|h|小时)\b/i)
     || fullText.match(/(\d[\d,]*)\s*(?:hours|hrs)\b/i);
    if (m && !result.lifetime_hours) { const v = parseInt(m[1].replace(/,/g, '')); if (v >= 1000 && v <= 200000) result.lifetime_hours = v; }

    // Warranty: "3 years warranty", "5 Year Warranty", "Warranty: 2 years"
    m = fullText.match(/(?:warranty|保修|质保|guarantee)[\s:]*(\d+)\s*(?:year|yr|年)/i)
     || fullText.match(/(\d+)\s*(?:year|yr|年)\s*(?:warranty|质保|保修)/i);
    if (m && !result.warranty_years) { const v = parseInt(m[1]); if (v >= 1 && v <= 25) result.warranty_years = v; }

    // Dimming: "Dimmable", "Dimming: Yes", "Triac dimming"
    m = fullText.match(/(?:dimming|dim|调光|dimmable)[\s:]*(\w+)?/i);
    if (m && !('dimming' in result)) {
      result.dimming = /yes|true|support|可|是|triac|0-10|dali/i.test(m[1] || m[0]) ? 1 : 0;
    }
    if (!('dimming' in result) && /dimmable|triac\s*dim|0-10v\s*dim|dali\s*dim/i.test(fullText)) {
      result.dimming = 1;
    }

    // Flicker Free: "Flicker Free", "No Flicker"
    if (/flicker[\s-]*free|no\s*flicker|无频闪/i.test(fullText)) result.flicker_free = 1;

    // ═══════════════════════════════════════════════
    // STEP 2: DOM spec/attribute tables (bonus, may fill gaps)
    // ═══════════════════════════════════════════════
    const containerSelectors = [
      '[class*="attribute-item"]', '[class*="doo-prop-item"]',
      '[class*="mod-detail-attr"] tr', '[class*="product-attr"] tr',
      '[class*="spec-item"]', '[class*="param-item"]',
      '.product-property-list li', '[class*="sku-property"] li',
      '[class*="specification"] tr', '[class*="specs-module"] tr',
      '#productDetails_techSpec_section_1 tr', '.prodDetTable tr',
      '.a-section.a-spacing-small tr', '[id*="technical"] tr',
      '[class*="spec"] tr', '[class*="param"] tr',
      'table[class*="detail"] tr', 'table[class*="attr"] tr',
      'li[class*="property"]', '[class*="prop-item"]'
    ];

    for (const sel of containerSelectors) {
      const rows = document.querySelectorAll(sel);
      if (rows.length === 0) continue;
      for (const row of rows) {
        const text = (row.textContent || '').trim();
        if (!text || text.length > 200) continue;
        let label = '', value = '';
        const th = row.querySelector('th, dt, [class*="label"], [class*="key"], [class*="name"]');
        const td = row.querySelector('td, dd, [class*="value"], [class*="val"]');
        if (th && td) { label = th.textContent.trim(); value = td.textContent.trim(); }
        if (!label) {
          const parts = text.split(/[：:]\s*/);
          if (parts.length >= 2) { label = parts[0].trim(); value = parts.slice(1).join(': ').trim(); }
        }
        if (!label) {
          const spans = row.querySelectorAll('span');
          if (spans.length >= 2) { label = spans[0].textContent.trim(); value = spans[spans.length - 1].textContent.trim(); }
        }
        if (!label || !value) continue;
        label = label.replace(/[：:\s]+$/g, '').toLowerCase().trim();
        value = value.replace(/[：:\s]+$/g, '').trim();

        const labelMappings = [
          { regex: /^(wattage|watt|power|功率|瓦数|rated power|w\s*$|power rating)/i, field: 'wattage', parse: v => { const n = parseFloat(v); return (n >= 1 && n <= 2000) ? n : null; } },
          { regex: /^(lumen|luminous flux|lm|光通量|流明|brightness)/i, field: 'lumens', parse: v => parseInt(v) },
          { regex: /^(cct|color temperature|色温|correlated color temp|kelvin)/i, field: 'cct', parse: v => parseInt(v) },
          { regex: /^(cri|color rendering index|显色指数|ra\s*$|cri ra)/i, field: 'cri', parse: v => parseInt(v) },
          { regex: /^(r[\s-]?9|cri r9|cri r[\s-]?9)/i, field: 'cri_r9', parse: v => parseInt(v) },
          { regex: /^(ip rating|防护等级|ip\s*$|protection class|ingress protection)/i, field: 'ip_rating', parse: v => v.replace(/[^A-Za-z0-9]/g, '') },
          { regex: /^(beam angle|光束角|angle|light angle)/i, field: 'beam_angle', parse: v => parseInt(v) },
          { regex: /^(input voltage|voltage|电压|rated voltage|operating voltage|ac input)/i, field: 'input_voltage', parse: v => v },
          { regex: /^(power factor|pf\s*$|功率因数|pf\s*[>≥]|power factor\s*[>≥])/i, field: 'power_factor', parse: v => parseFloat(v) },
          { regex: /^(efficacy|lm\/w|光效|luminous efficacy|efficiency)/i, field: 'efficacy', parse: v => parseFloat(v) },
          { regex: /^(life|寿命|lifespan|rated life|operating life|lifetime|l70|rated hours)/i, field: 'lifetime_hours', parse: v => parseInt(v) },
          { regex: /^(warranty|保修|质保|guarantee)/i, field: 'warranty_years', parse: v => parseInt(v) },
          { regex: /^(dimming|dim|调光|dimmable)/i, field: 'dimming', parse: v => /yes|true|support|可|是/i.test(v) ? 1 : 0 },
          { regex: /^(flicker|频闪|flicker free)/i, field: 'flicker_free', parse: v => /yes|true|free|no|无/i.test(v) ? 1 : 0 },
        ];
        for (const mapping of labelMappings) {
          if (mapping.regex.test(label) && !(mapping.field in result)) {
            try { const parsed = mapping.parse(value); if (parsed !== null && parsed !== undefined && !isNaN(parsed) && parsed !== '') result[mapping.field] = parsed; } catch(e) {}
            break;
          }
        }
      }
    }

    // ═══════════════════════════════════════════════
    // STEP 3: JSON-LD structured data (bonus)
    // ═══════════════════════════════════════════════
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        try {
          const ld = JSON.parse(s.textContent);
          if (!ld) continue;
          const items = ld['@graph'] || [ld];
          for (const item of items) {
            if (item['@type'] === 'Product' || item.additionalProperty) {
              const props = item.additionalProperty || [];
              for (const ap of props) {
                const key = (ap.name || '').toLowerCase();
                const val = ap.value;
                if (!val || (key in result)) continue;
                if (/(watt|power|wattage)/i.test(key)) { const n = parseFloat(val); if (n >= 1 && n <= 2000) result.wattage = n; }
                else if (/(lumen|luminous\s*flux)/i.test(key)) result.lumens = parseInt(val);
                else if (/(color\s*temp|cct|色温)/i.test(key)) result.cct = parseInt(val);
                else if (/(cri|color\s*rendering|显色)/i.test(key)) result.cri = parseInt(val);
                else if (/r[\s-]?9/i.test(key)) result.cri_r9 = parseInt(val);
                else if (/(ip\s*rating|防护等级|protection)/i.test(key)) result.ip_rating = val.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                else if (/(beam\s*angle|光束角)/i.test(key)) result.beam_angle = parseInt(val);
                else if (/(input\s*voltage|voltage|电压)/i.test(key)) result.input_voltage = val;
                else if (/(power\s*factor|pf|功率因数)/i.test(key)) result.power_factor = parseFloat(val);
                else if (/(efficacy|lm\/w|光效)/i.test(key)) result.efficacy = parseFloat(val);
                else if (/(life|lifetime|寿命)/i.test(key)) result.lifetime_hours = parseInt(val);
                else if (/(warranty|质保|保修)/i.test(key)) result.warranty_years = parseInt(val);
                else if (/(dimming|dim|调光)/i.test(key)) result.dimming = /yes|true|support|可/i.test(val) ? 1 : 0;
                else if (/(flicker|频闪)/i.test(key)) result.flicker_free = /yes|true|free|no/i.test(val) ? 1 : 0;
              }
            }
          }
        } catch(e) {}
      }
    } catch(e) {}

    // ── Log found params for debugging ──
    const keys = Object.keys(result).filter(k => result[k] !== null && result[k] !== undefined);
    if (keys.length > 0) {
      console.log('[C2B] Extracted technical params:', keys.map(k => k + '=' + result[k]).join(', '));
    } else {
      console.log('[C2B] No technical params found — page text length:', fullText.length);
    }
    return result;
  }

  // ─── Determine page type & scrape ───
  function scrapePage() {
    const url = location.href.toLowerCase();

    // Detail page: check URL patterns + body text
    const isDetail = url.includes('/product-detail/') || url.includes('/product/')
      || url.includes('/offer/') || url.includes('/item/') || url.includes('/dp/');
    const bodyText = document.body?.textContent?.toLowerCase() || '';

    if (isDetail || bodyText.includes('product details') || bodyText.includes('specifications')
        || bodyText.includes('moq')) {
      return scrapeDetailPage();
    }

    // Try list page scrape
    const listResult = scrapeMultiProductPage();
    if (listResult.length > 0) {
      return listResult;
    }

    // If detail indicators found but list scrape returned nothing, try detail
    if (url.includes('/offer/') || url.includes('/item/') || url.includes('/product-detail/')) {
      return scrapeDetailPage();
    }

    return [];
  }

  // ─── Main: start polling ───
  function startScraping() {
    let retries = 0;
    // 1688 页面异步加载慢，用更长的超时
    const maxRetries = (PLATFORM === '1688') ? 60 : MAX_RETRIES;   // 60x500ms = 30s
    const interval = (PLATFORM === '1688') ? 500 : RETRY_INTERVAL;

    function hasTechParams(product) {
      return !!(product && (product.wattage || product.lumens || product.cct || product.cri || product.ip_rating));
    }

    function poll() {
      const products = scrapePage();
      if (products.length > 0) {
        foundProducts = products;
        const isDetail = products[0] && products[0].page_type === 'detail';
        const paramsFound = products.some(hasTechParams);
        console.log('[C2B] Poll #' + retries + ': found', products.length, 'product(s) | isDetail:', isDetail, '| hasParams:', paramsFound);
        // On detail pages, wait for tech params before sending
        if (!isDetail || paramsFound) {
          console.log('[C2B] Sending products — detail:', isDetail, 'params:', paramsFound);
          sendProducts(products);
          return; // success — stop polling
        }
        // Detail page but no params yet — keep polling silently
        console.log('[C2B] Detail page, no params yet — keep polling...');
      }

      retries++;
      if (retries < maxRetries) {
        setTimeout(poll, interval);
      } else {
        console.log('[C2B] Polling exhausted after', retries, 'retries');
        // Send whatever we have as last resort
        if (foundProducts.length > 0) {
          sendProducts(foundProducts);
        }
      }
    }

    // Initial delay, then start polling
    setTimeout(poll, INITIAL_DELAY);
  }

  // ─── DOM change watcher: re-trigger scrape when content changes (for async-loaded pages like 1688) ───
  let domChangeTimer = null;
  function hasTechParams(product) {
    return !!(product && (product.wattage || product.lumens || product.cct || product.cri || product.ip_rating));
  }
  function onDomChange() {
    if (domChangeTimer) clearTimeout(domChangeTimer);
    domChangeTimer = setTimeout(() => {
      const products = scrapePage();
      if (products.length > 0) {
        // If we already have products but no params, update with better data
        if (foundProducts.length > 0 && !foundProducts.some(hasTechParams)) {
          foundProducts = products;
          sendProducts(products);
        } else if (foundProducts.length === 0) {
          foundProducts = products;
          sendProducts(products);
        }
      }
    }, 2000); // debounce 2s
  }

  // ─── Also listen for background extract requests ───
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'extractNow') {
      const products = scrapePage();
      sendResponse({ products, count: products.length });
      if (products.length > 0) {
        sendProducts(products);
      }
    }
    if (msg.action === 'getProducts') {
      sendResponse({ products: foundProducts, count: foundProducts.length });
    }
    return true;
  });

  // ─── Watch for SPA navigation AND async content loading ───
  let lastUrl = location.href;
  // Track scrape state so we don't re-scrape unnecessarily
  let lastScrapedCount = 0;
  const observer = new MutationObserver(() => {
    const currentUrl = location.href;
    if (currentUrl !== lastUrl) {
      lastUrl = currentUrl;
      sentHashes.clear();
      foundProducts = [];
      lastScrapedCount = 0;
      // Re-scrape after navigation
      setTimeout(() => startScraping(), 500);
    } else if (foundProducts.length === 0 || (foundProducts.length > 0 && !foundProducts.some(p => p.wattage || p.lumens || p.cct || p.cri || p.ip_rating))) {
      // DOM changed — re-scrape if no products yet OR products exist but lack params
      onDomChange();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ─── Bootstrap ───
  console.log('[C2B v1.3.5] Content script loaded — platform:', PLATFORM);
  console.log('[C2B] Hostname:', location.hostname, '| URL:', location.href.substring(0, 120));
  console.log('[C2B] Max retries:', (PLATFORM === '1688') ? 60 : 25, '| Interval: 500ms');
  startScraping();
})();
