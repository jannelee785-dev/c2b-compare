// === Compare2Best — Main World Passive Observer ===
// Runs in page context (main world), injected by contentScript.
// Only reads embedded data — does NOT intercept fetch/XHR to avoid breaking MTOP.
// Posts data back to contentScript via window.postMessage.

(function() {
  const SOURCE = 'compare2best-inject';

  // ─── Extract embedded data from page ───
  function extractEmbeddedData() {
    const products = [];

    // JSON-LD (most common for WooCommerce/Shopify, also Alibaba offers)
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const data = JSON.parse(s.textContent);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (item['@type'] === 'Product' || item['@type']?.includes('Product')) {
            products.push({
              source: 'jsonld',
              title: item.name,
              model: item.sku || '',
              price: item.offers?.price || item.offers?.[0]?.price || '',
              description: item.description || '',
              image: item.image?.url || (Array.isArray(item.image) ? item.image[0] : item.image) || '',
              url: item.url || location.href,
              currency: item.offers?.priceCurrency || 'USD',
              availability: item.offers?.availability || ''
            });
          }
        }
      } catch(e) {}
    }

    // WooCommerce wp-data
    const wpData = document.getElementById('wp-script-module-data-@wordpress/core-data');
    if (wpData) {
      try {
        const parsed = JSON.parse(wpData.textContent);
        for (const key of Object.keys(parsed)) {
          if (key.includes('product') || key.includes('Product')) {
            const val = parsed[key];
            if (val && val.name) {
              products.push({
                source: 'wp-data', title: val.name, model: val.sku || '',
                price: val.price || '', description: val.description || '',
                image: val.images?.[0]?.src || '', url: val.permalink || location.href,
                currency: val.currency || 'USD'
              });
            }
          }
        }
      } catch(e) {}
    }

    // Common global state patterns
    if (window.__INITIAL_STATE__?.product) {
      const p = window.__INITIAL_STATE__.product;
      products.push({
        source: 'initial_state', title: p.name || p.title || '',
        model: p.sku || p.model || '', price: p.price || p.salePrice || '',
        image: p.image || '', url: p.url || location.href, currency: p.currency || 'USD'
      });
    }

    if (window.__NEXT_DATA__?.props?.pageProps?.product) {
      const p = window.__NEXT_DATA__.props.pageProps.product;
      products.push({
        source: 'next_data', title: p.name || p.title || '',
        model: p.sku || '', price: p.price || '',
        image: p.image?.src || '', url: p.url || location.href,
        currency: p.currency || 'USD'
      });
    }

    if (products.length > 0) {
      window.postMessage({
        type: '__C2B_EMBEDDED_DATA',
        source: SOURCE,
        payload: { products, url: location.href, title: document.title }
      }, '*');
    }
  }

  // Run after a small delay to let page scripts load
  setTimeout(extractEmbeddedData, 800);

  // Signal that inject script is ready
  window.postMessage({ type: '__C2B_INJECT_READY', source: SOURCE }, '*');
})();
