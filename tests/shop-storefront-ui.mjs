// Shop storefront modelled on a simple church shop layout (2026-11-27, branch shop-redesign).
// Preview / DEMO_MODE on localhost — sample products only.
//   python3 -m http.server 8080 &  node tests/shop-storefront-ui.mjs
import { chromium } from '/Users/yaunahlove/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';

const baseUrl = process.env.TEST_BASE_URL || 'http://localhost:8080';
const browser = await chromium.launch({ headless: true });
const results = [];
const errors = [];
async function test(name, fn){
  try { await fn(); results.push('PASS ' + name); }
  catch (err) { results.push('FAIL ' + name + ' — ' + String(err.message || err).replace(/\s+/g, ' ').slice(0, 300)); }
}
// Fixed sample inventory so the checks don't depend on the default samples.
const base = { subtitle: '', featured: false, availability: 'Available', collection: '', images: [], description: 'Sample.', included: [], delivery: '', options: [], tags: [], trackInventory: false, stock: null, isPlaceholder: false };
const PRODUCTS = [
  { ...base, id: 'study-a', title: 'Alpha Study', type: 'digital', category: 'digital', status: 'published', priceCents: 2400, image: 'assets/one-on-one/hero-v4.jpg', images: ['assets/one-on-one/hero-v4.jpg', 'assets/one-on-one/booking.png'], featured: true, format: 'pdf' },
  { ...base, id: 'study-b', title: 'Beta Audio Teaching', type: 'digital', category: 'audio', status: 'coming_soon', priceCents: 1800, image: 'assets/one-on-one/booking.png', format: 'audio' },
  { ...base, id: 'book-c', title: 'Gamma Book', type: 'physical', category: 'books', status: 'published', priceCents: 3200, image: 'assets/one-on-one/closing-v3.jpg', trackInventory: true, stock: 5 },
  { ...base, id: 'hat-d', title: 'Delta Cap', type: 'physical', category: 'apparel', status: 'published', priceCents: 2800, image: 'assets/one-on-one/closing-v3.jpg', trackInventory: true, stock: 0 },
  { ...base, id: 'draft-e', title: 'Hidden Draft', type: 'digital', category: 'workbooks', status: 'draft', priceCents: 900, image: '' }
];
async function shopPage(viewport, path = '/shop/'){
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(viewport.width + 'px ' + path + ': ' + e.message));
  await page.addInitScript(list => {
    if(sessionStorage.getItem('sf-seeded')) return;
    sessionStorage.setItem('sf-seeded', '1');
    localStorage.clear();
    localStorage.setItem('ua_preview_store_products_v1', JSON.stringify(list));
  }, PRODUCTS);
  await page.goto(baseUrl + path, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  return page;
}
const titles = page => page.$$eval('#shopProductGrid .shop-product-card h3', els => els.map(e => e.textContent));

const page = await shopPage({ width: 1440, height: 1000 });
const box = (p, sel) => p.locator(sel).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });

await test('solid black page, white text, site header and footer kept', async () => {
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
  assert.equal(await page.locator('.shop-category-tab').first().evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');
  assert.equal(await page.locator('#nav').count(), 1);
  assert.equal(await page.locator('#site-footer').count(), 1);
});
await test('no hero, subtitles, badges, counts, search or sort; SHOP heading only for screen readers on desktop', async () => {
  assert.equal(await page.locator('.shop-hero, .shop-heading, .shop-signature, .shop-badge, .shop-category-count, .shop-quick-add, #shopSearch, #shopSort, #shopFormatFilter').count(), 0);
  assert.equal((await page.locator('#shopHeroTitle').textContent()).trim(), 'SHOP');
  assert.ok((await box(page, '#shopHeroTitle')).w <= 1, 'visually hidden on desktop');
});
await test('category row: centred plain text with faint separators, 40px under the header', async () => {
  const labels = await page.locator('.shop-category-tab').allInnerTexts();
  assert.deepEqual(labels.map(t => t.toUpperCase()), ['ALL', 'DIGITAL STUDIES', 'BOOKS', 'APPAREL'], 'no Workbooks (only a draft) or Accessories');
  assert.equal(await page.locator('.shop-category-sep').count(), 3);
  assert.equal(await page.locator('.shop-category-sep').first().evaluate(el => getComputedStyle(el).opacity), '0.2');
  const nav = await box(page, '#nav'), row = await box(page, '.shop-category-tabs');
  assert.equal(row.y - (nav.y + nav.h), 40);
  assert.equal(await page.locator('.shop-category-tab').first().evaluate(el => getComputedStyle(el).fontSize + ' ' + getComputedStyle(el).fontWeight), '16px 300');
  assert.equal(await page.locator('.shop-category-tab.active').getAttribute('aria-pressed'), 'true');
});
await test('grid: 3 columns, 4vw margins, 3vw × 2vw gaps, square images, 20px under the categories', async () => {
  assert.deepEqual((await titles(page)).sort(), ['Alpha Study', 'Beta Audio Teaching', 'Delta Cap', 'Gamma Book']);
  const g = await page.locator('#shopProductGrid').evaluate(el => ({ cols: getComputedStyle(el).gridTemplateColumns.split(' ').length, gap: getComputedStyle(el).gap }));
  assert.equal(g.cols, 3); assert.equal(g.gap, '43.2px 28.8px');
  const img = await box(page, '.shop-product-image'), row = await box(page, '.shop-category-tabs');
  assert.equal(img.x, 58); assert.equal(img.w, img.h); assert.equal(img.w, 422);
  assert.equal(img.y - (row.y + row.h), 20);
});
await test('under each image: name (light, ~14px) then price (16px, 8px below); Sold Out / Coming Soon to the right of the name', async () => {
  const card = page.locator('[data-product-id="study-a"]');
  assert.equal(await card.locator('h3').evaluate(el => getComputedStyle(el).fontSize + ' ' + getComputedStyle(el).fontWeight), '14.27px 300');
  assert.equal(await card.locator('.shop-product-price').evaluate(el => getComputedStyle(el).fontSize + ' ' + getComputedStyle(el).marginTop), '16px 8px');
  assert.match(await card.locator('.shop-product-price').innerText(), /\$24\.00/);
  assert.match(await page.locator('[data-product-id="hat-d"] .shop-product-mark').innerText(), /Sold Out/);
  assert.match(await page.locator('[data-product-id="study-b"] .shop-product-mark').innerText(), /Coming Soon/);
  const t = await box(page, '[data-product-id="hat-d"] h3'), m = await box(page, '[data-product-id="hat-d"] .shop-product-mark');
  assert.ok(m.x > t.x + t.w && Math.abs(m.y - t.y) < 4, 'mark sits on the name line, to the right');
  assert.equal(await page.locator('[data-product-id="study-a"] .shop-product-category, [data-product-id="study-a"] .shop-product-type').count(), 0);
});
await test('hover: second photo fades in and a black QUICK VIEW box appears near the bottom of the image', async () => {
  const card = page.locator('[data-product-id="study-a"]');
  await card.hover(); await page.waitForTimeout(450);
  assert.equal(await card.locator('.shop-product-image-alt').evaluate(el => getComputedStyle(el).opacity), '1');
  const qv = card.locator('.shop-quick-view-trigger');
  assert.equal(await qv.evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await qv.evaluate(el => getComputedStyle(el).backgroundColor + ' ' + getComputedStyle(el).textTransform), 'rgb(0, 0, 0) uppercase');
  const b = await box(page, '[data-product-id="study-a"] .shop-quick-view-trigger'), img = await box(page, '[data-product-id="study-a"] .shop-product-image');
  assert.ok(Math.abs(img.y + img.h - (b.y + b.h) - 12) <= 1, '12px above the image bottom');
  assert.equal(await card.locator('.shop-product-image').evaluate(el => getComputedStyle(el).transform), 'none', 'no zoom');
});
await test('filtering by category; the phone dropdown filters the same way', async () => {
  await page.locator('.shop-category-tab', { hasText: /Books/i }).click();
  assert.deepEqual(await titles(page), ['Gamma Book']);
  assert.match(await page.locator('#shopResultCount').innerText(), /1 product/i);
  await page.locator('.shop-category-tab', { hasText: /Digital Studies/i }).click();
  assert.deepEqual((await titles(page)).sort(), ['Alpha Study', 'Beta Audio Teaching'], 'Digital Studies includes audio teachings');
  await page.locator('.shop-category-tab', { hasText: /^All$/i }).click();
  assert.equal((await titles(page)).length, 4);
});
await test('category deep link (?category=books) opens that category', async () => {
  const p2 = await shopPage({ width: 1440, height: 1000 }, '/shop/?category=books');
  assert.deepEqual(await titles(p2), ['Gamma Book']);
  assert.match(await p2.locator('.shop-category-tab.active').innerText(), /BOOKS/i);
  await p2.context().close();
});
await test('Quick View: light overlay, black panel with thumbnails, title, price, Add To Cart, View Full Item; arrows step; Escape closes', async () => {
  await page.locator('[data-product-id="study-a"]').hover();
  await page.locator('[data-quick-view="study-a"]').click();
  await page.locator('#shopQuickViewDialog[open]').waitFor();
  assert.match(await page.locator('#shopQuickViewTitle').innerText(), /Alpha Study/);
  assert.equal(await page.locator('#shopQuickViewDialog').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(255, 255, 255, 0.96)');
  assert.equal(await page.locator('.shop-quick-panel').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
  assert.equal(await page.locator('.shop-quick-gallery .shop-gallery-thumb').count(), 2);
  await page.locator('.shop-quick-gallery .shop-gallery-thumb').nth(1).click();
  assert.match(await page.locator('#shopQuickMain').evaluate(el => el.style.backgroundImage), /booking\.png/);
  assert.equal(await page.locator('#shopQuickViewContent [data-add-to-cart="study-a"]').count(), 1);
  assert.match(await page.locator('#shopQuickViewContent .shop-text-link').innerText(), /^View Full Item$/);
  await page.locator('.shop-quick-next').click();
  assert.doesNotMatch(await page.locator('#shopQuickViewTitle').innerText(), /Alpha Study/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#shopQuickViewDialog').evaluate(d => d.open), false);
});
await test('keyboard: Tab from a card image reaches its Quick View button, with a visible focus ring', async () => {
  await page.mouse.move(0, 0);
  await page.locator('[data-product-id="study-a"] .shop-product-image').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.quickView || ''), 'study-a');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-product-id="study-a"] .shop-quick-view-trigger').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
});
await test('adding shows "Added to cart!" with View Cart / Checkout; View Cart opens the Shopping Cart', async () => {
  await page.locator('[data-product-id="book-c"]').hover();
  await page.locator('[data-quick-view="book-c"]').click();
  await page.locator('#shopQuickViewContent [data-add-to-cart="book-c"]').click();
  await page.locator('#shopAddedPopover:not([hidden])').waitFor();
  assert.equal(await page.locator('#shopQuickViewDialog').evaluate(d => d.open), false);
  assert.match(await page.locator('#shopAddedPopover').innerText(), /Added to cart!/);
  assert.match(await page.locator('#shopAddedLine').innerText(), /Gamma Book[\s\S]*1x[\s\S]*\$32\.00/);
  assert.match(await page.locator('#shopAddedViewCart').innerText(), /View Cart \(1\)/);
  await page.locator('#shopAddedViewCart').click();
  await page.locator('#shopCartDialog.open').waitFor();
  assert.equal(await page.locator('#shopAddedPopover').isHidden(), true);
});
await test('Shopping Cart: line with image, name, − qty +, price, ×; subtotal then checkout; header stays visible', async () => {
  assert.equal((await page.locator('#shopCartTitle').innerText()).trim(), 'Shopping Cart');
  const cartBox = await box(page, '#shopCartDialog'), nav = await box(page, '#nav');
  assert.equal(cartBox.y, nav.h, 'sits under the site header');
  assert.equal(cartBox.w, 1440);
  assert.match(await page.locator('#shopCartSubtotal').innerText(), /\$32\.00/);
  await page.locator('#shopCartDialog [data-cart-increment]').click();
  assert.match(await page.locator('#shopCartSubtotal').innerText(), /\$64\.00/);
  await page.locator('#shopCartDialog [data-cart-decrement]').click();
  assert.match(await page.locator('#shopCartSubtotal').innerText(), /\$32\.00/);
  const sub = await box(page, '#shopCartSubtotal'), btn = await box(page, '#shopCheckoutBtn');
  assert.ok(sub.y < btn.y, 'subtotal above checkout');
  assert.equal(await page.locator('#shopCheckoutBtn').evaluate(el => getComputedStyle(el).borderRadius), '10px');
  await page.locator('#shopCartDialog [data-cart-remove]').click();
  assert.match(await page.locator('#shopCartSubtotal').innerText(), /\$0\.00/);
  assert.match(await page.locator('#shopCartItems').innerText(), /nothing in your shopping cart/i);
  await page.locator('#shopCartClose').click();
  assert.equal(await page.locator('#shopCartDialog').evaluate(el => getComputedStyle(el).visibility), 'hidden');
});
await test('sold-out and coming-soon items can’t be added', async () => {
  for(const id of ['hat-d', 'study-b']){
    await page.locator(`[data-product-id="${id}"]`).hover();
    await page.locator(`[data-quick-view="${id}"]`).click();
    await page.locator('#shopQuickViewDialog[open]').waitFor();
    assert.equal(await page.locator('#shopQuickViewContent .shop-primary-action').isDisabled(), true, id);
    await page.keyboard.press('Escape');
  }
});
await test('no gold anywhere on the Shop page', async () => {
  const gold = await page.evaluate(() => [...document.querySelectorAll('main *')].filter(el => { const s = getComputedStyle(el); return [s.color, s.backgroundColor].some(c => ['rgb(166, 149, 118)', 'rgb(145, 125, 101)'].includes(c)); }).length);
  assert.equal(gold, 0);
});
await test('tablet (900px): 3 columns of 264px with 4vw margins; phone (390px): SHOP heading, Categories dropdown, 1 column', async () => {
  const t = await shopPage({ width: 900, height: 1000 });
  assert.equal(await t.locator('#shopProductGrid').evaluate(el => getComputedStyle(el).gridTemplateColumns), '264px 264px 264px');
  assert.ok(await t.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  await t.context().close();
  const p = await shopPage({ width: 390, height: 844 });
  const h = await box(p, '#shopHeroTitle');
  assert.equal(h.x, 23); assert.ok(h.w > 50);
  assert.equal(await p.locator('#shopHeroTitle').evaluate(el => getComputedStyle(el).fontSize), '31px');
  assert.equal(await p.locator('.shop-category-tabs').isVisible(), false);
  assert.equal(await p.locator('#shopCategoryFilter').isVisible(), true);
  await p.selectOption('#shopCategoryFilter', 'books');
  assert.deepEqual(await titles(p), ['Gamma Book']);
  await p.selectOption('#shopCategoryFilter', 'all');
  assert.equal(await p.locator('#shopProductGrid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
  assert.equal((await box(p, '.shop-product-image')).w, 343);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  await p.context().close();
});

// ---- product page ----
const detail = await shopPage({ width: 1440, height: 1000 }, '/shop/product.html?id=study-a');
await test('product page: SHOP › name breadcrumb, thumbnails + 3:4 image, large light title, small price, description, white rounded Add To Cart', async () => {
  assert.equal(await detail.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
  assert.match(await detail.locator('.shop-detail-breadcrumb').innerText(), /^SHOP\s*›\s*Alpha Study$/);
  assert.match(await detail.locator('.shop-detail-info h1').innerText(), /Alpha Study/);
  assert.equal(await detail.locator('.shop-detail-info h1').evaluate(el => getComputedStyle(el).fontWeight), '300');
  assert.match(await detail.locator('.shop-detail-priceline').innerText(), /\$24\.00/);
  assert.match(await detail.locator('.shop-detail-description').innerText(), /Sample\./);
  const add = detail.locator('.shop-detail-info [data-add-to-cart="study-a"]');
  assert.equal(await add.count(), 1);
  assert.equal(await add.evaluate(el => [getComputedStyle(el).borderRadius, getComputedStyle(el).backgroundColor, getComputedStyle(el).height].join(' ')), '10px rgb(255, 255, 255) 55px');
  const main = await box(detail, '#shopGalleryMain');
  assert.ok(Math.abs(main.w / main.h - 0.75) < 0.01, 'image is 3:4');
  assert.equal(await detail.locator('.shop-detail-layout').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
  assert.equal(await detail.locator('.shop-accordion, .shop-related, .shop-detail-format, .shop-badge').count(), 0);
  const info = await box(detail, '.shop-detail-info'), gal = await box(detail, '.shop-detail-gallery');
  assert.equal(info.y, gal.y, 'image lines up with the details');
});
await test('product page thumbnails (a column to the left) switch the main image', async () => {
  const thumbs = detail.locator('.shop-detail-gallery .shop-gallery-thumb');
  assert.equal(await thumbs.count(), 2);
  const t = await box(detail, '.shop-detail-gallery .shop-gallery-thumb'), main = await box(detail, '#shopGalleryMain');
  assert.ok(t.x < main.x && t.w === 50);
  await thumbs.nth(1).click();
  assert.match(await detail.locator('#shopGalleryMain').evaluate(el => el.style.backgroundImage), /booking\.png/);
  assert.equal(await thumbs.nth(1).evaluate(el => el.classList.contains('active')), true);
});
await test('Add To Cart on the product page shows the Added box', async () => {
  await detail.locator('.shop-detail-info [data-add-to-cart="study-a"]').click();
  await detail.locator('#shopAddedPopover:not([hidden])').waitFor();
  assert.match(await detail.locator('#shopAddedLine').innerText(), /Alpha Study/);
  await detail.keyboard.press('Escape');
  assert.equal(await detail.locator('#shopAddedPopover').isHidden(), true);
});
await test('product page stacks to one column on phone without sideways scrolling', async () => {
  const p = await shopPage({ width: 390, height: 844 }, '/shop/product.html?id=study-a');
  assert.equal(await p.locator('.shop-detail-layout').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
  assert.equal(await p.locator('.shop-detail-info h1').evaluate(el => getComputedStyle(el).fontSize), '31px');
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
  await p.context().close();
});
await test('a draft product page says it is not available', async () => {
  const p = await shopPage({ width: 1440, height: 900 }, '/shop/product.html?id=draft-e');
  assert.match(await p.locator('#shopProductDetail').innerText(), /not available/i);
  await p.context().close();
});
await test('no page errors', async () => assert.deepEqual([...new Set(errors)], []));
await browser.close();
console.log(results.join('\n'));
const failed = results.filter(r => r.startsWith('FAIL')).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
