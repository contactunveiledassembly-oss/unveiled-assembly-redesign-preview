// Teachings platform — server function + security rules against the
// Firebase emulators (no real project, Stripe, members or classes).
//
//   firebase emulators:exec --project demo-unveiledassembly \
//     --only auth,firestore,storage,functions "node tests/teachings-emulator.mjs"
//
// Needs the same local-only functions/.secret.local and .env.local as
// tests/digital-downloads-emulator.mjs (never real keys).
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-unveiledassembly';
const AUTH = 'http://127.0.0.1:9099';
const FS = `http://127.0.0.1:8180/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const RETURN = 'https://unveiledassembly--stripe-sandbox-abc123.web.app/teachings.html';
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
async function callFn(name, data, token){
  const r = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ data }) });
  const j = await r.json();
  return j.error ? { error: j.error.status, message: j.error.message } : j.result;
}
const val = v => v === null ? { nullValue: null } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) };
const fields = obj => ({ fields: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, val(v)])) });
async function fsReq(method, path, token, body){
  const r = await fetch(`${FS}/${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return r.status;
}
// Dates relative to "now" so the policy checks are deterministic.
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const base = { title: 'Test Teaching', status: 'registration-open', timeZone: 'America/New_York', startTime: '19:00', isFree: true, price: 0 };
async function teaching(id, extra){ await db.doc('teachings/' + id).set({ ...base, title: id, ...extra }); }
const join = (member, teachingId) => callFn('joinTeaching', { teachingId, firstName: 'Test', lastName: 'Member' }, member.token);
const enrolled = async (teachingId, uid) => (await db.doc(`classEnrollments/${teachingId}_${uid}`).get()).exists;

// ---- setup (all fictional, emulator-only) ----
const owner = await user('owner@example.com', 'admin', 'owner-1');
const a = await user('a@example.com', 'member', 'member-a');
const b = await user('b@example.com', 'member', 'member-b');
const c = await user('c@example.com', 'member', 'member-c');
await teaching('free-class', { kind: 'class', date: day(10) });
await teaching('paid-class', { kind: 'class', date: day(10), isFree: false, price: 25 });
await teaching('draft-class', { kind: 'class', date: day(10), status: 'draft' });
await teaching('closed-class', { kind: 'class', date: day(10), status: 'published' });
await teaching('deadline-class', { kind: 'class', date: day(10), registration: { deadline: new Date(Date.now() - 3600000).toISOString() } });
await teaching('one-seat', { kind: 'class', date: day(10), unlimitedCapacity: false, capacity: 1 });
await teaching('one-seat-no-waitlist', { kind: 'class', date: day(10), unlimitedCapacity: false, capacity: 1, registration: { waitlist: false } });
const startedSessions = [{ id: 's1', date: day(-7), startTime: '19:00' }, { id: 's2', date: day(7), startTime: '19:00' }];
await teaching('series-no-late', { kind: 'series', sessions: startedSessions });
await teaching('series-late-ok', { kind: 'series', sessions: startedSessions, registration: { lateJoin: true } });
await teaching('group-auto', { kind: 'group', recurrence: { frequency: 'weekly', startDate: day(-30), startTime: '19:00' } });
await teaching('group-approval', { kind: 'group', recurrence: { frequency: 'monthly', startDate: day(-30), startTime: '19:00' }, registration: { approval: 'approval' } });
await teaching('group-paid', { kind: 'group', recurrence: { frequency: 'weekly', startDate: day(-30), startTime: '19:00' }, isFree: false, price: 10 });
await db.doc('teachingZoomInfo/free-class').set({ zoomUrl: 'https://example.com/private-meeting', sessionLinks: { main: 'https://example.com/private-session' } });
await db.doc('classroomContent/free-class/items/note-1').set({ title: 'Members-only note', body: 'For registered members', releaseMode: 'immediate' });

// ---- joinTeaching ----
await test('signed-out visitors cannot register', async () => {
  assert.equal((await callFn('joinTeaching', { teachingId: 'free-class', firstName: 'X', lastName: 'Y' })).error, 'UNAUTHENTICATED');
});
await test('free individual class: registers and unlocks the classroom', async () => {
  const r = await join(a, 'free-class');
  assert.equal(r.status, 'confirmed'); assert.ok(r.confirmationId.startsWith('UA-T'));
  assert.ok(await enrolled('free-class', a.uid));
});
await test('registering twice returns the existing registration (no duplicate)', async () => {
  const r = await join(a, 'free-class');
  assert.equal(r.existing, true);
  const regs = await db.collection('teachingRegistrations').where('teachingId', '==', 'free-class').where('uid', '==', a.uid).get();
  assert.equal(regs.size, 1);
});
await test('paid teachings cannot be joined for free', async () => {
  const r = await join(a, 'paid-class'); assert.equal(r.error, 'FAILED_PRECONDITION'); assert.match(r.message, /registration fee/);
  const g = await join(a, 'group-paid'); assert.equal(g.error, 'FAILED_PRECONDITION');
});
await test('draft teachings are invisible; unopened ones are refused', async () => {
  assert.equal((await join(a, 'draft-class')).error, 'NOT_FOUND');
  assert.match((await join(a, 'closed-class')).message, /not open yet/);
});
await test('registration deadline is enforced on the server', async () => {
  const r = await join(a, 'deadline-class'); assert.equal(r.error, 'FAILED_PRECONDITION'); assert.match(r.message, /Registration closed/);
});
await test('teaching series: late registration disabled', async () => {
  const r = await join(a, 'series-no-late'); assert.match(r.message, /Series in progress/);
  assert.equal(await enrolled('series-no-late', a.uid), false);
});
await test('teaching series: late registration allowed — one registration covers the series', async () => {
  const r = await join(a, 'series-late-ok'); assert.equal(r.status, 'confirmed');
  assert.ok(await enrolled('series-late-ok', a.uid));
});
await test('study group: automatic membership', async () => {
  const r = await join(b, 'group-auto'); assert.equal(r.status, 'confirmed'); assert.ok(await enrolled('group-auto', b.uid));
});
await test('study group: owner approval leaves the request pending with no access', async () => {
  const r = await join(b, 'group-approval'); assert.equal(r.status, 'pending_approval');
  assert.equal(await enrolled('group-approval', b.uid), false);
});
await test('capacity: last seat taken → next person is sent to the waitlist', async () => {
  assert.equal((await join(a, 'one-seat')).status, 'confirmed');
  const r = await join(b, 'one-seat'); assert.equal(r.error, 'RESOURCE_EXHAUSTED'); assert.match(r.message, /waitlist/);
});
await test('capacity: full with the waitlist turned off is simply closed', async () => {
  assert.equal((await join(a, 'one-seat-no-waitlist')).status, 'confirmed');
  const r = await join(b, 'one-seat-no-waitlist'); assert.equal(r.error, 'FAILED_PRECONDITION'); assert.match(r.message, /Full/);
});
await test('two members racing for one seat: only one gets it', async () => {
  await teaching('race-seat', { kind: 'class', date: day(10), unlimitedCapacity: false, capacity: 1, registration: { waitlist: false } });
  const [r1, r2] = await Promise.all([join(b, 'race-seat'), join(c, 'race-seat')]);
  const wins = [r1, r2].filter(r => r.status === 'confirmed').length;
  assert.equal(wins, 1);
  const count = (await db.collection('classEnrollments').where('teachingId', '==', 'race-seat').get()).size;
  assert.equal(count, 1);
});

// ---- paid path applies the same rules before any Stripe call ----
// (member-b is a sandbox tester in functions/.env.local; everyone else
//  is already refused by the payments-off gate before these checks.)
await test('payments-off gate still refuses non-testers', async () => {
  const reg = db.collection('teachingRegistrations').doc();
  await reg.set({ teachingId: 'paid-class', uid: c.uid, firstName: 'C', lastName: 'M', email: c.email, status: 'pending_payment' });
  const r = await callFn('createCheckoutSession', { kind: 'teaching', id: reg.id, returnUrl: RETURN }, c.token);
  assert.match(r.message, /coming soon/);
});
await test('paid checkout refuses a class whose deadline has passed', async () => {
  await teaching('paid-deadline', { kind: 'class', date: day(10), isFree: false, price: 25, registration: { deadline: new Date(Date.now() - 3600000).toISOString() } });
  const reg = db.collection('teachingRegistrations').doc();
  await reg.set({ teachingId: 'paid-deadline', uid: b.uid, firstName: 'B', lastName: 'M', email: b.email, status: 'pending_payment' });
  const r = await callFn('createCheckoutSession', { kind: 'teaching', id: reg.id, returnUrl: RETURN }, b.token);
  assert.equal(r.error, 'FAILED_PRECONDITION'); assert.match(r.message, /Registration closed/);
});
await test('paid checkout refuses a full class (waitlist instead)', async () => {
  await teaching('paid-full', { kind: 'class', date: day(10), isFree: false, price: 25, unlimitedCapacity: false, capacity: 1 });
  await db.doc('classEnrollments/paid-full_member-a').set({ memberUid: a.uid, teachingId: 'paid-full', status: 'confirmed' });
  const reg = db.collection('teachingRegistrations').doc();
  await reg.set({ teachingId: 'paid-full', uid: b.uid, firstName: 'B', lastName: 'M', email: b.email, status: 'pending_payment' });
  const r = await callFn('createCheckoutSession', { kind: 'teaching', id: reg.id, returnUrl: RETURN }, b.token);
  assert.equal(r.error, 'FAILED_PRECONDITION'); assert.match(r.message, /full/);
});

// ---- security rules ----
await test('members cannot grant themselves access (classEnrollments is server/owner-only)', async () => {
  const status = await fsReq('PATCH', `classEnrollments/paid-class_${c.uid}`, c.token, fields({ memberUid: c.uid, teachingId: 'paid-class', status: 'confirmed' }));
  assert.equal(status, 403);
});
await test('members cannot create a confirmed registration directly', async () => {
  const bad = await fsReq('POST', 'teachingRegistrations', c.token, fields({ teachingId: 'paid-class', firstName: 'C', lastName: 'M', email: c.email, status: 'confirmed', uid: c.uid }));
  assert.equal(bad, 403);
  const okStatus = await fsReq('POST', 'teachingRegistrations', c.token, fields({ teachingId: 'paid-class', firstName: 'C', lastName: 'M', email: c.email, status: 'pending_payment', uid: c.uid }));
  assert.equal(okStatus, 200);
});
await test('members cannot approve their own membership request', async () => {
  const pending = await db.collection('teachingRegistrations').where('teachingId', '==', 'group-approval').where('uid', '==', b.uid).get();
  const status = await fsReq('PATCH', `teachingRegistrations/${pending.docs[0].id}?updateMask.fieldPaths=status`, b.token, fields({ status: 'confirmed' }));
  assert.equal(status, 403);
});
await test('owner approval grants access', async () => {
  const pending = await db.collection('teachingRegistrations').where('teachingId', '==', 'group-approval').where('uid', '==', b.uid).get();
  assert.equal(await fsReq('PATCH', `teachingRegistrations/${pending.docs[0].id}?updateMask.fieldPaths=status`, owner.token, fields({ status: 'confirmed' })), 200);
  assert.equal(await fsReq('PATCH', `classEnrollments/group-approval_${b.uid}`, owner.token, fields({ memberUid: b.uid, teachingId: 'group-approval', status: 'confirmed' })), 200);
});
await test('private meeting links: enrolled member yes, others and visitors no', async () => {
  assert.equal(await fsReq('GET', 'teachingZoomInfo/free-class', a.token), 200);
  assert.equal(await fsReq('GET', 'teachingZoomInfo/free-class', c.token), 403);
  assert.equal(await fsReq('GET', 'teachingZoomInfo/free-class'), 403);
});
await test('classroom materials: enrolled member yes, others no', async () => {
  assert.equal(await fsReq('GET', 'classroomContent/free-class/items/note-1', a.token), 200);
  assert.equal(await fsReq('GET', 'classroomContent/free-class/items/note-1', c.token), 403);
});
await test('a member cannot read someone else’s registration', async () => {
  const theirs = await db.collection('teachingRegistrations').where('uid', '==', a.uid).limit(1).get();
  assert.equal(await fsReq('GET', `teachingRegistrations/${theirs.docs[0].id}`, c.token), 403);
});
await test('public teaching info is readable without signing in; drafts are not', async () => {
  assert.equal(await fsReq('GET', 'teachings/free-class'), 200);
  assert.equal(await fsReq('GET', 'teachings/draft-class'), 403);
});

// ---- getClassroom: protected materials, links and announcements ----
await db.doc('classroomContent/free-class/items/later').set({ kind: 'note', title: 'Released later', body: 'x', releaseMode: 'fixed-datetime', releaseAt: new Date(Date.now() + 86400000) });
await db.doc('classroomContent/free-class/items/rec-1').set({ kind: 'recording', title: 'Session recording', url: 'https://example.com/rec', sessionId: 'main', releaseMode: 'immediate' });
await db.doc('classAnnouncements/ann-live').set({ teachingId: 'free-class', title: 'Welcome', body: 'Hello', status: 'published', publishAt: new Date(Date.now() - 60000) });
await db.doc('classAnnouncements/ann-draft').set({ teachingId: 'free-class', title: 'Draft', body: 'Not yet', status: 'draft', publishAt: new Date() });
await test('enrolled member gets released materials, published announcements and private links', async () => {
  const r = await callFn('getClassroom', { teachingId: 'free-class' }, a.token);
  assert.ok(!r.error, r.message);
  const ids = r.items.map(x => x.id).sort();
  assert.deepEqual(ids, ['note-1', 'rec-1']);
  assert.deepEqual(r.announcements.map(x => x.id), ['ann-live']);
  assert.equal(r.links.sessionLinks.main, 'https://example.com/private-session');
  assert.equal(r.items.find(x => x.id === 'rec-1').sessionId, 'main');
});
await test('non-member, pending request and signed-out visitor get nothing', async () => {
  assert.equal((await callFn('getClassroom', { teachingId: 'free-class' }, c.token)).error, 'PERMISSION_DENIED');
  assert.equal((await callFn('getClassroom', { teachingId: 'group-approval' }, c.token)).error, 'PERMISSION_DENIED');
  assert.equal((await callFn('getClassroom', { teachingId: 'free-class' })).error, 'UNAUTHENTICATED');
});
await test('owner sees everything, including scheduled items', async () => {
  const r = await callFn('getClassroom', { teachingId: 'free-class' }, owner.token);
  assert.ok(r.items.some(x => x.id === 'later')); assert.ok(r.announcements.some(x => x.id === 'ann-draft'));
});
await test('a suspended (disputed) enrollment loses classroom access', async () => {
  await db.doc('classEnrollments/free-class_member-a').update({ status: 'suspended' });
  assert.equal((await callFn('getClassroom', { teachingId: 'free-class' }, a.token)).error, 'PERMISSION_DENIED');
  await db.doc('classEnrollments/free-class_member-a').update({ status: 'confirmed' });
});
await test('member questions: enrolled member can ask; only they and the owner can read it', async () => {
  const qDoc = fields({ teachingId: 'free-class', uid: a.uid, question: 'When is the next session?', status: 'pending' });
  const r = await fetch(`${FS}/classQuestions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + a.token }, body: JSON.stringify(qDoc) });
  assert.equal(r.status, 200);
  const id = (await r.json()).name.split('/').pop();
  assert.equal(await fsReq('GET', 'classQuestions/' + id, a.token), 200);
  assert.equal(await fsReq('GET', 'classQuestions/' + id, c.token), 403);
  assert.equal(await fsReq('GET', 'classQuestions/' + id, owner.token), 200);
  assert.equal(await fsReq('POST', 'classQuestions', c.token, fields({ teachingId: 'free-class', uid: c.uid, question: 'x', status: 'pending' })), 403);
});

// ---- seat counts, leaving a group, rejoining ----
const seats = async id => (await db.doc('teachings/' + id).get()).data().seatsTaken;
await test('public seat count follows free joins', async () => {
  await teaching('count-group', { kind: 'group', recurrence: { frequency: 'weekly', startDate: day(-7), startTime: '19:00' }, unlimitedCapacity: false, capacity: 5 });
  await join(a, 'count-group'); await join(b, 'count-group');
  assert.equal(await seats('count-group'), 2);
});
await test('leaving a group: access ends, seat freed, history kept, no refund', async () => {
  const r = await callFn('leaveTeaching', { teachingId: 'count-group' }, b.token);
  assert.equal(r.status, 'withdrawn'); assert.equal(r.paid, false);
  assert.equal(await enrolled('count-group', b.uid), false);
  assert.equal(await seats('count-group'), 1);
  const regs = await db.collection('teachingRegistrations').where('teachingId', '==', 'count-group').where('uid', '==', b.uid).get();
  const reg = regs.docs[0].data();
  assert.equal(reg.status, 'withdrawn'); assert.equal(reg.statusBeforeWithdrawal, 'confirmed'); assert.equal(reg.refundRequested, false);
});
await test('a member who left can rejoin', async () => {
  assert.equal((await join(b, 'count-group')).status, 'confirmed');
  assert.equal(await seats('count-group'), 2);
});
await test('withdrawing a pending membership request', async () => {
  await teaching('approval-2', { kind: 'group', recurrence: { frequency: 'weekly', startDate: day(-7), startTime: '19:00' }, registration: { approval: 'approval' } });
  assert.equal((await join(c, 'approval-2')).status, 'pending_approval');
  assert.equal((await callFn('leaveTeaching', { teachingId: 'approval-2' }, c.token)).status, 'withdrawn');
});
await test('leaving: non-members and signed-out visitors are refused', async () => {
  assert.equal((await callFn('leaveTeaching', { teachingId: 'count-group' }, c.token)).error, 'NOT_FOUND');
  assert.equal((await callFn('leaveTeaching', { teachingId: 'count-group' })).error, 'UNAUTHENTICATED');
});
await test('paid member leaving is told it is not a refund', async () => {
  await teaching('paid-group', { kind: 'group', recurrence: { frequency: 'weekly', startDate: day(-7), startTime: '19:00' }, isFree: false, price: 10 });
  const reg = db.collection('teachingRegistrations').doc();
  await reg.set({ teachingId: 'paid-group', uid: c.uid, firstName: 'C', lastName: 'M', email: c.email, status: 'confirmed', paymentStatus: 'paid', amountPaid: 10, teachingKind: 'group', teachingTitle: 'Paid Group' });
  await db.doc('classEnrollments/paid-group_' + c.uid).set({ memberUid: c.uid, teachingId: 'paid-group', status: 'confirmed' });
  const r = await callFn('leaveTeaching', { teachingId: 'paid-group' }, c.token);
  assert.equal(r.paid, true);
  const n = await db.collection('memberNotifications').where('uid', '==', c.uid).get();
  assert.ok(n.docs.some(d => /does not issue a refund/.test(d.data().detail)));
  assert.equal((await reg.get()).data().paymentStatus, 'paid', 'payment record untouched');
});
await test('paid checkout refuses someone already registered', async () => {
  await teaching('paid-dupe', { kind: 'class', date: day(10), isFree: false, price: 25 });
  await db.doc('classEnrollments/paid-dupe_member-b').set({ memberUid: b.uid, teachingId: 'paid-dupe', status: 'confirmed' });
  const reg = db.collection('teachingRegistrations').doc();
  await reg.set({ teachingId: 'paid-dupe', uid: b.uid, firstName: 'B', lastName: 'M', email: b.email, status: 'pending_payment' });
  const r = await callFn('createCheckoutSession', { kind: 'teaching', id: reg.id, returnUrl: RETURN }, b.token);
  assert.match(r.message, /already registered/);
});

console.log(results.join('\n'));
const failed = results.filter(r => r.startsWith('FAIL')).length;
console.log((results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
