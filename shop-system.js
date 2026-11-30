/* ============================================================
   The Unveiled Assembly — Shop
   Public collection, product details, persistent cart, and the
   owner-only product editor. On the real domain, Checkout hands the
   cart to the createCheckoutSession Cloud Function, which reprices
   every line from Firestore and creates the order; the Stripe webhook
   marks it paid. Digital products are delivered privately through
   digital-library.js once the webhook has verified the payment.
   ============================================================ */

export const SHOP_CART_KEY = 'ua_shop_cart_v1';
const DEMO_PRODUCTS_KEY = 'ua_preview_store_products_v1';
const DEMO_SETTINGS_KEY = 'ua_preview_store_settings_v1';
// Preview-build copies of the Resources Shop store settings and Shop
// discount codes (written by shop-admin.js). Never used on the live site.
export const DEMO_STORE_KEY = 'ua_preview_store_controls_v1';
export const DEMO_SHOP_DISCOUNTS_KEY = 'ua_preview_shop_discounts_v1';
const DEFAULT_STORE = Object.freeze({ purchasesPaused: false, pausedMessage: '', collections: [] });
const PUBLIC_STATUSES = new Set(['published', 'coming_soon']);
// Sandbox test products the owner hasn't archived yet. Kept out of the
// public collection and product pages; their records are untouched and
// they still show in Owner Portal → Store. Remove an id once archived.
const RETIRED_TEST_PRODUCT_IDS = new Set(['testing-mvquvmo1', 'testing-2-mvrl7vrr']);
const PRODUCT_TYPES = new Set(['digital', 'physical']);
const PRODUCT_CATEGORIES = new Set(['digital', 'audio', 'study', 'books', 'workbooks', 'apparel', 'accessories']);
// Storefront category row (2026-11-27). Each entry groups stored
// categories; a group appears only when at least one public product is
// in it ("where supported by existing inventory"). "All" is always shown.
export const STOREFRONT_CATEGORIES = Object.freeze([
  { key: 'all', label: 'All', categories: null },
  { key: 'digital-studies', label: 'Digital Studies', categories: ['digital', 'study', 'audio'] },
  { key: 'books', label: 'Books', categories: ['books'] },
  { key: 'workbooks', label: 'Workbooks', categories: ['workbooks'] },
  { key: 'apparel', label: 'Apparel', categories: ['apparel'] },
  { key: 'accessories', label: 'Accessories', categories: ['accessories'] }
]);
export function storefrontGroupFor(category){
  return STOREFRONT_CATEGORIES.find(g => g.categories && g.categories.includes(category)) || null;
}
// Storefront format filter: what a customer receives.
export function storefrontFormat(product){
  if(!product || product.type !== 'digital') return 'physical';
  return product.format === 'audio' || product.format === 'audio_pdf' ? 'audio' : 'pdf';
}
// What a digital product delivers. Only PDF delivery exists today; audio
// products can be catalogued and drafted, but stay unbuyable until
// private audio delivery is built (the server enforces the same rule).
export const PRODUCT_FORMATS = Object.freeze({ pdf: 'PDF', audio: 'Audio', audio_pdf: 'Audio + PDF' });
export const AUDIO_DELIVERY_READY = false;
// 'fixed' = priceCents is the price. 'choose' = the customer chooses what
// to pay at Stripe Checkout and priceCents is the minimum; it needs an
// existing Stripe "customer chooses price" Price for that mode.
const PRICING_MODES = new Set(['fixed', 'choose']);
function stripeId(value, prefix){ const v = text(value); return v.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(v) && v.length <= 255 ? v : ''; }
export function formatIncludesAudio(product){ const f = product && product.format; return f === 'audio' || f === 'audio_pdf'; }
export function formatIncludesPdf(product){ const f = product && product.format; return !f || f === 'pdf' || f === 'audio_pdf'; }

const DEFAULT_SETTINGS = Object.freeze({
  eyebrow: 'THE UNVEILED COLLECTION',
  title: 'THE SHOP',
  tagline: 'Resources for a deeper understanding of Scripture.',
  description: 'Digital studies, workbooks, and resources designed to encourage your walk with Christ. Every resource is created with purpose, to help you grow, go deeper, and live what you learn.',
  buttonLabel: 'BROWSE THE COLLECTION'
});

// "Concealed" — created as a DRAFT only. Its price, description, cover
// and PDF are left empty on purpose and flagged "Needs your input" in
// the Owner Portal until the owner supplies them. It can't be bought
// while it is a draft (server-enforced).
export const CONCEALED_DRAFT = Object.freeze({
  id: 'concealed', title: 'Concealed', subtitle: '', type: 'digital', category: 'digital', status: 'draft', featured: false,
  priceCents: null, availability: 'Not Published', collection: '', image: '', images: [], description: '',
  included: [], delivery: '', options: [], tags: ['needs owner input'], trackInventory: false, stock: null, isPlaceholder: false, testOnly: false
});

// The owner's planned catalog (2026-11-18). All drafts: nothing here is
// for sale until the owner supplies final prices, descriptions, covers
// and files. John 1:18 already exists in the Stripe TEST sandbox as a
// "customer chooses" price with an $18 minimum; that existing product
// and price are linked (never re-created). Its test ids are only filled
// in for the local preview — on the real database the owner enters them
// in the editor while testing, and live ids only after live approval.
export const JOHN_1_18_STRIPE_TEST = Object.freeze({ productId: 'prod_VeYJxFAp7n57uL', priceId: 'price_1UdFCa0qZ7sPvfPOV5kmUefP' });
export const CATALOG_DRAFTS = Object.freeze([
  { id: 'john-1-18-the-son-has-declared-him', title: 'John 1:18: The Son Has Declared Him', category: 'audio', format: 'audio_pdf', pricing: 'choose', priceCents: 1800,
    tags: ['needs owner input', 'audio and PDF files not ready'] },
  { id: 'saved-and-secure', title: 'Saved and Secure', category: 'digital', tags: ['idea', 'needs owner input'] },
  { id: 'renewed-in-the-mind', title: 'Renewed in the Mind', category: 'digital', tags: ['idea', 'needs owner input'] },
  { id: 'prayer-when-you-feel-stuck', title: 'Prayer When You Feel Stuck', category: 'digital', tags: ['idea', 'needs owner input'] },
  { id: 'ecclesiastes-study', title: 'Ecclesiastes Study', subtitle: 'Working title', category: 'study', tags: ['idea', 'needs owner input'] }
].map(d => Object.freeze({ type: 'digital', status: 'draft', featured: false, priceCents: null, availability: 'Not Published', collection: '', image: '', images: [],
  description: '', included: [], delivery: '', options: [], trackInventory: false, stock: null, isPlaceholder: false, testOnly: false, format: 'pdf', pricing: 'fixed', ...d })));

const DEMO_PRODUCTS = [
  {
    id: 'development-digital-resource',
    title: 'DIGITAL STUDY RESOURCE — DEVELOPMENT PLACEHOLDER',
    type: 'digital', category: 'digital', status: 'coming_soon', featured: true,
    priceCents: null, availability: 'Coming Soon', collection: 'Digital Study Resources',
    image: 'assets/one-on-one/hero-v4.jpg', images: [],
    description: 'A clearly marked development placeholder showing how a future digital study resource will appear. This is not a published product and is not available for purchase.',
    included: ['Final contents will be supplied by the ministry owner.'],
    delivery: 'Secure digital delivery will be connected only after verified checkout and member-library infrastructure are approved.',
    options: [], tags: ['development placeholder'], isPlaceholder: true
  },
  {
    id: 'development-study-book',
    title: 'PHYSICAL STUDY BOOK — DEVELOPMENT PLACEHOLDER',
    type: 'physical', category: 'books', status: 'coming_soon', featured: false,
    priceCents: null, availability: 'Coming Soon', collection: 'Physical Study Books',
    image: 'assets/one-on-one/booking.png', images: [],
    description: 'A development placeholder for a future physical study book. No title, price, inventory, or release date has been approved.',
    included: ['Final format and contents are still to be determined.'],
    delivery: 'Shipping details will appear only after inventory and fulfillment are configured.',
    options: [], tags: ['development placeholder'], isPlaceholder: true
  },
  {
    id: 'development-apparel',
    title: 'APPAREL & ACCESSORIES — DEVELOPMENT PLACEHOLDER',
    type: 'physical', category: 'apparel', status: 'coming_soon', featured: false,
    priceCents: null, availability: 'Coming Soon', collection: 'Apparel & Accessories',
    image: 'assets/one-on-one/closing-v3.jpg', images: [],
    description: 'A development placeholder for a future apparel or accessory release. No item, price, variants, or stock have been approved.',
    included: ['Final product details will be added by the ministry owner.'],
    delivery: 'Sizing, inventory, and shipping details will appear after the collection is approved.',
    options: [], tags: ['development placeholder'], isPlaceholder: true
  },
  // The owner's first real resource, waiting on her content. Mirrors
  // the draft the owner adds with Owner Portal → Resources Shop → Products → Add Planned Products.
  CONCEALED_DRAFT,
  // Local-preview-only test item so the real Add to Cart / cart-drawer
  // flow can actually be clicked through during design review. DEMO_MODE
  // never runs on the production hostnames (see the DEMO_MODE check
  // above), so this never reaches a real visitor — remove before any
  // real content handoff.
  {
    id: 'preview-demo-discernment-guide',
    title: 'Discernment Study Guide',
    type: 'digital', category: 'digital', status: 'published', featured: true,
    priceCents: 2400, availability: 'Available', collection: 'Digital Study Resources',
    image: 'assets/one-on-one/hero-v4.jpg', images: [],
    description: 'A guided study walking through Scripture’s teaching on testing every spirit and discerning truth from counterfeit in a noisy age.',
    included: ['A 6-week guided study, delivered as a PDF', 'Daily reading plan with reflection questions', 'A printable scripture memory card set'],
    delivery: 'Delivered as an instant digital download after purchase.',
    options: [], tags: ['preview demo'], isPlaceholder: false
  }
];

function text(value){ return typeof value === 'string' ? value.trim() : ''; }
function list(value){
  if(Array.isArray(value)) return value.map(text).filter(Boolean);
  return text(value).split(/\r?\n|,/).map(v => v.trim()).filter(Boolean);
}
function clone(value){ return JSON.parse(JSON.stringify(value)); }
function safeInteger(value){
  if(value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : null;
}

export function normalizeProduct(raw = {}){
  const type = PRODUCT_TYPES.has(raw.type) ? raw.type : 'digital';
  const category = PRODUCT_CATEGORIES.has(raw.category) ? raw.category : (type === 'digital' ? 'digital' : 'books');
  const status = ['draft', 'coming_soon', 'published', 'archived'].includes(raw.status) ? raw.status : 'draft';
  const stock = safeInteger(raw.stock);
  return {
    id: text(raw.id),
    title: text(raw.title) || 'Untitled Product',
    subtitle: text(raw.subtitle),
    type,
    category,
    status,
    featured: Boolean(raw.featured),
    priceCents: safeInteger(raw.priceCents),
    availability: text(raw.availability) || (status === 'coming_soon' ? 'Coming Soon' : status === 'published' ? 'Available' : 'Not Published'),
    collection: text(raw.collection),
    image: text(raw.image),
    images: list(raw.images),
    description: text(raw.description),
    included: list(raw.included),
    delivery: text(raw.delivery),
    options: list(raw.options),
    tags: list(raw.tags),
    trackInventory: type === 'physical' && Boolean(raw.trackInventory),
    stock,
    isPlaceholder: Boolean(raw.isPlaceholder),
    // Only visible/buyable in the private Stripe sandbox (test mode).
    testOnly: Boolean(raw.testOnly),
    format: type === 'digital' && PRODUCT_FORMATS[raw.format] ? raw.format : (type === 'digital' ? 'pdf' : ''),
    pricing: PRICING_MODES.has(raw.pricing) ? raw.pricing : 'fixed',
    // Existing Stripe objects, kept per mode so a test id is never used
    // for a live payment (and the other way round).
    stripeTestProductId: stripeId(raw.stripeTestProductId, 'prod_'),
    stripeTestPriceId: stripeId(raw.stripeTestPriceId, 'price_'),
    stripeLiveProductId: stripeId(raw.stripeLiveProductId, 'prod_'),
    stripeLivePriceId: stripeId(raw.stripeLivePriceId, 'price_')
  };
}

// What the owner still has to supply before a product can go live.
// `hasFile` is whether a private PDF is attached (digital only).
export function missingProductInputs(product, hasFile){
  const p = normalizeProduct(product);
  const missing = [];
  if(p.priceCents === null) missing.push(p.pricing === 'choose' ? 'minimum price' : 'price');
  if(!p.description) missing.push('description');
  if(!p.image) missing.push('cover');
  if(p.type === 'digital' && formatIncludesPdf(p) && hasFile === false) missing.push('PDF');
  if(p.type === 'digital' && formatIncludesAudio(p)) missing.push(AUDIO_DELIVERY_READY ? 'audio file' : 'audio file (audio delivery not built yet)');
  if(p.pricing === 'choose' && !p.stripeTestPriceId && !p.stripeLivePriceId) missing.push('Stripe price');
  return missing;
}

// Mirrors shopDiscountProblem() in functions/index.js. The browser only
// uses this to show an estimate; the server re-checks everything.
export function shopDiscountProblem(code, today){
  if(!code || code.scope !== 'shop') return 'That code can’t be used in the Shop.';
  if(code.active === false) return 'That discount code is paused.';
  if(code.startsAt && today < code.startsAt) return 'That discount code isn’t active yet.';
  if(code.expiresAt && today > code.expiresAt) return 'That discount code has expired.';
  const max = code.maxUses === null || code.maxUses === undefined || code.maxUses === '' ? null : Number(code.maxUses);
  if(max !== null && (Number(code.usedCount) || 0) >= max) return 'That discount code has reached its usage limit.';
  return '';
}
export function easternToday(){
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function normalizeDiscountCode(value){ return String(value || '').trim().toUpperCase().replace(/\s+/g, ''); }
export async function hashDiscountCode(code){
  const bytes = new TextEncoder().encode(normalizeDiscountCode(code));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}
// Estimated discount for a cart, in cents (same rules as the server).
export function estimateShopDiscount(code, lines){
  const scoped = Array.isArray(code.productIds) ? code.productIds.filter(Boolean) : [];
  const eligible = lines.filter(l => !scoped.length || scoped.includes(l.productId));
  const eligibleCents = eligible.reduce((sum, l) => sum + l.priceCents * l.quantity, 0);
  if(eligibleCents <= 0) return { discountCents: 0, eligibleCents: 0 };
  const value = Math.max(0, Number(code.amount) || 0);
  const discountCents = code.type === 'percent' ? Math.round(eligibleCents * Math.min(100, value) / 100) : Math.min(eligibleCents, Math.round(value * 100));
  return { discountCents, eligibleCents };
}

export function productIsPublic(product){
  return PUBLIC_STATUSES.has(normalizeProduct(product).status);
}

export function productIsPurchasable(product){
  const p = normalizeProduct(product);
  if(p.status !== 'published' || p.priceCents === null || p.isPlaceholder) return false;
  if(p.type === 'physical' && p.trackInventory && (p.stock === null || p.stock < 1)) return false;
  if(p.type === 'digital' && formatIncludesAudio(p) && !AUDIO_DELIVERY_READY) return false;
  if(p.pricing === 'choose' && !p.stripeTestPriceId && !p.stripeLivePriceId) return false;
  return true;
}

function cartLineKey(product, option = ''){
  const p = normalizeProduct(product);
  return p.type === 'digital' ? p.id : p.id + '::' + text(option);
}

function normalizedCart(cart){
  if(!Array.isArray(cart)) return [];
  return cart.map(line => ({
    key: text(line.key), productId: text(line.productId), title: text(line.title),
    type: line.type === 'physical' ? 'physical' : 'digital', option: text(line.option),
    image: text(line.image), priceCents: safeInteger(line.priceCents) ?? 0, pricing: line.pricing === 'choose' ? 'choose' : 'fixed',
    quantity: Math.max(1, safeInteger(line.quantity) || 1),
    trackInventory: Boolean(line.trackInventory), stock: safeInteger(line.stock)
  })).filter(line => line.key && line.productId && line.title);
}

export function addCartProduct(cart, product, option = ''){
  const p = normalizeProduct(product);
  const next = normalizedCart(cart);
  if(!productIsPurchasable(p)) return { cart: next, added: false, reason: 'unavailable' };
  const chosenOption = text(option);
  if(p.type === 'physical' && p.options.length && !chosenOption){
    return { cart: next, added: false, reason: 'option-required' };
  }
  const key = cartLineKey(p, chosenOption);
  // Stripe takes a choose-your-amount item on its own, so it can't share
  // a checkout with other items.
  if(next.length && !next.some(line => line.key === key) && (p.pricing === 'choose' || next.some(line => line.pricing === 'choose'))){
    return { cart: next, added: false, reason: 'choose-alone' };
  }
  const existing = next.find(line => line.key === key);
  if(existing){
    if(p.type === 'digital') return { cart: next, added: false, reason: 'digital-duplicate' };
    const max = p.trackInventory && p.stock !== null ? p.stock : Infinity;
    if(existing.quantity >= max) return { cart: next, added: false, reason: 'stock-limit' };
    existing.quantity += 1;
    return { cart: next, added: true, reason: 'incremented' };
  }
  next.push({
    key, productId: p.id, title: p.title, type: p.type, option: chosenOption,
    image: p.image, priceCents: p.priceCents, quantity: 1, pricing: p.pricing,
    trackInventory: p.trackInventory, stock: p.stock
  });
  return { cart: next, added: true, reason: 'added' };
}

export function updateCartQuantity(cart, key, quantity){
  const next = normalizedCart(cart);
  const line = next.find(item => item.key === key);
  if(!line) return next;
  if(Number(quantity) <= 0) return next.filter(item => item.key !== key);
  if(line.type === 'digital'){ line.quantity = 1; return next; }
  const max = line.trackInventory && line.stock !== null ? line.stock : Infinity;
  line.quantity = Math.max(1, Math.min(Math.round(Number(quantity)) || 1, max));
  return next;
}

export function cartSubtotalCents(cart){
  return normalizedCart(cart).reduce((sum, line) => sum + line.priceCents * line.quantity, 0);
}

function categoryLabel(value){
  return ({ digital: 'Digital Studies', audio: 'Audio Teachings', study: 'Bible Studies', books: 'Books', workbooks: 'Workbooks', apparel: 'Apparel', accessories: 'Accessories' })[value] || 'Collection';
}
function typeLabel(value){ return value === 'digital' ? 'Digital Resource' : 'Physical Product'; }
// Accepts a product (preferred) or a bare type string (older callers).
function formatLabel(value){
  const p = typeof value === 'string' ? { type: value } : (value || {});
  if(p.type !== 'digital') return 'Physical Product';
  return p.format === 'audio' ? 'Digital Audio' : p.format === 'audio_pdf' ? 'Digital Audio + PDF' : 'Digital PDF';
}
function accessLineLabel(value){
  const p = typeof value === 'string' ? { type: value } : (value || {});
  return p.type === 'digital' ? formatLabel(p) + ' · Access After Purchase' : 'Physical Product · Ships After Purchase';
}
// Price wording: a choose-your-amount product shows its minimum.
function priceLabel(p){
  if(p && p.pricing === 'choose') return p.priceCents === null || p.priceCents === undefined ? 'Price to be announced' : 'From ' + money(p.priceCents) + ' · you choose the amount';
  return money(p ? p.priceCents : null);
}
function statusLabel(value){
  if(value === 'published') return 'Active';
  return ({ draft: 'Draft', coming_soon: 'Coming Soon', published: 'Published', archived: 'Archived' })[value] || value;
}
function money(cents){ return cents === null || cents === undefined ? 'Price to be announced' : '$' + (cents / 100).toFixed(2); }

export function initShopSystem(context){
  const { DEMO_MODE, db, firestore, escapeHtml, resizeImage, base = '', checkout = null, purchasesComingSoon = false, sandbox = false } = context;
  const esc = escapeHtml;
  let products = [];
  let settings = { ...DEFAULT_SETTINGS };
  let store = { ...DEFAULT_STORE };
  // { code, data, message } once the visitor applies a code in the bag.
  let appliedDiscount = null;
  // Test-only products appear in the private sandbox and the preview
  // build, never on the public site.
  const showTestProducts = sandbox || DEMO_MODE;
  let cart = [];
  let adminLoaded = false;
  let editingProductId = null;
  let publicFilter = 'all';
  let publicSort = 'featured';
  let publicSearch = '';
  let publicCollection = new URLSearchParams(window.location.search).get('collection') || '';
  { const c = new URLSearchParams(window.location.search).get('category'); if(c && STOREFRONT_CATEGORIES.some(g => g.key === c)) publicFilter = c; }

  function storageGet(key, fallback){
    try { const parsed = JSON.parse(localStorage.getItem(key)); return parsed ?? fallback; }
    catch (err) { return fallback; }
  }
  function storageSet(key, value){ try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* storage may be unavailable */ } }
  function assetUrl(url){
    if(!url) return '';
    if(/^(?:https?:|data:|blob:|\/)/i.test(url)) return url;
    return base + url.replace(/^\.\//, '');
  }
  function imageStyle(url){ return url ? ' style="background-image:url(&quot;' + esc(assetUrl(url)) + '&quot;)"' : ''; }
  // No real cover yet (a brand-new product before the owner uploads an
  // image) — a generated placeholder card instead of a blank gray box,
  // matching the reference design's own "no image yet" state.
  function coverCardHtml(p){
    return `<div class="shop-generated-cover"><strong>${esc(p.title)}</strong><span>${esc(categoryLabel(p.category))}</span><small>The Unveiled Assembly</small></div>`;
  }
  function productById(id){ return products.find(product => product.id === id) || null; }
  function publicProducts(){ return products.filter(p => productIsPublic(p) && (!p.testOnly || showTestProducts)); }
  function purchasesPaused(){ return store.purchasesPaused === true; }
  function pausedMessage(){ return text(store.pausedMessage) || 'New purchases are paused right now. Anything you already own is still in My Assembly → Purchases & Downloads.'; }

  if(DEMO_MODE){
    const savedProducts = storageGet(DEMO_PRODUCTS_KEY, null);
    products = (Array.isArray(savedProducts) ? savedProducts : DEMO_PRODUCTS).map(normalizeProduct);
    settings = { ...DEFAULT_SETTINGS, ...(storageGet(DEMO_SETTINGS_KEY, {}) || {}) };
    store = { ...DEFAULT_STORE, ...(storageGet(DEMO_STORE_KEY, {}) || {}) };
  }
  cart = normalizedCart(storageGet(SHOP_CART_KEY, []));

  function saveCart(){ storageSet(SHOP_CART_KEY, cart); renderCart(); }
  function saveDemoProducts(){ if(DEMO_MODE) storageSet(DEMO_PRODUCTS_KEY, products); }
  function saveDemoSettings(){ if(DEMO_MODE) storageSet(DEMO_SETTINGS_KEY, settings); }

  // Codes can be tried wherever checkout can open (and in the preview
  // build, to see the estimate). On the public site before payments
  // launch, or while purchases are paused, the field stays off.
  function discountsUsable(){ return (Boolean(checkout) || DEMO_MODE) && !purchasesPaused(); }
  async function lookupShopDiscount(raw){
    const normalized = normalizeDiscountCode(raw);
    if(!normalized) return null;
    if(DEMO_MODE){
      const codes = storageGet(DEMO_SHOP_DISCOUNTS_KEY, []);
      return (Array.isArray(codes) ? codes : []).find(c => normalizeDiscountCode(c.code) === normalized) || null;
    }
    const snap = await firestore.getDoc(firestore.doc(db, 'discountCodes', await hashDiscountCode(normalized)));
    return snap.exists() ? snap.data() : null;
  }
  async function applyDiscount(event){
    event.preventDefault();
    const input = document.getElementById('shopDiscountInput');
    const status = document.getElementById('shopDiscountStatus');
    const raw = input.value;
    if(!normalizeDiscountCode(raw)){ appliedDiscount = null; status.textContent = 'Enter a discount code.'; renderCart(); return; }
    status.textContent = 'Checking code…';
    let code = null;
    try { code = await lookupShopDiscount(raw); } catch (err) { code = null; }
    const problem = code ? shopDiscountProblem(code, easternToday()) : 'That discount code wasn’t found.';
    if(problem){ appliedDiscount = null; status.textContent = problem; renderCart(); return; }
    appliedDiscount = { code: normalizeDiscountCode(raw), data: code };
    renderCart();
  }
  function ensureOverlays(){
    if(!document.getElementById('shopCartDialog')){
      document.body.insertAdjacentHTML('beforeend', `
        <div class="shop-cart-backdrop" id="shopCartBackdrop" hidden></div>
        <aside class="shop-cart" id="shopCartDialog" aria-labelledby="shopCartTitle" aria-hidden="true">
          <div class="shop-cart-head"><h2 id="shopCartTitle">Shopping Cart</h2><button type="button" class="shop-icon-close" id="shopCartClose" aria-label="Close cart">×</button></div>
          <div class="shop-cart-items" id="shopCartItems"></div>
          <div class="shop-cart-foot">
            <form class="shop-discount-field" id="shopDiscountForm" novalidate>
              <label class="store-visually-hidden" for="shopDiscountInput">Discount code</label>
              <input type="text" id="shopDiscountInput" placeholder="Discount code" autocomplete="off" autocapitalize="characters" spellcheck="false"${discountsUsable() ? '' : ' disabled'} />
              <button type="submit" id="shopDiscountApply"${discountsUsable() ? '' : ' disabled'}>Apply</button>
            </form>
            <p class="shop-discount-status" id="shopDiscountStatus" role="status" aria-live="polite"></p>
            <div class="shop-cart-total"><span>Subtotal</span><strong id="shopCartSubtotal" data-subtotal-cents="0">$0.00</strong></div>
            <div class="shop-cart-total shop-cart-discount" id="shopCartDiscountRow" hidden><span id="shopCartDiscountLabel">Discount</span><strong id="shopCartDiscount">−$0.00</strong></div>
            <div class="shop-cart-total shop-cart-grand" id="shopCartTotalRow" hidden><span>Estimated Total</span><strong id="shopCartTotal">$0.00</strong></div>
            <p class="shop-cart-note">${checkout ? "You'll pay on Stripe's secure checkout page. A shipping address is collected there for physical items." : 'Taxes and delivery are not calculated. Checkout remains unavailable until secure payment processing is connected.'}</p>
            <button class="shop-primary-action" type="button" id="shopCheckoutBtn" disabled${checkout ? '' : ' title="Secure checkout has not been connected"'}>${checkout ? 'Checkout' : purchasesComingSoon ? 'Purchases Coming Soon' : 'Checkout Not Connected'}</button>
            <p class="shop-action-status" id="shopCheckoutStatus" role="status" aria-live="polite"></p>
            <div class="shop-cart-secondary-actions"><a href="${base}shop/" id="shopContinueShopping">Continue Shopping</a><button type="button" id="shopEmptyCart">Empty Cart</button></div>
          </div>
        </aside>`);
    }
    if(!document.getElementById('shopAddedPopover')){
      document.body.insertAdjacentHTML('beforeend', `
        <div class="shop-added-backdrop" id="shopAddedBackdrop" hidden></div>
        <div class="shop-added" id="shopAddedPopover" role="dialog" aria-labelledby="shopAddedTitle" hidden>
          <div class="shop-added-head"><p id="shopAddedTitle">Added to cart!</p><button type="button" class="shop-added-close" id="shopAddedClose" aria-label="Close">×</button></div>
          <div class="shop-added-line" id="shopAddedLine"></div>
          <div class="shop-added-actions"><button type="button" class="shop-added-view" id="shopAddedViewCart">View Cart (<span id="shopAddedCount">0</span>)</button><button type="button" class="shop-added-checkout" id="shopAddedCheckout">Checkout</button></div>
        </div>`);
    }
    if(!document.getElementById('shopQuickViewDialog')){
      document.body.insertAdjacentHTML('beforeend', `
        <dialog class="shop-quick-view" id="shopQuickViewDialog" aria-labelledby="shopQuickViewTitle">
          <button type="button" class="shop-icon-close shop-quick-close" id="shopQuickViewClose" aria-label="Close quick view">×</button>
          <button type="button" class="shop-quick-step shop-quick-prev" data-quick-step="-1" aria-label="Previous product" hidden>‹</button>
          <div class="shop-quick-panel" id="shopQuickViewContent"></div>
          <button type="button" class="shop-quick-step shop-quick-next" data-quick-step="1" aria-label="Next product" hidden>›</button>
        </dialog>`);
    }
  }

  function setCartOpen(open){
    const drawer = document.getElementById('shopCartDialog');
    const backdrop = document.getElementById('shopCartBackdrop');
    if(!drawer || !backdrop) return;
    drawer.classList.toggle('open', open);
    drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    backdrop.hidden = !open;
    document.body.classList.toggle('shop-cart-open', open);
    if(open) document.getElementById('shopCartClose')?.focus();
  }

  // After adding: a small "Added to cart!" box with View Cart / Checkout.
  function setAddedOpen(open){
    const pop = document.getElementById('shopAddedPopover');
    const back = document.getElementById('shopAddedBackdrop');
    if(!pop || !back) return;
    pop.hidden = !open; back.hidden = !open;
    if(open) document.getElementById('shopAddedViewCart')?.focus();
  }
  function showAdded(productId, option){
    const line = cart.find(l => l.productId === productId && (l.option || '') === (option || '')) || cart.find(l => l.productId === productId);
    const lineNode = document.getElementById('shopAddedLine');
    if(!line || !lineNode) return setCartOpen(true);
    lineNode.innerHTML = `<div class="shop-added-image"${imageStyle(line.image)}></div><div class="shop-added-copy"><p>${esc(line.title)}</p><span>${line.quantity}x${line.option ? ' · ' + esc(line.option) : ''}</span></div><strong>${line.pricing === 'choose' ? 'From ' + money(line.priceCents) : money(line.priceCents * line.quantity)}</strong>`;
    document.getElementById('shopAddedCount').textContent = String(cart.reduce((sum, l) => sum + l.quantity, 0));
    const go = document.getElementById('shopAddedCheckout');
    go.disabled = !checkout || purchasesPaused();
    setAddedOpen(true);
  }

  function cartLineHtml(line){
    const image = line.image ? `<div class="shop-cart-line-image"${imageStyle(line.image)}></div>` : '<div class="shop-cart-line-image shop-image-empty"></div>';
    const quantity = line.type === 'digital'
      ? '<span class="shop-digital-qty">1 · Digital</span>'
      : `<div class="shop-qty"><button type="button" data-cart-decrement aria-label="Decrease quantity">−</button><span data-cart-quantity>${line.quantity}</span><button type="button" data-cart-increment aria-label="Increase quantity">+</button></div>`;
    return `<article class="shop-cart-line" data-cart-product-id="${esc(line.productId)}" data-cart-key="${esc(line.key)}">${image}<div class="shop-cart-line-copy"><h3>${esc(line.title)}</h3>${line.option ? `<p>${esc(line.option)}</p>` : ''}${line.pricing === 'choose' ? '<p class="shop-choose-note">You choose the amount at checkout (minimum ' + esc(money(line.priceCents)) + ').</p>' : ''}</div><div class="shop-cart-line-qty">${quantity}</div><strong class="shop-cart-line-price">${line.pricing === 'choose' ? 'From ' + money(line.priceCents) : money(line.priceCents * line.quantity)}</strong><button type="button" class="shop-remove" data-cart-remove aria-label="Remove ${esc(line.title)}">×</button></article>`;
  }

  function renderCart(){
    const count = cart.reduce((sum, line) => sum + line.quantity, 0);
    const countNode = document.querySelector('#cartBtn span');
    if(countNode) countNode.innerHTML = 'Cart <b id="cartCount">' + count + '</b>';
    const wrap = document.getElementById('shopCartItems');
    if(!wrap) return;
    wrap.innerHTML = cart.length ? cart.map(cartLineHtml).join('') : `<div class="shop-cart-empty"><p>You have nothing in your shopping cart. <a href="${base}shop/" data-cart-continue>Continue Shopping</a></p></div>`;
    const subtotal = cartSubtotalCents(cart);
    const subtotalNode = document.getElementById('shopCartSubtotal');
    subtotalNode.textContent = money(subtotal);
    subtotalNode.dataset.subtotalCents = String(subtotal);
    document.getElementById('shopEmptyCart').hidden = cart.length === 0;
    const discountRow = document.getElementById('shopCartDiscountRow');
    const totalRow = document.getElementById('shopCartTotalRow');
    const discountStatus = document.getElementById('shopDiscountStatus');
    let discountCents = 0;
    if(appliedDiscount && cart.length){
      discountCents = estimateShopDiscount(appliedDiscount.data, cart).discountCents;
      if(discountStatus) discountStatus.textContent = discountCents > 0
        ? appliedDiscount.code + ' applied. The final amount is confirmed on the secure checkout page.'
        : 'That code doesn’t apply to anything in your bag.';
    }
    if(discountRow){
      discountRow.hidden = discountCents <= 0;
      document.getElementById('shopCartDiscountLabel').textContent = 'Discount · ' + (appliedDiscount ? appliedDiscount.code : '');
      document.getElementById('shopCartDiscount').textContent = '−' + money(discountCents);
    }
    if(totalRow){
      totalRow.hidden = discountCents <= 0;
      document.getElementById('shopCartTotal').textContent = money(Math.max(0, subtotal - discountCents));
    }
    const checkoutBtn = document.getElementById('shopCheckoutBtn');
    if(checkoutBtn){
      checkoutBtn.disabled = !checkout || cart.length === 0 || purchasesPaused();
      if(checkout && purchasesPaused()) checkoutBtn.textContent = 'Purchases Paused';
    }
    const pauseNote = document.getElementById('shopCheckoutStatus');
    if(pauseNote && checkout && purchasesPaused() && !pauseNote.textContent) pauseNote.textContent = pausedMessage();
  }

  async function startCheckout(){
    const btn = document.getElementById('shopCheckoutBtn');
    const status = document.getElementById('shopCheckoutStatus');
    if(!checkout || !cart.length) return;
    if(purchasesPaused()){ status.textContent = pausedMessage(); return; }
    const hasDigital = cart.some(line => productById(line.productId)?.type === 'digital');
    // Digital resources are delivered to a My Assembly account, so the
    // buyer signs in first (the server enforces this too).
    if(hasDigital && context.isSignedIn && !context.isSignedIn()){
      status.textContent = 'Please sign in or create your My Assembly account first — your PDF is delivered to your account library.';
      if(context.openAccount) context.openAccount();
      return;
    }
    btn.disabled = true;
    status.textContent = 'Opening secure checkout…';
    try {
      // Only ids, options, and quantities leave the browser — the server
      // reprices every line, so a stale or edited cart price is harmless.
      const result = await checkout({
        kind: 'shop',
        items: cart.map(line => ({ productId: line.productId, option: line.option, quantity: line.quantity })),
        ...(appliedDiscount ? { discountCode: appliedDiscount.code } : {}),
        ...(hasDigital ? { returnUrl: new URL(base + 'shop/confirmation.html', window.location.href).href } : {})
      });
      // A verified 100%-off code: the server fulfilled the order without
      // a card, so go straight to the confirmation page.
      if(result && result.free && result.ref){
        cart = []; appliedDiscount = null; saveCart();
        window.location.assign(new URL(base + 'shop/confirmation.html?checkout=success&kind=shop&ref=' + encodeURIComponent(result.ref), window.location.href).href);
      }
    } catch (err) {
      status.textContent = err.message;
      btn.disabled = false;
    }
  }

  function addProduct(id, option, announceNode){
    const product = productById(id);
    if(!product) return;
    const result = addCartProduct(cart, product, option);
    cart = result.cart;
    if(result.added){
      const quickDialog = document.getElementById('shopQuickViewDialog');
      if(quickDialog?.open) quickDialog.close();
      saveCart(); showAdded(id, option);
      if(announceNode) announceNode.textContent = result.reason === 'incremented' ? 'Quantity updated.' : 'Added to cart.';
    } else if(result.reason === 'digital-duplicate'){
      if(announceNode) announceNode.textContent = 'This digital resource is already in your cart.';
      const quickDialog = document.getElementById('shopQuickViewDialog');
      if(quickDialog?.open) quickDialog.close();
      setCartOpen(true);
    } else if(result.reason === 'choose-alone'){
      if(announceNode) announceNode.textContent = 'A “choose your amount” resource is checked out on its own. Finish or empty your cart first.';
      setCartOpen(true);
    } else if(result.reason === 'option-required'){
      openQuickView(id, 'Choose an option before adding this item.');
    } else if(announceNode){
      announceNode.textContent = 'This item is not available to add yet.';
    }
  }

  // "Sold Out" / "Coming Soon" shown to the right of the product name.
  function availabilityNote(p){
    if(p.status === 'coming_soon') return 'Coming Soon';
    if(p.type === 'physical' && p.trackInventory && (p.stock === null || p.stock < 1)) return 'Sold Out';
    if(p.testOnly) return 'Test Only';
    return '';
  }
  function galleryImages(p){
    return [p.image, ...p.images].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
  }
  // Square image (a second photo fades in on hover when there is one),
  // a Quick View button on hover, then name and price underneath.
  function productCardHtml(product){
    const p = normalizeProduct(product);
    const href = `${base}shop/product.html?id=${encodeURIComponent(p.id)}`;
    const note = availabilityNote(p);
    const alt = galleryImages(p)[1];
    return `<article class="shop-product-card" data-product-id="${esc(p.id)}" data-product-type="${esc(p.type)}" data-product-category="${esc(p.category)}" data-price-cents="${p.priceCents === null ? '' : p.priceCents}">
      <div class="shop-product-media">
        <a class="shop-product-image" data-product-link href="${href}" aria-label="View ${esc(p.title)}"${imageStyle(p.image)}>${p.image ? '' : coverCardHtml(p)}${alt ? `<span class="shop-product-image-alt"${imageStyle(alt)}></span>` : ''}</a>
        <div class="shop-quick-view-wrap"><button type="button" class="shop-quick-view-trigger" data-quick-view="${esc(p.id)}" aria-label="Quick view: ${esc(p.title)}">Quick View</button></div>
      </div>
      <div class="shop-product-card-copy"><div class="shop-product-title-row"><a data-product-link href="${href}"><h3>${esc(p.title)}</h3></a>${note ? `<span class="shop-product-mark">${esc(note)}</span>` : ''}</div><p class="shop-product-price">${esc(priceLabel(p))}</p></div>
    </article>`;
  }

  function sortedFilteredProducts(){
    const q = publicSearch.trim().toLowerCase();
    const group = STOREFRONT_CATEGORIES.find(g => g.key === publicFilter);
    const filtered = publicProducts().filter(p => (!group || !group.categories || group.categories.includes(p.category)) &&
      (!publicCollection || p.collection === publicCollection) &&
      (!q || p.title.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)));
    return filtered.sort((a, b) => {
      if(publicSort === 'title') return a.title.localeCompare(b.title);
      if(publicSort === 'price-asc') return (a.priceCents ?? Number.MAX_SAFE_INTEGER) - (b.priceCents ?? Number.MAX_SAFE_INTEGER);
      if(publicSort === 'price-desc') return (b.priceCents ?? -1) - (a.priceCents ?? -1);
      return Number(b.featured) - Number(a.featured) || a.title.localeCompare(b.title);
    });
  }

  function applySettings(){
    // The storefront heading is the fixed "THE UNVEILED / SHOP." mark; the
    // owner's Appearance words still apply wherever those ids exist.
    const map = { shopHeroTagline: settings.tagline, shopHeroDescription: settings.description, shopHeroButton: settings.buttonLabel };
    Object.entries(map).forEach(([id, value]) => { const node = document.getElementById(id); if(node) node.textContent = value; });
  }

  // Owner-defined collections (Owner Portal → Resources Shop →
  // Collections) that are visible and have at least one public product.
  function visibleCollections(){
    const used = new Set(publicProducts().map(p => p.collection).filter(Boolean));
    return (Array.isArray(store.collections) ? store.collections : []).filter(c => c && c.name && c.visible !== false && used.has(c.name));
  }
  function renderCollectionChips(){
    const tabs = document.getElementById('shopCategoryButtons');
    if(!tabs) return;
    let row = document.getElementById('shopCollectionChips');
    const list = visibleCollections();
    if(!list.length){ if(row) row.remove(); return; }
    if(!row){
      row = document.createElement('nav');
      row.id = 'shopCollectionChips'; row.className = 'shop-collection-chips'; row.setAttribute('aria-label', 'Collections');
      (tabs.closest('.shop-toolbar') || tabs).insertAdjacentElement('afterend', row);
    }
    const active = list.find(c => c.name === publicCollection);
    row.innerHTML = `<button type="button" class="shop-collection-chip${publicCollection ? '' : ' active'}" data-shop-collection="">All Collections</button>` +
      list.map(c => `<button type="button" class="shop-collection-chip${c.name === publicCollection ? ' active' : ''}" data-shop-collection="${esc(c.name)}">${esc(c.name)}</button>`).join('') +
      (active && active.description ? `<p class="shop-collection-description">${esc(active.description)}</p>` : '');
  }
  // Category row: All + every group that has a public product, as plain
  // text separated by thin bars (a dropdown on phones).
  function renderCategoryNav(){
    const nav = document.getElementById('shopCategoryButtons');
    if(!nav) return;
    const used = new Set(publicProducts().map(p => (storefrontGroupFor(p.category) || {}).key).filter(Boolean));
    const groups = STOREFRONT_CATEGORIES.filter(g => g.key === 'all' || used.has(g.key));
    if(!groups.some(g => g.key === publicFilter)) publicFilter = 'all';
    nav.innerHTML = groups.map(g => `<button type="button" class="shop-category-tab${g.key === publicFilter ? ' active' : ''}" data-shop-category="${g.key}" aria-pressed="${g.key === publicFilter}">${esc(g.label)}</button>`).join('<span class="shop-category-sep" aria-hidden="true">|</span>');
    const select = document.getElementById('shopCategoryFilter');
    if(select){ select.innerHTML = groups.map(g => `<option value="${g.key}">${esc(g.label)}</option>`).join(''); select.value = publicFilter; }
  }
  function renderCollection(){
    applySettings();
    renderCategoryNav();
    renderCollectionChips();
    const grid = document.getElementById('shopProductGrid');
    if(!grid) return;
    const visible = sortedFilteredProducts();
    grid.innerHTML = visible.length ? visible.map(productCardHtml).join('') : `<div class="shop-collection-empty"><h3>${publicSearch.trim() ? 'No results found.' : publicFilter === 'all' ? 'The collection is being prepared.' : 'Nothing has been released in this category yet.'}</h3><p>${publicSearch.trim() ? 'Try a different search or category.' : 'Return soon for new study resources and ministry goods.'}</p></div>`;
    const count = document.getElementById('shopResultCount');
    if(count) count.textContent = visible.length + ' ' + (visible.length === 1 ? 'product' : 'products');
  }

  function productControlHtml(p, location){
    const purchasable = productIsPurchasable(p);
    const optionSelect = p.options.length ? `<label class="shop-option-label">Choose an option<select data-shop-option>${p.options.map(option => `<option value="${esc(option)}">${esc(option)}</option>`).join('')}</select></label>` : '';
    // "Preview Sample Pages" only appears once a real sample file exists
    // to show — there's no upload field or viewer for it yet, so showing
    // the button with nothing behind it would be exactly the kind of
    // decorative-looking-functional control this project avoids elsewhere.
    const preview = (location === 'detail' && p.type === 'digital' && p.previewUrl)
      ? `<a class="shop-outline-action" href="${esc(assetUrl(p.previewUrl))}" target="_blank" rel="noopener">Preview Sample Pages</a>` : '';
    // On the public site before payments launch, nothing can be added
    // to the bag — the button says so plainly.
    if(purchasesComingSoon && purchasable){
      return `${optionSelect}${preview}<button class="shop-primary-action" type="button" disabled>Purchases Coming Soon</button><div class="shop-action-status" data-shop-action-status aria-live="polite"></div>`;
    }
    if(purchasesPaused() && purchasable){
      return `${optionSelect}${preview}<button class="shop-primary-action" type="button" disabled>Purchases Paused</button><div class="shop-action-status" data-shop-action-status aria-live="polite">${esc(pausedMessage())}</div>`;
    }
    const digitalNote = p.type === 'digital' && purchasable
      ? '<p class="shop-digital-note">Private ' + esc(formatLabel(p).replace('Digital ', '')) + ' · Delivered to My Assembly → Purchases &amp; Downloads after payment. Account sign-in required.' +
        (p.pricing === 'choose' ? ' You choose what to pay at checkout (minimum ' + esc(money(p.priceCents)) + ').' : '') + '</p>' : '';
    return `${optionSelect}${preview}${digitalNote}<button class="shop-primary-action" type="button" data-add-to-cart="${esc(p.id)}"${purchasable ? '' : ' disabled'}>${purchasable ? 'Add To Cart' : p.status === 'coming_soon' ? 'Coming Soon' : 'Unavailable'}</button><div class="shop-action-status" data-shop-action-status aria-live="polite">${location === 'detail' && !purchasable ? 'Purchasing is not active for this item.' : ''}</div>`;
  }

  function galleryHtml(p, mainId){
    const gallery = galleryImages(p);
    const thumbs = gallery.length > 1
      ? `<div class="shop-gallery-thumbs" role="list">${gallery.map((src, i) => `<button type="button" role="listitem" class="shop-gallery-thumb${i === 0 ? ' active' : ''}" data-gallery-image="${esc(assetUrl(src))}" aria-label="Show image ${i + 1} of ${gallery.length}"${imageStyle(src)}></button>`).join('')}</div>` : '';
    return `${thumbs}<div class="shop-detail-image" id="${mainId}" data-gallery-main${imageStyle(gallery[0] || '')}>${gallery.length ? '' : coverCardHtml(p)}</div>`;
  }
  function openQuickView(id, message = ''){
    const p = productById(id);
    const dialog = document.getElementById('shopQuickViewDialog');
    const wrap = document.getElementById('shopQuickViewContent');
    if(!p || !dialog || !wrap) return;
    wrap.dataset.productId = p.id;
    const note = availabilityNote(p);
    wrap.innerHTML = `<div class="shop-quick-grid"><div class="shop-quick-gallery${galleryImages(p).length > 1 ? ' has-thumbs' : ''}">${galleryHtml(p, 'shopQuickMain')}</div><div class="shop-quick-copy"><h2 id="shopQuickViewTitle">${esc(p.title)}</h2><p class="shop-quick-price">${esc(priceLabel(p))}</p>${note ? `<p class="shop-detail-mark">${esc(note)}</p>` : ''}${productControlHtml(p, 'quick')}<a class="shop-text-link" href="${base}shop/product.html?id=${encodeURIComponent(p.id)}">View Full Item</a></div></div>`;
    if(message) wrap.querySelector('[data-shop-action-status]').textContent = message;
    // Previous / next only make sense on the collection page.
    const list = document.getElementById('shopProductGrid') ? sortedFilteredProducts().map(x => x.id) : [];
    dialog.querySelectorAll('[data-quick-step]').forEach(btn => { btn.hidden = list.length < 2 || !list.includes(p.id); });
    if(!dialog.open) dialog.showModal();
  }
  function stepQuickView(step){
    const list = sortedFilteredProducts().map(x => x.id);
    const current = document.getElementById('shopQuickViewContent')?.dataset.productId;
    const i = list.indexOf(current);
    if(i < 0 || list.length < 2) return;
    openQuickView(list[(i + step + list.length) % list.length]);
  }

  function renderProductDetail(){
    const wrap = document.getElementById('shopProductDetail');
    if(!wrap) return;
    const id = new URLSearchParams(window.location.search).get('id') || '';
    const p = publicProducts().find(product => product.id === id);
    if(!p){
      wrap.removeAttribute('data-product-id');
      wrap.innerHTML = `<div class="shop-detail-unavailable" id="shopProductUnavailable"><span class="shop-micro">The Unveiled Collection</span><h1>This resource is not available.</h1><p>It may still be in draft, archived, or awaiting release.</p><a class="shop-primary-link" href="${base}shop/">Return To The Shop</a></div>`;
      document.title = 'Product | The Unveiled Assembly';
      return;
    }
    wrap.dataset.productId = p.id;
    document.title = p.title + ' | The Unveiled Assembly';
    const description = p.description || 'Product details will be added by the ministry owner.';
    const included = p.included.length ? `<ul>${p.included.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
    const note = availabilityNote(p);
    wrap.innerHTML = `<nav class="shop-detail-breadcrumb" aria-label="Breadcrumb"><a href="${base}shop/">SHOP</a><span aria-hidden="true">›</span><span aria-current="page">${esc(p.title)}</span></nav>
      <div class="shop-detail-layout">
        <div class="shop-detail-gallery${galleryImages(p).length > 1 ? ' has-thumbs' : ''}">${galleryHtml(p, 'shopGalleryMain')}</div>
        <div class="shop-detail-info">
          <h1>${esc(p.title)}</h1>
          ${p.subtitle ? `<p class="shop-detail-subtitle">${esc(p.subtitle)}</p>` : ''}
          <p class="shop-detail-priceline">${esc(priceLabel(p))}</p>
          ${note ? `<p class="shop-detail-mark">${esc(note)}</p>` : ''}
          <div class="shop-detail-description"><p>${esc(description)}</p>${included}${p.delivery ? `<p>${esc(p.delivery)}</p>` : ''}</div>
          ${productControlHtml(p, 'detail')}
        </div>
      </div>`;
  }

  function wirePublic(){
    const filter = document.getElementById('shopCategoryFilter');
    const sort = document.getElementById('shopSort');
    const search = document.getElementById('shopSearch');
    filter?.addEventListener('change', () => { publicFilter = filter.value; renderCollection(); });
    sort?.addEventListener('change', () => { publicSort = sort.value; renderCollection(); });
    search?.addEventListener('input', () => { publicSearch = search.value; renderCollection(); });
    document.getElementById('shopCategoryButtons')?.addEventListener('click', event => {
      const btn = event.target.closest('[data-shop-category]'); if(!btn) return;
      publicFilter = btn.dataset.shopCategory;
      renderCollection();
    });
    document.addEventListener('click', event => {
      const chip = event.target.closest('[data-shop-collection]'); if(!chip) return;
      publicCollection = chip.dataset.shopCollection;
      renderCollection();
    });
    document.getElementById('shopHeroButton')?.addEventListener('click', event => {
      event.preventDefault(); document.getElementById('shopCollection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function wireShared(){
    ensureOverlays();
    const cartButton = document.getElementById('cartBtn');
    if(cartButton){ cartButton.title = 'Open shopping cart'; cartButton.removeAttribute('aria-disabled'); cartButton.addEventListener('click', () => setCartOpen(true)); }
    document.getElementById('shopCartClose')?.addEventListener('click', () => setCartOpen(false));
    document.getElementById('shopCartBackdrop')?.addEventListener('click', () => setCartOpen(false));
    document.getElementById('shopContinueShopping')?.addEventListener('click', () => setCartOpen(false));
    document.getElementById('shopEmptyCart')?.addEventListener('click', () => { cart = []; saveCart(); });
    document.getElementById('shopCheckoutBtn')?.addEventListener('click', startCheckout);
    document.getElementById('shopDiscountForm')?.addEventListener('submit', applyDiscount);
    document.getElementById('shopQuickViewClose')?.addEventListener('click', () => document.getElementById('shopQuickViewDialog')?.close());
    document.querySelectorAll('[data-quick-step]').forEach(btn => btn.addEventListener('click', () => stepQuickView(Number(btn.dataset.quickStep))));
    document.getElementById('shopAddedClose')?.addEventListener('click', () => setAddedOpen(false));
    document.getElementById('shopAddedBackdrop')?.addEventListener('click', () => setAddedOpen(false));
    document.getElementById('shopAddedViewCart')?.addEventListener('click', () => { setAddedOpen(false); setCartOpen(true); });
    document.getElementById('shopAddedCheckout')?.addEventListener('click', () => { setAddedOpen(false); setCartOpen(true); startCheckout(); });
    document.getElementById('shopQuickViewDialog')?.addEventListener('click', event => { if(event.target === event.currentTarget) event.currentTarget.close(); });
    document.addEventListener('keydown', event => { if(event.key === 'Escape'){ setAddedOpen(false); setCartOpen(false); } });
    document.addEventListener('click', event => {
      if(event.target.closest('[data-cart-continue]') && document.getElementById('shopProductGrid')){ event.preventDefault(); setCartOpen(false); return; }
      const quick = event.target.closest('[data-quick-view]');
      if(quick){ openQuickView(quick.dataset.quickView); return; }
      const add = event.target.closest('[data-add-to-cart]');
      if(add && !add.disabled){
        const scope = add.closest('#shopQuickViewContent, #shopProductDetail, .shop-product-card') || document;
        const option = scope.querySelector('[data-shop-option]')?.value || '';
        addProduct(add.dataset.addToCart, option, scope.querySelector('[data-shop-action-status]'));
        return;
      }
      const gallery = event.target.closest('[data-gallery-image]');
      if(gallery){
        const box = gallery.closest('.shop-detail-gallery, .shop-quick-gallery') || document;
        const main = box.querySelector('[data-gallery-main]');
        if(main) main.style.backgroundImage = `url("${gallery.dataset.galleryImage.replace(/"/g, '%22')}")`;
        box.querySelectorAll('[data-gallery-image]').forEach(node => node.classList.toggle('active', node === gallery));
        return;
      }
      const cartLine = event.target.closest('[data-cart-key]');
      if(!cartLine) return;
      const key = cartLine.dataset.cartKey;
      const line = cart.find(item => item.key === key);
      if(event.target.closest('[data-cart-remove]')) cart = cart.filter(item => item.key !== key);
      else if(event.target.closest('[data-cart-decrement]')) cart = updateCartQuantity(cart, key, (line?.quantity || 1) - 1);
      else if(event.target.closest('[data-cart-increment]')) cart = updateCartQuantity(cart, key, (line?.quantity || 1) + 1);
      else return;
      saveCart();
    });
    renderCart(); wirePublic();
  }

  async function loadPublic(){
    if(!DEMO_MODE && (document.body.dataset.page === 'shop' || document.body.dataset.page === 'shop-product')){
      const { collection, query, where, getDocs, doc, getDoc } = firestore;
      const [publishedSnap, comingSnap, settingsSnap, storeSnap] = await Promise.all([
        getDocs(query(collection(db, 'shopProducts'), where('status', '==', 'published'))),
        getDocs(query(collection(db, 'shopProducts'), where('status', '==', 'coming_soon'))),
        getDoc(doc(db, 'shopSettings', 'public')),
        getDoc(doc(db, 'shopSettings', 'store')).catch(() => null)
      ]);
      if(storeSnap && storeSnap.exists()) store = { ...DEFAULT_STORE, ...storeSnap.data() };
      const found = [];
      publishedSnap.forEach(snapshot => found.push(normalizeProduct({ id: snapshot.id, ...snapshot.data() })));
      comingSnap.forEach(snapshot => found.push(normalizeProduct({ id: snapshot.id, ...snapshot.data() })));
      products = found.filter(p => !RETIRED_TEST_PRODUCT_IDS.has(p.id));
      if(settingsSnap.exists()) settings = { ...DEFAULT_SETTINGS, ...settingsSnap.data() };
    }
    renderPublic();
  }

  function renderPublic(){ renderCollection(); renderProductDetail(); syncDiscountField(); renderCart(); }
  function syncDiscountField(){
    const usable = discountsUsable();
    ['shopDiscountInput', 'shopDiscountApply'].forEach(id => { const node = document.getElementById(id); if(node) node.disabled = !usable; });
    if(!usable) appliedDiscount = null;
  }

  // Owner Portal → Resources Shop. Products, Inventory and Shop
  // Appearance are rendered here; Digital Files and Download Access by
  // digital-library.js; Overview, Orders, Collections, Customers,
  // Discounts, Reports and Settings by shop-admin.js.
  const OWNER_TABS = [['overview','Overview'],['products','Products'],['orders','Orders'],['files','Digital Files'],['collections','Collections'],['customers','Customers'],['discounts','Discounts'],['reports','Reports'],['settings','Store Settings']];
  function ownerShellHtml(){
    return `<div class="admin-panel-head"><div><span class="portal-label">Resources Shop</span><p class="admin-panel-intro">Study guides, mini books and PDFs — products, orders, files, customers, discounts and reports. Payments and download access are decided on the server, never in this page.</p></div><div class="admin-panel-head-actions"><a class="admin-btn-ghost" href="${base}shop/" target="_blank" rel="noopener">Preview Shop ↗</a></div></div>
      <div class="rs-mode-bar" id="ownerStoreModeBar"></div>
      <div class="admin-tabs store-tabs" id="ownerStoreTabs" role="tablist">
        ${OWNER_TABS.map(([id,label], index) => `<button type="button" class="admin-tab${index === 0 ? ' active' : ''}" data-store-tab="${id}">${label}</button>`).join('')}
      </div>
      <div data-store-panel="overview"><div id="ownerStoreOverview"></div></div>
      <div data-store-panel="products" hidden><div class="store-products-head"><div><h4>Products &amp; Study Guides</h4><p>Create and edit resources. Draft and Archived products can’t be bought; customers who already bought them keep their access.</p></div><div class="store-products-actions"><button class="admin-btn-ghost" type="button" id="ownerStoreAddPlanned" hidden>Add Planned Products</button><button class="admin-btn-solid" type="button" id="ownerStoreNewProduct">Create Product</button></div></div><p class="form-status" id="ownerStorePlannedStatus" role="status" aria-live="polite"></p><div id="ownerStoreProductsList"></div><div id="ownerStoreProductEditor"></div><div id="ownerStoreInventory" class="rs-subsection"></div></div>
      <div data-store-panel="orders" hidden><div id="ownerShopOrders"></div><div class="rs-subsection"><div id="ownerDigitalOrders"></div></div></div>
      <div data-store-panel="files" hidden><div id="ownerDigitalFiles"></div></div>
      <div data-store-panel="collections" hidden><div id="ownerShopCollections"></div></div>
      <div data-store-panel="customers" hidden><div id="ownerShopCustomers"></div></div>
      <div data-store-panel="discounts" hidden><div id="ownerShopDiscounts"></div></div>
      <div data-store-panel="reports" hidden><div id="ownerShopReports"></div></div>
      <div data-store-panel="settings" hidden><div id="ownerShopSettings"></div><div class="rs-subsection"><div id="ownerStoreAppearance"></div></div></div>`;
  }

  function renderOwnerOverview(){ if(context.onOwnerOverview) context.onOwnerOverview(); }

  function renderOwnerProducts(){
    const wrap = document.getElementById('ownerStoreProductsList'); if(!wrap) return;
    const ordered = [...products].sort((a,b) => a.title.localeCompare(b.title));
    const fileState = context.getFileState ? context.getFileState() : null;
    wrap.innerHTML = ordered.length ? ordered.map(p => {
      const hasFile = fileState ? !!(fileState[p.id] && (fileState[p.id].storagePath || fileState[p.id].previewFileName)) : undefined;
      const missing = p.isPlaceholder ? [] : missingProductInputs(p, hasFile);
      return `<article class="store-product-row" data-store-product-id="${esc(p.id)}" data-product-status="${esc(p.status)}"><div class="store-product-thumb"${imageStyle(p.image)}></div><div><span>${esc(typeLabel(p.type))} · ${esc(categoryLabel(p.category))}${p.collection ? ' · ' + esc(p.collection) : ''}</span><strong>${esc(p.title)}${p.testOnly ? ' <span class="admin-status-pill pending">Test only</span>' : ''}</strong><p>${esc(priceLabel(p))}${p.type === 'digital' ? ' · ' + esc(formatLabel(p)) : ''}${p.stripeTestPriceId ? ' · Stripe test price linked' : ''}</p>${missing.length ? `<p class="rs-needs-input" data-needs-input>Needs your input: ${esc(missing.join(' · '))}${p.id === 'concealed' && p.status !== 'published' ? ' — stays unpublished until the final price, description, cover image and finished PDF are approved.' : ''}</p>` : ''}</div><span class="admin-status-pill ${p.status === 'published' ? 'published' : p.status === 'archived' ? 'cancelled' : 'draft'}">${esc(statusLabel(p.status))}</span><button class="admin-btn-ghost" type="button" data-store-edit="${esc(p.id)}">Edit</button></article>`;
    }).join('') : '<p class="admin-hint">No products have been created yet.</p>';
  }

  function storeProductPreviewHtml(p){
    return `<div class="store-preview-image"${imageStyle(p.image)}>${p.image ? '' : coverCardHtml(p)}</div>
      <div class="store-preview-copy"><span>${esc(typeLabel(p.type))} · ${esc(categoryLabel(p.category))}</span><strong>${esc(p.title || 'Untitled Product')}</strong><p>${esc(priceLabel(p))}</p></div>`;
  }

  function productEditorHtml(product){
    const p = product ? normalizeProduct(product) : normalizeProduct({ id:'', title:'', status:'draft' });
    const isNew = !p.id;
    return `<form id="ownerStoreProductForm" class="store-product-form" data-product-id="${esc(p.id)}"><div class="store-editor-head"><div><span class="portal-label">${isNew ? 'New Product' : 'Edit Product'}</span><h4>${isNew ? 'Create a product' : esc(p.title)}</h4></div><button type="button" class="admin-btn-ghost" id="ownerStoreCloseEditor">Close</button></div>

      <div class="store-editor-step">
        <span class="store-editor-step-label">Step 1 — Choose a product type</span>
        <div class="store-type-cards" id="storeProductTypeCards">
          <button type="button" class="store-type-card${p.type !== 'physical' ? ' active' : ''}" data-type-card="digital"><strong>Digital Resource</strong><p>PDF guides and studies delivered after purchase.</p></button>
          <button type="button" class="store-type-card${p.type === 'physical' ? ' active' : ''}" data-type-card="physical"><strong>Physical Product</strong><p>Books, journals, and items that ship to the customer.</p></button>
        </div>
        <select id="storeProductType" class="store-visually-hidden" tabindex="-1" aria-hidden="true"><option value="digital"${p.type === 'digital' ? ' selected' : ''}>Digital Resource</option><option value="physical"${p.type === 'physical' ? ' selected' : ''}>Physical Product</option></select>
      </div>

      <div class="store-editor-step">
        <span class="store-editor-step-label">Step 2 — The essentials.</span>
        <div class="booking-grid">
          <div class="booking-field full"><label>Product Title</label><input id="storeProductTitle" value="${esc(isNew ? '' : p.title)}" required /></div>
          <div class="booking-field"><label>Category</label><select id="storeProductCategory"><option value="digital"${p.category === 'digital' ? ' selected' : ''}>Digital Studies</option><option value="audio"${p.category === 'audio' ? ' selected' : ''}>Audio Teachings</option><option value="study"${p.category === 'study' ? ' selected' : ''}>Bible Studies</option><option value="books"${p.category === 'books' ? ' selected' : ''}>Books</option><option value="workbooks"${p.category === 'workbooks' ? ' selected' : ''}>Workbooks</option><option value="apparel"${p.category === 'apparel' ? ' selected' : ''}>Apparel</option><option value="accessories"${p.category === 'accessories' ? ' selected' : ''}>Accessories</option></select></div>
          <div class="booking-field"><label for="storeProductCollection">Collection</label><input id="storeProductCollection" list="storeCollectionOptions" value="${esc(p.collection)}" placeholder="Choose or type a collection" /><datalist id="storeCollectionOptions">${(store.collections || []).map(c => `<option value="${esc(c.name)}"></option>`).join('')}</datalist></div>
          <div class="booking-field"><label for="storeProductFormat">Format (digital)</label><select id="storeProductFormat">${Object.entries(PRODUCT_FORMATS).map(([v, l]) => `<option value="${v}"${p.format === v ? ' selected' : ''}>${l}</option>`).join('')}</select><small class="admin-hint">Audio products can be prepared now; they can’t be sold until audio delivery is connected.</small></div>
          <div class="booking-field"><label for="storeProductPricing">Pricing</label><select id="storeProductPricing"><option value="fixed"${p.pricing !== 'choose' ? ' selected' : ''}>Fixed price</option><option value="choose"${p.pricing === 'choose' ? ' selected' : ''}>Customer chooses (with a minimum)</option></select><small class="admin-hint">“Customer chooses” uses an existing Stripe price set to “customer chooses”; the price below is its minimum.</small></div>
          <div class="booking-field"><label>Price (USD)</label><input id="storeProductPrice" type="number" min="0" step="0.01" value="${p.priceCents === null ? '' : (p.priceCents/100).toFixed(2)}" placeholder="Needs your input — leave blank until approved" /><small class="admin-hint">Changing the price only affects future purchases. Past orders keep what the customer paid.</small></div>
          <div class="booking-field full"><label>Short Description</label><textarea id="storeProductDescription" rows="4" placeholder="Needs your input">${esc(p.description)}</textarea></div>
        </div>
      </div>

      <div class="store-editor-step">
        <span class="store-editor-step-label">Step 3 — Your study material.</span>
        <div class="booking-field full site-editor-image"><span class="admin-microlabel">Product Image</span><div class="admin-image-preview store-image-preview" id="storeProductImagePreview"${imageStyle(p.image)}></div><div class="admin-image-actions"><label class="admin-image-upload-btn"><span>Upload / Replace</span><input id="storeProductImageFile" type="file" accept="image/*" hidden /></label><button class="admin-image-remove-btn" id="storeProductImageRemove" type="button">Remove</button></div><details class="admin-image-advanced"><summary>Advanced: paste an image URL</summary><input id="storeProductImage" value="${esc(p.image)}" placeholder="https://…" /></details></div>
      </div>

      <div class="store-editor-step">
        <span class="store-editor-step-label">Preview</span>
        <div class="store-preview-card" id="storeProductPreview">${storeProductPreviewHtml(p)}</div>
      </div>

      <details class="store-advanced-settings">
        <summary>Advanced Settings</summary>
        <div class="booking-grid" style="margin-top:18px">
          <div class="booking-field"><label>Availability Label</label><input id="storeProductAvailability" value="${esc(p.availability === 'Not Published' ? '' : p.availability)}" placeholder="Available / Coming Soon" /></div>
          <div class="booking-field"><label>Tags (comma separated)</label><input id="storeProductTags" value="${esc(p.tags.join(', '))}" /></div>
          <div class="booking-field full"><label>What’s Included (one item per line)</label><textarea id="storeProductIncluded" rows="3">${esc(p.included.join('\n'))}</textarea></div>
          <div class="booking-field full"><label>Delivery Information</label><textarea id="storeProductDelivery" rows="3">${esc(p.delivery)}</textarea></div>
          <div class="booking-field full"><label>Options / Sizes (one per line)</label><textarea id="storeProductOptions" rows="3">${esc(p.options.join('\n'))}</textarea></div>
          <div class="booking-field"><label>Stock (physical only)</label><input id="storeProductStock" type="number" min="0" step="1" value="${p.stock === null ? '' : p.stock}" /></div>
          <label class="admin-checkbox-field"><input id="storeProductTrackInventory" type="checkbox"${p.trackInventory ? ' checked' : ''} /> Track physical inventory</label>
          <label class="admin-checkbox-field"><input id="storeProductFeatured" type="checkbox"${p.featured ? ' checked' : ''} /> Feature this product</label>
          <div class="booking-field"><label for="storeProductStripeTestProduct">Stripe test product ID</label><input id="storeProductStripeTestProduct" value="${esc(p.stripeTestProductId)}" placeholder="prod_…" /></div>
          <div class="booking-field"><label for="storeProductStripeTestPrice">Stripe test price ID</label><input id="storeProductStripeTestPrice" value="${esc(p.stripeTestPriceId)}" placeholder="price_…" /></div>
          <div class="booking-field"><label for="storeProductStripeLiveProduct">Stripe live product ID</label><input id="storeProductStripeLiveProduct" value="${esc(p.stripeLiveProductId)}" placeholder="Only after live payments are approved" /></div>
          <div class="booking-field"><label for="storeProductStripeLivePrice">Stripe live price ID</label><input id="storeProductStripeLivePrice" value="${esc(p.stripeLivePriceId)}" placeholder="Only after live payments are approved" /></div>
          <label class="admin-checkbox-field"><input id="storeProductTestOnly" type="checkbox"${p.testOnly ? ' checked' : ''} /> Test product — only visible and buyable in the private test sandbox, never on the public site</label>
          <div class="booking-field full"><label>Additional Gallery Image URLs (one per line)</label><textarea id="storeProductImages" rows="3">${esc(p.images.join('\n'))}</textarea></div>
        </div>
      </details>

      <p class="admin-hint rs-status-help"><strong>Draft</strong> — hidden, can’t be bought. <strong>Coming Soon</strong> — visible, can’t be bought. <strong>Active</strong> — visible and for sale. <strong>Archived</strong> — hidden, can’t be bought; past buyers keep access.</p>
      <div class="store-save-actions"><button type="button" class="admin-btn-ghost" id="ownerStoreSaveDraftBtn" data-store-save-status="draft">Save Draft</button><button type="button" class="admin-btn-ghost" data-store-save-status="coming_soon">Mark Coming Soon</button><button type="button" class="admin-btn-solid" id="ownerStorePublishBtn" data-store-save-status="published">Set Active</button>${isNew ? '' : '<button type="button" class="admin-btn-ghost store-archive" data-store-save-status="archived">Archive</button>'}</div><div class="form-status" id="ownerStoreProductStatus" role="status" aria-live="polite"></div></form>`;
  }

  function renderOwnerInventory(){
    const wrap = document.getElementById('ownerStoreInventory'); if(!wrap) return;
    const physical = products.filter(p => p.type === 'physical');
    wrap.innerHTML = `<div class="store-products-head"><div><h4>Inventory</h4><p>Current physical-product values. Fulfillment and stock reservation are not connected.</p></div></div>${physical.length ? physical.map(p => `<div class="store-inventory-row"><strong>${esc(p.title)}</strong><span>${p.trackInventory ? (p.stock ?? 0) + ' recorded' : 'Not tracked'}</span></div>`).join('') : '<p class="admin-hint">No physical products yet.</p>'}`;
  }

  function renderOwnerAppearance(){
    const wrap = document.getElementById('ownerStoreAppearance'); if(!wrap) return;
    wrap.innerHTML = `<form id="ownerStoreAppearanceForm" class="store-appearance-form"><div class="store-products-head"><div><h4>Shop Appearance</h4><p>The storefront uses a plain “SHOP” heading, so these words are saved but not shown in the current design.</p></div></div><div class="booking-grid"><div class="booking-field"><label>Eyebrow</label><input id="storeAppearanceEyebrow" value="${esc(settings.eyebrow)}" /></div><div class="booking-field"><label>Page Title</label><input id="storeAppearanceTitle" value="${esc(settings.title)}" /></div><div class="booking-field full"><label>Tagline</label><input id="storeAppearanceTagline" value="${esc(settings.tagline)}" /></div><div class="booking-field full"><label>Description <small class="admin-hint">(kept, but not shown in the current compact Shop design)</small></label><textarea id="storeAppearanceDescription" rows="4">${esc(settings.description)}</textarea></div><div class="booking-field"><label>Button Label <small class="admin-hint">(not shown in the current design)</small></label><input id="storeAppearanceButton" value="${esc(settings.buttonLabel)}" /></div></div><button class="admin-btn-solid" type="submit">Save Shop Appearance</button><div class="form-status" id="ownerStoreAppearanceStatus" role="status" aria-live="polite"></div></form>`;
  }

  function renderAdmin(){
    const root = document.getElementById('ownerStoreRoot'); if(!root) return;
    if(!root.dataset.ready){ root.innerHTML = ownerShellHtml(); root.dataset.ready = 'true'; wireAdmin(); }
    renderOwnerProducts(); renderPlannedButton(); renderOwnerInventory(); renderOwnerAppearance();
    if(context.onOwnerRender) context.onOwnerRender();
    renderOwnerOverview();
  }

  // The stored record. testOnly is only written when it is (or was) on,
  // so ordinary products save the same fields as before.
  function productRecord(product, previous){
    const record = { ...product };
    if(!record.testOnly && !(previous && previous.testOnly)) delete record.testOnly;
    return record;
  }
  function slugId(title){
    const slug = text(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 56) || 'product';
    return slug + '-' + Date.now().toString(36);
  }
  function editorProduct(status){
    const priceValue = document.getElementById('storeProductPrice').value;
    const dollars = priceValue === '' ? null : Number(priceValue);
    const current = editingProductId ? productById(editingProductId) : null;
    return normalizeProduct({
      id: editingProductId || slugId(document.getElementById('storeProductTitle').value),
      title: document.getElementById('storeProductTitle').value,
      type: document.getElementById('storeProductType').value,
      category: document.getElementById('storeProductCategory').value,
      status,
      featured: document.getElementById('storeProductFeatured').checked,
      priceCents: dollars === null || !Number.isFinite(dollars) ? null : Math.round(Math.max(0, dollars) * 100),
      availability: document.getElementById('storeProductAvailability').value || (status === 'coming_soon' ? 'Coming Soon' : status === 'published' ? 'Available' : ''),
      collection: document.getElementById('storeProductCollection').value,
      image: document.getElementById('storeProductImage').value,
      images: document.getElementById('storeProductImages').value,
      description: document.getElementById('storeProductDescription').value,
      included: document.getElementById('storeProductIncluded').value,
      delivery: document.getElementById('storeProductDelivery').value,
      options: document.getElementById('storeProductOptions').value,
      tags: document.getElementById('storeProductTags').value,
      trackInventory: document.getElementById('storeProductTrackInventory').checked,
      stock: document.getElementById('storeProductStock').value,
      isPlaceholder: current?.isPlaceholder || false,
      testOnly: document.getElementById('storeProductTestOnly').checked,
      format: document.getElementById('storeProductFormat').value,
      pricing: document.getElementById('storeProductPricing').value,
      stripeTestProductId: document.getElementById('storeProductStripeTestProduct').value,
      stripeTestPriceId: document.getElementById('storeProductStripeTestPrice').value,
      stripeLiveProductId: document.getElementById('storeProductStripeLiveProduct').value,
      stripeLivePriceId: document.getElementById('storeProductStripeLivePrice').value
    });
  }

  async function saveOwnerProduct(status){
    const statusNode = document.getElementById('ownerStoreProductStatus');
    const title = document.getElementById('storeProductTitle')?.value.trim();
    if(!title){ statusNode.textContent = 'Add a product title first.'; return; }
    const product = editorProduct(status);
    if(status === 'published' && product.priceCents === null){ statusNode.textContent = 'Add an approved price before setting this Active. Use Coming Soon if pricing is not final.'; return; }
    for(const [id, prefix, label] of [['storeProductStripeTestProduct', 'prod_', 'Stripe test product ID'], ['storeProductStripeTestPrice', 'price_', 'Stripe test price ID'], ['storeProductStripeLiveProduct', 'prod_', 'Stripe live product ID'], ['storeProductStripeLivePrice', 'price_', 'Stripe live price ID']]){
      const raw = document.getElementById(id).value.trim();
      if(raw && !raw.startsWith(prefix)){ statusNode.textContent = label + ' should start with “' + prefix + '”.'; return; }
    }
    if(status === 'published' && product.type === 'digital' && formatIncludesAudio(product) && !AUDIO_DELIVERY_READY){ statusNode.textContent = 'Audio delivery isn’t connected yet, so an audio product can’t be set Active. Save it as a Draft or Coming Soon.'; return; }
    if(status === 'published' && product.pricing === 'choose' && !product.stripeTestPriceId && !product.stripeLivePriceId){ statusNode.textContent = 'A “customer chooses” product needs its Stripe price ID before it can be set Active.'; return; }
    if(status === 'archived' && !window.confirm('Archive “' + product.title + '”? It leaves the Shop and can’t be bought. Customers who already bought it keep their downloads.')) return;
    statusNode.textContent = 'Saving…';
    try {
      if(DEMO_MODE){
        const index = products.findIndex(p => p.id === product.id);
        if(index >= 0) products[index] = product; else products.push(product);
        saveDemoProducts();
      } else {
        const { doc, setDoc, serverTimestamp } = firestore;
        await setDoc(doc(db, 'shopProducts', product.id), { ...productRecord(product, productById(product.id)), updatedAt: serverTimestamp() }, { merge: true });
        const index = products.findIndex(p => p.id === product.id);
        if(index >= 0) products[index] = product; else products.push(product);
      }
      editingProductId = product.id;
      statusNode.textContent = statusLabel(status) + ' saved.' + (status === 'published' ? ' Purchases are confirmed on the server; a digital product also needs its PDF.' : status === 'archived' ? ' Existing customers keep their access.' : '');
      renderOwnerOverview(); renderOwnerProducts(); renderOwnerInventory();
      if(context.onProductsChanged) context.onProductsChanged();
    } catch (err) { statusNode.textContent = 'Could not save this product. Please try again.'; }
  }

  function openEditor(id = null){
    editingProductId = id;
    const wrap = document.getElementById('ownerStoreProductEditor'); if(!wrap) return;
    wrap.innerHTML = productEditorHtml(id ? productById(id) : null);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const imageInput = document.getElementById('storeProductImage');
    const preview = document.getElementById('storeProductImagePreview');
    const previewCard = document.getElementById('storeProductPreview');
    const refreshPreviewCard = () => { if(previewCard) previewCard.innerHTML = storeProductPreviewHtml(editorProduct('draft')); };
    const refresh = () => { const url = imageInput.value.trim(); preview.style.backgroundImage = url ? `url("${assetUrl(url).replace(/"/g, '%22')}")` : ''; refreshPreviewCard(); };
    imageInput.addEventListener('input', refresh);
    document.getElementById('storeProductImageRemove').addEventListener('click', () => { imageInput.value = ''; refresh(); });
    document.getElementById('storeProductImageFile').addEventListener('change', async event => {
      const file = event.target.files?.[0]; if(!file) return;
      try { imageInput.value = await resizeImage(file, 1400, .76); refresh(); }
      catch (err) { document.getElementById('ownerStoreProductStatus').textContent = 'That image could not be read.'; }
    });
    const typeSelect = document.getElementById('storeProductType');
    document.getElementById('storeProductTypeCards').addEventListener('click', event => {
      const card = event.target.closest('[data-type-card]'); if(!card) return;
      typeSelect.value = card.dataset.typeCard;
      wrap.querySelectorAll('[data-type-card]').forEach(button => button.classList.toggle('active', button === card));
      refreshPreviewCard();
    });
    ['storeProductTitle','storeProductCategory','storeProductPrice'].forEach(id => {
      document.getElementById(id).addEventListener('input', refreshPreviewCard);
    });
    document.getElementById('storeProductCategory').addEventListener('change', refreshPreviewCard);
    document.getElementById('ownerStoreCloseEditor').addEventListener('click', () => { editingProductId = null; wrap.innerHTML = ''; });
    wrap.querySelectorAll('[data-store-save-status]').forEach(button => button.addEventListener('click', () => saveOwnerProduct(button.dataset.storeSaveStatus)));
  }

  async function saveAppearance(event){
    event.preventDefault();
    const status = document.getElementById('ownerStoreAppearanceStatus');
    settings = {
      eyebrow: text(document.getElementById('storeAppearanceEyebrow').value) || DEFAULT_SETTINGS.eyebrow,
      title: text(document.getElementById('storeAppearanceTitle').value) || DEFAULT_SETTINGS.title,
      tagline: text(document.getElementById('storeAppearanceTagline').value) || DEFAULT_SETTINGS.tagline,
      description: text(document.getElementById('storeAppearanceDescription').value) || DEFAULT_SETTINGS.description,
      buttonLabel: text(document.getElementById('storeAppearanceButton').value) || DEFAULT_SETTINGS.buttonLabel
    };
    status.textContent = 'Saving…';
    try {
      if(DEMO_MODE) saveDemoSettings();
      else await firestore.setDoc(firestore.doc(db, 'shopSettings', 'public'), { ...settings, updatedAt: firestore.serverTimestamp() }, { merge: true });
      status.textContent = 'Shop appearance saved.'; applySettings();
    } catch (err) { status.textContent = 'Could not save these changes. Please try again.'; }
  }

  function showStoreTab(tab){
    document.querySelectorAll('#ownerStoreTabs [data-store-tab]').forEach(button => button.classList.toggle('active', button.dataset.storeTab === tab));
    document.querySelectorAll('[data-store-panel]').forEach(panel => { panel.hidden = panel.dataset.storePanel !== tab; });
    if(context.onStoreTab) context.onStoreTab(tab);
  }
  function wireAdmin(){
    document.getElementById('ownerStoreTabs').addEventListener('click', event => { const button = event.target.closest('[data-store-tab]'); if(button) showStoreTab(button.dataset.storeTab); });
    document.getElementById('ownerStoreNewProduct').addEventListener('click', () => openEditor());
    document.getElementById('ownerStoreAddPlanned').addEventListener('click', () => addPlannedDrafts());
    document.getElementById('ownerStoreProductsList').addEventListener('click', event => { const button = event.target.closest('[data-store-edit]'); if(button) openEditor(button.dataset.storeEdit); });
    document.getElementById('ownerStoreAppearance').addEventListener('submit', event => { if(event.target.id === 'ownerStoreAppearanceForm') saveAppearance(event); });
  }

  // The owner's planned products (Concealed + the 2026-11-18 catalog).
  // Nothing is created automatically: the owner adds them with the
  // "Add Planned Products" button. Each is added only if neither its id
  // nor its title exists yet — never overwritten, never published, and
  // nothing about them is invented (price, description, cover and files
  // stay empty and are flagged "Needs your input").
  function plannedDrafts(){
    return [CONCEALED_DRAFT, ...CATALOG_DRAFTS].map(raw => {
      const seed = { ...raw };
      // Stripe TEST ids only in the local preview, never on the live database.
      if(DEMO_MODE && raw.id === 'john-1-18-the-son-has-declared-him'){
        seed.stripeTestProductId = JOHN_1_18_STRIPE_TEST.productId;
        seed.stripeTestPriceId = JOHN_1_18_STRIPE_TEST.priceId;
      }
      return normalizeProduct(seed);
    });
  }
  function missingPlannedDrafts(){
    return plannedDrafts().filter(d => !products.some(p => p.id === d.id || p.title.trim().toLowerCase() === d.title.toLowerCase()));
  }
  function renderPlannedButton(){
    const button = document.getElementById('ownerStoreAddPlanned');
    if(!button) return;
    const missing = missingPlannedDrafts();
    button.hidden = missing.length === 0;
    button.textContent = 'Add Planned Products (' + missing.length + ')';
  }
  async function addPlannedDrafts(){
    const status = document.getElementById('ownerStorePlannedStatus');
    const missing = missingPlannedDrafts();
    if(!missing.length){ if(status) status.textContent = 'All planned products are already in your list.'; renderPlannedButton(); return; }
    if(!window.confirm('Add these ' + missing.length + ' planned products as hidden drafts?\n\n' + missing.map(d => '• ' + d.title).join('\n') +
      '\n\nThey stay hidden and can’t be bought until you finish and publish them.')) return;
    if(status) status.textContent = 'Adding…';
    const added = [];
    try {
      for(const draft of missing){
        if(DEMO_MODE){ products.push(draft); added.push(draft.title); continue; }
        const { doc, getDoc, setDoc, serverTimestamp } = firestore;
        // Don't overwrite a record that exists but isn't loaded here.
        const existing = await getDoc(doc(db, 'shopProducts', draft.id));
        if(existing.exists()) continue;
        await setDoc(doc(db, 'shopProducts', draft.id), { ...productRecord(draft, null), updatedAt: serverTimestamp() });
        products.push(draft); added.push(draft.title);
      }
      if(DEMO_MODE) saveDemoProducts();
      if(status) status.textContent = added.length ? 'Added as drafts: ' + added.join(', ') + '.' : 'Nothing new to add.';
    } catch (err) {
      console.error('[shop] could not add planned products', err);
      if(status) status.textContent = 'Some planned products could not be added' + (added.length ? ' (added: ' + added.join(', ') + ')' : '') + '. Please try again.';
    }
    renderOwnerOverview(); renderOwnerProducts(); renderPlannedButton();
    if(context.onProductsChanged) context.onProductsChanged();
  }
  async function loadAdmin(){
    if(DEMO_MODE){
      store = { ...DEFAULT_STORE, ...(storageGet(DEMO_STORE_KEY, {}) || {}) };
      adminLoaded = true; renderAdmin(); return;
    }
    const { collection, getDocs, doc, getDoc } = firestore;
    const [productSnap, settingsSnap, storeSnap] = await Promise.all([
      getDocs(collection(db, 'shopProducts')), getDoc(doc(db, 'shopSettings', 'public')),
      // Readable once the Resources Shop rules are deployed.
      getDoc(doc(db, 'shopSettings', 'store')).catch(() => null)
    ]);
    products = []; productSnap.forEach(snapshot => products.push(normalizeProduct({ id: snapshot.id, ...snapshot.data() })));
    if(settingsSnap.exists()) settings = { ...DEFAULT_SETTINGS, ...settingsSnap.data() };
    if(storeSnap && storeSnap.exists()) store = { ...DEFAULT_STORE, ...storeSnap.data() };
    adminLoaded = true; renderAdmin();
  }
  // Saves Resources Shop store settings (pause + collections).
  async function saveStore(next){
    const value = {
      purchasesPaused: Boolean(next.purchasesPaused),
      pausedMessage: text(next.pausedMessage).slice(0, 400),
      collections: (Array.isArray(next.collections) ? next.collections : []).slice(0, 40).map(c => ({ name: text(c.name).slice(0, 120), description: text(c.description).slice(0, 600), visible: c.visible !== false })).filter(c => c.name)
    };
    if(DEMO_MODE) storageSet(DEMO_STORE_KEY, value);
    else await firestore.setDoc(firestore.doc(db, 'shopSettings', 'store'), { ...value, updatedAt: firestore.serverTimestamp() });
    store = { ...DEFAULT_STORE, ...value };
    renderPublic();
    return store;
  }
  // Moves every product in one collection to another name (rename) or
  // to none (delete). Only the collection field changes.
  async function moveCollection(from, to){
    const affected = products.filter(p => p.collection === from);
    for(const p of affected){
      const next = normalizeProduct({ ...p, collection: to });
      if(!DEMO_MODE) await firestore.setDoc(firestore.doc(db, 'shopProducts', p.id), { ...productRecord(next, p), updatedAt: firestore.serverTimestamp() }, { merge: true });
      Object.assign(p, next);
    }
    if(DEMO_MODE) saveDemoProducts();
    renderOwnerProducts();
    return affected.length;
  }

  wireShared();
  renderPublic();

  return { loadPublic, renderPublic, loadAdmin, renderAdmin, getProducts: () => products, getStore: () => store, saveStore, moveCollection, showStoreTab, openEditor: id => { showStoreTab('products'); openEditor(id); }, renderOwnerProducts, openCart: () => setCartOpen(true), clearCart: () => { cart = []; saveCart(); }, isAdminLoaded: () => adminLoaded };
}
