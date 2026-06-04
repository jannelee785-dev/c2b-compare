// === Compare2Best Utilities ===

// ─── Field map: Chinese → English ───
// Used by 1688 parser to standardize parameter names
export const FIELD_MAP = {
  '起批量': 'moq',
  '最小起订量': 'moq',
  '最小订货量': 'moq',
  '交货期': 'lead_time',
  '发货地': 'ship_from',
  '供货能力': 'supply_capacity',
  '功率': 'power',
  '瓦数': 'power',
  '色温': 'cct',
  '显色指数': 'cri',
  '防护等级': 'ip_rating',
  '防水等级': 'ip_rating',
  '材质': 'material',
  '电压': 'voltage',
  '频率': 'frequency',
  '光通量': 'lumen',
  '寿命': 'lifespan',
  '质保': 'warranty',
  '保修': 'warranty',
  '尺寸': 'size',
  '重量': 'weight',
  '认证': 'certification',
  '证书': 'certification',
  '品牌': 'brand',
  '型号': 'model',
  '货号': 'model',
  '品名': 'product_name',
  '产品名称': 'product_name',
  '用途': 'application',
  '适用场景': 'application'
};

// ─── Known certifications ───
export const KNOWN_CERTIFICATIONS = [
  'UL', 'CE', 'FCC', 'ROHS', 'REACH',
  'DLC', 'ETL', 'CCC', 'CSA', 'SAA',
  'TUV', 'GS', 'PSE', 'KC', 'BSMI',
  'ERP', 'UKCA', 'CB', 'IEC', 'ISO9001',
  'ISO14001', 'BSCI', 'Sedex', 'FDA',
  '3C', 'CQC', 'Energy Star', 'CE-RED',
  'WEEE', 'EMC', 'LVD', 'MD'
];

// ─── Detect certifications from text ───
export function detectCertifications(text) {
  if (!text) return [];
  const upper = text.toUpperCase();
  return KNOWN_CERTIFICATIONS.filter(c => upper.includes(c));
}

// ─── Normalize price string ───
export function normalizePrice(raw) {
  if (!raw) return '';
  const cleaned = raw.replace(/[^0-9.,]/g, '');
  const match = cleaned.match(/([\d,]+(?:\.\d+)?)/);
  return match ? match[1].replace(/,/g, '') : '';
}

// ─── Extract numeric value ───
export function extractNumber(raw) {
  if (!raw) return '';
  const match = raw.match(/(\d+(?:\.\d+)?)/);
  return match ? match[1] : '';
}

// ─── Parse price range → median ───
export function medianPrice(raw) {
  if (!raw) return '';
  const nums = raw.match(/[\d,.]+/g);
  if (!nums || nums.length === 0) return '';
  const values = nums.map(n => parseFloat(n.replace(/,/g, ''))).filter(v => !isNaN(v));
  if (values.length === 0) return '';
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 === 0
    ? (values[mid - 1] + values[mid]) / 2
    : values[mid];
  return median.toFixed(2);
}

// ─── Generate cache key from product data ───
export function cacheKey(data) {
  if (data.model) return `pm:${data.model}`;
  const key = (data.title || '').substring(0, 40).replace(/\s+/g, '_').toLowerCase();
  return `pm:${key}`;
}
