// One-on-One bookings vs blocked dates — security rules against the
// Firebase emulators (no real project, members or bookings).
//
//   firebase emulators:exec --project demo-unveiledassembly \
//     --only auth,firestore,storage,functions "node tests/booking-blocks-emulator.mjs"
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-unveiledassembly';
const AUTH = 'http://127.0.0.1:9099';
const FS = `http://127.0.0.1:8180/v1/projects/${PROJECT}/databases/(default)/documents`;
initializeApp({ projectId: PROJECT });
const db = getFirestore();

const results = [];
async function test(name, fn){
  try { await fn(); results.push('PASS ' + name); }
  catch (err) { results.push('FAIL ' + name + ' — ' + (err && err.message ? err.message.split('\n')[0] : err)); }
}
async function user(email, role, uid){
  await getAuth().createUser({ uid, email, password: 'Password123' });
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Password123', returnSecureToken: true }) });
  const j = await r.json();
  await db.doc('users/' + uid).set({ email, role, name: email.split('@')[0] });
  return { uid, token: j.idToken, email };
}
const val = v => v === null ? { nullValue: null } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) };
const fields = obj => ({ fields: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, val(v)])) });
async function fsReq(method, path, token, body){
  const r = await fetch(`${FS}/${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return r.status;
}
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const booking = (member, date, extra = {}) => fields({ name: 'Test Member', email: member.email, sessionType: 'oneonone-30', date, time: '10:00', status: 'pending', uid: member.uid, ...extra });

const owner = await user('owner@example.com', 'admin', 'owner-1');
const m = await user('m@example.com', 'member', 'member-m');
const blocked = day(10), open = day(11);
await db.doc('blockouts/' + blocked).set({ date: blocked });

await test('a member can request an open date (still pending, for the owner to review)', async () => {
  assert.equal(await fsReq('POST', 'bookings', m.token, booking(m, open)), 200);
});
await test('a member cannot book a blocked date, even by going around the page', async () => {
  assert.equal(await fsReq('POST', 'bookings', m.token, booking(m, blocked)), 403);
});
await test('a member cannot create a booking that is already confirmed or paid', async () => {
  assert.equal(await fsReq('POST', 'bookings', m.token, booking(m, open, { status: 'confirmed' })), 403);
  assert.equal(await fsReq('POST', 'bookings', m.token, booking(m, open, { amountPaid: 50 })), 403);
});
await test('the owner can still add a booking on a blocked date (manual override)', async () => {
  assert.equal(await fsReq('POST', 'bookings', owner.token, booking(m, blocked, { status: 'confirmed' })), 200);
});
await test('after the owner unblocks the date, members can request it again', async () => {
  await db.doc('blockouts/' + blocked).delete();
  assert.equal(await fsReq('POST', 'bookings', m.token, booking(m, blocked)), 200);
});
await test('members cannot block or unblock dates themselves', async () => {
  assert.equal(await fsReq('PATCH', 'blockouts/' + day(12), m.token, fields({ date: day(12) })), 403);
});

console.log(results.join('\n'));
const failed = results.filter(r => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
