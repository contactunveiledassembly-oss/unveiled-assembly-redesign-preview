// One-on-One: a blocked date can't be booked (Preview / DEMO_MODE).
//   python3 -m http.server 8080 &  node tests/booking-blocked-date.mjs
// Pages in one browser context share the Preview's storage, which stands
// in for the live database. The live rule (members can't create a
// booking on a blocked date) is checked in tests/booking-blocks-emulator.mjs.
import { chromium } from '/Users/yaunahlove/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { BASE_URL, MEMBER_EMAIL, signIn, openBookingDetails, submitBooking, waitForBookingConfirmed } from './helpers/discount-flow.mjs';

const BLOCKS = 'ua_preview_blocked_dates_v1';
const BOOKINGS = 'ua_preview_bookings_v1';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
const results = [];
async function test(name, fn){ try { await fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ' — ' + e.message.split('\n')[0]); } }
const selectedDate = () => page.inputValue('#bookingDate');
const setBlocked = (date, on) => page.evaluate(([k, d, on]) => {
  const list = JSON.parse(localStorage.getItem(k) || '[]').filter(x => x !== d);
  if(on) list.push(d);
  localStorage.setItem(k, JSON.stringify(list.sort()));
}, [BLOCKS, date, on]);
const bookingsOn = date => page.evaluate(([k, d]) => JSON.parse(localStorage.getItem(k) || '[]').filter(b => b.date === d && !['declined', 'cancelled'].includes(b.status)).length, [BOOKINGS, date]);

await page.goto(BASE_URL + '/one-on-one.html', { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await signIn(page, MEMBER_EMAIL);

let date;
await test('a date blocked after the visitor opened the form is refused at submit; nothing is booked', async () => {
  await openBookingDetails(page);
  date = await selectedDate();
  const before = await bookingsOn(date);
  await setBlocked(date, true);   // the owner blocks it elsewhere and saves
  await submitBooking(page);
  await page.waitForFunction(() => /no longer available/i.test(document.getElementById('bookingStatus').textContent), null, { timeout: 10000 });
  assert.equal(await page.locator('#bookingConfirmId').textContent(), '');
  assert.equal(await bookingsOn(date), before, 'no booking saved');
});
await test('the public calendar then shows no times for the blocked date', async () => {
  await page.goto(BASE_URL + '/one-on-one.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#bookingCalendarGrid', { state: 'attached' });
  const btn = page.locator(`#bookingCalendarGrid [data-calendar-date="${date}"]`);
  for(let i = 0; i < 3 && await btn.count() === 0; i++) await page.locator('#bookingCalendarNext').click();
  if(!(await btn.isDisabled())){
    await btn.click();
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#bookingTimeButtons .booking-time-btn').count(), 0, 'no times offered');
  }
});
await test('after unblocking, the same date can be requested again (pending, for the owner)', async () => {
  await setBlocked(date, false);
  await page.evaluate(() => localStorage.removeItem('lastBookingSubmit'));
  await openBookingDetails(page);
  assert.equal(await selectedDate(), date);
  await submitBooking(page);
  await waitForBookingConfirmed(page);
  const saved = await page.evaluate(([k, d]) => JSON.parse(localStorage.getItem(k) || '[]').filter(b => b.date === d).map(b => b.status), [BOOKINGS, date]);
  assert.ok(saved.includes('pending'), 'saved as pending: ' + saved.join(','));
});
await test('no page errors', async () => { assert.deepEqual(errors, []); });

console.log(results.join('\n'));
const failed = results.filter(r => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await browser.close();
process.exit(failed ? 1 : 0);
