/* ============================================================
   The Unveiled Assembly — trusted payment server
   Two Cloud Functions, and the ONLY code allowed to move a record to
   "paid":

   - createCheckoutSession (callable): the browser names WHAT it wants
     to pay for (a booking id, a registration id, a cart, a gift
     amount). The price is always recomputed here from Firestore —
     never taken from the browser, which can write any total it likes
     onto its own pending booking — and a Stripe-hosted Checkout page
     is returned for the browser to redirect to.
   - stripeWebhook (HTTPS): Stripe calls this after a payment
     succeeds, fails, expires, or is refunded. The signature is
     verified before anything is read, and only then is the matching
     record marked paid/cancelled/refunded with the Admin SDK.
   - Digital downloads (Shop PDFs): the webhook is also the only thing
     that grants a member a digitalAccess record, and PDFs only leave
     private Cloud Storage through a short-lived, single-use link that
     createDigitalDownloadLink mints after re-checking the member, the
     order, the payment, and the access status.

   Secrets live in Google Secret Manager, never in this repo:
     firebase functions:secrets:set STRIPE_SECRET_KEY
     firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
   ============================================================ */

const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const Stripe = require('stripe');

initializeApp();
const db = getFirestore();

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');

// Checkout may only ever send a customer back to the real site. Matches
// PRODUCTION_HOSTS in app.js — every other host runs in DEMO_MODE and
// never calls this function at all.
// The temporary Firebase Hosting preview channel used for Stripe sandbox
// testing (PROJECT-CONTEXT §32) is allowed alongside the production
// domains. Only valid while these functions hold Stripe test keys —
// remove it before switching to live keys.
const SANDBOX_PREVIEW_ORIGIN = /^https:\/\/unveiledassembly--stripe-sandbox-[a-z0-9]+\.web\.app$/;
const ALLOWED_RETURN_ORIGINS = ['https://theunveiledassembly.com', 'https://www.theunveiledassembly.com', SANDBOX_PREVIEW_ORIGIN];
function originAllowed(origin){
  return ALLOWED_RETURN_ORIGINS.some(allowed => typeof allowed === 'string' ? allowed === origin : allowed.test(origin));
}

// Which site may open Stripe Checkout follows the key that is loaded.
// Test keys: only the private sandbox, and only for the owner and the
// test accounts in SANDBOX_TESTER_UIDS (functions/.env) — so nobody can
// use a public test card to unlock real products from the shared
// database. Live keys: only the public domains; the sandbox is refused.
const PRODUCTION_ORIGINS = ['https://theunveiledassembly.com', 'https://www.theunveiledassembly.com'];
// Local emulator only (FUNCTIONS_EMULATOR is set by the Firebase
// emulator and never in production):
//  - UA_STRIPE_OFFLINE=1 (functions/.env.demo-unveiledassembly) — the
//    automated test suite. Uses a dummy key and never contacts Stripe,
//    even when a real test key is installed in .secret.local.
//  - otherwise the key in .secret.local is used, and it must be a TEST
//    key: a live key is refused outright on the emulator.
//  - UA_EMULATOR_WEBHOOK_SECRET (written for a test-mode run only) is the
//    signing secret of the local Stripe CLI listener.
const IN_EMULATOR = process.env.FUNCTIONS_EMULATOR === 'true';
const OFFLINE_STRIPE = IN_EMULATOR && process.env.UA_STRIPE_OFFLINE === '1';
const OFFLINE_KEY = 'sk_test_offline_emulator_dummy';
const OFFLINE_WEBHOOK_SECRET = 'whsec_local_emulator_test_only';
function stripeKey(){
  if(OFFLINE_STRIPE) return OFFLINE_KEY;
  const key = STRIPE_SECRET_KEY.value();
  if(IN_EMULATOR && !/^(sk|rk)_test_/.test(key)) throw new Error('The local emulator only accepts a Stripe TEST key (sk_test_…). Live keys are refused.');
  return key;
}
function webhookSecret(){
  if(OFFLINE_STRIPE) return OFFLINE_WEBHOOK_SECRET;
  if(IN_EMULATOR && process.env.UA_EMULATOR_WEBHOOK_SECRET) return process.env.UA_EMULATOR_WEBHOOK_SECRET;
  return STRIPE_WEBHOOK_SECRET.value();
}
function stripeLiveMode(){
  return /^(sk|rk)_live_/.test(stripeKey());
}
async function assertCheckoutAllowed(origin, uid){
  if(stripeLiveMode()){
    if(!PRODUCTION_ORIGINS.includes(origin)) throw new HttpsError('failed-precondition', 'Checkout is only available on the ministry website.');
    return;
  }
  const testers = String(process.env.SANDBOX_TESTER_UIDS || '').split(',').map(v => v.trim()).filter(Boolean);
  const tester = !!uid && (testers.includes(uid) || await callerIsOwner(uid));
  if(!SANDBOX_PREVIEW_ORIGIN.test(origin) || !tester) throw new HttpsError('failed-precondition', 'Purchases are coming soon.');
}
const MINISTRY_NAME = 'The Unveiled Assembly';
// Stable label for comparing this Checkout flow in Stripe Workbench.
// The eight-letter suffix keeps it distinct from future integrations.
const STRIPE_INTEGRATION_IDENTIFIER = 'unveiled_checkout_qmvzptrk';
// Stripe's own floor for a USD charge.
const STRIPE_MIN_CENTS = 50;
const DONATION_MAX_CENTS = 1000000;
const SHOP_MAX_LINES = 25;
// Stripe's minimum session lifetime. An abandoned checkout expires after
// this, and the webhook then frees the held time slot.
const CHECKOUT_TTL_SECONDS = 30 * 60;

let stripeClient = null;
function stripe(){
  // Offline: an address nothing listens on, so any API call fails at
  // once, locally — the emulator tests prove what happens when Stripe
  // can't be reached without ever reaching it.
  if(!stripeClient) stripeClient = OFFLINE_STRIPE
    ? new Stripe(OFFLINE_KEY, { host: '127.0.0.1', port: 9, protocol: 'http', maxNetworkRetries: 0, timeout: 2000 })
    : new Stripe(stripeKey());
  return stripeClient;
}

function dollarsToCents(value){ return Math.max(0, Math.round((Number(value) || 0) * 100)); }

// Same normalization + hashing the browser uses (site-management.js) so
// a code typed at checkout maps to the same discountCodes/{hash} doc.
function normalizeCode(value){ return String(value || '').trim().toUpperCase().replace(/\s+/g, ''); }
function hashCode(code){ return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex'); }

function safeReturnUrl(raw){
  let url;
  try { url = new URL(String(raw || '')); } catch (err) { throw new HttpsError('invalid-argument', 'A return address is required.'); }
  if(!originAllowed(url.origin)) throw new HttpsError('permission-denied', 'Checkout is only available on the ministry website.');
  url.hash = '';
  ['checkout', 'kind', 'ref', 'session_id'].forEach(key => url.searchParams.delete(key));
  return url;
}
function returnLink(base, params){
  const url = new URL(base.toString());
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  // Stripe substitutes this placeholder itself, so it must survive unencoded.
  return url.toString().replace('SESSION_ID_PLACEHOLDER', '{CHECKOUT_SESSION_ID}');
}

/* ---------------------------------------------------------------
   Discounts. The browser claims a code and then confirms the claim
   against the booking/registration it created (see claimDiscount /
   confirmDiscountClaim in site-management.js, and the matching
   firestore.rules). A discount is honored here only when that
   confirmed redemption exists for this exact record and owner — the
   discountCode field on the record alone proves nothing.
   --------------------------------------------------------------- */
async function verifiedDiscountCents(record, recordId, sourceCollection, scope, subtotalCents){
  if(!record.discountCode || subtotalCents <= 0) return { discountCents: 0, code: null };
  const codeSnap = await db.doc('discountCodes/' + hashCode(record.discountCode)).get();
  if(!codeSnap.exists) return { discountCents: 0, code: null };
  const code = codeSnap.data();
  if(code.active === false || (code.scope !== 'both' && code.scope !== scope)) return { discountCents: 0, code: null };
  const redemptions = await db.collection('discountRedemptions')
    .where('sourceId', '==', recordId)
    .where('sourceCollection', '==', sourceCollection)
    .where('status', '==', 'confirmed')
    .limit(5).get();
  const owned = redemptions.docs.find(d => d.data().uid === record.uid && d.data().codeId === codeSnap.id);
  if(!owned) return { discountCents: 0, code: null };
  // The claim's own server timestamp decides whether the code was within
  // its dates (firestore.rules pins createdAt to the request time).
  const claimedAt = owned.data().createdAt && typeof owned.data().createdAt.toDate === 'function' ? owned.data().createdAt.toDate() : null;
  if(pricing.sessionDiscountProblem(code, scope, claimedAt ? pricing.easternToday(claimedAt) : '')) return { discountCents: 0, code: null };
  const value = Math.max(0, Number(code.amount) || 0);
  const discountCents = code.type === 'percent'
    ? Math.round(subtotalCents * Math.min(100, value) / 100)
    : Math.min(subtotalCents, dollarsToCents(value));
  return { discountCents, code: code.code || normalizeCode(record.discountCode) };
}

/* ---------------------------------------------------------------
   Pricing — one function per kind, each returning everything the
   Checkout session needs. Every price here comes from Firestore.
   --------------------------------------------------------------- */
// Same rule as loadSchedulingConfig() in app.js: once the owner has
// saved any session types, that collection is the whole list; until
// then the built-in defaults (SESSION_TYPES in app.js) are what the site
// shows, so they are what gets charged.
const DEFAULT_SESSION_TYPES = {
  '15-minute': { name: '15-Minute One-on-One', price: 30 },
  '30-minute': { name: '30-Minute One-on-One', price: 50 }
};
async function sessionTypeFor(id){
  const all = await db.collection('sessionTypes').get();
  if(all.empty) return DEFAULT_SESSION_TYPES[id] || null;
  const match = all.docs.find(d => d.id === id);
  return match ? match.data() : null;
}
async function priceBooking(id, uid){
  const ref = db.doc('bookings/' + id);
  const snap = await ref.get();
  if(!snap.exists) throw new HttpsError('not-found', 'That booking could not be found.');
  const booking = snap.data();
  if(booking.uid !== uid) throw new HttpsError('permission-denied', 'That booking belongs to another account.');
  if(booking.paymentStatus === 'paid') throw new HttpsError('failed-precondition', 'This session is already paid.');
  if(booking.status !== 'pending') throw new HttpsError('failed-precondition', 'This booking can no longer be paid for. Please book a new time.');
  const sessionType = await sessionTypeFor(booking.sessionType);
  if(!sessionType) throw new HttpsError('failed-precondition', 'This session type is no longer offered.');
  const subtotalCents = dollarsToCents(sessionType.price);
  const { discountCents, code } = await verifiedDiscountCents(booking, id, 'bookings', 'oneonone', subtotalCents);
  return {
    ref, record: booking, email: booking.email, code,
    lines: [{ name: sessionType.name || 'One-on-One Session', description: booking.date + ' at ' + booking.time + ' ET', unitCents: subtotalCents - discountCents, quantity: 1 }]
  };
}

async function priceTeaching(id, uid){
  const ref = db.doc('teachingRegistrations/' + id);
  const snap = await ref.get();
  if(!snap.exists) throw new HttpsError('not-found', 'That registration could not be found.');
  const reg = snap.data();
  if(reg.uid !== uid) throw new HttpsError('permission-denied', 'That registration belongs to another account.');
  if(reg.paymentStatus === 'paid') throw new HttpsError('failed-precondition', 'This class is already paid.');
  if(reg.status !== 'pending_payment') throw new HttpsError('failed-precondition', 'This registration can no longer be paid for. Please register again.');
  const teachingSnap = await db.doc('teachings/' + reg.teachingId).get();
  if(!teachingSnap.exists) throw new HttpsError('failed-precondition', 'This class is no longer available.');
  const teaching = teachingSnap.data();
  if(['cancelled', 'completed', 'draft'].includes(teaching.status)) throw new HttpsError('failed-precondition', 'Registration for this class is closed.');
  // Same owner-configured rules the website shows (deadline, late
  // registration for a series, capacity) — enforced here, not only in
  // the page. A full class can't be paid into; that's the waitlist.
  const mySeat = await db.doc('classEnrollments/' + reg.teachingId + '_' + uid).get();
  if(mySeat.exists && mySeat.data().status === 'confirmed') throw new HttpsError('failed-precondition', 'You are already registered for this teaching.');
  const seatState = teachingPolicy.registrationState(teaching, { now: Date.now(), enrolledCount: await confirmedEnrollmentCount(reg.teachingId) });
  if(!seatState.open || seatState.action === 'waitlist') throw new HttpsError('failed-precondition', seatState.reason === 'full' || seatState.action === 'waitlist' ? 'This class is full. Please join the waitlist instead.' : seatState.label + '.');
  const subtotalCents = teaching.isFree ? 0 : dollarsToCents(teaching.price);
  const { discountCents, code } = await verifiedDiscountCents(reg, id, 'teachingRegistrations', 'teaching', subtotalCents);
  return {
    ref, record: reg, email: reg.email, code,
    lines: [{ name: teaching.title || 'Class Registration', description: [teaching.date, teaching.startTime].filter(Boolean).join(' at '), unitCents: subtotalCents - discountCents, quantity: 1 }]
  };
}

async function confirmedEnrollmentCount(teachingId, tx){
  const q = db.collection('classEnrollments').where('teachingId', '==', teachingId).where('status', '==', 'confirmed');
  const snap = tx ? await tx.get(q) : await q.get();
  return snap.size;
}
// The public seat count is always recomputed from the actual confirmed
// enrollments (never incremented blindly), so repeated payment events,
// refunds, disputes, approvals, removals and withdrawals can't drift it.
async function recountSeats(teachingId){
  if(!teachingId) return;
  try {
    const n = await confirmedEnrollmentCount(teachingId);
    await db.doc('teachings/' + teachingId).update({ seatsTaken: n });
  } catch (err) { logger.warn('seat recount skipped', teachingId, err.message); }
}
async function recountSeatsForRecord(ref){
  const snap = await ref.get();
  if(snap.exists) await recountSeats(snap.data().teachingId);
}
const INACTIVE_REGISTRATION = ['cancelled', 'declined', 'refunded', 'removed', 'withdrawn', 'duplicate_payment'];
function newTeachingConfirmationId(){ return 'UA-T' + crypto.randomBytes(4).toString('hex').toUpperCase(); }

/* ---------------------------------------------------------------
   joinTeaching — free registrations, automatic group membership and
   membership requests. The only way a member can get a free seat:
   classEnrollments (what unlocks meeting links, classroom materials
   and announcements) stays server/owner-written in firestore.rules.
   Paid teachings still go through createCheckoutSession (priceTeaching
   above applies the same rules). Everything is decided from the
   teaching record via teaching-policy.js, never from the request.
   --------------------------------------------------------------- */
exports.joinTeaching = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in to register.');
  const data = request.data || {};
  const teachingId = String(data.teachingId || '');
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(teachingId)) throw new HttpsError('invalid-argument', 'That teaching could not be found.');
  const text = (v, max) => String(v || '').trim().slice(0, max);
  const person = {
    firstName: text(data.firstName, 80), lastName: text(data.lastName, 80),
    phone: text(data.phone, 32), smsConsent: data.smsConsent === true,
    email: (request.auth.token && request.auth.token.email) || text(data.email, 200)
  };
  if(!person.firstName || !person.lastName) throw new HttpsError('invalid-argument', 'Please enter your first and last name.');
  const teachingRef = db.doc('teachings/' + teachingId);
  const enrollRef = db.doc('classEnrollments/' + teachingId + '_' + uid);
  return db.runTransaction(async tx => {
    const tSnap = await tx.get(teachingRef);
    if(!tSnap.exists || tSnap.data().status === 'draft') throw new HttpsError('not-found', 'That teaching could not be found.');
    const t = tSnap.data();
    const policy = teachingPolicy.teachingPolicy(t);
    if(policy.paid) throw new HttpsError('failed-precondition', 'This teaching has a registration fee. Please use the registration form.');
    const mine = await tx.get(db.collection('teachingRegistrations').where('teachingId', '==', teachingId).where('uid', '==', uid));
    const active = mine.docs.map(d => ({ id: d.id, ...d.data() })).find(r => !INACTIVE_REGISTRATION.includes(r.status));
    if(active) return { status: active.status, registrationId: active.id, confirmationId: active.confirmationId || '', existing: true };
    const seatCount = await confirmedEnrollmentCount(teachingId, tx);
    const state = teachingPolicy.registrationState(t, { now: Date.now(), enrolledCount: seatCount });
    if(!state.open) throw new HttpsError('failed-precondition', state.label + '.');
    if(state.action === 'waitlist') throw new HttpsError('resource-exhausted', 'This teaching is full. Please join the waitlist.');
    const needsApproval = state.action === 'request';
    const regRef = db.collection('teachingRegistrations').doc();
    const confirmationId = newTeachingConfirmationId();
    tx.set(regRef, {
      teachingId, uid, ...person,
      teachingTitle: t.title || '', teachingKind: policy.kind,
      status: needsApproval ? 'pending_approval' : 'confirmed',
      accessGranted: !needsApproval, amountPaid: 0, paymentStatus: 'free', source: 'join-teaching',
      confirmationId, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
    if(!needsApproval){
      tx.set(enrollRef, {
        memberUid: uid, teachingId, registrationId: regRef.id, confirmationId,
        status: 'confirmed', paymentStatus: 'free', accessSource: 'free-registration',
        enrolledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
      });
      tx.update(teachingRef, { seatsTaken: seatCount + 1 });
    }
    memberNotice(tx, uid, needsApproval ? 'membership-requested' : 'registration-confirmed',
      needsApproval ? 'Membership Request Received' : (policy.kind === 'group' ? 'Welcome To The Group' : 'Classroom Access Ready'),
      (t.title || 'Your teaching') + (needsApproval ? ' — the ministry will review your request.' : ' — your classroom is now available.'), 'classes');
    return { status: needsApproval ? 'pending_approval' : 'confirmed', registrationId: regRef.id, confirmationId, existing: false };
  });
});

/* ---------------------------------------------------------------
   leaveTeaching — a member leaves a study group (or withdraws a pending
   membership request / registration). Access to the private classroom
   ends immediately, the seat is freed, and the registration is kept as
   'withdrawn' for the owner's records. Leaving never issues a refund:
   paid members are told to contact the ministry for that.
   --------------------------------------------------------------- */
exports.leaveTeaching = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in.');
  const teachingId = String((request.data || {}).teachingId || '');
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(teachingId)) throw new HttpsError('invalid-argument', 'That teaching could not be found.');
  const result = await db.runTransaction(async tx => {
    const mine = await tx.get(db.collection('teachingRegistrations').where('teachingId', '==', teachingId).where('uid', '==', uid));
    const active = mine.docs.find(d => !INACTIVE_REGISTRATION.includes(d.data().status));
    if(!active) throw new HttpsError('not-found', 'You are not registered for this teaching.');
    const reg = active.data();
    const enrollRef = db.doc('classEnrollments/' + teachingId + '_' + uid);
    const enroll = await tx.get(enrollRef);
    tx.update(active.ref, {
      status: 'withdrawn', statusBeforeWithdrawal: reg.status, accessGranted: false,
      withdrawnAt: FieldValue.serverTimestamp(), withdrawnBy: 'member', refundRequested: false, updatedAt: FieldValue.serverTimestamp()
    });
    if(enroll.exists) tx.delete(enrollRef);
    const paidMember = reg.paymentStatus === 'paid' || Number(reg.amountPaid) > 0;
    memberNotice(tx, uid, 'registration-status', reg.teachingKind === 'group' ? 'You Left The Group' : 'Registration Withdrawn',
      (reg.teachingTitle || 'Your teaching') + (paidMember ? ' — leaving does not issue a refund. Contact the ministry if you would like to request one.' : ' — your access has ended.'), 'classes');
    return { status: 'withdrawn', paid: paidMember };
  });
  await recountSeats(teachingId);
  return result;
});

/* ---------------------------------------------------------------
   getClassroom — everything a registered member may see for one
   teaching, decided on the server: released classroom materials
   (release times enforced here), published announcements, and the
   private meeting links. Only an active enrollment (or the owner)
   gets anything; a pending request, waitlist entry, suspended or
   refunded registration gets nothing.
   --------------------------------------------------------------- */
const toMillis = v => v && typeof v.toMillis === 'function' ? v.toMillis() : (typeof v === 'string' || typeof v === 'number') ? new Date(v).getTime() : null;
exports.getClassroom = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in to open your classroom.');
  const teachingId = String((request.data || {}).teachingId || '');
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(teachingId)) throw new HttpsError('invalid-argument', 'That classroom could not be found.');
  const owner = await callerIsOwner(uid);
  if(!owner){
    const enroll = await db.doc('classEnrollments/' + teachingId + '_' + uid).get();
    if(!enroll.exists || enroll.data().status !== 'confirmed') throw new HttpsError('permission-denied', 'Your classroom access is not active for this teaching.');
  }
  const now = Date.now();
  const [itemsSnap, annSnap, linkSnap] = await Promise.all([
    db.collection('classroomContent/' + teachingId + '/items').get(),
    db.collection('classAnnouncements').where('teachingId', '==', teachingId).get(),
    db.doc('teachingZoomInfo/' + teachingId).get()
  ]);
  const items = [];
  itemsSnap.forEach(d => {
    const x = d.data();
    const mode = x.releaseMode || 'immediate';
    const at = toMillis(x.releaseAt);
    if(!owner && mode !== 'immediate' && !(at !== null && at <= now)) return;
    items.push({ id: d.id, kind: x.kind || 'note', title: x.title || '', body: x.body || '', url: x.url || '', ref: x.ref || '',
      sessionId: x.sessionId || null, publishedAt: x.publishedAt ? new Date(toMillis(x.publishedAt)).toISOString() : null });
  });
  const announcements = [];
  annSnap.forEach(d => {
    const a = d.data();
    const at = toMillis(a.publishAt);
    if(!owner && !(a.status === 'published' && (at === null || at <= now))) return;
    announcements.push({ id: d.id, teachingId, sessionId: a.sessionId || null, title: a.title || '', body: a.body || '', pinned: !!a.pinned,
      status: a.status || 'published', publishAt: at ? new Date(at).toISOString() : null });
  });
  const z = linkSnap.exists ? linkSnap.data() : {};
  return { items, announcements, links: { zoomUrl: z.zoomUrl || '', meetingId: z.meetingId || '', passcode: z.passcode || '', sessionLinks: z.sessionLinks || {} } };
});

// Mirrors productIsPurchasable() in shop-system.js. Draft, Coming Soon
// and archived products can never be bought; products marked "test
// only" can only be bought while the functions hold Stripe TEST keys.
function productPurchasable(p){
  if(!p || p.status !== 'published' || p.isPlaceholder || !Number.isInteger(p.priceCents) || p.priceCents <= 0) return false;
  if(p.testOnly === true && stripeLiveMode()) return false;
  if(p.type === 'physical' && p.trackInventory && !(Number.isInteger(p.stock) && p.stock > 0)) return false;
  // Audio delivery isn't built yet; "customer chooses" needs its existing
  // Stripe price for the loaded key.
  if(p.type === 'digital' && pricing.formatIncludesAudio(p) && !pricing.AUDIO_DELIVERY_READY) return false;
  if(p.pricing === 'choose' && !pricing.stripePriceIdFor(p, stripeLiveMode())) return false;
  return true;
}

/* ---------------------------------------------------------------
   Resources Shop settings + discounts.

   shopSettings/store (owner-written, publicly readable) holds the
   purchase pause. Pausing only stops NEW checkouts here; download
   access for earlier purchases is never checked against it.

   Shop discount codes live in the same discountCodes/{sha256(code)}
   collection as session/class codes, with scope 'shop'. Unlike those
   (claimed from the browser), a Shop code is checked and reserved
   entirely on the server, at checkout time:
     type 'percent' | 'fixed', amount, productIds [] (empty = every
     product), expiresAt 'YYYY-MM-DD' (last valid day, Eastern),
     startsAt 'YYYY-MM-DD', maxUses, usedCount, active (pause),
     testOnly (refused once live keys are loaded).
   One use is reserved when Checkout opens and given back if that
   checkout expires unpaid (releaseDiscountFor).
   --------------------------------------------------------------- */
async function shopStoreSettings(){
  const snap = await db.doc('shopSettings/store').get();
  return snap.exists ? snap.data() : {};
}
// Pure pricing rules (no database) live in shop-pricing.js so they can
// be unit-tested: tests/shop-pricing.test.mjs.
const pricing = require('./shop-pricing');
const teachingPolicy = require('./teaching-policy');
const easternToday = pricing.easternToday;
const allocateDiscount = pricing.allocateDiscount;
const stripeLinesFor = pricing.stripeLinesFor;
function shopDiscountProblem(code, today = easternToday()){ return pricing.shopDiscountProblem(code, today, stripeLiveMode()); }
async function shopDiscountFor(rawCode, lines){
  const normalized = normalizeCode(rawCode);
  if(!normalized) return null;
  const codeSnap = await db.doc('discountCodes/' + hashCode(normalized)).get();
  if(!codeSnap.exists) throw new HttpsError('not-found', 'That discount code wasn’t found.');
  const code = codeSnap.data();
  const problem = shopDiscountProblem(code);
  if(problem) throw new HttpsError('failed-precondition', problem);
  const scoped = Array.isArray(code.productIds) ? code.productIds.map(String).filter(Boolean) : [];
  const eligible = lines.map(l => !scoped.length || scoped.includes(l.productId));
  const eligibleCents = lines.reduce((sum, l, i) => sum + (eligible[i] ? l.unitCents * l.quantity : 0), 0);
  if(eligibleCents <= 0) throw new HttpsError('failed-precondition', 'That code doesn’t apply to anything in your bag.');
  const value = Math.max(0, Number(code.amount) || 0);
  const discountCents = code.type === 'percent'
    ? Math.round(eligibleCents * Math.min(100, value) / 100)
    : Math.min(eligibleCents, dollarsToCents(value));
  return { codeId: codeSnap.id, code: code.code || normalized, type: code.type === 'percent' ? 'percent' : 'fixed', amount: value, perLine: allocateDiscount(lines, eligible, discountCents), discountCents };
}
// Reserves one use, re-checking the limit inside the transaction so two
// simultaneous checkouts can't both take the last use.
async function reserveShopDiscount(discount, orderId, uid){
  const codeRef = db.doc('discountCodes/' + discount.codeId);
  const redemptionId = 'shop_' + orderId;
  await db.runTransaction(async tx => {
    const snap = await tx.get(codeRef);
    const problem = snap.exists ? shopDiscountProblem(snap.data()) : 'That discount code wasn’t found.';
    if(problem) throw new HttpsError('failed-precondition', problem);
    tx.update(codeRef, { usedCount: (Number(snap.data().usedCount) || 0) + 1, redeemedSourceIds: FieldValue.arrayUnion(redemptionId), lastRedeemedSourceId: redemptionId });
    tx.set(db.doc('discountRedemptions/' + redemptionId), {
      uid: uid || null, codeId: discount.codeId, status: 'confirmed', sourceCollection: 'shopOrders', sourceId: orderId,
      discountCents: discount.discountCents, createdAt: FieldValue.serverTimestamp(), confirmedAt: FieldValue.serverTimestamp()
    });
  });
}
// A member who opens Checkout twice for the same bag (two tabs, back
// button) gets the same still-open order instead of a second one, so
// the same PDF can't be paid for twice by accident.
const shopSignature = pricing.shopSignature;
async function reusablePendingOrder(uid, signature){
  if(!uid) return null;
  const pending = await db.collection('shopOrders').where('uid', '==', uid).where('status', '==', 'pending_payment').get();
  const cutoff = Date.now() - CHECKOUT_TTL_SECONDS * 1000;
  const match = pending.docs.find(d => {
    const o = d.data();
    const created = o.createdAt && o.createdAt.toMillis ? o.createdAt.toMillis() : 0;
    return o.signature === signature && o.stripeSessionId && created > cutoff;
  });
  return match || null;
}

async function priceShop(items, uid, email, rawDiscountCode){
  if(!Array.isArray(items) || items.length === 0) throw new HttpsError('invalid-argument', 'Your bag is empty.');
  if(items.length > SHOP_MAX_LINES) throw new HttpsError('invalid-argument', 'Too many items in one order.');
  const store = await shopStoreSettings();
  if(store.purchasesPaused === true){
    throw new HttpsError('failed-precondition', String(store.pausedMessage || '').trim() || 'New purchases are paused right now. Anything you already own is still in My Assembly → Purchases & Downloads.');
  }
  const lines = [];
  const seenDigital = new Set();
  for(const item of items){
    const productId = String(item && item.productId || '');
    if(!productId) throw new HttpsError('invalid-argument', 'An item in your bag is missing.');
    const snap = await db.doc('shopProducts/' + productId).get();
    const p = snap.exists ? snap.data() : null;
    if(!productPurchasable(p)) throw new HttpsError('failed-precondition', (p && p.title ? p.title : 'An item') + ' is no longer available. Please remove it from your bag.');
    const option = String(item.option || '');
    const options = Array.isArray(p.options) ? p.options.map(String) : [];
    if(options.length && !options.includes(option)) throw new HttpsError('invalid-argument', 'Choose an option for ' + p.title + '.');
    let quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    if(p.type === 'digital'){
      quantity = 1;
      if(seenDigital.has(productId)) continue;
      seenDigital.add(productId);
      await assertDigitalPurchasable(productId, p.title, uid);
    }
    if(p.type === 'physical' && p.trackInventory && quantity > p.stock) throw new HttpsError('failed-precondition', 'Only ' + p.stock + ' of ' + p.title + ' left.');
    const choose = p.pricing === 'choose';
    lines.push({ productId, name: p.title, description: option || p.subtitle || '', option, type: p.type, trackInventory: !!p.trackInventory, unitCents: p.priceCents, quantity,
      ...(choose ? { pricing: 'choose', stripePriceId: pricing.stripePriceIdFor(p, stripeLiveMode()), product: p } : {}) });
  }
  // Stripe takes a customer-chooses price on its own, at quantity 1, and
  // a discount code can't lower an amount the customer sets themselves.
  if(lines.some(l => l.pricing === 'choose')){
    if(lines.length > 1) throw new HttpsError('failed-precondition', 'A “choose your amount” resource is checked out on its own. Please buy it separately.');
    if(rawDiscountCode) throw new HttpsError('failed-precondition', 'Discount codes can’t be used on a “choose your amount” resource.');
    lines[0].quantity = 1;
    // Confirm the existing Stripe price really is what the product says
    // before any order is created.
    let price = null;
    try { price = await stripe().prices.retrieve(lines[0].stripePriceId); } catch (err) { logger.warn('could not load Stripe price', lines[0].stripePriceId, err.type || err.message); }
    const problem = pricing.customPriceProblem(price, lines[0].product, stripeLiveMode());
    if(problem){
      logger.error('Stripe price does not match the product', lines[0].productId, problem);
      throw new HttpsError('failed-precondition', lines[0].name + ' is not available to buy right now. Please try again later.');
    }
  }
  lines.forEach(l => { delete l.product; });
  const discount = rawDiscountCode ? await shopDiscountFor(rawDiscountCode, lines) : null;
  lines.forEach((l, i) => { l.discountCents = discount ? discount.perLine[i] : 0; });
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0);
  const discountCents = lines.reduce((sum, l) => sum + l.discountCents, 0);
  const signature = shopSignature(lines, discount);

  const existing = await reusablePendingOrder(uid, signature);
  if(existing) return { ref: existing.ref, record: existing.data(), email, lines: stripeLinesFor(lines), code: discount ? discount.code : null, reused: true };

  const ref = db.collection('shopOrders').doc();
  if(discount) await reserveShopDiscount(discount, ref.id, uid);
  // The order keeps the prices it was sold at. Later price changes on
  // the product never touch it.
  await ref.set({
    uid: uid || null, email: email || null, status: 'pending_payment', paymentStatus: 'pending',
    items: lines.map(l => ({
      productId: l.productId, title: l.name, option: l.option, type: l.type, trackInventory: l.trackInventory,
      unitPriceCents: l.unitCents, quantity: l.quantity, discountCents: l.discountCents,
      paidCents: l.unitCents * l.quantity - l.discountCents,
      // For "customer chooses", unitPriceCents is the minimum; the
      // amount actually paid is recorded when Stripe confirms payment.
      ...(l.pricing === 'choose' ? { pricing: 'choose', minimumCents: l.unitCents, stripePriceId: l.stripePriceId } : {})
    })),
    ...(lines.some(l => l.pricing === 'choose') ? { customerChoosesAmount: true } : {}),
    subtotalCents, discountCents, totalCents: subtotalCents - discountCents,
    ...(discount ? { discountCode: discount.code, discountCodeId: discount.codeId, discountType: discount.type, discountValue: discount.amount } : {}),
    hasPhysical: lines.some(l => l.type === 'physical'),
    testMode: !stripeLiveMode(),
    signature,
    createdAt: FieldValue.serverTimestamp()
  });
  return { ref, record: { uid: uid || null }, email, lines: stripeLinesFor(lines), code: discount ? discount.code : null };
}

async function priceDonation(amountCents, uid, email){
  const cents = Math.floor(Number(amountCents) || 0);
  if(cents < 100 || cents > DONATION_MAX_CENTS) throw new HttpsError('invalid-argument', 'Choose a gift between $1 and $10,000.');
  const ref = db.collection('donations').doc();
  await ref.set({
    uid: uid || null, email: email || null, amountCents: cents, frequency: 'once',
    status: 'pending_payment', paymentStatus: 'pending', createdAt: FieldValue.serverTimestamp()
  });
  return { ref, record: { uid: uid || null }, email, lines: [{ name: 'Gift to ' + MINISTRY_NAME, description: 'Thank you for your generosity.', unitCents: cents, quantity: 1 }], code: null };
}

/* ---------------------------------------------------------------
   createCheckoutSession
   data: { kind: 'booking'|'teaching'|'shop'|'donation', id?, items?,
           amountCents?, returnUrl }
   returns: { url } — or { free: true } when a discount brings the
   total to $0, in which case the record simply stays pending for the
   owner, exactly as before payments existed.
   --------------------------------------------------------------- */
exports.createCheckoutSession = onCall({ secrets: [STRIPE_SECRET_KEY], cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const data = request.data || {};
  const kind = String(data.kind || '');
  const uid = request.auth ? request.auth.uid : null;
  const authEmail = request.auth && request.auth.token ? request.auth.token.email || null : null;
  const returnBase = safeReturnUrl(data.returnUrl);
  await assertCheckoutAllowed(returnBase.origin, uid);

  if((kind === 'booking' || kind === 'teaching') && !uid) throw new HttpsError('unauthenticated', 'Please sign in to continue.');

  let priced;
  if(kind === 'booking') priced = await priceBooking(String(data.id || ''), uid);
  else if(kind === 'teaching') priced = await priceTeaching(String(data.id || ''), uid);
  else if(kind === 'shop') priced = await priceShop(data.items, uid, authEmail, data.discountCode);
  else if(kind === 'donation') priced = await priceDonation(data.amountCents, uid, authEmail);
  else throw new HttpsError('invalid-argument', 'Unknown checkout type.');

  const totalCents = priced.lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0);
  if(kind === 'shop' && totalCents < STRIPE_MIN_CENTS){
    // Only a server-verified owner discount can bring a Shop order to
    // $0. That order is fulfilled here, exactly as a paid one would be.
    if(totalCents > 0 || priced.lines.some(l => l.type === 'physical')){
      await abandonShopOrder(priced.ref.id, 'below-card-minimum');
      throw new HttpsError('failed-precondition', totalCents > 0 ? 'The total is below the $0.50 card minimum.' : 'Free orders can only include digital resources.');
    }
    await fulfillFreeShopOrder(priced.ref.id, uid);
    return { free: true, ref: priced.ref.id };
  }
  if(totalCents <= 0) return { free: true };
  if(totalCents < STRIPE_MIN_CENTS) throw new HttpsError('failed-precondition', 'The total is below the $0.50 card minimum.');

  // A visitor who backs out of Stripe and clicks "Resume payment" gets
  // the same still-open session rather than a second one for one record.
  const existingId = priced.record.stripeSessionId;
  if(existingId){
    try {
      const existing = await stripe().checkout.sessions.retrieve(existingId);
      if(existing.status === 'open' && (existing.amount_total === totalCents || priced.lines.some(l => l.stripePriceId))) return { url: existing.url };
      if(existing.status === 'complete') throw new HttpsError('failed-precondition', 'This is already paid.');
    } catch (err) {
      if(err instanceof HttpsError) throw err;
      logger.warn('could not reuse checkout session', existingId, err.message);
    }
  }

  const id = priced.ref.id;
  const metadata = { kind, id, uid: uid || '' };
  if(priced.code) metadata.discountCode = priced.code;
  const hasPhysical = priced.lines.some(l => l.type === 'physical');
  let session;
  try {
  session = await stripe().checkout.sessions.create({
    integration_identifier: STRIPE_INTEGRATION_IDENTIFIER,
    mode: 'payment',
    submit_type: kind === 'donation' ? 'donate' : kind === 'shop' ? 'pay' : 'book',
    line_items: priced.lines.map(l => l.stripePriceId
      // The EXISTING Stripe price (customer chooses the amount on Stripe's page).
      ? { quantity: 1, price: l.stripePriceId }
      : {
        quantity: l.quantity,
        price_data: { currency: 'usd', unit_amount: l.unitCents, product_data: { name: l.name, ...(l.description ? { description: l.description } : {}) } }
      }),
    ...(priced.email ? { customer_email: priced.email } : {}),
    client_reference_id: id,
    metadata,
    // receipt_email: Stripe emails its own payment receipt to this
    // address (in test mode Stripe decides whether test receipts go out).
    payment_intent_data: { metadata, description: MINISTRY_NAME + ' — ' + priced.lines[0].name, ...(priced.email ? { receipt_email: priced.email } : {}) },
    ...(hasPhysical ? { shipping_address_collection: { allowed_countries: ['US'] } } : {}),
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_TTL_SECONDS,
    success_url: returnLink(returnBase, { checkout: 'success', kind, ref: id, session_id: 'SESSION_ID_PLACEHOLDER' }),
    cancel_url: returnLink(returnBase, { checkout: 'cancelled', kind, ref: id })
  });
  } catch (err) {
    // Stripe never opened, so no webhook will ever close this order —
    // close it now and give back any discount use it reserved.
    if(kind === 'shop' && !priced.reused) await abandonShopOrder(id, 'checkout-not-opened');
    throw err;
  }
  await priced.ref.update({ stripeSessionId: session.id, checkoutStartedAt: FieldValue.serverTimestamp() });
  return { url: session.url };
});

/* ---------------------------------------------------------------
   Webhook handlers. Each is idempotent — Stripe retries deliveries,
   so a second "paid" for an already-paid record changes nothing.
   --------------------------------------------------------------- */
const COLLECTIONS = { booking: 'bookings', teaching: 'teachingRegistrations', shop: 'shopOrders', donation: 'donations' };

function paymentFields(session){
  const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent && session.payment_intent.id) || null;
  return {
    paymentStatus: 'paid',
    amountPaid: (session.amount_total || 0) / 100,
    paymentIntentId,
    transactionId: paymentIntentId,
    stripeSessionId: session.id,
    paidAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  };
}

function memberNotice(tx, uid, type, title, detail, deepLink){
  if(!uid) return;
  tx.set(db.collection('memberNotifications').doc(), { uid, type, title, detail, deepLink, read: false, createdAt: FieldValue.serverTimestamp() });
}

async function markPaid(session){
  const { kind, id } = session.metadata || {};
  const collectionName = COLLECTIONS[kind];
  if(!collectionName || !id) { logger.warn('paid session without metadata', session.id); return; }
  const ref = db.doc(collectionName + '/' + id);
  const paid = paymentFields(session);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if(!snap.exists){ logger.error('paid session for missing record', kind, id, session.id); return; }
    const record = snap.data();
    if(record.paymentStatus === 'paid'){
      // A retried event for the same payment changes nothing. A SECOND,
      // different paid checkout for the same record (two tabs, an old
      // payment page) means the customer was charged twice: keep one
      // order, and flag the extra payment for the owner to refund.
      const extra = !session.free && session.id && record.stripeSessionId && session.id !== record.stripeSessionId &&
        !(record.duplicatePaymentSessionIds || []).includes(session.id);
      if(extra){
        tx.update(ref, {
          duplicatePaymentSessionIds: FieldValue.arrayUnion(session.id),
          paymentNeedsReview: true,
          ...(kind === 'shop' ? { reviewFlags: FieldValue.arrayUnion('duplicate-payment:' + session.id) } : {}),
          updatedAt: FieldValue.serverTimestamp()
        });
        logger.warn('second payment for an already-paid record', kind, id, session.id);
      }
      return;
    }
    // Stock reads must happen before any write in a transaction.
    const stockRefs = kind === 'shop'
      ? (record.items || []).filter(i => i.type === 'physical' && i.trackInventory).map(i => ({ item: i, ref: db.doc('shopProducts/' + i.productId) }))
      : [];
    const stockSnaps = await Promise.all(stockRefs.map(s => tx.get(s.ref)));
    const digitalItems = kind === 'shop' ? (record.items || []).filter(i => i.type === 'digital') : [];
    const digitalFileSnaps = await Promise.all(digitalItems.map(i => tx.get(db.doc('shopDigitalFiles/' + i.productId))));
    // Already owned through another order? The payment still counts and
    // access is still recorded, but the order is flagged for the owner
    // (who can refund the duplicate) rather than silently doubled.
    const ownedSnaps = record.uid ? await Promise.all(digitalItems.map(i => tx.get(
      db.collection('digitalAccess').where('uid', '==', record.uid).where('productId', '==', i.productId)
    ))) : [];

    if(kind === 'booking'){
      // A member could cancel in another tab while Stripe was charging.
      // Keep the money visible to the owner rather than silently
      // reviving the appointment.
      const stillOpen = record.status === 'pending';
      tx.update(ref, { ...paid, paymentRefunded: false, ...(stillOpen ? { status: 'confirmed' } : { paymentNeedsReview: true }) });
      memberNotice(tx, record.uid, 'registration-confirmed', stillOpen ? 'Session Confirmed' : 'Payment Received',
        (stillOpen ? 'Your payment was received and your session is confirmed.' : 'Your payment was received after this booking was cancelled. The ministry will follow up.') +
        (record.confirmationId ? ' Confirmation: ' + record.confirmationId : ''), 'sessions');
    } else if(kind === 'teaching'){
      const stillOpen = record.status === 'pending_payment';
      const enrollRef = record.uid ? db.doc('classEnrollments/' + record.teachingId + '_' + record.uid) : null;
      const teachingRef = db.doc('teachings/' + record.teachingId);
      // Reads first (transaction rule): the teaching's capacity, whether
      // this member already holds a seat, and how many seats are taken.
      const [tSnap, existingEnroll, seatCount] = stillOpen && enrollRef
        ? await Promise.all([tx.get(teachingRef), tx.get(enrollRef), confirmedEnrollmentCount(record.teachingId, tx)])
        : [null, null, 0];
      const alreadyEnrolled = !!(existingEnroll && existingEnroll.exists && existingEnroll.data().status === 'confirmed');
      const capacity = tSnap && tSnap.exists ? teachingPolicy.teachingPolicy(tSnap.data()).capacity : null;
      const overCapacity = stillOpen && enrollRef && !alreadyEnrolled && capacity !== null && seatCount >= capacity;
      if(!stillOpen || !enrollRef){
        tx.update(ref, { ...paid, paymentNeedsReview: true });
        memberNotice(tx, record.uid, 'registration-confirmed', 'Payment Received', (record.teachingTitle || 'Your class') + ' — payment received after cancellation. The ministry will follow up.', 'receipts');
      } else if(alreadyEnrolled){
        // A second paid registration for a seat the member already has:
        // no second seat; flagged so the owner can refund the extra payment.
        tx.update(ref, { ...paid, status: 'duplicate_payment', accessGranted: false, paymentNeedsReview: true, reviewFlags: FieldValue.arrayUnion('already-enrolled') });
        memberNotice(tx, record.uid, 'registration-status', 'Payment Received', (record.teachingTitle || 'Your class') + ' — you were already registered. The ministry will review this extra payment.', 'receipts');
      } else if(overCapacity){
        // The class filled while this checkout was open. No overbooking:
        // the payment is kept on record and the owner decides (add a
        // seat, or refund). No refund is issued automatically.
        tx.update(ref, { ...paid, status: 'pending_seat', accessGranted: false, paymentNeedsReview: true, reviewFlags: FieldValue.arrayUnion('over-capacity') });
        memberNotice(tx, record.uid, 'registration-status', 'Payment Received — Class Full', (record.teachingTitle || 'Your class') + ' filled before your payment completed. The ministry will contact you about a seat or a refund.', 'receipts');
      } else {
        tx.update(ref, { ...paid, status: 'confirmed', accessGranted: true });
        // Same enrollment record the owner's manual confirm writes —
        // this is what actually unlocks the private classroom.
        tx.set(enrollRef, {
          memberUid: record.uid, teachingId: record.teachingId, registrationId: id,
          confirmationId: record.confirmationId || '', status: 'confirmed', paymentStatus: 'paid',
          accessSource: 'stripe-payment', enrolledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
        });
        if(tSnap && tSnap.exists) tx.update(teachingRef, { seatsTaken: seatCount + 1 });
        memberNotice(tx, record.uid, 'registration-confirmed', 'Classroom Access Ready', (record.teachingTitle || 'Your class') + ' — payment received, your classroom is now available.', 'classes');
      }
    } else if(kind === 'shop'){
      const shipping = session.shipping_details || (session.collected_information && session.collected_information.shipping_details) || null;
      const email = (session.customer_details && session.customer_details.email) || record.email || null;
      const reviewFlags = [];
      // "Customer chooses": the order was priced at the minimum; record what
      // Stripe actually charged on that (single) line.
      if(record.customerChoosesAmount === true && digitalItems.length === 1 && Number.isInteger(session.amount_total)){
        digitalItems[0] = { ...digitalItems[0], paidCents: session.amount_total };
      }
      const digitalAccessIds = digitalItems.map((item, i) => {
        const accessId = id + '_' + item.productId;
        const file = digitalFileSnaps[i].exists ? digitalFileSnaps[i].data() : null;
        if(!file || !file.storagePath) reviewFlags.push('missing-file:' + item.productId);
        const owned = ownedSnaps[i] && ownedSnaps[i].docs.some(d => d.id !== accessId && ['active', 'pending_delivery'].includes(d.data().accessStatus));
        if(owned) reviewFlags.push('duplicate-purchase:' + item.productId);
        tx.set(db.doc('digitalAccess/' + accessId), digitalAccessRecord({ orderId: id, record, item, email, session, paid, file }));
        return accessId;
      });
      tx.update(ref, {
        ...paid, status: 'paid', fulfillmentStatus: record.hasPhysical ? 'unfulfilled' : 'digital',
        email,
        customerName: (session.customer_details && session.customer_details.name) || null,
        shipping: shipping ? { name: shipping.name || null, address: shipping.address || null } : null,
        testMode: session.livemode === false,
        ...(session.free ? { freeWithDiscount: true, paymentMethod: 'discount' } : {}),
        ...((() => {
          // Stripe charged a different total than this order was priced at.
          if(!session.free && Number.isInteger(record.totalCents) && Number.isInteger(session.amount_total) &&
            (record.customerChoosesAmount === true ? session.amount_total < record.totalCents : session.amount_total !== record.totalCents)) reviewFlags.push('amount-mismatch');
          return reviewFlags.length ? { reviewFlags } : {};
        })()),
        ...(digitalAccessIds.length ? { digitalAccessIds } : {})
      });
      stockRefs.forEach((s, i) => {
        const current = stockSnaps[i].exists ? Number(stockSnaps[i].data().stock) || 0 : 0;
        tx.update(s.ref, { stock: Math.max(0, current - s.item.quantity), updatedAt: FieldValue.serverTimestamp() });
      });
      memberNotice(tx, record.uid, 'order-paid', 'Order Received',
        digitalItems.length ? 'Thank you — your payment is verified. Your download is in Purchases & Downloads.' : 'Thank you — your Shop order is paid.', 'receipts');
    } else if(kind === 'donation'){
      tx.update(ref, {
        ...paid, status: 'paid',
        email: (session.customer_details && session.customer_details.email) || record.email || null,
        donorName: (session.customer_details && session.customer_details.name) || null
      });
    }
  });
  logger.info('payment recorded', kind, id, session.id);
  await saveStripeReceiptLink(ref, paid.paymentIntentId);
}
// Stripe's hosted receipt for the charge, so the member's receipt can
// link to it. Best effort: the payment is already recorded either way.
async function saveStripeReceiptLink(ref, paymentIntentId){
  if(!paymentIntentId) return;
  try {
    const intent = await stripe().paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    const charge = intent && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
    if(charge && charge.receipt_url) await ref.update({ receiptUrl: charge.receipt_url, receiptEmail: charge.receipt_email || null });
  } catch (err) {
    logger.info('receipt link not available', paymentIntentId, err.type || err.message);
  }
}

// Gives a confirmed discount use back to its code when the booking or
// registration it paid for was never actually paid. Inverse of the
// claim in site-management.js.
async function releaseDiscountFor(sourceCollection, id){
  const redemptions = await db.collection('discountRedemptions').where('sourceId', '==', id).where('sourceCollection', '==', sourceCollection).get();
  for(const r of redemptions.docs){
    const codeRef = db.doc('discountCodes/' + r.data().codeId);
    await db.runTransaction(async tx => {
      const codeSnap = await tx.get(codeRef);
      if(codeSnap.exists){
        const code = codeSnap.data();
        tx.update(codeRef, {
          usedCount: Math.max(0, (Number(code.usedCount) || 0) - 1),
          redeemedSourceIds: FieldValue.arrayRemove(r.id)
        });
      }
      tx.delete(r.ref);
    });
  }
}

async function markAbandoned(session){
  const { kind, id } = session.metadata || {};
  const collectionName = COLLECTIONS[kind];
  if(!collectionName || !id) return;
  const ref = db.doc(collectionName + '/' + id);
  let released = false;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if(!snap.exists) return;
    const record = snap.data();
    if(record.paymentStatus === 'paid' || record.stripeSessionId !== session.id) return;
    if(kind === 'booking'){
      if(record.status !== 'pending') return;
      const slotRef = record.slotId ? db.doc('slots/' + record.slotId) : null;
      const slotSnap = slotRef ? await tx.get(slotRef) : null;
      tx.update(ref, { status: 'cancelled', cancelReason: 'payment-not-completed', cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      // Free the time for everyone else — same count-then-delete rule
      // as releaseSlotOccupancy() in app.js.
      if(slotSnap && slotSnap.exists){
        const count = Number(slotSnap.data().count) || 1;
        if(count <= 1) tx.delete(slotRef);
        else tx.update(slotRef, { count: count - 1, updatedAt: FieldValue.serverTimestamp() });
      }
      released = true;
    } else if(kind === 'teaching'){
      if(record.status !== 'pending_payment') return;
      tx.update(ref, { status: 'cancelled', cancelReason: 'payment-not-completed', cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      released = true;
    } else {
      tx.update(ref, { status: 'expired', paymentStatus: 'unpaid', updatedAt: FieldValue.serverTimestamp() });
      if(kind === 'shop') released = true;
    }
  });
  if(released) await releaseDiscountFor(collectionName, id);
  logger.info('checkout not completed', kind, id, session.id);
}

// A Shop order whose Stripe page never opened (or that couldn't be
// charged) is closed straight away and its discount use given back.
async function abandonShopOrder(orderId, reason){
  const ref = db.doc('shopOrders/' + orderId);
  let closed = false;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if(!snap.exists || snap.data().paymentStatus === 'paid' || snap.data().status !== 'pending_payment') return;
    tx.update(ref, { status: 'expired', paymentStatus: 'unpaid', closeReason: reason, updatedAt: FieldValue.serverTimestamp() });
    closed = true;
  });
  if(closed) await releaseDiscountFor('shopOrders', orderId);
}

// $0 after a verified discount: fulfilled through the same markPaid
// path as a card payment, so access, flags and idempotency are shared.
async function fulfillFreeShopOrder(orderId, uid){
  await markPaid({
    id: 'free_' + orderId, free: true, metadata: { kind: 'shop', id: orderId, uid: uid || '' },
    amount_total: 0, currency: 'usd', payment_intent: null, livemode: stripeLiveMode(), customer_details: null
  });
}

// Which booking / registration / order / gift a Stripe payment belongs
// to. The verified webhook already saved the payment id on the record
// when it was paid, so that is checked first; Stripe's own metadata is
// the fallback (e.g. a refund event that arrives before the paid one).
async function recordForPaymentIntent(paymentIntentId){
  if(!paymentIntentId) return null;
  for(const [kind, collectionName] of Object.entries(COLLECTIONS)){
    const hit = await db.collection(collectionName).where('paymentIntentId', '==', paymentIntentId).limit(1).get();
    if(!hit.empty) return { kind, id: hit.docs[0].id, collectionName };
  }
  try {
    const intent = await stripe().paymentIntents.retrieve(paymentIntentId);
    const { kind, id } = intent.metadata || {};
    if(COLLECTIONS[kind] && id) return { kind, id, collectionName: COLLECTIONS[kind] };
  } catch (err) {
    logger.warn('could not look up payment', paymentIntentId, err.message);
    throw err;
  }
  return null;
}
const paymentIntentIdOf = obj => !obj || !obj.payment_intent ? null : typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent.id;

async function markRefunded(charge){
  const target = await recordForPaymentIntent(paymentIntentIdOf(charge));
  if(!target) return;
  const { kind, id, collectionName } = target;
  const ref = db.doc(collectionName + '/' + id);
  const full = charge.refunded === true;
  const refundFields = {
    paymentStatus: full ? 'refunded' : 'partially_refunded',
    amountRefunded: (charge.amount_refunded || 0) / 100,
    refundedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  };
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if(!snap.exists) return;
    const record = snap.data();
    if(kind === 'booking'){
      tx.update(ref, { ...refundFields, ...(full ? { paymentRefunded: true } : {}) });
    } else if(kind === 'teaching'){
      // Matches the owner's manual "refunded" action: access is removed.
      tx.update(ref, { ...refundFields, ...(full ? { status: 'refunded', accessGranted: false } : {}) });
      if(full && record.uid) tx.delete(db.doc('classEnrollments/' + record.teachingId + '_' + record.uid));
    } else {
      tx.update(ref, { ...refundFields, ...(full ? { status: 'refunded' } : {}) });
    }
  });
  if(kind === 'shop') await applyDigitalRefund(id, full);
  if(kind === 'teaching' && full) await recountSeatsForRecord(ref);
  logger.info('refund recorded', kind, id, full ? 'full' : 'partial');
}

// Chargebacks (Stripe "disputes"). Nothing is deleted — the order,
// receipt, access and download records all stay as evidence.
//  - dispute opened: paid PDF access and paid classroom access are
//    SUSPENDED (paused);
//  - dispute won: access the dispute suspended is restored;
//  - dispute lost (payment permanently reversed): that access is
//    REVOKED for good.
// Bookings and gifts have no access to pause; they are flagged for the
// owner. Every case shows the owner the reason. Safe to receive twice.
async function markDisputed(dispute, phase){
  const target = await recordForPaymentIntent(paymentIntentIdOf(dispute));
  if(!target) return;
  const { kind, id, collectionName } = target;
  const status = phase === 'created' ? 'open' : dispute.status === 'won' ? 'won' : dispute.status === 'lost' ? 'lost' : String(dispute.status || 'closed');
  const ref = db.doc(collectionName + '/' + id);
  const stamp = FieldValue.serverTimestamp();
  const snap = await ref.get();
  if(!snap.exists) return;
  const record = snap.data();
  const common = {
    disputeStatus: status, disputeId: dispute.id || null, disputeReason: dispute.reason || null,
    disputeAmount: (Number(dispute.amount) || 0) / 100, disputeUpdatedAt: stamp,
    paymentNeedsReview: status !== 'won', updatedAt: stamp
  };
  if(kind === 'shop'){
    await ref.update({ ...common, reviewFlags: FieldValue.arrayUnion('chargeback-' + status) });
    const access = await db.collection('digitalAccess').where('orderId', '==', id).get();
    const batch = db.batch();
    access.forEach(d => {
      const a = d.data();
      const base = { disputeStatus: status, updatedAt: stamp };
      if(status === 'open' && (a.accessStatus === 'active' || a.accessStatus === 'pending_delivery')){
        batch.update(d.ref, { ...base, accessStatus: 'suspended', suspendedReason: 'chargeback', accessBeforeDispute: a.accessStatus, suspendedAt: stamp });
      } else if(status === 'won' && a.accessStatus === 'suspended' && a.suspendedReason === 'chargeback' && a.paymentStatus !== 'refunded' && a.refundStatus !== 'refunded'){
        // Restored only while the purchase is still valid — a full refund
        // or an owner revoke during the dispute already changed accessStatus.
        batch.update(d.ref, { ...base, accessStatus: a.accessBeforeDispute || 'active', suspendedReason: null, restoredAt: stamp });
      } else if(status === 'lost' && ['suspended', 'active', 'pending_delivery'].includes(a.accessStatus)){
        batch.update(d.ref, { ...base, accessStatus: 'revoked', revokedReason: 'chargeback-lost', suspendedReason: null, revokedAt: stamp });
      } else {
        batch.update(d.ref, base);
      }
    });
    if(!access.empty) await batch.commit();
  } else if(kind === 'teaching'){
    const enrollRef = record.uid && record.teachingId ? db.doc('classEnrollments/' + record.teachingId + '_' + record.uid) : null;
    const enroll = enrollRef ? await enrollRef.get() : null;
    const e = enroll && enroll.exists ? enroll.data() : null;
    const batch = db.batch();
    if(status === 'open'){
      batch.update(ref, { ...common, ...(record.accessGranted ? { accessGranted: false, accessSuspended: true, accessSuspendedReason: 'chargeback' } : {}) });
      if(e && e.status === 'confirmed') batch.update(enrollRef, { status: 'suspended', suspendedReason: 'chargeback', statusBeforeDispute: e.status, updatedAt: stamp });
    } else if(status === 'won'){
      // A win restores access only to a registration that is still valid:
      // a full refund or cancellation during the dispute stays closed.
      const stillValid = !['refunded', 'cancelled', 'removed', 'declined'].includes(record.status) && record.paymentStatus !== 'refunded';
      batch.update(ref, { ...common, ...(record.accessSuspended ? (stillValid ? { accessGranted: true, accessSuspended: false, accessSuspendedReason: null } : { accessSuspended: false, accessSuspendedReason: null }) : {}) });
      if(e && e.status === 'suspended' && e.suspendedReason === 'chargeback') batch.update(enrollRef, { status: e.statusBeforeDispute || 'confirmed', suspendedReason: null, updatedAt: stamp });
    } else if(status === 'lost'){
      batch.update(ref, { ...common, accessGranted: false, accessSuspended: false, accessRevokedReason: 'chargeback-lost' });
      if(e && ['suspended', 'confirmed'].includes(e.status)) batch.update(enrollRef, { status: 'revoked', revokedReason: 'chargeback-lost', updatedAt: stamp });
    } else {
      batch.update(ref, common);
    }
    await batch.commit();
    await recountSeats(record.teachingId);
  } else {
    await ref.update(common);
  }
  logger.info('dispute recorded', kind, id, status);
}

exports.stripeWebhook = onRequest({ secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET] }, async (req, res) => {
  if(req.method !== 'POST'){ res.status(405).send('Method Not Allowed'); return; }
  let event;
  try {
    event = stripe().webhooks.constructEvent(req.rawBody, req.get('stripe-signature'), webhookSecret());
  } catch (err) {
    logger.warn('rejected webhook with bad signature', err.message);
    res.status(400).send('Invalid signature');
    return;
  }
  try {
    const object = event.data.object;
    switch(event.type){
      case 'checkout.session.completed':
        // Card payments are 'paid' here. Delayed methods (bank debits)
        // arrive as 'unpaid' and settle via async_payment_succeeded.
        if(object.payment_status === 'paid') await markPaid(object);
        break;
      case 'checkout.session.async_payment_succeeded':
        await markPaid(object);
        break;
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed':
        await markAbandoned(object);
        break;
      case 'charge.refunded':
        await markRefunded(object);
        break;
      case 'charge.dispute.created':
        await markDisputed(object, 'created');
        break;
      case 'charge.dispute.closed':
        await markDisputed(object, 'closed');
        break;
      default:
        break;
    }
    res.json({ received: true });
  } catch (err) {
    // A 500 makes Stripe retry, which is what we want for a transient
    // Firestore failure — every handler above is safe to run twice.
    logger.error('webhook handler failed', event.type, event.id, err);
    res.status(500).send('Handler failed');
  }
});

/* ---------------------------------------------------------------
   Digital downloads (Shop PDFs)

   Data, all written only by these functions (firestore.rules):
   - shopDigitalFiles/{productId}  owner-only: private storagePath,
     file name/size, autoDelivery. Never in public product data.
   - digitalAccess/{orderId}_{productId}  the member's entitlement and
     receipt facts; the member can read their own, nobody can write.
   - digitalDownloadTokens/{token}  short-lived, single-use links.
   - digitalDownloadEvents/{id}  download activity for the owner.
   - digitalFileUploads/{id}  an owner upload in progress (server only).

   Cloud Storage stays closed to every browser (storage.rules), the
   owner included. The owner's PDF goes up through a one-object
   resumable upload session opened by startDigitalFileUpload after the
   owner role is checked here; finishDigitalFileUpload then checks the
   object really is a PDF before attaching it to the product.

   No transactional email provider is connected yet (PROJECT-CONTEXT
   §19.7), so "email the link" records the request honestly as
   not_connected instead of pretending to send.
   --------------------------------------------------------------- */
const DOWNLOAD_LINK_MINUTES = 5;
const MAX_PDF_BYTES = 200 * 1024 * 1024;
const UPLOAD_SESSION_HOURS = 6;
const EMAIL_PROVIDER_CONNECTED = false;

function downloadBaseUrl(){
  const project = process.env.GCLOUD_PROJECT || 'unveiledassembly';
  return process.env.FUNCTIONS_EMULATOR === 'true'
    ? 'http://127.0.0.1:5001/' + project + '/us-central1/digitalDownload'
    : 'https://us-central1-' + project + '.cloudfunctions.net/digitalDownload';
}

async function assertDigitalPurchasable(productId, title, uid){
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in to your My Assembly account to purchase digital resources.');
  const file = await db.doc('shopDigitalFiles/' + productId).get();
  if(!file.exists || !file.data().storagePath) throw new HttpsError('failed-precondition', (title || 'This resource') + ' is not ready for download yet. Please check back soon.');
  const owned = await db.collection('digitalAccess').where('uid', '==', uid).where('productId', '==', productId).get();
  if(owned.docs.some(d => ['active', 'pending_delivery'].includes(d.data().accessStatus))){
    throw new HttpsError('already-exists', 'You already own ' + (title || 'this resource') + '. Find it in My Assembly → Purchases & Downloads.');
  }
}

function digitalAccessRecord({ orderId, record, item, email, session, paid, file }){
  const deliverable = !!(file && file.storagePath);
  const auto = deliverable && file.autoDelivery !== false;
  return {
    orderId, uid: record.uid || null, email,
    productId: item.productId, productTitle: item.title || '',
    // What this customer actually paid for this item (after any
    // discount), frozen at purchase time.
    amountPaidCents: Number.isInteger(item.paidCents) ? item.paidCents : (item.unitPriceCents || 0) * (item.quantity || 1),
    currency: session.currency || 'usd',
    stripeSessionId: session.id, paymentIntentId: paid.paymentIntentId,
    paymentStatus: 'paid',
    accessStatus: auto ? 'active' : 'pending_delivery',
    accessSource: session.free ? 'discount-free' : 'stripe-payment',
    testMode: session.livemode === false,
    refundStatus: 'none',
    emailStatus: EMAIL_PROVIDER_CONNECTED ? 'queued' : 'not_connected',
    downloadCount: 0, lastDownloadAt: null,
    purchasedAt: FieldValue.serverTimestamp(),
    grantedAt: auto ? FieldValue.serverTimestamp() : null,
    updatedAt: FieldValue.serverTimestamp()
  };
}

async function applyDigitalRefund(orderId, full){
  const snaps = await db.collection('digitalAccess').where('orderId', '==', orderId).get();
  if(snaps.empty) return;
  const batch = db.batch();
  snaps.forEach(d => batch.update(d.ref, full
    ? { accessStatus: 'refunded', refundStatus: 'refunded', paymentStatus: 'refunded', updatedAt: FieldValue.serverTimestamp() }
    : { refundStatus: 'partially_refunded', updatedAt: FieldValue.serverTimestamp() }));
  await batch.commit();
}

async function callerIsOwner(uid){
  if(!uid) return false;
  const snap = await db.doc('users/' + uid).get();
  return snap.exists && snap.data().role === 'admin';
}

// Records an email request. Sends nothing until a provider is connected;
// the email will carry an account link, never a file URL.
async function requestAccessEmail(ref, by){
  await ref.update({
    emailStatus: EMAIL_PROVIDER_CONNECTED ? 'queued' : 'not_connected',
    lastEmailRequestAt: FieldValue.serverTimestamp(), lastEmailRequestBy: by,
    updatedAt: FieldValue.serverTimestamp()
  });
  return { sent: false, emailStatus: EMAIL_PROVIDER_CONNECTED ? 'queued' : 'not_connected' };
}

exports.createDigitalDownloadLink = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in to download your purchase.');
  const accessId = String((request.data || {}).accessId || '');
  const snap = accessId ? await db.doc('digitalAccess/' + accessId).get() : null;
  // Someone else's purchase looks exactly like a missing one.
  if(!snap || !snap.exists || snap.data().uid !== uid) throw new HttpsError('not-found', 'We could not find that purchase on your account.');
  const access = snap.data();
  // Refunded/turned-off come first so a refunded purchase says so,
  // rather than "not verified as paid".
  if(access.accessStatus === 'refunded' || access.paymentStatus === 'refunded') throw new HttpsError('failed-precondition', 'This purchase was refunded, so the download is no longer available.');
  if(access.accessStatus === 'suspended') throw new HttpsError('permission-denied', 'This download is paused while a payment dispute is reviewed. Please contact the ministry.');
  if(access.accessStatus === 'revoked') throw new HttpsError('permission-denied', 'Access to this download has been turned off. Please contact the ministry.');
  if(access.paymentStatus !== 'paid' && access.accessSource !== 'owner-grant') throw new HttpsError('failed-precondition', 'This purchase has not been verified as paid.');
  if(access.accessStatus !== 'active') throw new HttpsError('failed-precondition', 'Your download is being prepared by the ministry. It will appear here as soon as it is ready.');
  const file = await db.doc('shopDigitalFiles/' + access.productId).get();
  if(!file.exists || !file.data().storagePath) throw new HttpsError('failed-precondition', 'This file is being updated. Please try again shortly.');
  const token = crypto.randomBytes(32).toString('hex');
  await db.doc('digitalDownloadTokens/' + token).set({
    accessId, uid, productId: access.productId, used: false,
    expiresAt: Timestamp.fromMillis(Date.now() + DOWNLOAD_LINK_MINUTES * 60 * 1000),
    createdAt: FieldValue.serverTimestamp()
  });
  return { url: downloadBaseUrl() + '?t=' + token, expiresInMinutes: DOWNLOAD_LINK_MINUTES };
});

function downloadErrorPage(res, status, message){
  res.status(status).set('Cache-Control', 'no-store').type('html').send(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download unavailable</title>' +
    '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0a;color:#f5f3ee;font:15px/1.6 Inter,Arial,sans-serif;text-align:center;padding:24px">' +
    '<div><p style="letter-spacing:.24em;text-transform:uppercase;font-size:11px;color:#a7a7a7">The Unveiled Assembly</p><h1 style="font-weight:600;font-size:28px;margin:12px 0">Download link unavailable.</h1>' +
    '<p style="color:#a7a7a7;max-width:42ch;margin:0 auto 24px">' + message + '</p>' +
    '<a href="https://theunveiledassembly.com/" style="color:#f5f3ee">Return to My Assembly → Purchases &amp; Downloads</a></div></body>');
}

exports.digitalDownload = onRequest(async (req, res) => {
  if(req.method !== 'GET'){ res.status(405).send('Method Not Allowed'); return; }
  const token = String(req.query.t || '');
  if(!/^[a-f0-9]{64}$/.test(token)){ downloadErrorPage(res, 404, 'This link is not valid. Open your library and choose Download again.'); return; }
  const tokenRef = db.doc('digitalDownloadTokens/' + token);
  let grant;
  try {
    grant = await db.runTransaction(async tx => {
      const t = await tx.get(tokenRef);
      if(!t.exists) return { error: 'This link is not valid. Open your library and choose Download again.' };
      const data = t.data();
      if(data.used) return { error: 'Each download link works once. Open your library and choose Download again for a fresh link.' };
      if(data.expiresAt.toMillis() < Date.now()) return { error: 'This link expired. Download links last ' + DOWNLOAD_LINK_MINUTES + ' minutes — choose Download again in your library.' };
      const accessRef = db.doc('digitalAccess/' + data.accessId);
      const a = await tx.get(accessRef);
      if(!a.exists || a.data().uid !== data.uid || a.data().accessStatus !== 'active') return { error: 'This download is no longer available on your account.' };
      const f = await tx.get(db.doc('shopDigitalFiles/' + data.productId));
      if(!f.exists || !f.data().storagePath) return { error: 'This file is being updated. Please try again shortly.' };
      tx.update(tokenRef, { used: true, usedAt: FieldValue.serverTimestamp() });
      tx.update(accessRef, { downloadCount: FieldValue.increment(1), lastDownloadAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      tx.set(db.collection('digitalDownloadEvents').doc(), {
        accessId: data.accessId, uid: data.uid, productId: data.productId, orderId: a.data().orderId || null,
        productTitle: a.data().productTitle || '', at: FieldValue.serverTimestamp()
      });
      return { file: f.data(), title: a.data().productTitle || 'download' };
    });
  } catch (err) {
    logger.error('download transaction failed', err);
    downloadErrorPage(res, 500, 'Something went wrong preparing your download. Please try again.');
    return;
  }
  if(grant.error){ downloadErrorPage(res, 410, grant.error); return; }
  const safeName = (grant.file.fileName || grant.title).replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.pdf$/i, '') + '.pdf';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'attachment; filename="' + safeName + '"',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  getStorage().bucket().file(grant.file.storagePath).createReadStream()
    .on('error', err => {
      logger.error('download stream failed', err.message);
      if(!res.headersSent) downloadErrorPage(res, 500, 'The file could not be read. Please try again.'); else res.end();
    })
    .pipe(res);
});

exports.requestDigitalAccessEmail = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!uid) throw new HttpsError('unauthenticated', 'Please sign in first.');
  const accessId = String((request.data || {}).accessId || '');
  const ref = db.doc('digitalAccess/' + accessId);
  const snap = accessId ? await ref.get() : null;
  if(!snap || !snap.exists || snap.data().uid !== uid) throw new HttpsError('not-found', 'We could not find that purchase on your account.');
  return requestAccessEmail(ref, 'member');
});

// Owner-only actions from Owner Portal → Store → Orders. The owner role
// is re-checked here on every call; the browser's role is never trusted.
exports.manageDigitalAccess = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!(await callerIsOwner(uid))) throw new HttpsError('permission-denied', 'Only the ministry owner can do this.');
  const data = request.data || {};
  const action = String(data.action || '');
  const note = String(data.note || '').slice(0, 300);
  const log = { action, by: uid, at: new Date().toISOString(), ...(note ? { note } : {}) };

  if(action === 'grant-new'){
    const productId = String(data.productId || '');
    const email = String(data.email || '').trim().toLowerCase();
    const product = productId ? await db.doc('shopProducts/' + productId).get() : null;
    if(!product || !product.exists || product.data().type !== 'digital') throw new HttpsError('not-found', 'Choose a digital product.');
    const members = await db.collection('users').where('email', '==', email).limit(1).get();
    if(members.empty) throw new HttpsError('not-found', 'No My Assembly account uses that email yet. Ask them to create one first.');
    const memberUid = members.docs[0].id;
    const accessId = 'gift-' + productId + '_' + memberUid;
    await db.doc('digitalAccess/' + accessId).set({
      orderId: null, uid: memberUid, email, productId, productTitle: product.data().title || '',
      amountPaidCents: 0, currency: 'usd', stripeSessionId: null, paymentIntentId: null,
      paymentStatus: 'complimentary', accessStatus: 'active', accessSource: 'owner-grant',
      refundStatus: 'none', emailStatus: EMAIL_PROVIDER_CONNECTED ? 'queued' : 'not_connected',
      downloadCount: 0, lastDownloadAt: null,
      purchasedAt: FieldValue.serverTimestamp(), grantedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      ownerActions: FieldValue.arrayUnion(log)
    }, { merge: true });
    await shopAudit({ ...log, accessId, orderId: null, productId, customerUid: memberUid });
    return { ok: true, accessId };
  }

  const accessId = String(data.accessId || '');
  const ref = db.doc('digitalAccess/' + accessId);
  const snap = accessId ? await ref.get() : null;
  if(!snap || !snap.exists) throw new HttpsError('not-found', 'That order could not be found.');
  const access = snap.data();
  const stamp = { updatedAt: FieldValue.serverTimestamp(), ownerActions: FieldValue.arrayUnion(log) };
  if(action === 'grant'){
    if(access.paymentStatus !== 'paid' && access.paymentStatus !== 'complimentary') throw new HttpsError('failed-precondition', 'This order has no verified payment. Use "Give access to a member" for a complimentary copy.');
    await ref.update({ ...stamp, accessStatus: 'active', grantedAt: FieldValue.serverTimestamp() });
  } else if(action === 'revoke'){
    await ref.update({ ...stamp, accessStatus: 'revoked' });
  } else if(action === 'refunded'){
    // Records the refund on the website and removes access. The money
    // itself is returned from the Stripe Dashboard (which also reports
    // back here automatically through charge.refunded).
    await ref.update({ ...stamp, accessStatus: 'refunded', refundStatus: 'refunded' });
  } else if(action === 'resend'){
    await ref.update(stamp);
    return requestAccessEmail(ref, 'owner');
  } else {
    throw new HttpsError('invalid-argument', 'Unknown action.');
  }
  await shopAudit({ ...log, accessId, orderId: access.orderId || null, productId: access.productId || null, customerUid: access.uid || null });
  return { ok: true };
});

/* ---------------------------------------------------------------
   Resources Shop — owner-only order actions and store status.

   shopAuditLog/{id} (owner read, server write only) is the store-wide
   trail of every consequential owner action: access given/turned off,
   refunds issued, flags resolved, notes. Each entry also lands on the
   affected record's ownerActions[] so it reads in context.
   --------------------------------------------------------------- */
async function shopAudit(entry){
  await db.collection('shopAuditLog').add({ ...entry, at: FieldValue.serverTimestamp() });
}
function centsFromDollars(value){ return Math.round((Number(value) || 0) * 100); }

exports.manageShopOrder = onCall({ secrets: [STRIPE_SECRET_KEY], cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!(await callerIsOwner(uid))) throw new HttpsError('permission-denied', 'Only the ministry owner can do this.');
  const data = request.data || {};
  const action = String(data.action || '');
  const orderId = String(data.orderId || '');
  const note = String(data.note || '').trim().slice(0, 500);
  const ref = orderId ? db.doc('shopOrders/' + orderId) : null;
  const snap = ref ? await ref.get() : null;
  if(!snap || !snap.exists) throw new HttpsError('not-found', 'That order could not be found.');
  const order = snap.data();
  const log = { action, by: uid, at: new Date().toISOString(), ...(note ? { note } : {}) };

  if(action === 'refund'){
    // The owner confirms the exact amount in the portal; a stale screen
    // (the order changed since it loaded) is refused instead of guessed.
    if(data.confirmed !== true) throw new HttpsError('failed-precondition', 'Please confirm the refund first.');
    if(!['paid', 'partially_refunded'].includes(order.paymentStatus)) throw new HttpsError('failed-precondition', 'Only a paid order can be refunded.');
    if(!order.paymentIntentId) throw new HttpsError('failed-precondition', 'This order has no card payment to refund.');
    const paidCents = centsFromDollars(order.amountPaid);
    const refundedCents = centsFromDollars(order.amountRefunded);
    const remaining = paidCents - refundedCents;
    if(remaining <= 0) throw new HttpsError('failed-precondition', 'This order has already been refunded in full.');
    if(Number(data.expectedAmountCents) !== remaining) throw new HttpsError('failed-precondition', 'This order changed since you opened it. Refresh and try again.');
    const testRecord = order.testMode === true || /^cs_test_/.test(order.stripeSessionId || '');
    if(testRecord && stripeLiveMode()) throw new HttpsError('failed-precondition', 'This was a test payment. Refund it from the Stripe sandbox Dashboard.');
    if(!testRecord && !stripeLiveMode()) throw new HttpsError('failed-precondition', 'Live payments can only be refunded while live payments are switched on.');
    let refund;
    try {
      // Same key on a retry = the same refund, never a second one.
      refund = await stripe().refunds.create(
        { payment_intent: order.paymentIntentId, amount: remaining, reason: 'requested_by_customer', metadata: { kind: 'shop', id: orderId, requestedBy: uid } },
        { idempotencyKey: 'ua-shop-refund-' + orderId + '-' + refundedCents }
      );
    } catch (err) {
      logger.error('refund failed', orderId, err.message);
      throw new HttpsError('failed-precondition', 'Stripe could not issue this refund: ' + (err.message || 'unknown error'));
    }
    // Payment status and download access change when Stripe's verified
    // charge.refunded event arrives (markRefunded) — not here.
    await ref.update({ refundRequestedAt: FieldValue.serverTimestamp(), refundRequestedBy: uid, lastRefundId: refund.id, refundStatus: refund.status, ownerActions: FieldValue.arrayUnion({ ...log, amountCents: remaining, refundId: refund.id }), updatedAt: FieldValue.serverTimestamp() });
    await shopAudit({ ...log, orderId, amountCents: remaining, refundId: refund.id, customerUid: order.uid || null, testMode: testRecord });
    return { ok: true, refundId: refund.id, status: refund.status, amountCents: remaining };
  }
  if(action === 'resolve-flag'){
    const flag = String(data.flag || '');
    if(!(order.reviewFlags || []).includes(flag)) throw new HttpsError('not-found', 'That alert is already resolved.');
    await ref.update({ reviewFlags: FieldValue.arrayRemove(flag), resolvedFlags: FieldValue.arrayUnion({ flag, by: uid, at: log.at, ...(note ? { note } : {}) }), ownerActions: FieldValue.arrayUnion({ ...log, flag }), updatedAt: FieldValue.serverTimestamp() });
    await shopAudit({ ...log, orderId, flag, customerUid: order.uid || null });
    return { ok: true };
  }
  if(action === 'note'){
    if(!note) throw new HttpsError('invalid-argument', 'Write a note first.');
    await ref.update({ ownerActions: FieldValue.arrayUnion(log), updatedAt: FieldValue.serverTimestamp() });
    await shopAudit({ ...log, orderId, customerUid: order.uid || null });
    return { ok: true };
  }
  throw new HttpsError('invalid-argument', 'Unknown action.');
});

// What the Store Settings screen shows about payments. Never returns a key.
exports.shopStoreStatus = onCall({ secrets: [STRIPE_SECRET_KEY], cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!(await callerIsOwner(uid))) throw new HttpsError('permission-denied', 'Only the ministry owner can do this.');
  let mode = 'not-configured';
  try { mode = stripeLiveMode() ? 'live' : (/^(sk|rk)_test_/.test(stripeKey()) ? 'test' : 'not-configured'); } catch (err) { mode = 'not-configured'; }
  const testers = String(process.env.SANDBOX_TESTER_UIDS || '').split(',').map(v => v.trim()).filter(Boolean);
  return { stripeMode: mode, emailConnected: EMAIL_PROVIDER_CONNECTED, sandboxTesterCount: testers.length, today: easternToday() };
});

exports.startDigitalFileUpload = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!(await callerIsOwner(uid))) throw new HttpsError('permission-denied', 'Only the ministry owner can upload files.');
  const data = request.data || {};
  const productId = String(data.productId || '');
  const product = productId ? await db.doc('shopProducts/' + productId).get() : null;
  if(!product || !product.exists || product.data().type !== 'digital') throw new HttpsError('not-found', 'Choose a digital product first.');
  const sizeBytes = Math.floor(Number(data.sizeBytes) || 0);
  if(sizeBytes <= 0 || sizeBytes > MAX_PDF_BYTES) throw new HttpsError('invalid-argument', 'PDFs must be smaller than 200 MB.');
  const fileName = String(data.fileName || 'download.pdf').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'download.pdf';
  // The object name is chosen here, never by the browser.
  const storagePath = 'private/digital-products/' + productId + '/' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.pdf';
  const origin = request.rawRequest && request.rawRequest.headers ? request.rawRequest.headers.origin : undefined;
  const [uploadUrl] = await getStorage().bucket().file(storagePath).createResumableUpload({
    ...(origin && originAllowed(origin) ? { origin } : {}),
    metadata: { contentType: 'application/pdf' }
  });
  const ref = db.collection('digitalFileUploads').doc();
  await ref.set({
    productId, storagePath, fileName, sizeBytes, uid,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + UPLOAD_SESSION_HOURS * 3600 * 1000)
  });
  return { uploadId: ref.id, uploadUrl };
});

exports.finishDigitalFileUpload = onCall({ cors: ALLOWED_RETURN_ORIGINS }, async request => {
  const uid = request.auth ? request.auth.uid : null;
  if(!(await callerIsOwner(uid))) throw new HttpsError('permission-denied', 'Only the ministry owner can upload files.');
  const uploadId = String((request.data || {}).uploadId || '');
  const ref = uploadId ? db.doc('digitalFileUploads/' + uploadId) : null;
  const snap = ref ? await ref.get() : null;
  if(!snap || !snap.exists) throw new HttpsError('not-found', 'That upload could not be found. Please upload the PDF again.');
  const upload = snap.data();
  if(upload.expiresAt.toMillis() < Date.now()) throw new HttpsError('deadline-exceeded', 'That upload expired. Please upload the PDF again.');
  const file = getStorage().bucket().file(upload.storagePath);
  const [exists] = await file.exists();
  if(!exists) throw new HttpsError('failed-precondition', 'The PDF did not finish uploading. Please try again.');
  const [meta] = await file.getMetadata();
  const size = Number(meta.size) || 0;
  const [head] = await file.download({ start: 0, end: 4 });
  if(size <= 0 || size > MAX_PDF_BYTES || head.toString('latin1') !== '%PDF-'){
    await file.delete().catch(() => {});
    await ref.delete();
    throw new HttpsError('invalid-argument', 'That file is not a PDF. Please choose a PDF file.');
  }
  const fileRef = db.doc('shopDigitalFiles/' + upload.productId);
  const previous = await fileRef.get();
  const prior = previous.exists ? previous.data() : {};
  const record = {
    productId: upload.productId, storagePath: upload.storagePath, fileName: upload.fileName,
    sizeBytes: size, contentType: 'application/pdf', autoDelivery: prior.autoDelivery !== false,
    // The replaced file is kept so a bad upload can be rolled back.
    previousStoragePath: prior.storagePath || null,
    uploadedAt: FieldValue.serverTimestamp(), uploadedBy: uid
  };
  await fileRef.set(record);
  await ref.delete();
  // Customers who paid while no PDF was attached were left waiting
  // (pending_delivery). With auto-delivery on, attaching the file now
  // unlocks them — only paid entries, never revoked or refunded ones.
  let delivered = 0;
  if(record.autoDelivery){
    const waiting = await db.collection('digitalAccess').where('productId', '==', upload.productId).where('accessStatus', '==', 'pending_delivery').get();
    const batch = db.batch();
    waiting.docs.filter(d => d.data().paymentStatus === 'paid').forEach(d => {
      delivered += 1;
      batch.update(d.ref, { accessStatus: 'active', grantedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ownerActions: FieldValue.arrayUnion({ action: 'grant', by: uid, at: new Date().toISOString(), note: 'Delivered automatically when the PDF was attached' }) });
    });
    if(delivered) await batch.commit();
  }
  await shopAudit({ action: prior.storagePath ? 'file-replaced' : 'file-uploaded', by: uid, at: new Date().toISOString(), productId: upload.productId, fileName: record.fileName, sizeBytes: size });
  logger.info('digital file attached', upload.productId);
  return { file: { fileName: record.fileName, sizeBytes: size, autoDelivery: record.autoDelivery }, delivered };
});


/* ---------------------------------------------------------------
   Owner Reports & Backups (functions/reports.js). Every entry point
   re-checks the owner role on the server.
   --------------------------------------------------------------- */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { createReports } = require('./reports');
const reports = createReports({ db, FieldValue, Timestamp, getStorage, HttpsError, logger, stripe, stripeLiveMode, callerIsOwner });
const REPORT_RUNTIME = { secrets: [STRIPE_SECRET_KEY], timeoutSeconds: 300, memory: '512MiB' };

// 8:00 AM New York time: monthly on the 1st; quarterly on Jan/Apr/Jul/Oct 1.
exports.monthlyOwnerReport = onSchedule({ schedule: '0 8 1 * *', timeZone: 'America/New_York', ...REPORT_RUNTIME }, () => reports.runScheduled('monthly'));
exports.quarterlyOwnerReport = onSchedule({ schedule: '0 8 1 1,4,7,10 *', timeZone: 'America/New_York', ...REPORT_RUNTIME }, () => reports.runScheduled('quarterly'));
exports.generateOwnerReport = onCall({ cors: ALLOWED_RETURN_ORIGINS, ...REPORT_RUNTIME }, request => reports.generateNow(request));
exports.createOwnerReportLink = onCall({ cors: ALLOWED_RETURN_ORIGINS }, request => reports.fileLink(request));
exports.issueOwnerReportEmailLink = onCall({ cors: ALLOWED_RETURN_ORIGINS }, request => reports.issueEmailLink(request));
exports.ownerReportLinkDetails = onCall({ cors: ALLOWED_RETURN_ORIGINS }, request => reports.linkDetails(request));
exports.createOwnerBackup = onCall({ cors: ALLOWED_RETURN_ORIGINS, timeoutSeconds: 540, memory: '1GiB' }, request => reports.createBackup(request));
exports.ownerReportFile = onRequest(async (req, res) => {
  try { await reports.serveFile(req, res); }
  catch (err) { logger.error('report file failed', err.message); if(!res.headersSent) res.status(500).send('The file could not be opened.'); }
});
