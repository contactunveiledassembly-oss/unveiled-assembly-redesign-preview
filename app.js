/* ============================================================
   The Unveiled Assembly — shared app shell + Firebase logic
   Loaded via <script type="module" src="app.js"> on every page.
   Injects the nav, footer, and the three dialogs (Member Portal,
   Booking, Share Your Story) so no markup is duplicated across
   pages. All Firebase/auth/booking/admin logic below is carried
   over unchanged from the original single-file build.
   ============================================================ */

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword as _createUserWithEmailAndPassword,
  signInWithEmailAndPassword as _signInWithEmailAndPassword,
  onAuthStateChanged as _onAuthStateChanged,
  signOut as _signOut,
  updateProfile as _updateProfile,
  sendPasswordResetEmail as _sendPasswordResetEmail,
  sendEmailVerification as _sendEmailVerification,
  RecaptchaVerifier as _RecaptchaVerifier,
  signInWithPhoneNumber as _signInWithPhoneNumber,
  linkWithPhoneNumber as _linkWithPhoneNumber,
  reauthenticateWithCredential as _reauthenticateWithCredential,
  EmailAuthProvider, verifyBeforeUpdateEmail as _verifyBeforeUpdateEmail, unlink as _unlink,
  setPersistence, browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js";
import {
  getFirestore, doc, setDoc, getDoc, collection, query, where,
  getDocs, updateDoc, deleteDoc, serverTimestamp, runTransaction, orderBy, limit, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-functions.js";
import { initSiteManagement } from "./site-management.js?v=int-20261130";
import * as TeachingCore from "./teaching-platform.js?v=int-20261130";
import { initEventsSystem } from "./events-system.js?v=5";
import { initOwnerSimulation } from "./owner-simulation.js?v=2";
// shop-admin.js imports shop-system.js with this same ?v= — keep them
// equal so the browser loads one copy of the module.
import { initShopSystem } from "./shop-system.js?v=int-20261130";
import { initDigitalLibrary } from "./digital-library.js?v=int-20261130";
import { initShopAdmin } from "./shop-admin.js?v=int-20261130";
import { OWNER_NAV_GROUPS, groupForNav, buildOwnerAlerts, alertCounts, recordTone, toMs } from "./owner-portal-alerts.js?v=2";
import { initOwnerReports } from "./owner-reports.js?v=2";

/* ---------------------------------------------------------------
   Local-preview mode (DEMO_MODE). Mock sign-in, sample data and the
   "Preview build" footer run ONLY on an explicitly listed local
   development host (LOCAL_DEV_HOSTS below). Every other host — the
   production domain, GitHub Pages, a staging copy, or any unknown
   host — always uses real Firebase Authentication and the real
   database, protected by the Firestore security rules. When active,
   the auth functions below are replaced with sample, in-memory-only
   equivalents so a local preview never touches the real ministry's
   users, bookings, or Firestore data. All the real sign-in/booking/
   admin logic further down is unchanged — these wrappers are the only
   interception point.
   --------------------------------------------------------------- */
const PRODUCTION_HOSTS = ['theunveiledassembly.com', 'www.theunveiledassembly.com'];
// Temporary Firebase Hosting preview channel for end-to-end Stripe
// sandbox testing (PROJECT-CONTEXT §32). Runs the real site against the
// real database like production does; the Cloud Functions only hold
// Stripe test keys while this exists. Remove once launch testing is done.
const SANDBOX_PREVIEW_HOST = /^unveiledassembly--stripe-sandbox-[a-z0-9]+\.web\.app$/;
const IS_SANDBOX_PREVIEW = SANDBOX_PREVIEW_HOST.test(window.location.hostname);
// Explicit allowlist: being "not the production domain" is never enough.
const LOCAL_DEV_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const DEMO_MODE = LOCAL_DEV_HOSTS.includes(window.location.hostname) && !IS_SANDBOX_PREVIEW;
// Declared here (not just where initOwnerSimulation() runs, far below)
// because a couple of public-render functions near the top of the file
// run synchronously during page load, before that later line executes —
// referencing ownerSim there via a `const` would throw a "cannot access
// before initialization" error on every page load. It's reassigned to
// the real object once initOwnerSimulation() runs; until then it's null,
// which is also the correct answer for "is Demo Mode active" that early.
let ownerSim = null;
// Paid-PDF library (digital-library.js); set up beside the Shop below.
let digitalLibrary = null;
// Owner Portal → Reports & Backups (owner-reports.js).
let ownerReports = null;
// Used by generateConfirmationId() further down. Declared here (rather
// than beside that function) because the preview-data backfill runs
// very early during module load and needs this constant already
// initialized — a `const` isn't hoisted the way a function
// declaration is, so it has to physically come first.
const CONFIRMATION_ID_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O/1/I
// Matches the real ADMIN_EMAIL constant declared further down (used here
// only so demo sign-in can show what the admin Ministry View looks like).
const DEMO_ADMIN_EMAIL = 'contactunveiledassembly@gmail.com';

// Owner "Member View" preview — a pure read-layer lens, never a real
// auth/session change. While active, the member-facing render
// functions (myTeachingRegistrations, myBookings, etc.) read through
// effectiveMemberUid()/effectiveMemberEmail() below instead of
// currentUser/currentProfile directly, so they render a CHOSEN
// member's real records while the Owner's actual Firebase/demo auth
// session, role, and permissions never change. null member = the
// generic "Demo Member" placeholder (no real records, same empty
// state a brand-new member would see) until the Owner picks someone
// from the People system.
let ownerPreviewActive = false;
let ownerPreviewMember = null;
// Lets the Owner see a DRAFT note/resource/announcement rendered inside
// its real classroom context (per the requirement "without publishing
// the item") — a transient overlay object only, never written into
// CLASSROOM_CONTENT/CLASS_ANNOUNCEMENTS, so nothing is actually
// published just because it was previewed. Cleared whenever the
// classroom dialog closes so it never leaks into a later, real view.
let ownerPreviewDraftOverlay = null;
function effectiveMemberUid(){
  if(ownerPreviewActive) return ownerPreviewMember ? ownerPreviewMember.uid : '__owner_preview_demo__';
  return currentUser ? currentUser.uid : null;
}
function effectiveMemberEmail(){
  if(ownerPreviewActive) return ownerPreviewMember ? ownerPreviewMember.email : '';
  return currentProfile ? currentProfile.email : '';
}
function effectiveMemberName(){
  if(ownerPreviewActive) return ownerPreviewMember ? (ownerPreviewMember.name || ownerPreviewMember.email) : 'Demo Member';
  return currentProfile ? currentProfile.name : '';
}

let demoAuthCallback = null;
// Keeps the preview's fake sign-in alive across page loads (this is a
// static multi-page site, so every link click reloads app.js from
// scratch). Without this, onAuthStateChanged below would reset to
// signed-out on every navigation, which is what made the Owner Portal
// preview feel like it kept logging itself out.
const DEMO_SESSION_KEY = 'uaDemoSession';
const DEMO_SESSION_DAYS = 7;
function saveDemoSession(user){
  try {
    if(!user){ localStorage.removeItem(DEMO_SESSION_KEY); return; }
    const { uid, email, displayName, phoneNumber, emailVerified, role } = user;
    localStorage.setItem(DEMO_SESSION_KEY, JSON.stringify({
      uid, email, displayName, phoneNumber, emailVerified, role,
      expires: Date.now() + DEMO_SESSION_DAYS * 86400000
    }));
  } catch (err) { /* ignore storage failures — preview keeps working, just won't persist */ }
}
function loadDemoSession(){
  try {
    const raw = localStorage.getItem(DEMO_SESSION_KEY);
    if(!raw) return null;
    const saved = JSON.parse(raw);
    if(!saved || !saved.expires || saved.expires < Date.now()){ localStorage.removeItem(DEMO_SESSION_KEY); return null; }
    return saved;
  } catch (err) { return null; }
}
function demoUser(overrides){
  return Object.assign({
    uid: 'demo-member',
    email: 'demo@example.com',
    displayName: '',
    phoneNumber: null,
    emailVerified: true,
    role: 'member',
    reload: async () => {},
  }, overrides);
}
function demoSetUser(user){
  saveDemoSession(user);
  if(demoAuthCallback) demoAuthCallback(user);
}

async function createUserWithEmailAndPassword(authArg, email, password){
  if(DEMO_MODE){
    const isAdmin = email.toLowerCase() === DEMO_ADMIN_EMAIL;
    const user = demoUser({ uid: isAdmin ? 'demo-admin' : 'demo-member', email, role: isAdmin ? 'admin' : 'member' });
    demoSetUser(user);
    return { user };
  }
  return _createUserWithEmailAndPassword(authArg, email, password);
}
async function signInWithEmailAndPassword(authArg, email, password){
  if(DEMO_MODE){
    const isAdmin = email.toLowerCase() === DEMO_ADMIN_EMAIL;
    const user = demoUser({ uid: isAdmin ? 'demo-admin' : 'demo-member', email, displayName: isAdmin ? 'Yaunah' : 'Maya Johnson', role: isAdmin ? 'admin' : 'member' });
    demoSetUser(user);
    return { user };
  }
  return _signInWithEmailAndPassword(authArg, email, password);
}
function onAuthStateChanged(authArg, callback){
  if(DEMO_MODE){
    demoAuthCallback = callback;
    const saved = loadDemoSession();
    callback(saved ? demoUser(saved) : null);
    return () => { demoAuthCallback = null; };
  }
  return _onAuthStateChanged(authArg, callback);
}
async function signOut(authArg){
  if(DEMO_MODE){ demoSetUser(null); return; }
  return _signOut(authArg);
}
async function updateProfile(user, data){
  if(DEMO_MODE){ Object.assign(user, data); return; }
  return _updateProfile(user, data);
}
async function sendPasswordResetEmail(authArg, email){
  if(DEMO_MODE) return;
  return _sendPasswordResetEmail(authArg, email);
}
async function sendEmailVerification(user){
  if(DEMO_MODE){ if(user) user.emailVerified = true; return; }
  return _sendEmailVerification(user);
}
function RecaptchaVerifier(...args){
  if(DEMO_MODE){
    return { render: async () => 'demo-widget', clear(){}, verify: async () => 'demo-token' };
  }
  return new _RecaptchaVerifier(...args);
}
async function signInWithPhoneNumber(authArg, phone, verifier){
  if(DEMO_MODE){
    return { confirm: async (code) => {
      const user = demoUser({ phoneNumber: phone, displayName: 'Demo Member' });
      demoSetUser(user);
      return { user };
    } };
  }
  return _signInWithPhoneNumber(authArg, phone, verifier);
}
async function linkWithPhoneNumber(user, phone, verifier){
  if(DEMO_MODE){
    return { confirm: async (code) => { user.phoneNumber = phone; return { user }; } };
  }
  return _linkWithPhoneNumber(user, phone, verifier);
}
async function reauthenticateWithCredential(user, credential){
  if(DEMO_MODE) return { user };
  return _reauthenticateWithCredential(user, credential);
}
async function verifyBeforeUpdateEmail(user, newEmail){
  if(DEMO_MODE){ user.email = newEmail; return; }
  return _verifyBeforeUpdateEmail(user, newEmail);
}
async function unlink(user, providerId){
  if(DEMO_MODE){ user.phoneNumber = null; return user; }
  return _unlink(user, providerId);
}

/* ---------------------------------------------------------------
   Demo-mode sample data. Only ever read/written when DEMO_MODE is
   true — the real booking/admin/member functions below read and
   write Firestore exactly as before on the production domain, and
   fall into these in-memory-only sample lists everywhere else. None
   of this persists past a page refresh, and none of it is real.
   --------------------------------------------------------------- */
function demoNextWeekdayStr(targetDow, weeksAhead){
  const d = new Date();
  d.setDate(d.getDate() + ((targetDow + 7 - d.getDay()) % 7 || 7) + (weeksAhead || 0) * 7);
  return d.toISOString().slice(0, 10);
}
const DEMO_TUE1 = demoNextWeekdayStr(2, 0);
const DEMO_THU1 = demoNextWeekdayStr(4, 0);
const DEMO_TUE2 = demoNextWeekdayStr(2, 1);
// Matches the 3 hardcoded seed bookings below (demo-1/demo-2/demo-3) —
// starting at 1 here made the very first real booking collide with
// seed booking "demo-2" (same id, so lookups/detail views silently
// resolved to Amara Okafor's seed record instead of the new one).
let DEMO_BOOKING_SEQ = 3;
let DEMO_BOOKINGS = [
  { id: 'demo-1', slotId: DEMO_TUE1 + '_14:00', date: DEMO_TUE1, time: '14:00', sessionType: '30-minute', name: 'Jordan Lee', email: 'jordan@example.com', uid: null, status: 'pending' },
  { id: 'demo-2', slotId: DEMO_THU1 + '_15:00', date: DEMO_THU1, time: '15:00', sessionType: '15-minute', name: 'Amara Okafor', email: 'amara@example.com', uid: null, status: 'confirmed' },
  { id: 'demo-3', slotId: DEMO_TUE2 + '_16:00', date: DEMO_TUE2, time: '16:00', sessionType: '30-minute', name: 'Sam Rivera', email: 'sam@example.com', uid: null, status: 'confirmed' },
  { id: 'demo-member-session', slotId: DEMO_TUE1 + '_16:00', date: DEMO_TUE1, time: '16:00', sessionType: '30-minute', name: 'Maya Johnson', email: 'demo@example.com', uid: 'demo-member', status: 'confirmed', clientTimeZone: 'America/New_York', confirmationId: 'TUA-4J8M2Q' },
];
// A signed-in member's OWN real bookings in production — populated by
// loadMemberOwnBookings() (called on sign-in and right after a new
// booking is created), completely separate from DEMO_BOOKINGS. Before
// this existed, myBookings() only ever read DEMO_BOOKINGS regardless
// of mode, which is a real bug: a production member's "My Sessions"
// list, and anything built on it (reschedule/cancel), never actually
// loaded their real Firestore bookings at all — it just silently
// showed "No upcoming sessions" for every real visitor. Found and
// fixed while building the reschedule-window policy below, which
// needs real booking data (createdAt, in particular) to work at all.
let MEMBER_OWN_BOOKINGS = [];
let MEMBER_OWN_TEACHING_REGISTRATIONS = [];
let MEMBER_OWN_ENROLLMENTS = [];
let MEMBER_OWN_NOTIFICATIONS = [];
let MEMBER_OWN_SUBMISSIONS = { prayer: [], testimonies: [] };

function memberRecordTime(value){
  if(!value) return 0;
  if(typeof value.toMillis === 'function') return value.toMillis();
  if(typeof value.toDate === 'function') return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

async function loadMemberOwnBookings(){
  if(DEMO_MODE || !currentUser) return;
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('uid', '==', currentUser.uid)));
    MEMBER_OWN_BOOKINGS = [];
    snap.forEach(docSnap => MEMBER_OWN_BOOKINGS.push({ id: docSnap.id, ...docSnap.data() }));
    renderMemberSessionsList();
    if(typeof renderMemberDashboardPanels === 'function') renderMemberDashboardPanels();
  } catch (err) {
    console.error('[member] loadMemberOwnBookings failed', err);
  }
}

async function loadMemberOwnTeachingRegistrations(){
  if(DEMO_MODE || !currentUser) return;
  try {
    const snap = await getDocs(query(collection(db, 'teachingRegistrations'), where('uid', '==', currentUser.uid)));
    MEMBER_OWN_TEACHING_REGISTRATIONS = [];
    snap.forEach(docSnap => MEMBER_OWN_TEACHING_REGISTRATIONS.push({ id: docSnap.id, ...docSnap.data() }));
    MEMBER_OWN_TEACHING_REGISTRATIONS.sort((a, b) => memberRecordTime(b.registeredAt) - memberRecordTime(a.registeredAt));
    if(typeof renderMemberClassesList === 'function') renderMemberClassesList();
    if(typeof renderMemberDashboardPanels === 'function') renderMemberDashboardPanels();
    if(typeof renderMemberPurchases === 'function') renderMemberPurchases();
  } catch (err) {
    console.error('[member] loadMemberOwnTeachingRegistrations failed', err);
  }
}

async function loadMemberOwnEnrollments(){
  if(DEMO_MODE || !currentUser) return;
  try {
    const snap = await getDocs(query(collection(db, 'classEnrollments'), where('memberUid', '==', currentUser.uid)));
    MEMBER_OWN_ENROLLMENTS = [];
    snap.forEach(docSnap => MEMBER_OWN_ENROLLMENTS.push({ id: docSnap.id, ...docSnap.data() }));
    if(typeof renderMemberClassesList === 'function') renderMemberClassesList();
    if(typeof renderMemberDashboardPanels === 'function') renderMemberDashboardPanels();
  } catch (err) {
    console.error('[member] loadMemberOwnEnrollments failed', err);
  }
}

async function loadMemberOwnNotifications(){
  if(DEMO_MODE || !currentUser) return;
  try {
    const snap = await getDocs(query(collection(db, 'memberNotifications'), where('uid', '==', currentUser.uid)));
    MEMBER_OWN_NOTIFICATIONS = [];
    snap.forEach(docSnap => MEMBER_OWN_NOTIFICATIONS.push({ id: docSnap.id, ...docSnap.data() }));
    MEMBER_OWN_NOTIFICATIONS.sort((a, b) => memberRecordTime(b.createdAt) - memberRecordTime(a.createdAt));
    if(typeof renderMemberNotifications === 'function') renderMemberNotifications();
    if(typeof renderMemberRecentUpdates === 'function') renderMemberRecentUpdates();
  } catch (err) {
    console.error('[member] loadMemberOwnNotifications failed', err);
  }
}

async function loadMemberOwnSubmissions(){
  if(DEMO_MODE || !currentUser) return;
  try {
    const [prayerSnap, testimonySnap] = await Promise.all([
      getDocs(query(collection(db, 'prayerRequests'), where('uid', '==', currentUser.uid))),
      getDocs(query(collection(db, 'testimonials'), where('uid', '==', currentUser.uid)))
    ]);
    MEMBER_OWN_SUBMISSIONS = { prayer: [], testimonies: [] };
    prayerSnap.forEach(docSnap => MEMBER_OWN_SUBMISSIONS.prayer.push({ id: docSnap.id, ...docSnap.data() }));
    testimonySnap.forEach(docSnap => MEMBER_OWN_SUBMISSIONS.testimonies.push({ id: docSnap.id, ...docSnap.data() }));
    MEMBER_OWN_SUBMISSIONS.prayer.sort((a, b) => memberRecordTime(b.createdAt) - memberRecordTime(a.createdAt));
    MEMBER_OWN_SUBMISSIONS.testimonies.sort((a, b) => memberRecordTime(b.createdAt) - memberRecordTime(a.createdAt));
    if(typeof renderMemberSubmissions === 'function') renderMemberSubmissions();
  } catch (err) {
    console.error('[member] loadMemberOwnSubmissions failed', err);
  }
}
// Location fields added for the Member Location feature — the extra
// demo-m4..demo-m23 entries below exist ONLY so Location Analytics
// (Owner Portal -> People) has enough realistic spread to actually
// demonstrate a state map, a top-cities table, and regional/filter
// breakdowns in preview mode; they're bare name/email/location/
// createdAt records, not full member accounts (no bookings/
// registrations tied to them, unlike Jordan/Amara/Sam/Maya above them,
// which already have real demo activity elsewhere and keep their
// existing ids/names/emails unchanged here). One entry (demo-m23)
// deliberately has no location at all, to demo the "members without
// location data" case real pre-this-feature accounts will have.
let DEMO_MEMBERS = [
  { id: 'demo-m1', name: 'Jordan Lee', email: 'jordan@example.com', role: 'member', state: 'Georgia', city: 'Macon', createdAt: demoPastTimestamp(210, 9, 0) },
  { id: 'demo-m2', name: 'Amara Okafor', email: 'amara@example.com', role: 'member', state: 'North Carolina', city: 'Charlotte', createdAt: demoPastTimestamp(140, 14, 30) },
  { id: 'demo-m3', name: 'Sam Rivera', email: 'sam@example.com', role: 'member', state: 'Texas', city: 'Houston', createdAt: demoPastTimestamp(60, 11, 0) },
  { id: 'demo-member', name: 'Maya Johnson', email: 'demo@example.com', role: 'member', state: 'Georgia', city: 'Macon', createdAt: demoPastTimestamp(95, 16, 0) },
  { id: 'demo-m4', name: 'Renee Carter', email: 'renee.c@example.com', role: 'member', state: 'Georgia', city: 'Macon', createdAt: demoPastTimestamp(18, 10, 0) },
  { id: 'demo-m5', name: 'Terrence Boyd', email: 'terrence.b@example.com', role: 'member', state: 'Georgia', city: 'Macon', createdAt: demoPastTimestamp(5, 8, 45) },
  { id: 'demo-m6', name: 'Danielle Foster', email: 'danielle.f@example.com', role: 'member', state: 'Georgia', city: 'Atlanta', createdAt: demoPastTimestamp(400, 12, 0) },
  { id: 'demo-m7', name: 'Marcus Whitfield', email: 'marcus.w@example.com', role: 'member', state: 'Georgia', city: 'Atlanta', createdAt: demoPastTimestamp(75, 19, 15) },
  { id: 'demo-m8', name: 'Alicia Byrd', email: 'alicia.b@example.com', role: 'member', state: 'Georgia', city: 'Atlanta', createdAt: demoPastTimestamp(2, 9, 30) },
  { id: 'demo-m9', name: 'Kevin Dunbar', email: 'kevin.d@example.com', role: 'member', state: 'Georgia', city: 'Savannah', createdAt: demoPastTimestamp(230, 13, 0) },
  { id: 'demo-m10', name: 'Patrice Holloway', email: 'patrice.h@example.com', role: 'member', state: 'Georgia', city: 'Augusta', createdAt: demoPastTimestamp(310, 17, 0) },
  { id: 'demo-m11', name: 'Devon Lattimore', email: 'devon.l@example.com', role: 'member', state: 'North Carolina', city: 'Charlotte', createdAt: demoPastTimestamp(20, 9, 0) },
  { id: 'demo-m12', name: 'Yolanda Pierce', email: 'yolanda.p@example.com', role: 'member', state: 'North Carolina', city: 'Raleigh', createdAt: demoPastTimestamp(150, 14, 0) },
  { id: 'demo-m13', name: 'Isaiah Monroe', email: 'isaiah.m@example.com', role: 'member', state: 'Florida', city: 'Jacksonville', createdAt: demoPastTimestamp(80, 10, 30) },
  { id: 'demo-m14', name: 'Brianna Cole', email: 'brianna.c@example.com', role: 'member', state: 'Florida', city: 'Orlando', createdAt: demoPastTimestamp(12, 15, 0) },
  { id: 'demo-m15', name: 'Trevon Ashby', email: 'trevon.a@example.com', role: 'member', state: 'Texas', city: 'Dallas', createdAt: demoPastTimestamp(500, 11, 0) },
  { id: 'demo-m16', name: 'Simone Adeyemi', email: 'simone.a@example.com', role: 'member', state: 'South Carolina', city: 'Columbia', createdAt: demoPastTimestamp(45, 16, 30) },
  { id: 'demo-m17', name: 'Gregory Hutchins', email: 'gregory.h@example.com', role: 'member', state: 'South Carolina', city: 'Charleston', createdAt: demoPastTimestamp(260, 9, 0) },
  { id: 'demo-m18', name: 'Faith Okonkwo', email: 'faith.o@example.com', role: 'member', state: 'Tennessee', city: 'Nashville', createdAt: demoPastTimestamp(90, 13, 30) },
  { id: 'demo-m19', name: 'Bryce Coleman', email: 'bryce.c@example.com', role: 'member', state: 'Ohio', city: 'Columbus', createdAt: demoPastTimestamp(180, 10, 0) },
  { id: 'demo-m20', name: 'Nadia Simmons', email: 'nadia.s@example.com', role: 'member', state: 'New York', city: 'New York', createdAt: demoPastTimestamp(340, 20, 0) },
  { id: 'demo-m21', name: 'Elijah Vance', email: 'elijah.v@example.com', role: 'member', state: 'California', city: 'Los Angeles', createdAt: demoPastTimestamp(25, 18, 0) },
  { id: 'demo-m22', name: 'Camille Burrell', email: 'camille.b@example.com', role: 'member', state: 'Georgia', city: 'macon', createdAt: demoPastTimestamp(3, 8, 0) },
  { id: 'demo-m23', name: 'Anthony Reyes', email: 'anthony.r@example.com', role: 'member', state: '', city: '', createdAt: demoPastTimestamp(600, 12, 0) },
];
let DEMO_BLOCKED_DATES = [demoNextWeekdayStr(4, 2)];
// Temporary slot holds (Phase 6) — in demo mode these just live in this
// array; in real mode the equivalent lives in the bookingHolds collection.
let DEMO_HOLDS = [];

/* ---------------------------------------------------------------
   Teaching Manager sample data. Same shape as the real `teachings`
   collection's public-safe fields (no Zoom info ever lives here or
   in the real public collection — see loadTeachingPageConfig below).
   --------------------------------------------------------------- */
function demoTeachingDefaults(){
  return {
    subtitle: '', shortDescription: '', fullDescription: '', whatYouWillLearn: [],
    instructor: 'The Unveiled Assembly', category: '', endTime: null,
    timeZone: 'America/New_York', isFree: false, capacity: null, unlimitedCapacity: true,
    format: 'zoom', location: null, featured: false, archived: false,
    artwork: { hero: '', heroMobile: '', card: '', focalX: 50, focalY: 50, zoom: 100, overlayStrength: 45 }
  };
}
const DEMO_TEACHINGS = {
  'demo-discernment': { id: 'demo-discernment', ...demoTeachingDefaults(),
    title: 'Discernment', subtitle: 'The Ability to See Clearly', category: 'Discernment',
    shortDescription: 'A deep dive into spiritual discernment — what it is, how to recognize it, and how to sharpen it in a world full of confusion.',
    fullDescription: 'A deep dive into spiritual discernment — what it is, how to recognize it, and how to sharpen it in a world full of confusion.',
    whatYouWillLearn: ['What spiritual discernment is', 'Types of discernment', 'How to recognize what you are perceiving', 'Biblical examples', 'Discernment vs. assumption', 'Practical exercises'],
    date: demoNextWeekdayStr(4, 0), startTime: '19:30', price: 25, capacity: 50, unlimitedCapacity: false,
    status: 'registration-open', featured: true,
    // Scenery placeholder so the featured hero/card show real
    // photography instead of the plain category gradient — reuses an
    // already-approved site photo, not a new or stock image. Swap
    // anytime from Teaching Manager -> this class -> Images.
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/one-on-one/hero-v4.jpg' } },
  'demo-prophetic': { id: 'demo-prophetic', ...demoTeachingDefaults(),
    title: 'The Prophetic', subtitle: 'Developing Prophetic Sensitivity', category: 'Prophetic',
    shortDescription: 'Understanding the prophetic gift and how to grow in spiritual sensitivity and maturity.',
    fullDescription: 'Understanding the prophetic gift and how to grow in spiritual sensitivity and maturity.',
    whatYouWillLearn: ['What the prophetic gift is', 'How prophetic sensitivity develops', 'Testing and confirming what you sense'],
    date: demoNextWeekdayStr(4, 1), startTime: '19:30', price: 25,
    status: 'published',
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/one-on-one/expect-v3.jpg' } },
  'demo-voice': { id: 'demo-voice', ...demoTeachingDefaults(),
    title: 'Hearing the Voice of God', subtitle: 'Recognizing How He Speaks', category: 'Hearing the Voice of God',
    shortDescription: 'Learning to recognize and respond to the voice of God in everyday life.',
    fullDescription: 'Learning to recognize and respond to the voice of God in everyday life.',
    date: demoNextWeekdayStr(4, 2), startTime: '19:30', price: 25,
    status: 'draft',
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/one-on-one/hero.png' } },
  'demo-warfare': { id: 'demo-warfare', ...demoTeachingDefaults(),
    title: 'Spiritual Warfare', subtitle: 'Understanding The Invisible', category: 'Spiritual Warfare',
    shortDescription: 'A grounded look at spiritual warfare — what Scripture actually says, and how to stand without fear.',
    fullDescription: 'A grounded look at spiritual warfare — what Scripture actually says, and how to stand without fear.',
    date: demoNextWeekdayStr(4, 3), startTime: '19:30', price: 25,
    status: 'published',
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/one-on-one/closing-v3.jpg' } },
  'demo-identity': { id: 'demo-identity', ...demoTeachingDefaults(),
    title: 'Identity in Christ', subtitle: 'Know Who You Are', category: 'Identity',
    shortDescription: 'Rooting your sense of self in who God says you are, not in performance or circumstance.',
    fullDescription: 'Rooting your sense of self in who God says you are, not in performance or circumstance.',
    date: demoNextWeekdayStr(4, 4), startTime: '19:30', price: 25,
    status: 'published',
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/beliefs-hero-v3.jpg' } },
  'demo-foundations': { id: 'demo-foundations', ...demoTeachingDefaults(),
    title: 'Foundations of Faith', subtitle: 'Rooted Before You Rise', category: 'Foundations',
    shortDescription: 'A practical foundation for understanding grace, identity, prayer, and spiritual maturity.',
    fullDescription: 'A practical foundation for understanding grace, identity, prayer, and spiritual maturity.',
    date: new Date(Date.now() - 21 * 86400000).toISOString().slice(0, 10), startTime: '19:00', price: 20,
    status: 'published',
    artwork: { ...demoTeachingDefaults().artwork, hero: 'assets/one-on-one/booking.png' } },
};
let DEMO_TEACHING_ZOOM = {
  'demo-discernment': { zoomUrl: 'https://zoom.us/j/demo', meetingId: '000 000 0000', passcode: 'demo' },
  // Added so every class the sample member ("Maya Johnson") is
  // registered for shows a complete Classroom example — without this,
  // three of her four classrooms silently hid their whole Zoom section
  // (renderClassroomZoomInfo hides it entirely when no zoomUrl exists,
  // rather than showing anything broken) since only Discernment had
  // Zoom info seeded before.
  'demo-prophetic': { zoomUrl: 'https://zoom.us/j/demo', meetingId: '111 111 1111', passcode: 'demo' },
  'demo-warfare': { zoomUrl: 'https://zoom.us/j/demo', meetingId: '222 222 2222', passcode: 'demo' },
  'demo-foundations': { zoomUrl: 'https://zoom.us/j/demo', meetingId: '333 333 3333', passcode: 'demo' }
};
function demoPastTimestamp(daysAgo, hour, minute){
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}
// Sample class registrations for the Ministry Portal's Registrations area.
// Same demo/preview shape a real registration gets in createTeachingRegistration
// below — registeredAt, attendanceStatus and notes are recorded for real on
// every new registration; only these seed rows and their dates are sample data.
let DEMO_TEACHING_REGISTRATIONS = [
  { id: 'demo-reg-1', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Kayla', lastName: 'R.', email: 'kayla@example.com', phone: '+15555550123', uid: null,
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, notes: '',
    registeredAt: demoPastTimestamp(6, 20, 43) },
  { id: 'demo-reg-2', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Marcus', lastName: 'J.', email: 'marcus@example.com', phone: '+15555550188', uid: null,
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, notes: '',
    registeredAt: demoPastTimestamp(5, 18, 10) },
  { id: 'demo-reg-3', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Jasmine', lastName: 'T.', email: 'jasmine@example.com', phone: '', uid: null,
    status: 'pending_payment', attendanceStatus: 'not-marked', amountPaid: 0, notes: '',
    registeredAt: demoPastTimestamp(2, 11, 2) },
  { id: 'demo-reg-4', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Sam', lastName: 'Rivera', email: 'sam@example.com', phone: '+15555550199', uid: null,
    status: 'cancelled', attendanceStatus: 'not-marked', amountPaid: 0, notes: 'Requested refund — schedule conflict.',
    registeredAt: demoPastTimestamp(9, 9, 27) },
  { id: 'demo-reg-5', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Taylor', lastName: 'B.', email: 'taylor@example.com', phone: '+15555550142', uid: null,
    status: 'confirmed', attendanceStatus: 'no-show', amountPaid: 25, notes: '',
    registeredAt: demoPastTimestamp(8, 13, 55) },
  { id: 'demo-reg-6', teachingId: 'demo-prophetic', teachingTitle: 'The Prophetic', teachingDate: DEMO_TEACHINGS['demo-prophetic'].date,
    firstName: 'Amara', lastName: 'Okafor', email: 'amara@example.com', phone: '+15555550166', uid: null,
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, notes: '',
    registeredAt: demoPastTimestamp(4, 16, 34) },
  { id: 'demo-reg-7', teachingId: 'demo-identity', teachingTitle: 'Identity in Christ', teachingDate: DEMO_TEACHINGS['demo-identity'].date,
    firstName: 'Marcus', lastName: 'J.', email: 'marcus@example.com', phone: '+15555550188', uid: null,
    status: 'confirmed', attendanceStatus: 'attended', amountPaid: 25, notes: 'Asked a great follow-up question about identity vs. performance.',
    registeredAt: demoPastTimestamp(10, 20, 5) },
  { id: 'demo-member-reg-1', teachingId: 'demo-discernment', teachingTitle: 'Discernment', teachingDate: DEMO_TEACHINGS['demo-discernment'].date,
    firstName: 'Maya', lastName: 'Johnson', email: 'demo@example.com', phone: '+14785550124', uid: 'demo-member',
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, smsConsent: true, confirmationId: 'TUA-248731', notes: '', registeredAt: demoPastTimestamp(7, 18, 30) },
  { id: 'demo-member-reg-2', teachingId: 'demo-prophetic', teachingTitle: 'The Prophetic', teachingDate: DEMO_TEACHINGS['demo-prophetic'].date,
    firstName: 'Maya', lastName: 'Johnson', email: 'demo@example.com', phone: '+14785550124', uid: 'demo-member',
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, confirmationId: 'TUA-58P2LH', notes: '', registeredAt: demoPastTimestamp(4, 16, 15) },
  { id: 'demo-member-reg-3', teachingId: 'demo-warfare', teachingTitle: 'Spiritual Warfare', teachingDate: DEMO_TEACHINGS['demo-warfare'].date,
    firstName: 'Maya', lastName: 'Johnson', email: 'demo@example.com', phone: '+14785550124', uid: 'demo-member',
    status: 'confirmed', attendanceStatus: 'not-marked', amountPaid: 25, confirmationId: 'TUA-91WK6C', notes: '', registeredAt: demoPastTimestamp(3, 14, 42) },
  { id: 'demo-member-reg-4', teachingId: 'demo-foundations', teachingTitle: 'Foundations of Faith', teachingDate: DEMO_TEACHINGS['demo-foundations'].date,
    firstName: 'Maya', lastName: 'Johnson', email: 'demo@example.com', phone: '+14785550124', uid: 'demo-member',
    status: 'confirmed', attendanceStatus: 'attended', amountPaid: 20, confirmationId: 'TUA-77F4ND', notes: '', registeredAt: demoPastTimestamp(35, 12, 10) },
];
let DEMO_TEACHING_REG_SEQ = 7;
let DEMO_TEACHING_SEQ = 1;

/* ---------------------------------------------------------------
   Shared markup injection
   --------------------------------------------------------------- */
// Pages nested in a subdirectory (currently just /shop/) set
// <body data-base="../"> so every root-relative link/asset the injected
// nav/footer/dialogs use still resolves correctly from that depth.
const BASE = document.body.dataset.base || '';

const NAV_LINKS = [
  { page: 'story', href: 'story.html', label: 'Our Story' },
  { page: 'beliefs', href: 'beliefs.html', label: 'Beliefs' },
  { page: 'gather', href: 'gather.html', label: 'Gather' },
  { page: 'events', href: 'events.html', label: 'Events' },
  { page: 'teachings', href: 'teachings.html', label: 'Teachings' },
  { page: 'one-on-one', href: 'one-on-one.html', label: 'One-on-One' },
  // Prayer lives in Connect's dropdown rather than the top row; it stays
  // in this list so page visibility and current-page marking still see it.
  { page: 'prayer', href: 'prayer.html', label: 'Prayer', parent: 'connect' },
  { page: 'connect', href: 'connect.html', label: 'Connect' },
  { page: 'give', href: 'give.html', label: 'Give' },
  { page: 'shop', href: 'shop/', label: 'Shop' },
];

// Owner-controlled per-page "Coming Soon" switch. Reuses the existing
// pageContent collection (one doc per page, already public-read/admin-write
// in firestore.rules) under the id 'visibility' instead of adding a new
// collection — avoids needing another rules deploy for this feature.
// Mutated in place (never reassigned) so the reference handed to
// site-management.js via initSiteManagement() stays live.
const PAGE_VISIBILITY_STORAGE_KEY = 'ua_preview_page_visibility_v1';
const PAGE_VISIBILITY = Object.fromEntries(NAV_LINKS.map(l => [l.page, true]));
async function loadPageVisibility(){
  try {
    if(DEMO_MODE){
      const raw = localStorage.getItem(PAGE_VISIBILITY_STORAGE_KEY);
      if(raw) Object.assign(PAGE_VISIBILITY, JSON.parse(raw));
      return;
    }
    const snap = await getDoc(doc(db, 'pageContent', 'visibility'));
    if(snap.exists()) Object.assign(PAGE_VISIBILITY, snap.data());
  } catch (err) { /* keep defaults (everything visible) */ }
}
async function savePageVisibility(){
  if(DEMO_MODE){ localStorage.setItem(PAGE_VISIBILITY_STORAGE_KEY, JSON.stringify(PAGE_VISIBILITY)); return; }
  await setDoc(doc(db, 'pageContent', 'visibility'), { ...PAGE_VISIBILITY, updatedAt: serverTimestamp() });
}
// Hides this page's own nav link wherever a toggled-off page is still
// reachable (every page renders the full nav), and — only on the toggled-off
// page itself — swaps the real content for a plain "Coming Soon" panel.
// A fixed overlay (not a content swap) so this works the same way on every
// page regardless of that page's own markup.
function applyPageVisibility(){
  // __siteWide is the master switch: off overrides every individual page
  // toggle (they keep their own saved state underneath — switching the
  // master back on just goes back to respecting each one again).
  const siteWideOff = PAGE_VISIBILITY.__siteWide === false;
  // The Events nav link also has its own hide reason (events-system.js's
  // pageMode) — only ever claim/release the hide owned by this toggle
  // (marked below), never clear a hide the other system owns.
  NAV_LINKS.forEach(l => {
    const hidden = siteWideOff || PAGE_VISIBILITY[l.page] === false;
    document.querySelectorAll('a[data-page="' + l.page + '"]').forEach(a => {
      if(hidden){ a.hidden = true; a.dataset.hiddenByPageVisibility = '1'; }
      else if(a.dataset.hiddenByPageVisibility){ a.hidden = false; delete a.dataset.hiddenByPageVisibility; }
    });
  });
  document.querySelectorAll('.nav-group').forEach(group => {
    group.hidden = [...group.querySelectorAll('.nav-sub a')].every(a => a.hidden);
  });
  const currentPage = document.body.dataset.page;
  const isNavPage = NAV_LINKS.some(l => l.page === currentPage);
  const isComingSoon = isNavPage && (siteWideOff || PAGE_VISIBILITY[currentPage] === false);
  let overlay = document.getElementById('pageComingSoonOverlay');
  if(isComingSoon){
    if(!overlay){
      overlay = document.createElement('div');
      overlay.id = 'pageComingSoonOverlay';
      overlay.className = 'page-coming-soon-overlay';
      const label = siteWideOff ? 'The Unveiled Assembly' : ((NAV_LINKS.find(l => l.page === currentPage) || {}).label || 'This Page');
      overlay.innerHTML = '<div class="page-coming-soon-content"><div class="eyebrow">' + escapeHtml(label) + '</div>' +
        '<h1 class="teaching-display">Coming<br>Soon.</h1>' +
        '<p class="page-coming-soon-sub">Stay updated — check back soon.</p>' +
        '<a href="' + BASE + 'index.html" class="btn">Return Home</a></div>';
      document.body.appendChild(overlay);
    }
  } else if(overlay){ overlay.remove(); }
}

// Real URL on file. Facebook/YouTube have no confirmed URL yet — marked
// coming-soon rather than guessed, per instruction not to invent links.
const SOCIAL_LINKS = [
  { name: 'Instagram', href: 'https://www.instagram.com/unveiledassembly?igsi=Y2RhZXdmcTRneHJn&amp;utm_source=qr', ready: true,
    icon: '<path d="M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5z"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1"/>' },
  { name: 'Facebook', href: '#', ready: false,
    icon: '<path d="M15 3h-2a5 5 0 0 0-5 5v2H6v4h2v7h4v-7h3l1-4h-4V8a1 1 0 0 1 1-1h3z"/>' },
  // The play triangle previously used a hardcoded dark fill as a
  // "cutout" against a filled background — but this icon has no fill
  // (matches the other outlined icons), so a hardcoded dark fill was
  // invisible against the dark nav. Uses currentColor like every other
  // icon here so it's always correctly visible against its background.
  { name: 'YouTube', href: '#', ready: false,
    icon: '<rect x="2" y="5" width="20" height="14" rx="4"/><path d="M10 9l6 3-6 3z" fill="currentColor" stroke="none"/>' },
];

// Instagram is the only active account right now — Facebook and YouTube
// stay in SOCIAL_LINKS (ready:false) so re-activating one later is a
// one-line flip, but a not-ready icon is no longer rendered at all
// (previously shown disabled/greyed-out; now fully hidden, per ministry
// decision — no placeholder icon, no href="#", nothing to click).
function socialIconsHtml(extraClass){
  return SOCIAL_LINKS.filter(s => s.ready).map(s => {
    const common = `href="${s.href}" target="_blank" rel="noopener noreferrer" aria-label="${s.name}"`;
    return `<a class="icon-btn ${extraClass || ''}" ${common}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4">${s.icon}</svg></a>`;
  }).join('');
}

function navHtml(){
  const linkHtml = l => `<a href="${BASE}${l.href}" data-page="${l.page}"${l.page === 'events' ? ' data-events-nav-link' : ''}>${l.label}</a>`;
  const links = NAV_LINKS.filter(l => !l.parent).map(l => {
    const children = NAV_LINKS.filter(c => c.parent === l.page);
    if(!children.length) return linkHtml(l);
    // Second-level menu: hover or click the parent to open it; the
    // parent's own page is the first item inside.
    return `<div class="nav-group" data-nav-group="${l.page}">` +
      `<button class="nav-group-toggle" type="button" aria-expanded="false" aria-controls="navSub-${l.page}">${l.label}</button>` +
      `<div class="nav-sub" id="navSub-${l.page}">${[l, ...children].map(linkHtml).join('')}</div></div>`;
  }).join('');
  return `
  <nav class="nav" id="nav">
    <a href="${BASE}index.html" class="brand" aria-label="The Unveiled Assembly home">
      <span class="brand-badge"><img class="brand-logo" src="${BASE}assets/ua-logo-transparent.png" alt="Unveiled Assembly logo" /></span>
      <span class="brand-text"><span class="line1">The Assembly</span><span class="line2">The Unveiled Assembly of Christ Jesus</span></span>
    </a>

    <div class="nav-mobile-panel" id="navMobilePanel">
      <div class="links" id="links">${links}</div>
      <div class="nav-right-controls" id="navRightControls">
        <div class="social-links" aria-label="Social media">${socialIconsHtml()}</div>
        <button class="nav-book-btn book-session" type="button" data-service="" aria-label="Book a session">Book A Session</button>
        <button class="account-btn" id="navMemberPortal" type="button" aria-label="Sign In" title="Sign In">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg>
          <span class="account-btn-label">Sign In</span>
        </button>
        <button class="cart-btn" id="cartBtn" type="button" title="Open shopping cart">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" style="width:13px;height:13px"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.6 13.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6L23 6H6"/></svg>
          <span>Cart 0</span>
        </button>
      </div>
    </div>

    <button class="menu-btn" id="menuBtn" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="navMobilePanel">☰</button>
  </nav>`;
}

function footerHtml(){
  return `
  <footer id="site-footer">
    <div class="footer-top">
      <div>
        <div class="footer-wordmark">THE<br>UNVEILED<br>ASSEMBLY</div>
        <div class="footer-social" aria-label="Social media">${socialIconsHtml('on-footer')}</div>
      </div>
      <div class="footer-identity">
        <p>Christ Revealed.<br>A People Unveiled.</p>
        <div class="copyright">© ${new Date().getFullYear()} The Unveiled Assembly of Christ Jesus</div>
      </div>
      <div class="footer-links">
        <a href="${BASE}story.html">Our Story</a>
        <a href="${BASE}beliefs.html">Beliefs</a>
        <a href="${BASE}events.html" data-events-nav-link>Events</a>
        <a href="${BASE}prayer.html">Prayer</a>
        <a href="${BASE}connect.html">Contact</a>
        <a href="${BASE}shop/">Shop</a>
        <a href="https://www.instagram.com/unveiledassembly?igsi=Y2RhZXdmcTRneHJn&amp;utm_source=qr" target="_blank" rel="noopener noreferrer">Instagram</a>
      </div>
    </div>
    ${DEMO_MODE ? '<div class="footer-bottom">Preview build — not the live site</div>' : ''}
  </footer>`;
}

// Shared "eye" icon for password show/hide toggles.
const EYE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" style="width:16px;height:16px"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" style="width:16px;height:16px"><path d="M3 3l18 18M10.6 10.6a3 3 0 0 0 4.24 4.24M9.9 4.24A11 11 0 0 1 12 4c7 0 11 8 11 8a17.7 17.7 0 0 1-3.15 4.15M6.5 6.5C3.6 8.3 2 12 2 12s2.5 5 7 6.6"/></svg>';

// A short, deliberately non-exhaustive list of common country codes. "Other"
// lets someone type a full E.164 number (+<country code><number>) directly
// if their country isn't listed, so no one is locked out.
// A compact flag + dial code is the visible label (matches modern checkout
// phone fields — a small code chip, not a full-width country name that
// competes visually with the number field beside it); `full` is the
// complete name kept as a title attribute for screen readers/hover.
const COUNTRY_CODES = [
  { code: '+1', label: '🇺🇸 +1', full: 'United States / Canada +1' },
  { code: '+44', label: '🇬🇧 +44', full: 'United Kingdom +44' },
  { code: '+234', label: '🇳🇬 +234', full: 'Nigeria +234' },
  { code: '+91', label: '🇮🇳 +91', full: 'India +91' },
  { code: '+254', label: '🇰🇪 +254', full: 'Kenya +254' },
  { code: '+233', label: '🇬🇭 +233', full: 'Ghana +233' },
  { code: '+27', label: '🇿🇦 +27', full: 'South Africa +27' },
  { code: '+61', label: '🇦🇺 +61', full: 'Australia +61' },
  { code: '+33', label: '🇫🇷 +33', full: 'France +33' },
  { code: '+49', label: '🇩🇪 +49', full: 'Germany +49' },
  { code: 'other', label: '🌐 Other', full: 'Other — type your full number with +country code' },
];
const COUNTRY_OPTIONS = COUNTRY_CODES.map(c => `<option value="${c.code}" title="${c.full}">${c.label}</option>`).join('');

/* ---------------------------------------------------------------
   Member Location — full U.S. state list (all 50 + DC), a fixed
   dropdown so every member's `state` field is one of exactly these
   full names (never "GA"/"ga"/"Georgia " typed three different ways),
   which is what keeps Location Analytics below accurate without any
   fuzzy-matching. STATE_REGIONS is the Southeast/Northeast/Midwest/
   Southwest/West grouping used by the Regional Analytics section —
   a standard, commonly-used U.S. regional breakdown (not an owner
   decision to make; there's no single official version, so this one
   was chosen as the most conventional split).
   --------------------------------------------------------------- */
const US_STATES = [
  'Alabama','Alaska','Arizona','Arkansas','California','Colorado','Connecticut','Delaware',
  'District of Columbia','Florida','Georgia','Hawaii','Idaho','Illinois','Indiana','Iowa',
  'Kansas','Kentucky','Louisiana','Maine','Maryland','Massachusetts','Michigan','Minnesota',
  'Mississippi','Missouri','Montana','Nebraska','Nevada','New Hampshire','New Jersey','New Mexico',
  'New York','North Carolina','North Dakota','Ohio','Oklahoma','Oregon','Pennsylvania','Rhode Island',
  'South Carolina','South Dakota','Tennessee','Texas','Utah','Vermont','Virginia','Washington',
  'West Virginia','Wisconsin','Wyoming'
];
const US_STATE_OPTIONS = '<option value="">Select your state…</option>' +
  US_STATES.map(s => '<option value="' + s + '">' + s + '</option>').join('');
const STATE_REGIONS = {
  'Connecticut':'Northeast','Maine':'Northeast','Massachusetts':'Northeast','New Hampshire':'Northeast',
  'Rhode Island':'Northeast','Vermont':'Northeast','New Jersey':'Northeast','New York':'Northeast','Pennsylvania':'Northeast',
  'Illinois':'Midwest','Indiana':'Midwest','Michigan':'Midwest','Ohio':'Midwest','Wisconsin':'Midwest',
  'Iowa':'Midwest','Kansas':'Midwest','Minnesota':'Midwest','Missouri':'Midwest','Nebraska':'Midwest',
  'North Dakota':'Midwest','South Dakota':'Midwest',
  'Delaware':'Southeast','District of Columbia':'Southeast','Florida':'Southeast','Georgia':'Southeast',
  'Maryland':'Southeast','North Carolina':'Southeast','South Carolina':'Southeast','Virginia':'Southeast',
  'West Virginia':'Southeast','Alabama':'Southeast','Kentucky':'Southeast','Mississippi':'Southeast','Tennessee':'Southeast',
  'Arkansas':'Southeast','Louisiana':'Southeast',
  'Arizona':'Southwest','New Mexico':'Southwest','Oklahoma':'Southwest','Texas':'Southwest',
  'Colorado':'West','Idaho':'West','Montana':'West','Nevada':'West','Utah':'West','Wyoming':'West',
  'Alaska':'West','California':'West','Hawaii':'West','Oregon':'West','Washington':'West'
};
const LOCATION_REGIONS_ORDER = ['Southeast','Northeast','Midwest','Southwest','West'];
function regionForState(state){ return STATE_REGIONS[state] || null; }
// Grouping key only (lowercase/trimmed/whitespace-collapsed) — never
// shown anywhere. What a member actually typed (member.city) is always
// what's displayed; this only prevents "Macon"/"macon"/"MACON " from
// being counted as three different cities in the analytics below.
function normalizeCityKey(city, state){
  const c = (city || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if(!c) return '';
  return c + '|' + (state || '');
}
// One consistent display label per normalized city — the FIRST spelling
// seen for that key wins, so the analytics table always shows a real
// member's actual typed spelling, never a synthesized/title-cased one.
function cityDisplayLabel(city, state){
  const trimmed = (city || '').trim().replace(/\s+/g, ' ');
  return trimmed + (state ? ', ' + stateAbbreviation(state) : '');
}
const STATE_ABBR = {
  'Alabama':'AL','Alaska':'AK','Arizona':'AZ','Arkansas':'AR','California':'CA','Colorado':'CO',
  'Connecticut':'CT','Delaware':'DE','District of Columbia':'DC','Florida':'FL','Georgia':'GA',
  'Hawaii':'HI','Idaho':'ID','Illinois':'IL','Indiana':'IN','Iowa':'IA','Kansas':'KS','Kentucky':'KY',
  'Louisiana':'LA','Maine':'ME','Maryland':'MD','Massachusetts':'MA','Michigan':'MI','Minnesota':'MN',
  'Mississippi':'MS','Missouri':'MO','Montana':'MT','Nebraska':'NE','Nevada':'NV','New Hampshire':'NH',
  'New Jersey':'NJ','New Mexico':'NM','New York':'NY','North Carolina':'NC','North Dakota':'ND',
  'Ohio':'OH','Oklahoma':'OK','Oregon':'OR','Pennsylvania':'PA','Rhode Island':'RI','South Carolina':'SC',
  'South Dakota':'SD','Tennessee':'TN','Texas':'TX','Utah':'UT','Vermont':'VT','Virginia':'VA',
  'Washington':'WA','West Virginia':'WV','Wisconsin':'WI','Wyoming':'WY'
};
function stateAbbreviation(state){ return STATE_ABBR[state] || state || ''; }
// A stylized "tile grid" layout (row/column position per state) for the
// Members By State visual — deliberately NOT a geographically precise
// map (no real US state boundary/path data is available to hand-author
// accurately in this environment, and getting that wrong would be
// worse than being honest about using an approximation). This is a
// common, legitimate alternative for exactly this kind of "which
// states have more" comparison — each state gets one equally-sized
// tile in roughly its real relative position, so Georgia still reads
// near Florida/Alabama/South Carolina and Maine still reads in the
// far northeast, etc. Every tile always renders (even at zero
// members) so the shape stays recognizable as the U.S.; intensity
// (color) is the only thing that changes with member count. The exact
// data (state names, real counts) is never inferred from this grid —
// it always comes from the same computed numbers as the table next to
// it, which is the actual source of truth per the "don't depend only
// on the map" requirement.
const STATE_GRID_POSITIONS = {
  'Alaska':[1,1], 'Maine':[1,11],
  'Washington':[2,1], 'Montana':[2,3], 'North Dakota':[2,5], 'Minnesota':[2,6], 'Wisconsin':[2,7], 'Michigan':[2,8], 'Vermont':[2,10], 'New Hampshire':[2,11],
  'Oregon':[3,1], 'Idaho':[3,2], 'Wyoming':[3,3], 'South Dakota':[3,5], 'Iowa':[3,6], 'Illinois':[3,7], 'Indiana':[3,8], 'New York':[3,10], 'Massachusetts':[3,11],
  'California':[4,1], 'Nevada':[4,2], 'Utah':[4,3], 'Colorado':[4,4], 'Nebraska':[4,5], 'Missouri':[4,6], 'Kentucky':[4,7], 'Ohio':[4,8], 'Pennsylvania':[4,9], 'New Jersey':[4,10], 'Connecticut':[4,11],
  'Arizona':[5,2], 'New Mexico':[5,4], 'Kansas':[5,5], 'Arkansas':[5,6], 'Tennessee':[5,7], 'West Virginia':[5,8], 'Virginia':[5,9], 'Maryland':[5,10], 'Rhode Island':[5,11],
  'Hawaii':[6,1], 'Oklahoma':[6,4], 'Louisiana':[6,6], 'Mississippi':[6,7], 'Alabama':[6,8], 'Georgia':[6,9], 'South Carolina':[6,10], 'Delaware':[6,11],
  'Texas':[7,4], 'North Carolina':[7,9], 'District of Columbia':[7,10],
  'Florida':[8,10]
};
function stateGridSpanRows(){ return 8; }
function stateGridSpanCols(){ return 11; }

// Account Settings block — identical markup used inside both the member
// and admin dashboards (they coexist in the DOM, just one hidden at a
// time), so every id is prefixed to stay unique. wireAccountSettings(p)
// below attaches the exact same JS logic to whichever prefix is used,
// so this isn't duplicated in two places.
function accountSettingsHtml(p){
  return `
        <article class="portal-panel" ${p === 'owner' ? 'data-owner-section="settings"' : ''}>
          <span class="portal-label">Account Settings</span>
          <div class="settings-row">
            <div class="settings-row-main">
              <strong>Email</strong>
              <small id="${p}AccountEmail">—</small>
            </div>
            <span class="verify-badge" id="${p}EmailBadge">Not Verified</span>
          </div>
          <button class="link-btn" type="button" id="${p}ChangeEmailBtn">Change Email</button>
          <div class="settings-subform" id="${p}ChangeEmailForm" hidden>
            <div class="portal-field">
              <label for="${p}ReauthPassword">Confirm your current password</label>
              <div class="password-field">
                <input id="${p}ReauthPassword" type="password" autocomplete="current-password" />
                <button type="button" class="password-toggle" data-toggle-for="${p}ReauthPassword" aria-label="Show password">${EYE_ICON}</button>
              </div>
            </div>
            <div class="portal-field">
              <label for="${p}NewEmail">New email address</label>
              <input id="${p}NewEmail" type="email" autocomplete="email" />
            </div>
            <button class="portal-primary" type="button" id="${p}SubmitChangeEmailBtn">Send Verification To New Email</button>
          </div>

          <div class="settings-row" style="margin-top:18px">
            <div class="settings-row-main">
              <strong>Phone</strong>
              <small id="${p}AccountPhone">Not added</small>
            </div>
            <span class="verify-badge" id="${p}PhoneBadge">Not Verified</span>
          </div>
          <button class="link-btn" type="button" id="${p}ChangePhoneBtn">Add / Change Phone</button>
          <div class="settings-subform" id="${p}ChangePhoneForm" hidden>
            <div class="portal-field phone-field">
              <label for="${p}NewPhoneNumber">New phone number</label>
              <div class="phone-input-row">
                <select id="${p}NewPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                <input id="${p}NewPhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" />
              </div>
            </div>
            <button class="portal-primary" type="button" id="${p}SendPhoneCodeBtn">Send Verification Code</button>
            <div id="${p}PhoneCodeStep" hidden>
              <div class="portal-field">
                <label for="${p}PhoneCode">6-digit code</label>
                <input id="${p}PhoneCode" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" />
              </div>
              <button class="portal-primary" type="button" id="${p}ConfirmPhoneCodeBtn">Confirm Code</button>
            </div>
            <div id="recaptcha-container-${p}settings"></div>
          </div>

          <div class="portal-status" id="${p}SettingsStatus" role="status" aria-live="polite"></div>
          <button class="portal-secondary" type="button" id="${p}SignOut" style="margin-top:16px">Sign Out</button>
        </article>`;
}

function dialogsHtml(){
  return `
  <dialog class="portal-dialog" id="memberPortalDialog" aria-label="My Assembly">
    <div class="portal-bar">
      <div class="portal-brand">
        <img src="${BASE}assets/ua-logo-tight.png" alt="" />
        <span>The Unveiled Assembly<br>of Christ Jesus</span>
      </div>
      <div class="portal-switch" aria-label="My Assembly navigation">
        <button class="active" type="button" data-portal-target="prospect" id="tabProspect">Sign In</button>
        <button type="button" data-portal-target="member" id="tabMember" hidden>My Assembly</button>
        <button type="button" data-portal-target="owner" id="tabOwner" hidden>Ministry View</button>
        <button type="button" data-portal-target="memberpreview" id="tabMemberViewPreview" hidden>Member View</button>
      </div>
      <button class="portal-close" id="closeMemberPortal" type="button" aria-label="Close My Assembly">×</button>
    </div>

    <div class="portal-view" data-portal-view="prospect">
      <div class="portal-two">
        <div class="portal-login">
          <div class="auth-brand">
            <img src="${BASE}assets/ua-logo-transparent.png" alt="" />
            <span class="auth-brand-name">The Assembly</span>
            <span class="auth-brand-official">The Unveiled Assembly of Christ Jesus</span>
          </div>
          <!-- Context line ("Sign in to continue booking your session.") set by
               requireAccountForBooking()/requireAccountForTeachingRegister(). -->
          <p class="auth-context" id="memberPortalTitle"></p>
          <div class="kicker on-light">Join or Sign In</div>

          <div class="auth-mode-tabs" role="tablist" aria-label="Sign in or create an account">
            <button type="button" class="auth-mode-tab active" data-auth-mode="signin" id="authTabSignIn" role="tab" aria-selected="true">Sign In</button>
            <button type="button" class="auth-mode-tab" data-auth-mode="register" id="authTabRegister" role="tab" aria-selected="false">Create Account</button>
          </div>

          <!-- ===== SIGN IN ===== -->
          <div class="auth-panel" data-auth-panel="signin">
            <div class="auth-entry-heading"><h4>Welcome Back</h4><p>Sign in to continue to your classes, sessions, and ministry resources.</p></div>

            <form id="emailSignInForm" data-auth-method-panel="email">
              <div class="portal-field">
                <label for="signinEmail">Email address</label>
                <input id="signinEmail" type="email" placeholder="you@example.com" autocomplete="email" required />
              </div>
              <div class="portal-field">
                <label for="signinPassword">Password</label>
                <div class="password-field">
                  <input id="signinPassword" type="password" placeholder="Enter your password" autocomplete="current-password" minlength="6" required />
                  <button type="button" class="password-toggle" data-toggle-for="signinPassword" aria-label="Show password">${EYE_ICON}</button>
                </div>
              </div>
              <button type="button" class="link-btn" id="showForgotPassword">Forgot Password?</button>
              <div class="portal-actions">
                <button class="portal-primary" type="submit" id="portalSignInBtn">Sign In</button>
              </div>
            </form>

            <div data-auth-method-panel="phone" hidden>
              <div class="portal-field phone-field">
                <label for="signinPhoneNumber">Phone number</label>
                <div class="phone-input-row">
                  <select id="signinPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                  <input id="signinPhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" />
                </div>
              </div>
              <button class="portal-primary" type="button" id="sendSigninCodeBtn">Send Verification Code</button>
              <div id="signinCodeStep" hidden>
                <div class="portal-field">
                  <label for="signinCode">6-digit code</label>
                  <input id="signinCode" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" />
                </div>
                <div class="portal-actions">
                  <button class="portal-primary" type="button" id="verifySigninCodeBtn">Verify and Sign In</button>
                </div>
                <button type="button" class="link-btn" id="resendSigninCodeBtn">Resend Code</button>
              </div>
              <p class="auth-switch-line"><a class="link-btn" href="${BASE}connect.html">Trouble Signing In?</a></p>
              <div id="recaptcha-container-signin"></div>
            </div>

            <div class="portal-status" id="portalLoginStatus" role="status" aria-live="polite"></div>
            <!-- Only the method not in use is shown (CSS hides .active), so
                 this reads as a single "use the other method" option. -->
            <div class="auth-method-tabs" role="tablist" aria-label="Sign-in method">
              <button type="button" class="auth-method-tab active" data-auth-method="email" id="signinMethodEmail" role="tab" aria-selected="true">Sign In With Email</button>
              <button type="button" class="auth-method-tab" data-auth-method="phone" id="signinMethodPhone" role="tab" aria-selected="false">Sign In With Phone Number</button>
            </div>
            <p class="auth-switch-line">Don't have an account? <button type="button" class="link-btn" data-switch-to="register">Create Account</button></p>
          </div>

          <!-- ===== FORGOT PASSWORD ===== -->
          <div class="auth-panel" data-auth-panel="forgot" hidden>
            <div class="auth-entry-heading"><h4>Reset Your Password</h4></div>
            <p class="auth-panel-intro">Enter your email and we'll send a link to reset your password.</p>
            <div class="portal-field">
              <label for="forgotEmail">Email address</label>
              <input id="forgotEmail" type="email" placeholder="you@example.com" autocomplete="email" />
            </div>
            <div class="portal-actions">
              <button class="portal-primary" type="button" id="sendResetBtn">Send Reset Link</button>
            </div>
            <button type="button" class="link-btn" data-switch-to="signin">← Back to Sign In</button>
            <div class="portal-status" id="forgotPasswordStatus" role="status" aria-live="polite"></div>
          </div>

          <!-- ===== CREATE ACCOUNT ===== -->
          <div class="auth-panel" data-auth-panel="register" hidden>
            <div class="auth-entry-heading"><h4>Create Your Account</h4><p>One account for your classes, sessions, and ministry resources.</p></div>
            <form id="registerForm">
              <div class="portal-field-row">
                <div class="portal-field"><label for="regFirstName">First name</label><input id="regFirstName" type="text" autocomplete="given-name" required /></div>
                <div class="portal-field"><label for="regLastName">Last name</label><input id="regLastName" type="text" autocomplete="family-name" required /></div>
              </div>
              <div class="portal-field">
                <label for="regEmail">Email address</label>
                <input id="regEmail" type="email" placeholder="you@example.com" autocomplete="email" required />
              </div>
              <div class="portal-field phone-field">
                <label for="regPhoneNumber">Phone number</label>
                <div class="phone-input-row">
                  <select id="regPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                  <input id="regPhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" required />
                </div>
              </div>
              <div class="member-location-block">
                <div class="admin-microlabel">Where Are You Located?</div>
                <p class="admin-hint">This helps us understand where our community is growing and plan future gatherings and outreach.</p>
                <div class="portal-field-row">
                  <div class="portal-field"><label for="regState">State *</label><select id="regState" required>${US_STATE_OPTIONS}</select></div>
                  <div class="portal-field"><label for="regCity">City <span class="admin-hint">(optional)</span></label><input id="regCity" type="text" autocomplete="address-level2" placeholder="e.g. Macon" /></div>
                </div>
              </div>
              <div class="portal-field">
                <label for="regPassword">Password</label>
                <div class="password-field">
                  <input id="regPassword" type="password" placeholder="At least 8 characters" autocomplete="new-password" minlength="8" required />
                  <button type="button" class="password-toggle" data-toggle-for="regPassword" aria-label="Show password">${EYE_ICON}</button>
                </div>
              </div>
              <div class="portal-field">
                <label for="regConfirmPassword">Confirm password</label>
                <div class="password-field">
                  <input id="regConfirmPassword" type="password" placeholder="Re-enter your password" autocomplete="new-password" minlength="8" required />
                  <button type="button" class="password-toggle" data-toggle-for="regConfirmPassword" aria-label="Show password">${EYE_ICON}</button>
                </div>
              </div>
              <div class="portal-field">
                <label class="permission-label"><input id="regAgeConfirm" type="checkbox" required /> <span>I confirm that I am at least 16 years old.</span></label>
              </div>
              <div class="portal-actions">
                <button class="portal-primary" type="submit" id="registerSubmitBtn">Create Account</button>
              </div>
              <p class="auth-switch-line">Already have an account? <button type="button" class="link-btn" data-switch-to="signin">Sign In</button></p>
            </form>
            <div class="portal-status" id="registerStatus" role="status" aria-live="polite"></div>
          </div>

          <!-- ===== POST-REGISTRATION VERIFICATION ===== -->
          <div class="auth-panel" data-auth-panel="verify" hidden>
            <!-- Step 1: phone (mandatory, blocking — shown first) -->
            <div data-verify-step="phone">
              <h4>Verify your phone number</h4>
              <p class="auth-panel-intro">We sent a 6-digit code to <strong id="verifyPhoneNumberLabel"></strong>. Enter it below to continue.</p>
              <div class="portal-field">
                <label for="verifyPhoneCode">6-digit code</label>
                <input id="verifyPhoneCode" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" />
              </div>
              <div class="portal-actions">
                <button class="portal-primary" type="button" id="confirmVerifyPhoneBtn">Verify Code</button>
              </div>
              <div class="verify-panel-links">
                <button type="button" class="link-btn" id="resendVerifyPhoneBtn">Resend Code</button>
                <button type="button" class="link-btn" id="changePhoneBtn">Wrong number? Change it</button>
              </div>
              <div id="changePhoneStep" hidden>
                <div class="portal-field phone-field">
                  <label for="changePhoneNumber">New phone number</label>
                  <div class="phone-input-row">
                    <select id="changePhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                    <input id="changePhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" />
                  </div>
                </div>
                <button class="portal-primary" type="button" id="sendToNewPhoneBtn">Send Code To This Number</button>
              </div>
              <div id="recaptcha-container-verify"></div>
            </div>

            <!-- Step 2: email (shown once phone is verified) -->
            <div data-verify-step="email" hidden>
              <h4>Check your email</h4>
              <p class="auth-panel-intro">We sent a verification link to <strong id="verifyEmailLabel"></strong>. Click it, then continue below — your current email stays active until then.</p>
              <div class="portal-actions">
                <button class="portal-primary" type="button" id="checkEmailVerifiedBtn">I've Verified — Continue</button>
              </div>
              <div class="verify-panel-links">
                <button type="button" class="link-btn" id="resendVerifyEmailBtn">Resend Verification Email</button>
                <button type="button" class="link-btn" id="changeEmailInVerifyBtn">Wrong email? Change it</button>
              </div>
              <div id="changeEmailInVerifyStep" hidden>
                <div class="portal-field">
                  <label for="changeEmailNewAddress">New email address</label>
                  <input id="changeEmailNewAddress" type="email" placeholder="you@example.com" autocomplete="email" />
                </div>
                <button class="portal-primary" type="button" id="sendToNewEmailBtn">Send Verification To This Address</button>
              </div>
            </div>

            <div class="portal-status" id="verifyStatus" role="status" aria-live="polite"></div>
          </div>

          <div class="portal-open-note">No account is needed to browse the website, give, request prayer, or submit a testimony. An account is required to book a one-on-one or register for a teaching.</div>
          <p class="auth-slogan" aria-hidden="true">Christ Revealed. A People Unveiled.</p>
        </div>
      </div>
    </div>

    <div class="portal-view member-portal-v2" data-portal-view="member" hidden>
      <div class="member-preview-bar" id="memberPreviewBar" hidden>
        <div class="member-preview-bar-label">
          <strong>Member Experience Preview</strong>
          <span>Viewing: <span id="memberPreviewViewingName">Demo Member</span></span>
        </div>
        <div class="member-preview-bar-actions">
          <div class="member-preview-selector-wrap">
            <input id="memberPreviewSearch" type="text" placeholder="Search name, email, phone, or confirmation ID…" autocomplete="off" />
            <div id="memberPreviewSearchResults" hidden></div>
          </div>
          <button type="button" class="admin-btn-ghost" id="exitMemberPreviewBtn">Exit Member View</button>
        </div>
      </div>

      <div class="member-topnav">
        <div class="member-topnav-brand">
          <img src="${BASE}assets/ua-logo-tight.png" alt="" />
          <span>The Unveiled Assembly</span>
        </div>
        <nav class="member-topnav-links" id="memberTabs" role="tablist" aria-label="Member Portal navigation">
          <button type="button" class="member-nav-link active" data-member-tab="dashboard">Home</button>
          <button type="button" class="member-nav-link" data-member-tab="classes">My Learning</button>
          <button type="button" class="member-nav-link" data-member-tab="sessions">My Schedule</button>
          <button type="button" class="member-nav-link" data-member-tab="receipts">Purchases &amp; Downloads</button>
          <button type="button" class="member-nav-link" data-member-tab="submissions">My Submissions</button>
          <button type="button" class="member-nav-link" data-member-tab="notifications">Notifications<span class="owner-nav-count" id="memberNotifCount" hidden>0</span></button>
          <button type="button" class="member-nav-link" data-member-tab="account">My Account</button>
        </nav>
        <div class="member-topnav-account">
          <span class="member-topnav-badge" id="memberAccountLabel">Student Account</span>
          <div class="member-topnav-avatar" id="memberTopnavAvatar">M</div>
          <span class="member-topnav-name" id="memberWelcomeName"></span>
        </div>
      </div>
      <div class="member-mobile-nav">
        <select id="memberMobileNavSelect" aria-label="Member Portal navigation">
          <option value="dashboard">Home</option>
          <option value="classes">My Learning</option>
          <option value="sessions">My Schedule / Appointments</option>
          <option value="receipts">Purchases &amp; Downloads</option>
          <option value="submissions">My Submissions</option>
          <option value="notifications">Notifications</option>
          <option value="account">My Account</option>
        </select>
      </div>

      <div class="verify-banner" id="verifyBanner" hidden>
        <span>Your account isn't verified yet — some features are limited.</span>
        <button type="button" class="link-btn" id="verifyBannerBtn">Verify Now</button>
      </div>

      <div data-member-panel="dashboard">
        <div class="member-hero">
          <div class="member-hero-copy">
            <div class="eyebrow">Member Portal</div>
            <h1 class="member-hero-title">Welcome Back,<br><span id="memberHeroName">Member</span></h1>
            <div class="hero-identity member-hero-identity">Prayer <span>•</span> Teaching <span>•</span> Presence</div>
            <p class="member-hero-verse">“Draw near to God, and He will draw near to you.”<cite>James 4:8</cite></p>
          </div>
          <div class="member-hero-tagline">Same People.<br>A Deeper You.</div>
        </div>

        <article class="portal-panel wine" id="memberWaitlistOfferCard" hidden style="margin-bottom:18px"></article>

        <div class="member-dash-grid">
          <article class="member-panel member-panel-feature" id="memberNextClassCard"></article>
          <article class="member-panel member-booked-panel">
            <div class="member-panel-head">
              <span class="member-panel-label">Continue Learning</span>
              <button type="button" class="member-view-all" data-member-tab-link="classes">View All&nbsp; →</button>
            </div>
            <div id="memberBookedClassesCompact"></div>
          </article>
          <article class="member-panel member-ticket-panel" id="memberDigitalTicket"></article>
          <article class="member-panel member-session-panel" id="memberNextSessionCard"></article>
          <article class="member-panel member-updates-panel">
            <span class="member-panel-label">Recent Updates</span>
            <div id="memberRecentUpdates"></div>
          </article>
          <article class="member-panel member-quote-panel" aria-label="The Unveiled Assembly statement">
            <blockquote>“People hidden with Christ. A generation that seeks.”</blockquote>
            <span>The Unveiled Assembly</span>
          </article>
          <article class="member-panel member-resources-panel">
            <div class="member-panel-head">
              <span class="member-panel-label">Your Study Library</span>
              <button type="button" class="text-link on-light" data-member-tab-link="resources">View All →</button>
            </div>
            <div id="memberResourcesSummary"></div>
          </article>
          <article class="member-panel member-panel-compact" id="memberProfileSummaryCard"></article>
          <article class="member-panel member-space-panel">
            <span class="member-panel-label">Your Space</span>
            <div class="member-space-links">
              <button type="button" data-member-tab-link="classes"><span>01</span><strong>My Learning</strong><small>Classes, courses, tickets, and resources</small></button>
              <button type="button" data-member-tab-link="sessions"><span>02</span><strong>My Schedule</strong><small>Appointments and one-on-one sessions</small></button>
              <button type="button" data-member-tab-link="submissions"><span>03</span><strong>My Submissions</strong><small>Prayer requests and testimonies</small></button>
              <button type="button" data-member-tab-link="account"><span>04</span><strong>My Account</strong><small>Profile, security, privacy, and preferences</small></button>
            </div>
          </article>
        </div>
        <div id="memberLearningPaths" style="margin-top:18px"></div>
      </div>

      <div data-member-panel="classes" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Learning</span><h2>My Learning</h2><p>Enter your classroom, follow course progress, view tickets, and return to your study materials.</p></div><div class="member-page-stat"><strong>04</strong><span>Enrolled</span></div></div>
        <div class="admin-tabs" id="memberClassesSubTabs" style="margin-bottom:16px">
          <button type="button" class="admin-tab active" data-member-classes-tab="upcoming">Upcoming</button>
          <button type="button" class="admin-tab" data-member-classes-tab="past">Past</button>
        </div>
        <div id="memberClassesList"></div>
      </div>

      <div data-member-panel="sessions" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Personal Ministry</span><h2>My Schedule</h2><p>Manage upcoming one-on-one appointments and review previous sessions.</p></div><div class="member-page-stat"><strong>01</strong><span>Upcoming</span></div></div>
        <div class="admin-tabs" id="memberSessionsSubTabs" style="margin-bottom:16px">
          <button type="button" class="admin-tab active" data-member-sessions-tab="upcoming">Upcoming</button>
          <button type="button" class="admin-tab" data-member-sessions-tab="past">Past</button>
          <button type="button" class="admin-tab" data-member-sessions-tab="cancelled">Cancelled</button>
        </div>
        <div id="memberSessionsList"></div>
        <div class="portal-inline-actions" style="margin-top:18px">
          <button class="portal-primary" type="button" id="memberBookNew">Book A Session</button>
        </div>
      </div>

      <div data-member-panel="resources" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Study Library</span><h2>Notes &amp; Resources</h2><p>Your class workbooks, lesson summaries, preparation notes, and Scripture guides in one place.</p></div><div class="member-page-stat"><strong>08</strong><span>Resources</span></div></div>
        <div id="memberResourcesList"></div>
      </div>

      <div data-member-panel="receipts" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Account History</span><h2>Purchases &amp; Downloads</h2><p>Your digital library, class registrations, appointments, and receipts in one place. A paid receipt only appears when a payment is verified.</p></div><div class="member-page-stat"><strong id="memberPurchasesCount">00</strong><span>Records</span></div></div>
        <div id="memberDigitalLibrary" class="dl-library"></div>
        <article class="member-panel member-ledger-panel">
          <div class="member-panel-head"><span class="member-panel-label">Transactions &amp; Confirmations</span><span class="member-ledger-note">Verified records only</span></div>
          <div id="memberPurchasesList"></div>
        </article>
      </div>

      <div data-member-panel="submissions" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Your Ministry History</span><h2>My Submissions</h2><p>Follow prayer requests and testimonies submitted while signed in, including privacy and review status.</p></div><div class="member-page-stat"><strong id="memberSubmissionsCount">00</strong><span>Submissions</span></div></div>
        <div class="member-submission-actions">
          <button type="button" class="portal-primary" data-open-prayer-form>Submit Prayer Request</button>
          <button type="button" class="portal-secondary" data-open-story-form>Share A Testimony</button>
        </div>
        <article class="member-panel member-submissions-panel">
          <div id="memberSubmissionsList"></div>
        </article>
      </div>

      <div data-member-panel="notifications" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Stay Connected</span><h2>Notifications</h2><p>Classroom updates, registration confirmations, appointment reminders, and account notices.</p></div><div class="member-page-stat"><strong id="memberNotificationHeroCount">02</strong><span>Unread</span></div></div>
        <div class="member-notification-tools">
          <div class="admin-tabs" id="memberNotificationFilters" role="tablist">
            <button type="button" class="admin-tab active" data-member-notification-filter="all">All</button>
            <button type="button" class="admin-tab" data-member-notification-filter="classes">Classes</button>
            <button type="button" class="admin-tab" data-member-notification-filter="appointments">Appointments</button>
            <button type="button" class="admin-tab" data-member-notification-filter="account">Account</button>
          </div>
          <button type="button" class="admin-btn-ghost" id="memberNotificationsMarkAll">Mark All Read</button>
        </div>
        <article class="member-panel">
          <span class="member-panel-label">Notifications</span>
          <div id="memberNotificationsList"></div>
        </article>
      </div>

      <div data-member-panel="account" hidden>
        <div class="member-page-intro"><div><span class="member-page-kicker">Account</span><h2>My Account</h2><p>Manage your profile, notification preferences, security, and privacy details.</p></div><div class="member-page-stat"><strong>100%</strong><span>Complete</span></div></div>
        <div id="memberAccountPreviewLocked" hidden class="portal-panel">
          <span class="portal-label">Profile</span>
          <p style="color:var(--ink-muted);line-height:1.6">Profile editing isn't available in Member View preview — this reaches real account settings (email/phone/password), which stay tied to your own Owner account no matter who you're previewing. Exit Member View to manage your own profile.</p>
        </div>
        <div class="portal-dashboard-grid" id="memberAccountRealForm">
          <article class="portal-panel">
            <span class="portal-label">My Profile</span>
            <p style="color:var(--stone);font-size:13.5px;max-width:56ch;margin:4px 0 0;line-height:1.55">Add a photo and a few personal details — this is what the ministry team sees on your account.</p>
            <div class="admin-profile-photo-row" style="margin-top:18px">
              <div class="admin-profile-photo" id="memberProfilePhotoPreview">?</div>
              <div class="admin-profile-photo-actions">
                <label class="admin-image-upload-btn" style="cursor:pointer">Upload Photo<input type="file" accept="image/*" id="memberProfilePhotoFile" hidden /></label>
                <button type="button" class="admin-image-remove-btn" id="memberProfilePhotoRemove">Remove Photo</button>
              </div>
            </div>
            <div class="booking-grid" style="margin-top:20px">
              <div class="portal-field"><label for="memberProfileFirstName">First Name</label><input id="memberProfileFirstName" type="text" /></div>
              <div class="portal-field"><label for="memberProfileLastName">Last Name</label><input id="memberProfileLastName" type="text" /></div>
              <div class="portal-field"><label for="memberProfileNickname">Nickname <span class="admin-hint">(optional)</span></label><input id="memberProfileNickname" type="text" placeholder="What should we call you?" /></div>
              <div class="portal-field"><label for="memberProfileBirthday">Birthday <span class="admin-hint">(optional)</span></label><input id="memberProfileBirthday" type="date" /></div>
            </div>
            <div class="member-location-block" style="margin-top:6px">
              <div class="admin-microlabel" style="color:var(--stone-dim)">Location</div>
              <p style="color:var(--stone);font-size:11.5px;line-height:1.5;margin:6px 0 12px">This information helps us understand where our community is growing and plan future gatherings and outreach.</p>
              <div class="booking-grid">
                <div class="portal-field"><label for="memberProfileState">State *</label><select id="memberProfileState">${US_STATE_OPTIONS}</select></div>
                <div class="portal-field"><label for="memberProfileCity">City <span class="admin-hint">(optional)</span></label><input id="memberProfileCity" type="text" placeholder="e.g. Macon" /></div>
              </div>
            </div>
            <button class="portal-primary" type="button" id="memberProfileSaveBtn" style="margin-top:16px">Save Profile</button>
            <div class="portal-status" id="memberProfileStatus" role="status" aria-live="polite" style="margin-top:8px"></div>
          </article>
          ${accountSettingsHtml('member')}
        </div>
      </div>

      <div class="portal-status" id="portalMemberStatus" role="status" aria-live="polite"></div>
    </div>

    <dialog class="booking-dialog member-ticket-dialog" id="confirmationRecapDialog" aria-labelledby="confirmationRecapTitle" style="max-width:420px">
      <div class="booking-head">
        <div><div class="kicker" style="margin-bottom:0">Digital Ticket</div><h3 id="confirmationRecapTitle">Confirmation</h3></div>
        <button class="booking-close" id="closeConfirmationRecap" type="button" aria-label="Close confirmation">×</button>
      </div>
      <div class="booking-body">
        <div class="member-ticket-qr" aria-hidden="true" style="margin-bottom:20px"><span>QR<br>Preview</span></div>
        <div class="ticket-card">
          <div class="ticket-row"><span>When</span><strong id="confirmationRecapWhen"></strong></div>
          <div class="ticket-row"><span>Status</span><strong id="confirmationRecapStatus"></strong></div>
          <div class="ticket-id-block">
            <span>Confirmation ID</span>
            <strong id="confirmationRecapId"></strong>
            <button type="button" class="ticket-copy-btn" id="confirmationRecapCopyBtn">Copy Confirmation ID</button>
          </div>
        </div>
        <p class="member-ticket-preview-note" style="text-align:center;margin-top:14px">QR shown for Preview Mode only — the confirmation ID is the real lookup method.</p>
      </div>
    </dialog>

    <div class="portal-view" data-portal-view="owner" hidden>
      <div class="portal-head owner-topbar">
        <div class="owner-topbar-brand">
          <span class="owner-topbar-kicker">The Unveiled Assembly of Christ Jesus</span>
          <h3>Owner Portal</h3>
          <p><span id="ownerDashboardWelcome">Welcome back.</span><span class="owner-topbar-date" id="ownerTodayDate"></span></p>
        </div>
        <div class="owner-header-controls">
          <button type="button" class="owner-bell" id="ownerAlertBell" aria-label="Needs your attention: nothing right now">
            <svg viewBox="0 0 24 24" stroke-width="1.8" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>
            <span class="owner-bell-count" id="ownerBellCount" hidden></span>
          </button>
          <div class="owner-account">
            <button type="button" class="owner-account-btn" id="ownerAccountMenuBtn" aria-expanded="false" aria-controls="ownerAccountMenu">
              <span class="owner-account-avatar" id="ownerHeaderAvatar" aria-hidden="true">?</span>
              <span class="owner-account-name" id="ownerHeaderName">Owner</span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-account-menu" id="ownerAccountMenu" hidden>
              <button type="button" data-owner-account-go="settings">Owner Account</button>
              <button type="button" data-owner-account-go="communication">Notifications</button>
              <button type="button" id="ownerHeaderMemberViewBtn" title="Preview the Member Portal as Maya Johnson — the sample member with an existing booking, class registrations, and notifications">Member View</button>
              <button type="button" class="owner-header-signout" id="ownerHeaderSignOutBtn">Sign Out</button>
            </div>
          </div>
        </div>
      </div>
      <div id="ownerSimBar"></div>
      <div class="owner-global-search">
        <input id="ownerGlobalSearch" type="text" placeholder="Search members, confirmation IDs, classes, settings…" autocomplete="off" />
        <div id="ownerGlobalSearchResults" hidden></div>
      </div>
      <div class="owner-shell">
        <button type="button" class="owner-sidebar-toggle" id="ownerSidebarToggle">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="width:16px;height:16px"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
          Menu
        </button>
        <div class="owner-sidebar-backdrop" id="ownerSidebarBackdrop"></div>
        <nav class="owner-sidebar" id="ownerSidebar" aria-label="Owner Portal sections">
          <button type="button" class="owner-sidebar-collapse-btn" id="ownerSidebarCollapseBtn" title="Collapse sidebar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 6l-6 6 6 6"/></svg>
            <span>Collapse</span>
          </button>
          <button type="button" class="owner-sidebar-item active" data-owner-nav="dashboard">
            <svg viewBox="0 0 24 24" stroke-width="1.8"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
            <span class="owner-nav-label">Overview</span><span class="owner-alert-count" data-alert-nav="dashboard" hidden></span>
          </button>
          <button type="button" class="owner-sidebar-item" data-owner-nav="bookings">
            <svg viewBox="0 0 24 24" stroke-width="1.8"><rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M3 9.5h18M8 3v3M16 3v3"/></svg>
            <span class="owner-nav-label">Bookings</span><span class="owner-alert-count" data-alert-nav="bookings" hidden></span>
          </button>
          <div class="owner-sidebar-dept" data-dept="classroom">
            <button type="button" class="owner-sidebar-dept-toggle" data-dept-toggle="classroom" aria-expanded="false" aria-controls="ownerDeptClassroom">
              <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M20 18H6.5A2.5 2.5 0 0 0 4 20.5"/></svg>
              <span>Classroom</span><span class="owner-alert-count" data-alert-group="classroom" hidden></span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-sidebar-dept-items" id="ownerDeptClassroom" data-dept-items="classroom" hidden>
              <button type="button" class="owner-sidebar-item" data-owner-nav="teachings">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M20 18H6.5A2.5 2.5 0 0 0 4 20.5"/></svg>
                <span class="owner-nav-label">Classes &amp; Lessons</span><span class="owner-alert-count" data-alert-nav="teachings" hidden></span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="registrations">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L14 18l-4.5 2.5L5 18V5A1.5 1.5 0 0 1 6.5 3.5z"/><path d="M9 9h6M9 12.5h6"/></svg>
                <span class="owner-nav-label">Registrations &amp; Attendance</span><span class="owner-alert-count" data-alert-nav="registrations" hidden></span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="paths">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 6h16M4 12h10M4 18h13"/><circle cx="20" cy="12" r="1.6"/><circle cx="19" cy="18" r="1.6"/></svg>
                <span class="owner-nav-label">Learning Paths</span>
              </button>
              <div data-owner-sidebar-slot="class-reviews"></div>
            </div>
          </div>
          <div class="owner-sidebar-dept" data-dept="community">
            <button type="button" class="owner-sidebar-dept-toggle" data-dept-toggle="community" aria-expanded="false" aria-controls="ownerDeptCommunity">
              <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.2c1.7.4 3 2 3 3.8s-1.3 3.4-3 3.8M21.5 20c0-3-2-5.2-5-5.8"/></svg>
              <span>Community</span><span class="owner-alert-count" data-alert-group="community" hidden></span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-sidebar-dept-items" id="ownerDeptCommunity" data-dept-items="community" hidden>
              <div data-owner-sidebar-slot="prayer-requests"></div>
              <div data-owner-sidebar-slot="testimonials"></div>
              <button type="button" class="owner-sidebar-item" data-owner-nav="events">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 5h16v15H4z"/><path d="M4 9h16M8 3v4M16 3v4"/><circle cx="9" cy="14" r="1.5"/><path d="M13 14h4M8 18h9"/></svg>
                <span class="owner-nav-label">Events &amp; Outreach</span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="people">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/></svg>
                <span class="owner-nav-label">Members</span>
              </button>
            </div>
          </div>
          <div class="owner-sidebar-dept" data-dept="resources">
            <button type="button" class="owner-sidebar-dept-toggle" data-dept-toggle="resources" aria-expanded="false" aria-controls="ownerDeptResources">
              <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 8l1.5-4h13L20 8"/><path d="M4 8h16v11.5a.5.5 0 0 1-.5.5h-15a.5.5 0 0 1-.5-.5z"/><path d="M9 12a3 3 0 0 0 6 0"/></svg>
              <span>Resources</span><span class="owner-alert-count" data-alert-group="resources" hidden></span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-sidebar-dept-items" id="ownerDeptResources" data-dept-items="resources" hidden>
              <button type="button" class="owner-sidebar-item" data-owner-nav="store">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 8l1.5-4h13L20 8"/><path d="M4 8h16v11.5a.5.5 0 0 1-.5.5h-15a.5.5 0 0 1-.5-.5z"/></svg>
                <span class="owner-nav-label">Resources Shop</span><span class="owner-alert-count" data-alert-nav="store" hidden></span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="payments">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M2.5 10h19"/></svg>
                <span class="owner-nav-label">Finances</span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="reports">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z"/><path d="M14 3.5V8h4"/></svg>
                <span class="owner-nav-label">Reports &amp; Backups</span>
              </button>
            </div>
          </div>
          <div class="owner-sidebar-dept" data-dept="website">
            <button type="button" class="owner-sidebar-dept-toggle" data-dept-toggle="website" aria-expanded="false" aria-controls="ownerDeptWebsite">
              <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/></svg>
              <span>Website</span><span class="owner-alert-count" data-alert-group="website" hidden></span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-sidebar-dept-items" id="ownerDeptWebsite" data-dept-items="website" hidden>
              <button type="button" class="owner-sidebar-item" data-owner-nav="website">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="12" cy="12" r="9"/></svg>
                <span class="owner-nav-label">Pages &amp; Content</span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="media">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.7"/><path d="M21 16l-5.5-5.5a1.5 1.5 0 0 0-2 0L4 20"/></svg>
                <span class="owner-nav-label">Media Library</span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="policies">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M7 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 7 20z"/></svg>
                <span class="owner-nav-label">Forms &amp; Policies</span>
              </button>
            </div>
          </div>
          <div class="owner-sidebar-dept" data-dept="settings">
            <button type="button" class="owner-sidebar-dept-toggle" data-dept-toggle="settings" aria-expanded="false" aria-controls="ownerDeptSettings">
              <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/></svg>
              <span>Settings</span><span class="owner-alert-count" data-alert-group="settings" hidden></span>
              <span class="owner-sidebar-dept-chevron" aria-hidden="true"></span>
            </button>
            <div class="owner-sidebar-dept-items" id="ownerDeptSettings" data-dept-items="settings" hidden>
              <button type="button" class="owner-sidebar-item" data-owner-nav="settings">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/></svg>
                <span class="owner-nav-label">Owner Account</span>
              </button>
              <button type="button" class="owner-sidebar-item" data-owner-nav="communication">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8A2.5 2.5 0 0 1 17.5 17H9l-5 4z"/></svg>
                <span class="owner-nav-label">Notifications</span>
              </button>
              <button type="button" class="owner-sidebar-item owner-sidebar-shortcut" data-owner-shortcut="store-settings">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><rect x="2.5" y="5.5" width="19" height="13" rx="2"/></svg>
                <span class="owner-nav-label">Payments &amp; Store Settings</span>
              </button>
              <button type="button" class="owner-sidebar-item owner-sidebar-shortcut" data-owner-shortcut="audit">
                <svg viewBox="0 0 24 24" stroke-width="1.8"><path d="M5 4h14v16H5z"/></svg>
                <span class="owner-nav-label">Audit History</span>
              </button>
            </div>
          </div>
          <div class="owner-sidebar-profile">
            <div class="owner-sidebar-avatar" id="ownerSidebarAvatar">?</div>
            <div class="owner-sidebar-profile-text">
              <strong id="ownerSidebarName">Signed in</strong>
              <span>Owner</span>
            </div>
          </div>
        </nav>
        <div class="owner-content">
      <header class="owner-page-head" id="ownerPageHead">
        <div class="owner-breadcrumb" id="ownerBreadcrumb"></div>
        <h2 id="ownerPageTitle">Overview</h2>
        <p class="owner-page-desc" id="ownerSectionDescription"></p>
        <div class="owner-section-alerts" id="ownerSectionAlerts" hidden></div>
      </header>
      <div class="portal-owner-grid">
        <article class="portal-panel owner-overview" style="grid-column:1/-1" data-owner-section="dashboard">
          <div class="owner-summary-grid" id="ownerSummaryCards" aria-live="polite"></div>
          <div class="owner-overview-grid">
            <section class="owner-card owner-card-attention" aria-labelledby="ownerAttentionHeading">
              <header class="owner-card-head"><h4 id="ownerAttentionHeading" tabindex="-1">Needs Your Attention</h4><span class="owner-card-count" id="ownerActionRequiredCount"></span></header>
              <div id="ownerActionRequired"></div>
            </section>
            <section class="owner-card owner-card-schedule" aria-labelledby="ownerScheduleHeading">
              <header class="owner-card-head"><h4 id="ownerScheduleHeading">Upcoming Schedule</h4><button type="button" class="owner-link-btn" id="ownerOpenCalendar">Open Calendar</button></header>
              <div id="ownerUpcomingActivity"></div>
            </section>
            <section class="owner-card owner-card-actions" aria-labelledby="ownerActionsHeading">
              <header class="owner-card-head"><h4 id="ownerActionsHeading">Quick Actions</h4></header>
              <div class="owner-quick-grid" id="ownerQuickActions">
                <button type="button" data-quick-action="bookings">Manage Bookings</button>
                <button type="button" data-quick-action="new-teaching">Schedule a Class</button>
                <button type="button" data-quick-action="prayer">Review Prayer Requests</button>
                <button type="button" data-quick-action="resources">Manage Resources</button>
                <button type="button" data-quick-action="website">Edit Website Content</button>
              </div>
            </section>
            <section class="owner-card owner-card-recent" aria-labelledby="ownerRecentHeading">
              <header class="owner-card-head"><h4 id="ownerRecentHeading">Recent Activity</h4></header>
              <div id="ownerRecentActivity"></div>
            </section>
          </div>
        </article>
        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="events" hidden>
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Events Manager</span>
              <p class="admin-panel-intro">Create and publish special gatherings, control the public Events page, and keep event announcements and access links in one place.</p>
            </div>
            <div class="admin-panel-head-actions"><a class="admin-btn-ghost" href="${BASE}events.html" target="_blank" rel="noopener">Preview Events Page ↗</a></div>
          </div>
          <div class="admin-tabs" id="eventsAdminTabs" role="tablist" style="margin:16px 0">
            <button type="button" class="admin-tab active" data-events-tab="overview">Overview</button>
            <button type="button" class="admin-tab" data-events-tab="details">Event Details</button>
            <button type="button" class="admin-tab" data-events-tab="announcements">Announcements</button>
            <button type="button" class="admin-tab" data-events-tab="access">Tickets &amp; Stream</button>
          </div>

          <div id="eventsSaveBar" class="admin-save-bar" hidden>
            <span id="eventsSaveBarStatus">No changes to save.</span>
            <div class="admin-save-bar-actions">
              <button type="button" class="admin-btn-ghost" id="eventsDiscardBtn">Discard Changes</button>
              <button type="button" class="admin-btn-solid" id="eventsSaveAllBtn">Save Changes</button>
            </div>
          </div>

          <div class="admin-edit-panel" data-events-panel="overview">
            <div class="admin-stat-row" id="eventsAdminStats"></div>
            <div id="eventsAdminPreview" style="margin-top:18px"></div>
          </div>

          <div class="admin-edit-panel" data-events-panel="details" hidden>
            <p class="admin-hint" style="margin-bottom:16px">This controls the featured event visitors see first. Leave the date blank when it has not been announced—the page will say so honestly instead of showing a made-up date. Page Mode controls what visitors see between events.</p>
            <form id="eventDetailsForm">
              <div class="booking-grid">
                <div class="booking-field"><label for="eventAdminTitle">Event Name</label><input id="eventAdminTitle" required /></div>
                <div class="booking-field"><label for="eventAdminKicker">Small Heading</label><input id="eventAdminKicker" placeholder="A Special Gathering" /></div>
                <div class="booking-field full"><label for="eventAdminTagline">Tagline</label><input id="eventAdminTagline" placeholder="A night of worship, prayer, and encounter." /></div>
                <div class="booking-field"><label for="eventAdminDate">Date</label><input id="eventAdminDate" type="date" /></div>
                <div class="booking-field"><label for="eventAdminTime">Start Time</label><input id="eventAdminTime" type="time" /></div>
                <div class="booking-field"><label for="eventAdminVenue">Venue</label><input id="eventAdminVenue" placeholder="To be announced" /></div>
                <div class="booking-field"><label for="eventAdminCity">City / Location</label><input id="eventAdminCity" placeholder="Macon, Georgia" /></div>
                <div class="booking-field"><label for="eventAdminFormat">Format</label><select id="eventAdminFormat"><option value="in-person">In Person</option><option value="online">Online</option><option value="hybrid">In Person + Online</option></select></div>
                <div class="booking-field"><label for="eventAdminStatus">Visibility</label><select id="eventAdminStatus"><option value="draft">Draft — hidden</option><option value="published">Published</option><option value="cancelled">Cancelled</option></select></div>
                <div class="booking-field full"><label for="eventAdminPageMode">Event Page Mode</label><select id="eventAdminPageMode"><option value="live">Show the published event</option><option value="empty">Keep Events in navigation — show no upcoming events</option><option value="hidden">Hide Events from the website navigation</option></select></div>
                <div class="booking-field full"><label for="eventAdminDescription">Description</label><textarea id="eventAdminDescription" rows="5"></textarea></div>
                <div class="booking-field full site-editor-image">
                  <span class="admin-microlabel">Event Photography</span>
                  <div class="admin-image-preview" id="eventAdminPosterPreview" style="margin-top:10px;min-height:240px;background-size:cover;background-position:center"></div>
                  <div class="admin-image-actions">
                    <label class="admin-image-upload-btn"><span id="eventAdminPosterUploadText">Upload / Replace</span><input id="eventAdminPosterFile" type="file" accept="image/*" hidden /></label>
                    <button class="admin-image-remove-btn" id="eventAdminPosterRemove" type="button">Use Approved Artwork</button>
                  </div>
                  <p class="admin-hint">Choose a JPG, PNG, or WebP. Large photographs are resized before saving.</p>
                  <details class="admin-image-advanced"><summary>Advanced: paste an image URL</summary><input id="eventAdminPosterUrl" type="text" placeholder="https://…" /></details>
                </div>
              </div>
              <label class="admin-checkbox-field" style="padding-top:14px"><input id="eventAdminFeatured" type="checkbox" checked /> Feature this event at the top of the page</label>
              <button class="admin-btn-solid" type="submit" style="margin-top:16px">Update Event Details</button>
              <div class="form-status" id="eventDetailsStatus" role="status" aria-live="polite" style="margin-top:10px"></div>
            </form>
          </div>

          <div class="admin-edit-panel" data-events-panel="announcements" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Publish updates such as location releases, schedule changes, arrival instructions, or important event notices.</p>
            <form id="eventAnnouncementForm">
              <div class="booking-grid">
                <div class="booking-field"><label for="eventAnnouncementTitle">Title</label><input id="eventAnnouncementTitle" required /></div>
                <div class="booking-field"><label for="eventAnnouncementStatus">Status</label><select id="eventAnnouncementStatus"><option value="draft">Draft</option><option value="published">Published</option></select></div>
                <div class="booking-field full"><label for="eventAnnouncementBody">Announcement</label><textarea id="eventAnnouncementBody" rows="4" required></textarea></div>
              </div>
              <label class="admin-checkbox-field" style="padding-top:14px"><input id="eventAnnouncementPinned" type="checkbox" /> Pin this announcement</label>
              <button class="admin-btn-solid" type="submit" style="margin-top:14px">Add Announcement</button>
              <div class="form-status" id="eventAnnouncementStatusMsg" role="status" aria-live="polite" style="margin-top:10px"></div>
            </form>
            <div class="admin-subsection-label">Saved Announcements</div>
            <div id="eventAnnouncementsAdminList"></div>
          </div>

          <div class="admin-edit-panel" data-events-panel="access" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Only buttons with a saved link appear publicly. Leave a field blank to hide that action.</p>
            <form id="eventAccessForm">
              <div class="booking-grid">
                <div class="booking-field"><label for="eventAdminTicketUrl">Registration / Ticket Link</label><input id="eventAdminTicketUrl" type="url" placeholder="https://…" /></div>
                <div class="booking-field"><label for="eventAdminTicketLabel">Button Label</label><input id="eventAdminTicketLabel" placeholder="Register" /></div>
                <div class="booking-field"><label for="eventAdminStreamUrl">Livestream / Online Access</label><input id="eventAdminStreamUrl" type="url" placeholder="https://…" /></div>
              </div>
              <button class="admin-btn-solid" type="submit" style="margin-top:16px">Update Access Links</button>
              <div class="form-status" id="eventAccessStatus" role="status" aria-live="polite" style="margin-top:10px"></div>
            </form>
          </div>
        </article>
        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="store" hidden>
          <div id="ownerStoreRoot"><p class="admin-hint">Loading Store Management…</p></div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="website">
          <span class="portal-label">Website Pages</span>
          <p class="admin-panel-intro">Edit approved pages without changing their design. We are connecting the site page by page; One-on-One is ready now.</p>
          <div id="ownerSiteMasterToggle"></div>
          <div class="form-status" id="ownerPageVisibilityStatus" role="status" aria-live="polite" style="margin-bottom:10px"></div>
          <div id="ownerWebsitePagesList" class="admin-website-pages"></div>
          <div id="ownerWebsiteEditor"></div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="reports" hidden><div id="ownerReportsRoot"></div></article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="payments">
          <span class="portal-label">Finances</span>
          <p class="admin-panel-intro">Every payment taken through Stripe: One-on-One sessions, Teachings, Shop orders, and card Donations. Refunds are issued from the Stripe Dashboard and show up here automatically.</p>
          <div class="admin-tabs" id="ownerPaymentsTabs" role="tablist" style="margin:16px 0">
            <button type="button" class="admin-tab active" data-payments-tab="all">Overview</button>
            <button type="button" class="admin-tab" data-payments-tab="teaching">Teaching Payments</button>
            <button type="button" class="admin-tab" data-payments-tab="oneonone">1:1 Payments</button>
            <button type="button" class="admin-tab" data-payments-tab="shop">Shop Orders</button>
            <button type="button" class="admin-tab" data-payments-tab="donation">Donations</button>
            <button type="button" class="admin-tab" data-payments-tab="refund">Refunds</button>
          </div>
          <div data-payments-panel="all">
            <p class="admin-hint" style="margin-bottom:14px">Combined totals across One-on-One and Teaching payments. Shop Orders and card Donations have their own tabs.</p>
            <div class="admin-stat-row" id="financesOverviewStats"></div>
          </div>
          <div data-payments-panel="teaching" hidden>
            <div class="admin-stat-row" id="financesTeachingStats"></div>
            <div id="financesTeachingList"></div>
          </div>
          <div data-payments-panel="oneonone" hidden>
            <div class="admin-stat-row" id="financesOneOnOneStats"></div>
            <div id="financesOneOnOneList"></div>
          </div>
          <div data-payments-panel="shop" hidden>
            <div class="admin-stat-row" id="financesShopStats"></div>
            <div id="financesShopList"></div>
          </div>
          <div data-payments-panel="donation" hidden>
            <div class="admin-stat-row" id="financesDonationStats"></div>
            <div id="financesDonationList"></div>
          </div>
          <div data-payments-panel="refund" hidden>
            <div class="admin-stat-row" id="financesRefundsStats"></div>
            <div id="financesRefundsList"></div>
          </div>
          <div class="discount-manager">
            <span class="portal-label">Discount Codes</span>
            <p class="admin-panel-intro">Create codes for One-on-One sessions, Teachings, or both. Each code lowers the checkout total; the payment server checks the code again (paused, end date, usage limit) before anyone is charged. Resources Shop codes are managed in Resources Shop → Discounts.</p>
            <form id="ownerDiscountCodeForm" class="discount-manager-form">
              <label>Code<input id="ownerDiscountCode" type="text" placeholder="GRACE20" maxlength="30" required /></label>
              <label>Kind<select id="ownerDiscountType"><option value="percent">Percentage</option><option value="fixed">Fixed Amount</option></select></label>
              <label>Amount<input id="ownerDiscountAmount" type="number" min="0.01" step="0.01" required /></label>
              <label>Applies To<select id="ownerDiscountScope"><option value="both">Both</option><option value="oneonone">One-on-Ones</option><option value="teaching">Teachings</option></select></label>
              <label>Expiration<input id="ownerDiscountExpiry" type="date" /></label>
              <label>Usage Limit<input id="ownerDiscountMaxUses" type="number" min="1" step="1" placeholder="Unlimited" /></label>
              <button class="admin-btn-solid" type="submit">Save Code</button>
            </form>
            <div class="form-status" id="ownerDiscountCodeStatus" role="status" aria-live="polite"></div>
            <div id="ownerDiscountCodesList"></div>
          </div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="media">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Media</span>
              <p class="admin-panel-intro">Every image you've uploaded, in one place. Upload here first, then use "Use For Teaching" to put it on a class — or upload directly from Teachings → open a class → Images.</p>
            </div>
            <div class="admin-panel-head-actions">
              <label class="admin-btn-solid" id="ownerMediaUploadLabel" style="cursor:pointer">Upload New Image<input type="file" accept="image/*" id="ownerMediaUploadFile" hidden /></label>
            </div>
          </div>
          <div id="ownerMediaGallery" class="admin-media-gallery"></div>
        </article>
        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="bookings">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Bookings</span>
              <p class="admin-panel-intro">1:1 appointment requests, your calendar, availability, session types, blocked dates, and reminders — all in one place.</p>
            </div>
          </div>
          <div class="admin-tabs" id="bookingsSubNav" role="tablist" style="margin:16px 0">
            <button type="button" class="admin-tab active" data-bookings-tab="overview">Overview</button>
            <button type="button" class="admin-tab" data-bookings-tab="appointments">Appointments</button>
            <button type="button" class="admin-tab" data-bookings-tab="calendar">Calendar</button>
            <button type="button" class="admin-tab" data-bookings-tab="availability">Availability</button>
            <button type="button" class="admin-tab" data-bookings-tab="payments">Payments</button>
            <button type="button" class="admin-tab" data-bookings-tab="types">Event Types</button>
            <button type="button" class="admin-tab" data-bookings-tab="blocked">Blocked Dates</button>
            <button type="button" class="admin-tab" data-bookings-tab="policies">Policies</button>
            <button type="button" class="admin-tab" data-bookings-tab="notifications">Notifications</button>
            <button type="button" class="admin-tab" data-bookings-tab="clients">Clients</button>
            <button type="button" class="admin-tab" data-bookings-tab="reports">Reports</button>
            <button type="button" class="admin-tab" data-bookings-tab="lookup">Lookup</button>
          </div>

          <div id="schedSaveBar" class="admin-save-bar" hidden>
            <span id="schedSaveBarStatus">No changes to save.</span>
            <div class="admin-save-bar-actions">
              <button type="button" class="admin-btn-ghost" id="schedDiscardBtn">Discard Changes</button>
              <button type="button" class="admin-btn-solid" id="schedSaveAllBtn">Save Changes</button>
            </div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="payments" hidden>
            <p class="admin-hint" style="margin-bottom:14px">Every one-on-one payment, connected back to its appointment and confirmation ID.</p>
            <div class="admin-stat-row" id="bookingsPaymentsStats"></div>
            <div id="bookingsPaymentsList" style="margin-top:18px"></div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="overview">
            <div class="admin-stat-row" id="bookingsOverviewStats"></div>
            <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:22px" class="owner-dashboard-lower">
              <div>
                <div class="admin-subsection-label" style="border-top:0;padding-top:0">Today's Schedule</div>
                <div id="bookingsTodayList"></div>
                <div class="admin-subsection-label">Upcoming Appointments</div>
                <div id="bookingsUpcomingPreview"></div>
                <div class="admin-subsection-label">Calendar Preview <span class="admin-hint">— this week</span></div>
                <div id="bookingsCalendarPreview"></div>
              </div>
              <div>
                <div class="admin-subsection-label" style="border-top:0;padding-top:0">Quick Actions</div>
                <div style="display:flex;flex-direction:column;gap:8px" id="bookingsQuickActions">
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="new-appointment" style="text-align:left">New Appointment</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="copy-link" style="text-align:left">Copy Booking Link</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="preview-page" style="text-align:left">Preview Booking Page ↗</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="availability" style="text-align:left">Manage Availability</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="blocked" style="text-align:left">Block A Date</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="types" style="text-align:left">Manage Event Types</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="reminder" style="text-align:left" title="Coming Later">Send Scheduling Reminder</button>
                  <button type="button" class="admin-btn-ghost" data-bookings-quick-action="notifications" style="text-align:left">Manage Notifications</button>
                </div>
                <div class="form-status" id="bookingsQuickActionStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>
                <div class="admin-subsection-label">Ministry Insights</div>
                <div id="bookingsInsights"></div>
              </div>
            </div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="appointments" hidden>
            <div class="admin-tabs" id="bookingsApptFilterTabs" role="tablist" style="margin-bottom:16px">
              <button type="button" class="admin-tab active" data-appt-filter="all">All</button>
              <button type="button" class="admin-tab" data-appt-filter="upcoming">Upcoming</button>
              <button type="button" class="admin-tab" data-appt-filter="pending">Pending</button>
              <button type="button" class="admin-tab" data-appt-filter="completed">Completed</button>
              <button type="button" class="admin-tab" data-appt-filter="cancelled">Cancelled</button>
            </div>
            <div data-appt-section="pending">
              <div class="admin-subsection-label" style="border-top:0;padding-top:0">Pending Requests</div>
              <div id="ownerBookingsList"><p class="admin-hint">Loading booking requests…</p></div>
            </div>
            <div data-appt-section="upcoming">
              <div class="admin-subsection-label">Upcoming (Confirmed)</div>
              <div id="ownerConfirmedList"><p class="admin-hint">Loading appointments…</p></div>
            </div>
            <div data-appt-section="completed">
              <div class="admin-subsection-label">Completed</div>
              <div id="ownerCompletedList"><p class="admin-hint">Loading…</p></div>
            </div>
            <div data-appt-section="cancelled">
              <div class="admin-subsection-label">Cancelled / Declined</div>
              <div id="ownerCancelledList"><p class="admin-hint">Loading…</p></div>
            </div>
            <div class="admin-subsection-label">Add An Appointment</div>
            <p class="admin-hint" style="margin-bottom:14px">Manually schedule someone (phone-in requests, etc). This books and confirms in one step.</p>
            <form id="adminBookForm">
              <div class="story-form-grid">
                <div class="form-field">
                  <label for="adminBookName">Name</label>
                  <input id="adminBookName" type="text" placeholder="First and last name" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
                </div>
                <div class="form-field">
                  <label for="adminBookEmail">Email</label>
                  <input id="adminBookEmail" type="email" placeholder="Their email" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
                </div>
                <div class="form-field">
                  <label for="adminBookType">Session</label>
                  <select id="adminBookType" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                  </select>
                </div>
                <div class="form-field">
                  <label for="adminBookDate">Date</label>
                  <input id="adminBookDate" type="date" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
                </div>
                <div class="form-field full">
                  <label for="adminBookTime">Time</label>
                  <select id="adminBookTime" required disabled style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                    <option value="">Choose a date first</option>
                  </select>
                </div>
              </div>
              <div class="form-actions">
                <button class="admin-btn-solid" type="submit" id="adminBookSubmitBtn">Add &amp; Confirm</button>
                <div class="form-status" id="adminBookStatus" role="status" aria-live="polite" style="color:var(--owner-text-muted)"></div>
              </div>
            </form>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="calendar" hidden>
            <div class="admin-tabs" id="bookingsCalendarViewTabs" role="tablist" style="margin-bottom:10px">
              <button type="button" class="admin-tab" data-cal-view="day">Day</button>
              <button type="button" class="admin-tab active" data-cal-view="week">Week</button>
              <button type="button" class="admin-tab" data-cal-view="month">Month</button>
            </div>
            <p class="admin-hint" style="margin-bottom:16px">All booking times are shown in Eastern Time.</p>
            <div id="bookingsCalendarView"></div>
          </div>

          <div class="admin-edit-panel avl" data-bookings-panel="availability" hidden>
            <div class="avl-toolbar">
              <div class="avl-schedule">
                <label for="avlScheduleSelect"><span class="avl-step-num" aria-hidden="true">1</span> Availability schedule</label>
                <div class="avl-schedule-row">
                  <select id="avlScheduleSelect" aria-describedby="avlScheduleHint"></select>
                  <button type="button" class="admin-btn-ghost" id="avlScheduleNew">New Schedule</button>
                  <button type="button" class="admin-btn-ghost" id="avlScheduleRename">Rename</button>
                  <button type="button" class="admin-btn-ghost" id="avlScheduleDelete">Delete</button>
                </div>
                <div class="avl-schedule-name" id="avlScheduleNameRow" hidden>
                  <label for="avlScheduleName" id="avlScheduleNameLabel">Schedule name</label>
                  <input id="avlScheduleName" type="text" maxlength="60" placeholder="e.g. Weekend availability" />
                  <button type="button" class="admin-btn-solid" id="avlScheduleNameSave">Add Schedule</button>
                  <button type="button" class="admin-btn-ghost" id="avlScheduleNameCancel">Cancel</button>
                </div>
                <span class="admin-hint" id="avlScheduleHint">A schedule controls when you're available. Each session type follows one schedule; several types can share it.</span>
                <p class="avl-msg" id="avlScheduleMsg" role="status"></p>
              </div>
              <div class="avl-save-wrap">
                <span class="avl-dirty" id="avlDirtyNote" role="status">All changes saved.</span>
                <button type="button" class="admin-btn-ghost" id="avlDiscardBtn">Discard Changes</button><button type="button" class="admin-btn-solid avl-save" id="avlSaveBtn">Save Schedule</button>
              </div>
            </div>
            <ol class="avl-steps" aria-label="How to set availability">
              <li>Choose a schedule</li><li>Set weekly hours</li><li>Pick a date</li><li>Add special hours or block it</li><li>Choose the session types that use it</li><li>Check the open times</li><li>Save</li>
            </ol>

            <div class="avl-workspace">
              <section class="avl-panel" aria-labelledby="avlWeekTitle">
                <div class="avl-panel-head">
                  <h4 id="avlWeekTitle"><span class="avl-step-num" aria-hidden="true">2</span>Regular weekly hours</h4>
                  <p>The days and times you normally accept one-on-ones. Each block repeats every week until you remove it.</p>
                </div>
                <div class="avl-panel-body">
                  <div class="avl-week" id="avlWeek"></div>
                  <div class="avl-editor" id="avlRuleEditor">
                    <h5 class="avl-editor-title" id="avlRuleEditorTitle">Add hours</h5>
              <form id="schedRuleForm">
              <div class="form-field" style="flex:1;min-width:130px">
                <label for="schedRuleDay">Day</label>
                <select id="schedRuleDay" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                  <option value="0">Sunday</option><option value="1">Monday</option><option value="2" selected>Tuesday</option>
                  <option value="3">Wednesday</option><option value="4">Thursday</option><option value="5">Friday</option><option value="6">Saturday</option>
                </select>
              </div>
              <div class="form-field" style="flex:0 0 120px"><label for="schedRuleStart">Start</label><input id="schedRuleStart" type="time" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:0 0 120px"><label for="schedRuleEnd">End</label><input id="schedRuleEnd" type="time" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:0 0 110px"><label for="schedRuleCapacity">Capacity</label><input id="schedRuleCapacity" type="number" min="1" value="1" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <details class="form-field avl-wide avl-advanced">
                <summary>Optional: limit these hours to certain session types</summary>
                <p class="admin-hint">Usually leave every type selected — the schedule already decides which session types use these hours.</p>
                <div id="schedRuleTypesCheckboxes" class="sched-session-type-options"></div>
              </details>
              <div class="form-field avl-wide"><label for="schedRuleNotes">Notes <span class="admin-hint">(optional)</span></label><input id="schedRuleNotes" type="text" placeholder="e.g. Prayer line only" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="avl-editor-actions"><button class="admin-btn-solid" type="submit" id="avlRuleSubmit">Add Hours</button><button class="admin-btn-ghost" type="button" id="avlRuleCancel" hidden>Cancel Editing</button></div>
            </form>
                    <div class="form-status" id="schedRuleStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>
                    <p class="admin-hint" style="margin-top:8px">Capacity is how many people can book the same exact time.</p>
                  </div>
                  <details class="avl-details">
                    <summary>All weekly hours as a list</summary>
                    <div id="schedRulesList"></div>
                  </details>
                </div>
              </section>

              <section class="avl-panel" aria-labelledby="avlCalTitle">
                <div class="avl-panel-head">
                  <h4 id="avlCalTitle"><span class="avl-step-num" aria-hidden="true">3</span>Date calendar</h4>
                  <p>Select a date to add special hours for this schedule, block the date, and see the times visitors can book. Past times are never offered.</p>
                </div>
                <div class="avl-month">
                  <div class="avl-month-head">
                    <h5 id="avlMonthLabel" aria-live="polite"></h5>
                    <div class="avl-month-nav">
                      <button type="button" id="avlPrevMonth" aria-label="Previous month">‹</button>
                      <button type="button" id="avlNextMonth" aria-label="Next month">›</button>
                    </div>
                  </div>
                  <div class="avl-grid" id="avlCalendar" role="grid" aria-labelledby="avlMonthLabel"></div>
                </div>
                <div class="avl-legend" aria-hidden="true"><span><i class="lg-hours"></i>Has hours</span><span><i class="lg-special"></i>Special hours</span><span><i class="lg-blocked"></i>Blocked</span></div>
                <div class="avl-selected" id="avlSelected">
                  <div class="avl-selected-label">Selected date</div>
                  <h5 id="avlSelectedDate">Choose a date</h5>
                  <p class="avl-selected-status" id="avlSelectedStatus">Pick a day on the calendar above.</p>
                  <div class="avl-selected-actions" id="avlSelectedActions"></div>
                  <p class="avl-msg" id="avlSelectedMsg" role="status"></p>
                  <div class="avl-editor" id="avlOverrideEditor" hidden>
                    <h5 class="avl-editor-title"><span class="avl-step-num" aria-hidden="true">4</span> Special hours for this date</h5>
              <form id="schedOverrideForm">
              <div class="form-field" style="flex:1;min-width:150px"><label for="schedOverrideDate">Date</label><input id="schedOverrideDate" type="date" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:0 0 120px"><label for="schedOverrideStart">Start</label><input id="schedOverrideStart" type="time" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:0 0 120px"><label for="schedOverrideEnd">End</label><input id="schedOverrideEnd" type="time" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <details class="form-field avl-wide avl-advanced">
                <summary>Optional: limit these hours to certain session types</summary>
                <div id="schedOverrideTypesCheckboxes" class="sched-session-type-options"></div>
              </details>
              <div class="form-field avl-wide"><label for="schedOverrideNotes">Notes <span class="admin-hint">(optional)</span></label><input id="schedOverrideNotes" type="text" placeholder="e.g. Ministry event" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <label class="avl-pause avl-wide">
                <input id="schedOverrideClosed" type="checkbox" style="accent-color:var(--owner-accent)" /> Fully closed this date
              </label>
              <div class="avl-editor-actions"><button class="admin-btn-solid" type="submit">Save Special Hours</button><button class="admin-btn-ghost" type="button" id="avlOverrideCancel">Cancel</button></div>
            </form>
                    <div class="form-status" id="schedOverrideStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>
                  </div>
                </div>
                <div class="avl-assign" aria-labelledby="avlAssignTitle">
                  <h5 id="avlAssignTitle"><span class="avl-step-num" aria-hidden="true">5</span> Session types using this schedule</h5>
                  <p class="admin-hint">Title, duration, buffers and price stay on each session type (Event Types tab). Here you choose which ones follow these hours.</p>
                  <div class="sched-session-type-options" id="avlAssignTypes" role="group" aria-labelledby="avlAssignTitle"></div>
                  <p class="avl-msg" id="avlAssignMsg" role="status"></p>
                </div>
                <div class="avl-slots" aria-labelledby="avlSlotsTitle">
                  <div class="avl-slots-head"><h5 id="avlSlotsTitle"><span class="avl-step-num" aria-hidden="true">6</span> Available time slots</h5></div>
                  <div class="avl-type-chips" id="avlSlotTypes" role="group" aria-label="Show times for session type"></div>
                  <div id="avlSlots" aria-live="polite"></div>
                  <p class="avl-note" id="avlSlotsNote"></p>
                </div>
              </section>
            </div>

            <section class="avl-panel" aria-labelledby="avlRulesTitle">
              <div class="avl-panel-head">
                <h4 id="avlRulesTitle">Booking rules</h4>
                <p>Your time zone, how far ahead people can book, and how much notice you need. "Buffer time" is set per session type on the Event Types tab.</p>
              </div>
              <div class="avl-panel-body">
                <div class="avl-rules-grid">
                  <div class="form-field">
                    <label for="schedTimezone">Ministry time zone</label>
                    <select id="schedTimezone" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                  <option value="America/New_York">Eastern (America/New_York)</option>
                  <option value="America/Chicago">Central (America/Chicago)</option>
                  <option value="America/Denver">Mountain (America/Denver)</option>
                  <option value="America/Los_Angeles">Pacific (America/Los_Angeles)</option>
                  <option value="America/Anchorage">Alaska (America/Anchorage)</option>
                  <option value="Pacific/Honolulu">Hawaii (Pacific/Honolulu)</option>
                </select>
                  </div>
                  <div class="form-field"><label for="schedMaxPerDay">Maximum appointments per day</label><input id="schedMaxPerDay" type="number" min="0" placeholder="No limit" /></div>
                  <div class="form-field"><label for="schedMinNotice">Minimum notice (hours)</label><input id="schedMinNotice" type="number" min="0" placeholder="None" /></div>
                  <div class="form-field"><label for="schedMaxAdvance">Maximum advance booking (days)</label><input id="schedMaxAdvance" type="number" min="0" placeholder="No limit" /></div>
                  <label class="avl-pause"><input id="schedBookingPaused" type="checkbox" /> Pause all new booking requests</label>
                </div>
              </div>
            </section>

            <section class="avl-panel" aria-labelledby="avlNightTitle">
              <div class="avl-panel-body" style="padding-top:18px">
            <h4 id="avlNightTitle" style="margin:0 0 6px;font:600 16px var(--sans);color:var(--owner-text)">Night Of Prayer</h4>
            <p class="admin-hint" style="margin-bottom:12px">Until a date is set here, the homepage shows a neutral "announced soon" message instead of a fake date — it never advertises an unscheduled event.</p>
            <div style="display:flex;gap:24px;flex-wrap:wrap;align-items:flex-end;margin-bottom:8px">
              <div class="form-field" style="flex:0 0 170px"><label for="nightOfPrayerDate">Date</label><input id="nightOfPrayerDate" type="date" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:0 0 130px"><label for="nightOfPrayerTime">Time (Eastern)</label><input id="nightOfPrayerTime" type="time" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <button class="admin-btn-ghost" type="button" id="nightOfPrayerClearBtn">Clear (Unschedule)</button>
            </div>
            <p class="admin-hint" style="margin-bottom:8px">Fixed for now: Zoom · Capacity 100 · Free · No registration required. This also only takes effect once you click Save Changes above.</p>
            <div class="form-status" id="nightOfPrayerStatus" style="color:var(--owner-text-muted)"></div>
              </div>
            </section>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="types" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Event Types — the kinds of 1:1 appointments visitors can request, Calendly-style. These are exactly what shows up on the public One-on-One Sessions page. Click one to edit it, including which weekly availability windows apply to it.</p>
            <div class="store-products-head">
              <div><h4>Event Types</h4><p>Duration, price, format, buffers, and availability scoping, per type.</p></div>
              <button class="admin-btn-solid" type="button" id="schedTypeNewBtn">+ New Event Type</button>
            </div>
            <div id="schedTypesList" class="sched-type-grid" style="margin:14px 0"></div>
            <div id="schedTypeEditorWrap" hidden>
              <div class="admin-subsection-label" style="border-top:0;padding-top:0" id="schedTypeEditorHeading">New Event Type</div>
              <form id="schedTypeForm" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
                <div class="form-field" style="flex:1;min-width:130px"><label for="schedTypeId">ID</label><input id="schedTypeId" type="text" placeholder="e.g. 30-minute" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:1;min-width:170px"><label for="schedTypeName">Name</label><input id="schedTypeName" type="text" placeholder="e.g. 30-Minute One-on-One" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:0 0 100px"><label for="schedTypeDuration">Minutes</label><input id="schedTypeDuration" type="number" min="5" step="5" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:0 0 120px"><label for="schedTypePrice">Price</label><input id="schedTypePrice" type="number" min="0" step="0.01" placeholder="No charge" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:0 0 130px"><label for="schedTypeFormat">Format</label>
                  <select id="schedTypeFormat" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                    <option value="zoom">Zoom</option><option value="phone">Phone</option><option value="in-person">In Person</option>
                  </select>
                </div>
                <div class="form-field" style="flex:0 0 130px"><label for="schedTypeCapacity">Capacity <span class="admin-hint">(optional)</span></label><input id="schedTypeCapacity" type="number" min="1" placeholder="Unlimited" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:0 0 110px"><label for="schedTypeBufferBefore">Buffer before</label><input id="schedTypeBufferBefore" type="number" min="0" step="5" placeholder="0 min" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:0 0 110px"><label for="schedTypeBufferAfter">Buffer after</label><input id="schedTypeBufferAfter" type="number" min="0" step="5" placeholder="0 min" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="form-field" style="flex:1;min-width:200px"><label for="schedTypeSchedule">Availability schedule</label><select id="schedTypeSchedule"></select></div>
                <div class="form-field" style="flex:1;min-width:200px"><label for="schedTypeDescription">Description</label><input id="schedTypeDescription" type="text" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
                <div class="admin-image-field" data-image-field="session-type" style="max-width:280px">
                  <span class="admin-microlabel">Session Image <span class="admin-hint">(optional — shown on the public One-on-One page)</span></span>
                  <div class="admin-image-preview" id="schedTypeImagePreview"></div>
                  <div class="admin-image-actions">
                    <label class="admin-image-upload-btn"><span class="admin-image-upload-btn-text">Upload Image</span><input type="file" accept="image/*" id="schedTypeImageFile" hidden /></label>
                    <button type="button" class="admin-image-remove-btn" id="schedTypeImageRemove">Remove Image</button>
                  </div>
                  <input type="hidden" id="schedTypeImage" />
                </div>
                <div class="admin-hint" id="schedTypeAvailabilityHint" style="flex-basis:100%"></div>
                <button class="admin-btn-solid" type="submit">Save Event Type</button>
                <button class="admin-btn-ghost" type="button" id="schedTypeCancelBtn">Cancel</button>
              </form>
              <div class="form-status" id="schedTypeStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>
              <p class="admin-hint" style="margin-top:8px">Prices and descriptions here are placeholders until a real payment processor is connected. To change which weekly windows this type uses, open it on the Availability tab.</p>
            </div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="blocked" hidden>
            <div class="admin-subsection-label" style="border-top:0;padding-top:0">Single Date Block</div>
            <p class="admin-hint" style="margin-bottom:12px">Mark one date as fully unavailable — holidays, a personal day, travel. Visitors won't see any open times that day.</p>
            <form id="blockDateForm" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
              <div class="form-field" style="flex:1;min-width:160px">
                <label for="blockDateInput">Date</label>
                <input id="blockDateInput" type="date" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
              </div>
              <button class="admin-btn-ghost" type="submit" id="blockDateSubmitBtn">Block This Date</button>
            </form>
            <div class="form-status" id="blockDateStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>
            <div id="blockedDatesList" style="margin-top:14px"></div>

            <div class="admin-subsection-label">Date Range Block</div>
            <p class="admin-hint" style="margin-bottom:12px">For vacations, holidays, or multi-day closures.</p>
            <div id="schedRangesList" style="margin-bottom:14px"></div>
            <form id="schedRangeForm" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
              <div class="form-field" style="flex:1;min-width:150px"><label for="schedRangeStart">Start date</label><input id="schedRangeStart" type="date" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:1;min-width:150px"><label for="schedRangeEnd">End date</label><input id="schedRangeEnd" type="date" required style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <div class="form-field" style="flex:1;min-width:160px"><label for="schedRangeReason">Reason (optional)</label><input id="schedRangeReason" type="text" placeholder="e.g. Vacation" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
              <button class="admin-btn-ghost" type="submit">Block Range</button>
            </form>
            <div class="form-status" id="schedRangeStatus" style="color:var(--owner-text-muted);margin-top:8px"></div>

            <div class="admin-subsection-label">Special Hours For One Date</div>
            <p class="avl-moved-note">Special hours for a single date (open later, close early, or fully closed) are now set from <strong>Availability → Date calendar</strong>: pick the date and choose “Set Special Hours”.</p>
            <div class="admin-hint" style="margin-bottom:8px">Dates that currently have special hours:</div>
            <div id="schedOverridesList" style="margin-bottom:14px"></div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="policies" hidden>
            <p class="admin-hint" style="margin-bottom:20px">The exact wording shown to visitors at checkout. They must agree to both before completing a booking. Editing here or from the main Policies section changes the same real policy — there's only one copy of each.</p>
            <div id="bookingsPolicyTermsEmbed"></div>
            <div id="bookingsPolicyNoRefundEmbed" style="margin-top:18px"></div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="notifications" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Choose which messages you'd like sent around a 1:1 booking. <strong>These switches save your preference now — actual email/SMS delivery isn't connected yet</strong>, so nothing is sent until a real provider is wired up.</p>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:14px"><input id="bookingsNotifyConfirmation" type="checkbox" /> Booking Confirmation — sent when a request is confirmed <span class="admin-status-pill draft">Not Connected Yet</span></label>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:14px"><input id="bookingsNotifyReminder24" type="checkbox" /> 24-Hour Reminder — sent the day before the appointment <span class="admin-status-pill draft">Not Connected Yet</span></label>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:14px"><input id="bookingsNotifyReminder1" type="checkbox" /> 1-Hour Reminder — sent shortly before the session starts <span class="admin-status-pill draft">Not Connected Yet</span></label>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:14px"><input id="bookingsNotifyCancellation" type="checkbox" /> Cancellation Notice — sent if a booking is cancelled or declined <span class="admin-status-pill draft">Not Connected Yet</span></label>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:20px"><input id="bookingsNotifyReschedule" type="checkbox" /> Reschedule Notice — sent when a booking's time is changed <span class="admin-status-pill draft">Not Connected Yet</span></label>
            <button class="admin-btn-solid" type="button" id="bookingsNotifySaveBtn">Save Changes</button>
            <div class="form-status" id="bookingsNotifyStatus" style="color:var(--owner-text-muted);margin-top:10px"></div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="clients" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Everyone who has requested or completed a 1:1 session, gathered from your bookings — not a separate contact list.</p>
            <div id="bookingsClientsList"></div>
          </div>

          <div class="admin-edit-panel" data-bookings-panel="reports" hidden>
            <p class="admin-hint" style="margin-bottom:16px">A simple look at booking activity. Revenue reporting will appear here honestly once a real payment processor is connected — these counts are real, drawn from your actual bookings.</p>
            <div class="admin-stat-row" id="bookingsReportsStats"></div>
            <div class="admin-subsection-label" style="border-top:0;padding-top:0">Most Requested Session Types</div>
            <div id="bookingsReportsTypes"></div>
          </div>
          <div class="admin-edit-panel" data-bookings-panel="lookup" hidden>
            <p class="admin-hint" style="margin-bottom:16px">Find a one-on-one booking by name, email, phone, or confirmation ID — kept separate from class registrations, same lookup pattern.</p>
            <div class="form-field" style="max-width:420px;margin-bottom:16px">
              <input id="bookingsLookupSearch" type="text" placeholder="Name, email, phone, or confirmation ID…" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
            </div>
            <div id="bookingsLookupResults"></div>
          </div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="communication">
          <span class="portal-label">Communication &amp; Email Center <span class="demo-badge" id="notifCenterBadge">Visual Demonstration — Not Yet Connected</span></span>
          <p style="color:#656565;margin-bottom:14px">A preview of what admin alerts and outbound member notifications will look like once a real email/SMS provider is connected. These are sample/simulated entries, not live activity.</p>
          <div class="admin-tabs" id="ownerNotifCenterTabs" style="margin-bottom:16px">
            <button type="button" class="admin-tab active" data-notif-center-tab="templates">Templates</button>
            <button type="button" class="admin-tab" data-notif-center-tab="alerts">Owner Alerts<span class="owner-nav-count" id="ownerNotifUnreadBadge" hidden>0</span></button>
            <button type="button" class="admin-tab" data-notif-center-tab="history">Member Notification History</button>
            <button type="button" class="admin-tab" data-notif-center-tab="settings">Settings</button>
          </div>
          <div data-notif-center-panel="templates">
            <p class="admin-hint" style="margin-bottom:14px">A preview of the messages members would receive once a provider is connected — wording only, nothing here sends anything.</p>
            <div class="owner-comms-template-grid">
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>Booking Confirmation</strong>
                <p class="admin-hint">Sent the moment a one-on-one is confirmed — date, time, format, and a reschedule/cancel link.</p>
              </div>
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>24-Hour Reminder</strong>
                <p class="admin-hint">A reminder email/text the day before a confirmed appointment or class.</p>
              </div>
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>Prayer Request Received</strong>
                <p class="admin-hint">Confirms a submitted prayer request was received, without implying a personal reply is guaranteed.</p>
              </div>
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>Testimony Published</strong>
                <p class="admin-hint">Lets a member know their testimony is now live on the public Testimonials page.</p>
              </div>
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>Class Registration Confirmation</strong>
                <p class="admin-hint">Sent when a class registration is confirmed — class, date/time, and what to expect.</p>
              </div>
              <div class="owner-comms-template-card">
                <span class="admin-status-pill draft">Not Connected</span>
                <strong>Payment Receipt</strong>
                <p class="admin-hint">A receipt for a completed payment, once a real payment processor is connected.</p>
              </div>
            </div>
          </div>
          <div data-notif-center-panel="alerts" hidden>
            <div id="ownerNotificationsList"></div>
          </div>
          <div data-notif-center-panel="history" hidden>
            <div id="ownerNotifHistoryList"></div>
          </div>
          <div data-notif-center-panel="settings" hidden>
            <div class="admin-payments-empty">
              <strong>No Provider Connected</strong>
              <p>No email or SMS provider is connected to the website yet, so templates above are previews only and nothing here actually sends. When you're ready to turn this on, this is where a real provider (such as Resend for email and Twilio for SMS) would be connected — a separate setup step that needs your own account and API keys.</p>
            </div>
          </div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="people">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">People</span>
              <p class="admin-panel-intro" style="margin-bottom:14px">One record per person, built from their account plus every class registration, booking, and payment tied to their uid or email — click anyone to open their profile.</p>
            </div>
            <!-- Real count, not hardcoded — set by loadOwnerMembers()/
                 renderOwnerPeopleList() from the same users data those
                 functions already load, always excluding role:'admin'
                 (owner/admin accounts) so this reflects ordinary members
                 only, matching how this panel already labels them. -->
            <div class="admin-stat-tile" style="min-width:110px;text-align:center">
              <span>Members</span>
              <strong id="ownerMemberCount">—</strong>
            </div>
          </div>
          <div class="admin-tabs" id="peopleTabs" role="tablist" style="margin-bottom:18px">
            <button type="button" class="admin-tab active" data-people-tab="list">People List</button>
            <button type="button" class="admin-tab" data-people-tab="analytics">Location Analytics</button>
          </div>

          <div data-people-tab-panel="list">
            <div class="form-field" style="max-width:360px;margin-bottom:14px">
              <label for="ownerPeopleSearch">Search</label>
              <input id="ownerPeopleSearch" type="text" placeholder="Name, email, or phone…" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
            </div>
            <div id="ownerMembersList"><p style="color:#656565">Loading member accounts…</p></div>
          </div>

          <div data-people-tab-panel="analytics" hidden>
            <p class="admin-panel-intro" style="margin-bottom:16px">Built from each member's own State/City (set at sign-up or in their Profile) — internal only, never shown to other members. See PROJECT-CONTEXT.md for exactly what this can and can't do yet.</p>
            <div class="admin-tabs" id="locFilterTabs" style="margin-bottom:20px">
              <button type="button" class="admin-tab active" data-loc-filter="all">All Time</button>
              <button type="button" class="admin-tab" data-loc-filter="year">This Year</button>
              <button type="button" class="admin-tab" data-loc-filter="month">This Month</button>
            </div>

            <div class="admin-stat-row" id="locOverviewStats"></div>

            <div class="loc-section">
              <div class="admin-subsection-label">Members By State</div>
              <div class="loc-map-table-split">
                <div class="loc-state-grid" id="locStateGrid" role="img" aria-label="Member concentration by state, stylized grid layout"></div>
                <div>
                  <div class="admin-microlabel" style="margin-bottom:10px">Top States</div>
                  <div id="locStateTable"></div>
                </div>
              </div>
            </div>

            <div class="loc-section">
              <div class="admin-subsection-label">Top Cities</div>
              <div id="locCityTable"></div>
            </div>

            <div class="loc-section">
              <div class="admin-subsection-label">Regional Analytics</div>
              <div id="locRegionBars"></div>
            </div>

            <div class="loc-section">
              <div class="admin-subsection-label">Event Insights</div>
              <p class="admin-hint" style="margin-bottom:14px">Concentrations of members that may be useful when considering future gatherings, conferences, outreach, or ministry initiatives — for the owner to decide, not a recommendation.</p>
              <div id="locEventInsights"></div>
            </div>
          </div>
        </article>
        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="paths">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Learning Paths</span>
              <p class="admin-panel-intro">Group classes into a guided sequence. Not every class needs one — assign or remove classes freely.</p>
            </div>
          </div>
          <div class="booking-grid" style="margin-bottom:8px">
            <div class="booking-field full"><label for="pathNewTitle">New Path Title</label><input id="pathNewTitle" type="text" placeholder="e.g. Foundations" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>
          </div>
          <button class="admin-btn-ghost" type="button" id="pathNewBtn">+ Create Learning Path</button>
          <div id="ownerLearningPathsList" style="margin-top:20px"></div>
        </article>
        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="registrations">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Class Registrations</span>
              <p class="admin-panel-intro">See who registered for every class — like appointment details in Calendly, but for classes instead of 1:1 sessions. Kept as its own system, separate from One-on-One Bookings.</p>
            </div>
            <div class="admin-panel-head-actions">
              <button class="admin-btn-ghost" type="button" id="classRegExportBtn">Export Roster (CSV)</button>
            </div>
          </div>
          <div class="admin-mode-notice"><strong>Preview Mode.</strong> Registrations below are saved to this browser only (not a real database) and stick around as you navigate and reload. Payment status reflects the same visual-demonstration checkout used elsewhere — no real charge has occurred.</div>
          <div class="admin-tabs" id="classRegSubNav" role="tablist" style="margin:16px 0">
            <button type="button" class="admin-tab active" data-classreg-tab="overview">Overview</button>
            <button type="button" class="admin-tab" data-classreg-tab="registrations">Registrations</button>
            <button type="button" class="admin-tab" data-classreg-tab="attendance">Attendance</button>
            <button type="button" class="admin-tab" data-classreg-tab="payments">Payments</button>
            <button type="button" class="admin-tab" data-classreg-tab="lookup">Lookup</button>
          </div>

          <div class="admin-edit-panel" data-classreg-panel="overview">
            <div class="admin-stat-row" id="classRegOverviewStats"></div>
            <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:22px" class="owner-dashboard-lower">
              <div>
                <div class="admin-subsection-label" style="border-top:0;padding-top:0">Next Class</div>
                <div id="classRegNextClass"></div>
                <div class="admin-subsection-label">Recent Registrations</div>
                <div id="classRegRecentList"></div>
              </div>
              <div>
                <div class="admin-subsection-label" style="border-top:0;padding-top:0">Recent Activity</div>
                <div id="classRegRecentActivity"></div>
              </div>
            </div>
          </div>

          <div class="admin-edit-panel" data-classreg-panel="registrations" hidden>
            <div class="admin-stat-row" id="classRegStats"></div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin:18px 0 16px">
              <div class="form-field" style="flex:1;min-width:200px;margin:0">
                <label for="classRegSearch">Search</label>
                <input id="classRegSearch" type="text" placeholder="Name, email, phone, confirmation ID, or class…" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
              </div>
              <div class="form-field" style="min-width:170px;margin:0">
                <label for="classRegClassFilter">Class</label>
                <select id="classRegClassFilter" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf"><option value="all">All Classes</option></select>
              </div>
              <div class="form-field" style="min-width:150px;margin:0">
                <label for="classRegStatusFilter">Registration Status</label>
                <select id="classRegStatusFilter" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                  <option value="all">All Statuses</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="pending_payment">Pending</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="refunded">Refunded</option>
                </select>
              </div>
              <div class="form-field" style="min-width:140px;margin:0">
                <label for="classRegPaymentFilter">Payment</label>
                <select id="classRegPaymentFilter" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">
                  <option value="all">All</option>
                  <option value="paid">Paid</option>
                  <option value="unpaid">Unpaid</option>
                </select>
              </div>
            </div>
            <div id="classRegList"></div>
          </div>

          <div class="admin-edit-panel" data-classreg-panel="attendance" hidden>
            <p class="admin-hint" style="margin-bottom:14px">Mark who showed up. Cancelled registrations are left out.</p>
            <div class="admin-tabs" id="classRegAttendanceSubTabs" role="tablist" style="margin-bottom:16px">
              <button type="button" class="admin-tab active" data-attendance-filter="all">All</button>
              <button type="button" class="admin-tab" data-attendance-filter="not-marked">Not Marked</button>
              <button type="button" class="admin-tab" data-attendance-filter="attended">Attended</button>
              <button type="button" class="admin-tab" data-attendance-filter="no-show">No Show</button>
            </div>
            <div id="classRegAttendanceList"></div>
          </div>

          <div class="admin-edit-panel" data-classreg-panel="payments" hidden>
            <p class="admin-hint" style="margin-bottom:14px">Every class payment, connected back to its registration and confirmation ID.</p>
            <div class="admin-stat-row" id="classRegPaymentsStats"></div>
            <div id="classRegPaymentsList" style="margin-top:18px"></div>
          </div>

          <div class="admin-edit-panel" data-classreg-panel="lookup" hidden>
            <p class="admin-hint" style="margin-bottom:14px">Search by confirmation ID, first/last/full name, email, or phone.</p>
            <div class="form-field" style="max-width:420px;margin-bottom:16px">
              <label for="classRegLookupSearch">Search</label>
              <input id="classRegLookupSearch" type="text" placeholder="e.g. UA-DIS-7F3A, Jhanee Miller, or a phone number" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" />
            </div>
            <div id="classRegLookupResults"><p class="admin-hint">Enter a confirmation ID, name, email, or phone number to search.</p></div>
          </div>
        </article>

        <article class="portal-panel admin-panel" style="grid-column:1/-1" data-owner-section="teachings">
          <div class="admin-panel-head">
            <div>
              <span class="portal-label">Teaching Manager</span>
              <p class="admin-panel-intro">Create and run the weekly Teaching classes — the public Teaching page updates automatically from what's here.</p>
            </div>
            <div class="admin-panel-head-actions">
              <button class="admin-btn-ghost" type="button" id="teachingMgrPreviewPageBtn">Preview Page ↗</button>
              <button class="admin-btn-ghost" type="button" id="teachingMgrResetPreviewBtn">Reset Preview Data</button>
            </div>
          </div>
          <div id="teachingMgrModeNotice" class="admin-mode-notice"></div>
          <div class="admin-stat-row" id="teachingMgrOverview"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
            <div class="admin-tabs" id="teachingMgrTabs" role="tablist">
              <button type="button" class="admin-tab active" data-teaching-tab="upcoming">Upcoming</button>
              <button type="button" class="admin-tab" data-teaching-tab="drafts">Drafts</button>
              <button type="button" class="admin-tab" data-teaching-tab="completed">Completed</button>
              <button type="button" class="admin-tab" data-teaching-tab="cancelled">Cancelled</button>
              <button type="button" class="admin-tab" data-teaching-tab="all">All</button>
            </div>
            <div style="display:flex;gap:8px">
              <button class="admin-btn-ghost" type="button" id="teachingMgrViewList">List</button>
              <button class="admin-btn-ghost" type="button" id="teachingMgrViewCalendar">Calendar</button>
              <button class="admin-btn-solid" type="button" id="teachingMgrNewBtn">+ New Teaching</button>
            </div>
          </div>
          <div id="teachingMgrList"></div>
          <div id="teachingMgrCalendar" hidden></div>

          <div style="border-top:1px solid var(--owner-border);padding-top:20px;margin-top:24px">
            <span class="portal-label">Teaching Page Settings</span>
            <p class="admin-panel-intro" style="margin-bottom:10px">Controls what visitors see on the public Teaching page.</p>

            <div class="admin-subsection-label" style="border-top:0;padding-top:0">Featured Teaching</div>
            <p class="admin-hint" style="margin-bottom:12px">The large section right below the Teachings page banner. Pick a class, or leave it on Automatic to show the next upcoming class (or, if none is scheduled, the most recent one). Drafts, cancelled, and archived classes are never shown.</p>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:12px"><input id="teachingSettingsShowFeatured" type="checkbox" /> Show Featured Teaching Section</label>
            <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:center;margin-bottom:18px">
              <div class="form-field" style="min-width:240px">
                <label for="teachingSettingsFeatured">Select Teaching</label>
                <select id="teachingSettingsFeatured" style="background:var(--owner-surface);color:var(--owner-text);border-color:var(--owner-border-strong);border-radius:var(--owner-radius-sm)"></select>
              </div>
              <div class="admin-teaching-row" id="teachingSettingsFeaturedPreview" style="flex:1;min-width:220px;margin-bottom:0"></div>
            </div>

            <div class="admin-subsection-label">All Teachings</div>
            <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-end;margin-bottom:8px">
              <label class="admin-checkbox-field" style="padding-top:0"><input id="teachingSettingsShowUpcoming" type="checkbox" /> Show All Teachings</label>
              <div class="form-field" style="flex:0 0 220px">
                <label for="teachingSettingsUpcomingCount">Number Of Teachings To Show</label>
                <select id="teachingSettingsUpcomingCount" style="background:var(--owner-surface);color:var(--owner-text);border-color:var(--owner-border-strong);border-radius:var(--owner-radius-sm)">
                  <option value="3">3</option><option value="6">6</option><option value="9">9</option><option value="12">12</option>
                </select>
              </div>
              <div class="form-field" style="flex:0 0 170px">
                <label for="teachingSettingsDefaultTime">Default Class Time</label>
                <input id="teachingSettingsDefaultTime" type="time" style="background:var(--owner-surface);color:var(--owner-text);border-color:var(--owner-border-strong);border-radius:var(--owner-radius-sm)" />
              </div>
            </div>
            <p class="admin-hint" style="margin-bottom:20px">The library under the Featured Teaching. Upcoming classes come first (soonest first), then past classes (newest first). Turn this off to hide the library. Times are scheduled in Eastern Time.</p>
            <label class="admin-checkbox-field" style="padding-top:0;margin-bottom:20px"><input id="teachingSettingsAutoArchive" type="checkbox" /> Automatically Archive Completed Classes</label>

            <button class="admin-btn-solid" type="button" id="teachingSettingsSaveBtn">Save Changes</button>
            <div class="form-status" id="teachingSettingsStatus" style="color:var(--owner-text-muted);margin-top:10px"></div>

            <div class="admin-subsection-label">Checkout Policy</div>
            <p class="admin-hint" style="margin-bottom:12px">The no-refund policy shown to visitors registering for a class. Same policy shown at One-on-One booking checkout — editing it here or under Policies changes the same real thing.</p>
            <div id="teachingPolicyNoRefundEmbed"></div>
          </div>
        </article>
        <article class="portal-panel" style="grid-column:1/-1" data-owner-section="settings">
          <span class="portal-label">Account Profile</span>
          <p class="admin-panel-intro">Your name, photo, and role, as shown across the Owner dashboard.</p>
          <div class="admin-profile-photo-row">
            <div class="admin-profile-photo" id="ownerProfilePhotoPreview">?</div>
            <div class="admin-profile-photo-actions">
              <label class="admin-image-upload-btn" style="cursor:pointer">Upload Photo<input type="file" accept="image/*" id="ownerProfilePhotoFile" hidden /></label>
              <button type="button" class="admin-image-remove-btn" id="ownerProfilePhotoRemove">Remove Photo</button>
            </div>
          </div>
          <div class="booking-grid" style="margin-top:20px">
            <div class="booking-field"><label for="ownerProfileFirstName">First Name</label><input id="ownerProfileFirstName" type="text" /></div>
            <div class="booking-field"><label for="ownerProfileLastName">Last Name</label><input id="ownerProfileLastName" type="text" /></div>
            <div class="booking-field"><label for="ownerProfileEmailDisplay">Email</label><input id="ownerProfileEmailDisplay" type="text" readonly /></div>
            <div class="booking-field"><label for="ownerProfilePhoneDisplay">Phone</label><input id="ownerProfilePhoneDisplay" type="text" readonly /></div>
            <div class="booking-field"><label for="ownerProfileRoleDisplay">Role</label><input id="ownerProfileRoleDisplay" type="text" readonly value="Owner" /></div>
          </div>
          <p class="admin-hint" style="margin:10px 0 16px">To change your email or phone number, use Account Settings below.</p>
          <button class="admin-btn-solid" type="button" id="ownerProfileSaveBtn">Save Changes</button>
          <div class="form-status" id="ownerProfileStatus" style="color:var(--owner-text-muted);margin-top:10px"></div>
        </article>
        ${accountSettingsHtml('owner')}
      </div>
        </div>
      </div>
      <div class="portal-status" id="portalOwnerStatus" role="status" aria-live="polite"></div>
      <div class="portal-mockup-note">This ministry view only appears to accounts marked as admin in the database, and is enforced by Firestore security rules — not just hidden in the page.</div>
    </div>
  </dialog>

  <dialog class="booking-dialog checkout-dialog oo-dark-booking-ui" id="bookingDialog" aria-labelledby="bookingTitle">
    <button class="booking-close checkout-close" id="closeBooking" type="button" aria-label="Close scheduling">×</button>
    <div class="checkout-grid">
      <div class="checkout-summary" id="bookingSummaryArt">
        <div class="checkout-summary-content">
          <div class="eyebrow">One-on-One Session</div>
          <h2 class="teaching-display" id="bookingTitle">Choose Your Session.</h2>
          <div class="checkout-summary-meta" id="bookingSummaryMeta"></div>
          <p class="checkout-summary-desc" id="bookingSummaryDesc">15 or 30 minutes of focused, personal time with The Unveiled Assembly.</p>
          <!-- Read-only recap; filled by updateBookingModalSummary(). -->
          <dl class="booking-modal-summary" id="bookingModalSummary" aria-label="Your booking">
            <div><dt>Session</dt><dd data-bm-summary="session">—</dd></div>
            <div><dt>Duration</dt><dd data-bm-summary="duration">—</dd></div>
            <div><dt>Date</dt><dd data-bm-summary="date">Not selected</dd></div>
            <div><dt>Time</dt><dd data-bm-summary="time">Not selected</dd></div>
            <div class="booking-modal-summary-total"><dt>Price</dt><dd data-bm-summary="price">—</dd></div>
          </dl>
        </div>
        <p class="booking-modal-slogan" aria-hidden="true">Christ Revealed.<br>A People Unveiled.</p>
      </div>
      <div class="checkout-form-side">
        <div class="oneonone-steps checkout-step-strip" id="bookingStepStrip">
          <div class="oneonone-step" data-step-indicator="session"><div class="oneonone-step-num">1</div><div class="oneonone-step-label">Session</div></div>
          <div class="oneonone-step" data-step-indicator="date"><div class="oneonone-step-num">2</div><div class="oneonone-step-label">Date &amp; Time</div></div>
          <div class="oneonone-step" data-step-indicator="details"><div class="oneonone-step-num">3</div><div class="oneonone-step-label">Details &amp; Payment</div></div>
          <div class="oneonone-step" data-step-indicator="confirm"><div class="oneonone-step-num">4</div><div class="oneonone-step-label">Confirmation</div></div>
        </div>
        <form id="bookingForm">
          <div style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden" aria-hidden="true">
            <label for="bookingWebsite">Leave this field blank</label>
            <input id="bookingWebsite" name="website" type="text" tabindex="-1" autocomplete="off" />
          </div>

          <div class="booking-step" data-booking-step="session">
            <div class="admin-microlabel checkout-section-label">Select A Session</div>
            <p class="booking-intro" id="bookingIntro">Choose the kind of one-on-one you'd like.</p>
            <div class="booking-options" id="bookingOptions" aria-label="Choose a one-on-one service"></div>
            <div class="booking-step-actions">
              <button type="button" class="admin-btn-solid checkout-submit" id="bookingStepSessionNext">Continue</button>
            </div>
          </div>

          <div class="booking-step" data-booking-step="date" hidden>
            <div class="admin-microlabel checkout-section-label">Your Time Zone</div>
            <div class="booking-field full" style="margin-bottom:18px">
              <select id="bookingTimeZone" name="timeZone"></select>
            </div>
            <div class="booking-date-time-layout">
              <div class="booking-calendar-column">
                <div class="admin-microlabel checkout-section-label">Select A Date</div>
                <div class="booking-calendar-card" aria-label="Appointment calendar">
                  <div class="booking-calendar-head">
                    <button type="button" id="bookingCalendarPrev" aria-label="Previous month">‹</button>
                    <strong id="bookingCalendarTitle"></strong>
                    <button type="button" id="bookingCalendarNext" aria-label="Next month">›</button>
                  </div>
                  <div class="booking-calendar-weekdays" aria-hidden="true"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
                  <div class="booking-calendar-grid" id="bookingCalendarGrid"></div>
                  <input id="bookingDate" name="date" type="date" required tabindex="-1" aria-hidden="true" />
                </div>
              </div>
              <div class="booking-times-column">
                <div class="admin-microlabel checkout-section-label" id="bookingTimesHeading">Available Times</div>
                <p class="admin-hint" id="bookingTimeZoneNote" style="margin-bottom:14px">All times are shown in Eastern Time.</p>
                <div class="booking-time-grid" id="bookingTimeButtons" role="radiogroup" aria-live="polite" aria-atomic="true" aria-label="Available times"></div>
                <select id="bookingTime" name="time" required disabled style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden" aria-hidden="true" tabindex="-1">
                  <option value="">Choose a date first</option>
                </select>
                <p class="admin-hint" id="bookingSelectTimeHint" role="status" style="margin:10px 0 0" hidden>Select a time below to enable Continue.</p>
                <div class="booking-hold-notice" id="bookingHoldNotice" role="status" aria-live="polite"></div>
              </div>
            </div>
            <div class="booking-step-actions">
              <button type="button" class="admin-btn-ghost" data-booking-back="session">Back</button>
              <button type="button" class="admin-btn-solid checkout-submit" id="bookingStepDateNext" disabled>Continue</button>
            </div>
          </div>

          <div class="booking-step" data-booking-step="details" hidden>
            <div class="admin-microlabel checkout-section-label">Your Information</div>
            <div class="booking-grid">
              <div class="booking-field">
                <label for="bookingName">Your name</label>
                <input id="bookingName" name="name" type="text" placeholder="First and last name" autocomplete="name" required />
              </div>
              <div class="booking-field">
                <label for="bookingEmail">Email address</label>
                <input id="bookingEmail" name="email" type="email" placeholder="For confirmation and reminders" autocomplete="email" required />
              </div>
              <div class="booking-field full">
                <label for="bookingPhoneNumber">Phone number</label>
                <div class="phone-input-row">
                  <select id="bookingPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                  <input id="bookingPhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" required />
                </div>
              </div>
              <div class="booking-field full">
                <label for="bookingReason">What are you trusting God to reveal or do?</label>
                <input id="bookingReason" name="reason" type="text" placeholder="A brief note on what you'd like to talk through" required />
              </div>
            </div>

            <div class="admin-microlabel checkout-section-label" style="margin-top:20px">Payment</div>
            <div class="checkout-payment-methods" aria-hidden="true">
              <span class="checkout-payment-method active">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
                Card
              </span>
              <span class="checkout-payment-method">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 6.9c-.8 1-2.1 1.7-3.3 1.6-.2-1.2.4-2.5 1.1-3.3.8-1 2.2-1.7 3.3-1.8.1 1.3-.4 2.6-1.1 3.5zm1.1 1.8c-1.8-.1-3.4 1-4.2 1-.9 0-2.2-1-3.7-.9-1.9 0-3.6 1.1-4.6 2.7-2 3.4-.5 8.5 1.4 11.3.9 1.4 2 2.9 3.5 2.8 1.4-.1 1.9-.9 3.6-.9s2.1.9 3.6.8c1.5 0 2.5-1.3 3.4-2.8.9-1.4 1.3-2.8 1.3-2.9-.1 0-2.7-1-2.7-4 0-2.5 2.1-3.7 2.2-3.8-1.2-1.7-3-1.9-3.6-2z"/></svg>
                Apple Pay
              </span>
              <span class="checkout-payment-method">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M12 12h9"/></svg>
                Google Pay
              </span>
            </div>
            <fieldset class="payment-demo checkout-payment-demo" disabled>
              <legend class="demo-badge">Payment Preview Only — Not Yet Connected</legend>
              <div class="booking-grid">
                <div class="booking-field full">
                  <label>Card number</label>
                  <input type="text" value="4242 4242 4242 4242" readonly />
                </div>
                <div class="booking-field">
                  <label>Expiry</label>
                  <input type="text" value="12 / 29" readonly />
                </div>
                <div class="booking-field">
                  <label>CVC</label>
                  <input type="text" value="123" readonly />
                </div>
                <div class="booking-field full">
                  <label>Name on card</label>
                  <input type="text" value="Full name as shown on card" readonly />
                </div>
              </div>
              <p class="payment-demo-note">This shows how checkout will look once a real payment processor is connected. No card details are collected and no charge occurs today.</p>
            </fieldset>

            <div class="checkout-discount-entry">
              <label for="bookingDiscountCode">Have a discount code?</label>
              <div class="checkout-discount-controls">
                <input id="bookingDiscountCode" type="text" autocomplete="off" placeholder="Enter code" />
                <button type="button" class="admin-btn-ghost" id="bookingDiscountApply">Apply</button>
              </div>
              <p class="checkout-discount-status" id="bookingDiscountStatus" role="status" aria-live="polite"></p>
            </div>

            <div class="checkout-order-summary" id="bookingOrderSummary"></div>

            <div class="booking-policy-checks">
              <label class="booking-policy-check">
                <input type="checkbox" id="bookingAgreeTerms" required />
                <span>I agree to the <button type="button" class="link-btn" id="bookingViewTerms">Terms and Conditions</button>.</span>
              </label>
              <label class="booking-policy-check">
                <input type="checkbox" id="bookingAgreeNoRefund" required />
                <span>I understand that all bookings are final and non-refundable. <button type="button" class="link-btn" id="bookingViewNoRefund">Read No Refund Policy</button></span>
              </label>
              <label class="booking-policy-check">
                <input type="checkbox" id="bookingAgreeSms" />
                <span>I agree to receive booking confirmation and reminder text messages related to this session. Not marketing — transactional only.</span>
              </label>
            </div>

            <div class="booking-step-actions">
              <button type="button" class="admin-btn-ghost" data-booking-back="time">Back</button>
              <button class="btn on-light fill checkout-submit" type="submit" id="bookingSubmitBtn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
                <span>Complete Booking</span>
              </button>
            </div>
            <div class="booking-status" id="bookingStatus" role="status" aria-live="polite"></div>
            <div class="checkout-discount-entry" id="bookingPriceChangeConfirm" hidden>
              <p class="checkout-discount-status" id="bookingPriceChangeMessage"></p>
              <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
                <button type="button" class="btn on-light fill checkout-submit" id="bookingPriceChangeContinueBtn">Continue</button>
                <button type="button" class="admin-btn-ghost" id="bookingPriceChangeBackBtn">Go Back</button>
              </div>
            </div>
            <div class="booking-note checkout-note">Your time is reserved now and confirmed once payment is connected. This does not yet collect real payment.</div>
          </div>

          <div class="booking-step booking-confirm-step" data-booking-step="confirm" hidden>
            <div class="ticket-confirm-check">✓</div>
            <div class="admin-microlabel" style="text-align:center;margin-bottom:6px">Session Request Received</div>
            <h3 class="serif-heading" id="bookingConfirmTitle" style="text-align:center;margin-bottom:22px">30-Minute One-on-One</h3>
            <div class="ticket-card">
              <div class="ticket-row"><span>Attendee</span><strong id="bookingConfirmName"></strong></div>
              <div class="ticket-row"><span>When</span><strong id="bookingConfirmWhen"></strong></div>
              <div class="ticket-row"><span>Email</span><strong id="bookingConfirmEmail"></strong></div>
              <div class="ticket-row"><span>Payment Status</span><strong id="bookingConfirmPayment"></strong></div>
              <div class="ticket-id-block">
                <span>Confirmation ID</span>
                <strong id="bookingConfirmId"></strong>
                <button type="button" class="ticket-copy-btn" id="bookingCopyIdBtn">Copy Confirmation ID</button>
              </div>
            </div>
            <p class="admin-hint" style="text-align:center;margin:18px 0">Your confirmation is saved in My Assembly. Email and text delivery are not connected yet.</p>
            <div class="checkout-order-summary" id="bookingConfirmSummary" hidden></div>
            <div class="ticket-confirm-actions">
              <button type="button" class="btn on-light fill" id="bookingViewSessionsBtn">View My Schedule</button>
              <button type="button" class="btn on-light" id="bookingAddCalendarBtn">Add To Calendar</button>
            </div>
            <button type="button" class="admin-btn-ghost" id="bookingConfirmCloseBtn" style="margin-top:14px;width:100%">Done</button>
          </div>
        </form>
      </div>
    </div>
  </dialog>

  <dialog class="story-dialog" id="storyDialog" aria-labelledby="storyDialogTitle">
    <div class="dialog-head">
      <div>
        <div class="kicker" style="margin-bottom:0">Share With The Assembly</div>
        <h3 id="storyDialogTitle">Tell us your story.</h3>
      </div>
      <button class="dialog-close" id="closeStoryForm" type="button" aria-label="Close testimony form">×</button>
    </div>
    <div class="dialog-body">
      <p class="dialog-intro">You may share a written testimony, a class review, a photograph, or a video. Your submission remains private until The Assembly reviews it and receives permission to publish it.</p>
      <div class="dialog-note">Your testimony will be sent to the ministry team for review before anything is shared publicly.</div>
      <form id="testimonyForm">
        <div class="story-form-grid">
          <div class="form-field full form-section-label">Your Information</div>
          <div class="form-field">
            <label for="storyFirstName">First Name</label>
            <input id="storyFirstName" name="firstName" type="text" placeholder="First name" required />
          </div>
          <div class="form-field">
            <label for="storyLastName">Last Name</label>
            <input id="storyLastName" name="lastName" type="text" placeholder="Last name" required />
          </div>
          <div class="form-field">
            <label for="storyEmail">Email address</label>
            <input id="storyEmail" name="email" type="email" placeholder="For private follow-up" required />
          </div>
          <div class="form-field">
            <label for="storyPhone">Phone (optional)</label>
            <input id="storyPhone" name="phone" type="tel" placeholder="Phone number" />
          </div>
          <div class="form-field full form-section-label" style="margin-top:8px">Your Testimony</div>
          <div class="form-field">
            <label for="storyTitle">Testimony Title (optional)</label>
            <input id="storyTitle" name="title" type="text" placeholder="A short title for your story" />
          </div>
          <div class="form-field">
            <label for="storyType">What are you sharing?</label>
            <select id="storyType" name="storyType" required>
              <option value="">Choose one</option>
              <option>Class review</option>
              <option>Personal testimony</option>
              <option>Prayer testimony</option>
              <option>Ministry experience</option>
            </select>
          </div>
          <div class="form-field">
            <label for="storyClass">Class or gathering</label>
            <input id="storyClass" name="className" type="text" placeholder="Example: Discernment Class" />
          </div>
          <div class="form-field full">
            <label for="storyBefore">Before the experience</label>
            <textarea id="storyBefore" name="before" placeholder="What did you believe, understand, or experience before?"></textarea>
          </div>
          <div class="form-field full">
            <label for="storyAfter">After the experience</label>
            <textarea id="storyAfter" name="after" placeholder="What became clearer, changed, or helped you afterward?"></textarea>
          </div>
          <div class="form-field full">
            <label for="storyMessage">Your testimony or review</label>
            <textarea id="storyMessage" name="message" placeholder="Share the complete story in your own words" required></textarea>
          </div>
          <div class="form-field full form-section-label" style="margin-top:8px">Media (Optional)</div>
          <div class="form-field" id="storyMediaField">
            <label for="storyMedia">Add a photo or video</label>
            <input id="storyMedia" name="media" type="file" accept="image/*,video/*" />
            <small class="admin-hint" id="storyMediaHint">Video preview only — shown in this browser, not uploaded or hosted yet.</small>
          </div>
          <div class="form-field">
            <label for="storyVideoLink">Or include a video link</label>
            <input id="storyVideoLink" name="videoLink" type="url" placeholder="YouTube, Vimeo, or shared link" />
          </div>
          <div class="form-field full">
            <div class="consent-card" role="radiogroup" aria-label="Visibility and consent">
              <div class="consent-card-title">Visibility &amp; Consent</div>
              <label class="consent-option">
                <input type="radio" name="visibility" value="public" checked />
                <span><strong>Public</strong><small>May be reviewed and published publicly with your identity.</small></span>
              </label>
              <label class="consent-option">
                <input type="radio" name="visibility" value="anonymous" />
                <span><strong>Anonymous</strong><small>May be reviewed and published publicly without identifying information.</small></span>
              </label>
              <label class="consent-option">
                <input type="radio" name="visibility" value="private" />
                <span><strong>Private</strong><small>Visible to authorized ministry staff only and never displayed publicly.</small></span>
              </label>
              <label class="consent-option consent-terms">
                <input name="permission" type="checkbox" required />
                <span>I agree to the Testimony Submission Terms and understand that publication requires ministry review — nothing publishes automatically.</span>
              </label>
            </div>
          </div>
        </div>
        <div class="form-actions">
          <button class="btn" type="submit">Submit Testimony</button>
          <div class="form-status" id="formStatus" role="status" aria-live="polite"></div>
        </div>
      </form>
    </div>
  </dialog>

  <dialog class="booking-dialog checkout-dialog" id="teachingRegisterDialog" aria-labelledby="teachingRegisterTitle">
    <button class="booking-close checkout-close" id="closeTeachingRegister" type="button" aria-label="Close registration">×</button>
    <div class="checkout-grid">
      <div class="checkout-summary" id="teachingRegisterSummaryArt">
        <div class="checkout-summary-overlay"></div>
        <div class="checkout-summary-content">
          <div class="eyebrow" id="teachingRegisterKicker">Teaching Registration</div>
          <h2 class="teaching-display" id="teachingRegisterTitle">Reserve your seat.</h2>
          <div class="checkout-summary-meta" id="teachingRegisterMeta"></div>
          <p class="checkout-summary-desc" id="teachingRegisterIntro"></p>
        </div>
      </div>
      <div class="checkout-form-side">
        <form id="teachingRegisterForm">
          <div style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden" aria-hidden="true">
            <label for="teachingRegisterWebsite">Leave this field blank</label>
            <input id="teachingRegisterWebsite" type="text" tabindex="-1" autocomplete="off" />
          </div>
          <div class="oneonone-steps checkout-step-strip">
            <div class="oneonone-step"><div class="oneonone-step-num">1</div><div class="oneonone-step-label">Details</div></div>
            <div class="oneonone-step"><div class="oneonone-step-num">2</div><div class="oneonone-step-label">Payment</div></div>
            <div class="oneonone-step"><div class="oneonone-step-num">3</div><div class="oneonone-step-label">Confirmation</div></div>
          </div>
          <div class="admin-microlabel checkout-section-label">Your Information</div>
          <div class="booking-grid">
            <div class="booking-field">
              <label for="teachingRegisterFirstName">First name</label>
              <input id="teachingRegisterFirstName" type="text" autocomplete="given-name" required />
            </div>
            <div class="booking-field">
              <label for="teachingRegisterLastName">Last name</label>
              <input id="teachingRegisterLastName" type="text" autocomplete="family-name" required />
            </div>
            <div class="booking-field full">
              <label for="teachingRegisterEmail">Email address</label>
              <input id="teachingRegisterEmail" type="email" placeholder="For confirmation and class access" autocomplete="email" required />
            </div>
            <div class="booking-field full">
              <label for="teachingRegisterPhoneNumber">Phone number</label>
              <div class="phone-input-row">
                <select id="teachingRegisterPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
                <input id="teachingRegisterPhoneNumber" type="tel" placeholder="Phone number" autocomplete="tel-national" required />
              </div>
            </div>
          </div>

          <div class="admin-microlabel checkout-section-label">Payment</div>
          <div class="checkout-payment-methods" aria-hidden="true">
            <span class="checkout-payment-method active">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
              Card
            </span>
            <span class="checkout-payment-method">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 6.9c-.8 1-2.1 1.7-3.3 1.6-.2-1.2.4-2.5 1.1-3.3.8-1 2.2-1.7 3.3-1.8.1 1.3-.4 2.6-1.1 3.5zm1.1 1.8c-1.8-.1-3.4 1-4.2 1-.9 0-2.2-1-3.7-.9-1.9 0-3.6 1.1-4.6 2.7-2 3.4-.5 8.5 1.4 11.3.9 1.4 2 2.9 3.5 2.8 1.4-.1 1.9-.9 3.6-.9s2.1.9 3.6.8c1.5 0 2.5-1.3 3.4-2.8.9-1.4 1.3-2.8 1.3-2.9-.1 0-2.7-1-2.7-4 0-2.5 2.1-3.7 2.2-3.8-1.2-1.7-3-1.9-3.6-2z"/></svg>
              Apple Pay
            </span>
            <span class="checkout-payment-method">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M12 12h9"/></svg>
              Google Pay
            </span>
          </div>
          <fieldset class="payment-demo checkout-payment-demo" id="teachingRegisterPaymentFieldset" disabled>
            <legend class="demo-badge">Visual Demonstration — Not Yet Connected</legend>
            <div class="booking-grid">
              <div class="booking-field full">
                <label>Card number</label>
                <input type="text" value="4242 4242 4242 4242" readonly />
              </div>
              <div class="booking-field">
                <label>Expiry</label>
                <input type="text" value="12 / 29" readonly />
              </div>
              <div class="booking-field">
                <label>CVC</label>
                <input type="text" value="123" readonly />
              </div>
              <div class="booking-field full">
                <label>Name on card</label>
                <input type="text" value="Full name as shown on card" readonly />
              </div>
            </div>
          </fieldset>
          <p class="payment-demo-note checkout-payment-note">Card, Apple Pay, and Google Pay are shown as a preview of what will be available once a real payment processor is connected. No card details are collected and no charge occurs today.</p>

          <div class="checkout-discount-entry">
            <label for="teachingRegisterDiscountCode">Have a discount code?</label>
            <div class="checkout-discount-controls">
              <input id="teachingRegisterDiscountCode" type="text" autocomplete="off" placeholder="Enter code" />
              <button type="button" class="admin-btn-ghost" id="teachingRegisterDiscountApply">Apply</button>
            </div>
            <p class="checkout-discount-status" id="teachingRegisterDiscountStatus" role="status" aria-live="polite"></p>
          </div>

          <div class="checkout-order-summary" id="teachingRegisterOrderSummary"></div>

          <div class="booking-policy-checks">
            <label class="booking-policy-check">
              <input type="checkbox" id="teachingRegisterAgreeNoRefund" required />
              <span>I understand that all class purchases are final and non-refundable. <button type="button" class="link-btn" id="teachingRegisterViewNoRefund">Read No Refund Policy</button></span>
            </label>
            <label class="booking-policy-check">
              <input type="checkbox" id="teachingRegisterAgreeSms" />
              <span>I agree to receive booking/class confirmation and reminder text messages related to this registration. Not marketing — transactional only.</span>
            </label>
          </div>

          <div class="booking-actions checkout-actions">
            <button class="btn on-light fill checkout-submit" type="submit" id="teachingRegisterSubmitBtn">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
              <span id="teachingRegisterSubmitLabel">Continue To Payment</span>
            </button>
            <div class="booking-status" id="teachingRegisterStatus" role="status" aria-live="polite"></div>
          </div>
          <div class="checkout-discount-entry" id="teachingRegisterPriceChangeConfirm" hidden>
            <p class="checkout-discount-status" id="teachingRegisterPriceChangeMessage"></p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
              <button type="button" class="btn on-light fill checkout-submit" id="teachingRegisterPriceChangeContinueBtn">Continue</button>
              <button type="button" class="admin-btn-ghost" id="teachingRegisterPriceChangeBackBtn">Go Back</button>
            </div>
          </div>
          <div class="booking-note checkout-note">Your seat is requested now and confirmed once payment is connected. Private class access details are never posted publicly — only sent to confirmed registrants.</div>
          <div class="checkout-next-steps">
            <div class="admin-microlabel checkout-section-label">What Happens Next?</div>
            <div class="checkout-next-row">
              <span>Instant Confirmation</span>
              <span>Calendar Invite</span>
              <span>Prepare For Your Session</span>
            </div>
          </div>
        </form>
        <div class="ticket-confirm" id="teachingRegisterConfirmStep" hidden>
          <div class="ticket-confirm-check">✓</div>
          <div class="admin-microlabel" style="text-align:center;margin-bottom:6px">Registration Request Received</div>
          <h3 class="serif-heading" id="teachingRegisterConfirmTitle" style="text-align:center;margin-bottom:2px">Discernment</h3>
          <p class="admin-hint" id="teachingRegisterConfirmSubtitle" style="text-align:center;margin-bottom:22px"></p>
          <div class="ticket-card">
            <div class="ticket-row"><span>Attendee</span><strong id="teachingRegisterConfirmName"></strong></div>
            <div class="ticket-row"><span>When</span><strong id="teachingRegisterConfirmWhen"></strong></div>
            <div class="ticket-row"><span>Format</span><strong id="teachingRegisterConfirmFormat"></strong></div>
            <div class="ticket-row"><span>Payment Status</span><strong id="teachingRegisterConfirmPayment"></strong></div>
            <div class="ticket-id-block">
              <span>Confirmation ID</span>
              <strong id="teachingRegisterConfirmId"></strong>
              <button type="button" class="ticket-copy-btn" id="teachingRegisterCopyIdBtn">Copy Confirmation ID</button>
            </div>
          </div>
          <p class="admin-hint" style="text-align:center;margin:18px 0">Your confirmation is saved in My Assembly. Email and text delivery are not connected yet.</p>
          <div class="ticket-confirm-actions">
            <button type="button" class="btn on-light fill" id="teachingRegisterViewClassesBtn">View My Learning</button>
            <button type="button" class="btn on-light" id="teachingRegisterAddCalendarBtn">Add To Calendar</button>
          </div>
          <button type="button" class="admin-btn-ghost" id="teachingRegisterConfirmCloseBtn" style="margin-top:14px;width:100%">Done</button>
        </div>
      </div>
    </div>
  </dialog>

  <dialog class="booking-dialog checkout-dialog" id="waitlistJoinDialog" aria-labelledby="waitlistJoinTitle" style="max-width:520px">
    <button class="booking-close checkout-close" id="closeWaitlistJoin" type="button" aria-label="Close waitlist">×</button>
    <div class="booking-body" style="padding:40px 34px">
      <div class="eyebrow">Waitlist</div>
      <h2 class="teaching-display" id="waitlistJoinTitle" style="margin-bottom:6px">Join The Waitlist.</h2>
      <p class="admin-hint" id="waitlistJoinIntro" style="margin-bottom:20px"></p>
      <form id="waitlistJoinForm">
        <div class="booking-grid">
          <div class="booking-field"><label for="waitlistJoinName">Full name</label><input id="waitlistJoinName" type="text" required /></div>
          <div class="booking-field"><label for="waitlistJoinEmail">Email address</label><input id="waitlistJoinEmail" type="email" required /></div>
          <div class="booking-field full">
            <label for="waitlistJoinPhoneNumber">Phone number</label>
            <div class="phone-input-row">
              <select id="waitlistJoinPhoneCountry" aria-label="Country code">${COUNTRY_OPTIONS}</select>
              <input id="waitlistJoinPhoneNumber" type="tel" required />
            </div>
          </div>
        </div>
        <button class="btn fill" type="submit" style="margin-top:16px;width:100%">Join Waitlist</button>
        <div class="booking-status" id="waitlistJoinStatus" role="status" aria-live="polite"></div>
      </form>
      <div id="waitlistJoinConfirm" hidden style="text-align:center">
        <div class="ticket-confirm-check">✓</div>
        <div class="admin-microlabel" style="text-align:center;margin-bottom:10px">You're On The Waitlist</div>
        <p style="font-size:34px;font-weight:700;font-family:var(--font-mono);margin:0 0 14px" id="waitlistJoinPosition">#1</p>
        <p class="admin-hint" style="margin-bottom:18px">We'll reach out the moment a seat opens up — you'll have a limited time to claim it.</p>
        <button type="button" class="admin-btn-ghost" id="waitlistJoinCloseBtn" style="width:100%">Done</button>
      </div>
    </div>
  </dialog>

  <dialog class="booking-dialog admin-dialog" id="teachingEditDialog" aria-labelledby="teachingEditTitle" style="max-width:820px">
    <div class="booking-head admin-editor-head">
      <div>
        <div class="admin-microlabel" style="color:var(--stone)">Teaching Manager</div>
        <h3 id="teachingEditTitle">New Teaching</h3>
      </div>
      <div class="admin-editor-head-right">
        <span class="admin-status-pill" id="teachingEditStatusPill">Draft</span>
        <button class="booking-close" id="closeTeachingEdit" type="button" aria-label="Close teaching editor">×</button>
      </div>
    </div>
    <div class="booking-body">
      <form id="teachingEditForm">
        <input type="hidden" id="teachingEditId" />
        <div class="admin-editor-body">
        <div class="admin-steps" id="teachingEditTabs" role="tablist">
          <button type="button" class="admin-step active" data-edit-tab="content"><span class="admin-step-num">1</span> Class Information</button>
          <button type="button" class="admin-step" data-edit-tab="datetime"><span class="admin-step-num">2</span> Date &amp; Time</button>
          <button type="button" class="admin-step" data-edit-tab="pricing"><span class="admin-step-num">3</span> Price</button>
          <button type="button" class="admin-step" data-edit-tab="appearance"><span class="admin-step-num">4</span> Images</button>
          <button type="button" class="admin-step" data-edit-tab="registration"><span class="admin-step-num">5</span> Registration</button>
          <button type="button" class="admin-step" data-edit-tab="zoomlocation"><span class="admin-step-num">6</span> Zoom &amp; Location</button>
          <button type="button" class="admin-step" data-edit-tab="preview"><span class="admin-step-num">7</span> Preview</button>
          <button type="button" class="admin-step" data-edit-tab="classroom"><span class="admin-step-num">8</span> Classroom Content</button>
          <button type="button" class="admin-step" data-edit-tab="questions"><span class="admin-step-num">9</span> Questions<span class="owner-nav-count" id="teachingEditQuestionsCount" hidden>0</span></button>
          <button type="button" class="admin-step" data-edit-tab="announcements"><span class="admin-step-num">10</span> Announcements</button>
          <button type="button" class="admin-step" data-edit-tab="waitlist"><span class="admin-step-num">11</span> Waitlist<span class="owner-nav-count" id="teachingEditWaitlistCount" hidden>0</span></button>
        </div>
        <div class="admin-editor-panels">

        <div class="admin-edit-panel" data-edit-panel="content">
          <div class="booking-grid">
            <div class="booking-field full"><label for="teachingEditTitleInput">Class Title</label><input id="teachingEditTitleInput" type="text" required /></div>
            <div class="booking-field full"><label for="teachingEditSubtitle">Subtitle</label><input id="teachingEditSubtitle" type="text" /></div>
            <div class="booking-field full"><label for="teachingEditShortDesc">Short Description <span class="admin-hint">— shown on cards and the hero banner</span></label><textarea id="teachingEditShortDesc" rows="2"></textarea></div>
            <div class="booking-field full"><label for="teachingEditFullDesc">Full Description <span class="admin-hint">— shown under "About This Teaching" on the class page</span></label><textarea id="teachingEditFullDesc" rows="4"></textarea></div>
            <div class="booking-field full"><label for="teachingEditLearn">What You Will Learn <span class="admin-hint">— one per line</span></label><textarea id="teachingEditLearn" rows="4" placeholder="What spiritual discernment is&#10;Types of discernment&#10;..."></textarea></div>
            <div class="booking-field"><label for="teachingEditInstructor">Instructor</label><input id="teachingEditInstructor" type="text" /></div>
            <div class="booking-field"><label for="teachingEditCategory">Category</label><input id="teachingEditCategory" type="text" placeholder="e.g. Discernment" /></div>
          </div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="datetime" hidden>
          <div class="booking-grid">
            <div class="booking-field"><label for="teachingEditDate">Date</label><input id="teachingEditDate" type="date" required /></div>
            <div class="booking-field"><label for="teachingEditStartTime">Start Time</label><input id="teachingEditStartTime" type="time" required /></div>
            <div class="booking-field"><label for="teachingEditEndTime">End Time <span class="admin-hint">(optional)</span></label><input id="teachingEditEndTime" type="time" /></div>
            <input type="hidden" id="teachingEditTimeZone" value="America/New_York" />
          </div>
          <p class="admin-hint" style="margin-top:12px">Times are scheduled in Eastern Time. The public website automatically shows EST or EDT depending on the date, so you never have to think about daylight saving.</p>
        </div>

        <div class="admin-edit-panel" data-edit-panel="pricing" hidden>
          <div class="admin-tabs" id="teachingEditFreePaidRow" style="margin-bottom:16px">
            <button type="button" class="admin-tab active" data-free-paid="free">Free</button>
            <button type="button" class="admin-tab" data-free-paid="paid">Paid</button>
          </div>
          <div class="booking-grid" id="teachingEditPriceFieldWrap" hidden>
            <div class="booking-field"><label for="teachingEditPrice">Price <span class="admin-hint">example: $25.00</span></label><input id="teachingEditPrice" type="number" min="0" step="0.01" placeholder="25.00" /></div>
          </div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="appearance" hidden>
          <div class="admin-image-card">
            <div class="admin-image-card-head">
              <span class="admin-image-card-title">Featured Teaching Image</span>
              <p class="admin-hint">This is the large picture that appears beside the class title at the top of the Teaching page — for example, this is the image next to "Discernment" on the live Teaching page.</p>
            </div>
            <div class="admin-image-field" data-image-field="hero">
              <div class="admin-image-preview" id="teachingEditArtHeroPreview"></div>
              <div class="admin-image-actions">
                <label class="admin-image-upload-btn"><span class="admin-image-upload-btn-text">Upload Image</span><input type="file" accept="image/*" id="teachingEditArtHeroFile" hidden /></label>
                <button type="button" class="admin-image-remove-btn" id="teachingEditArtHeroRemove">Remove Image</button>
              </div>
              <details class="admin-image-advanced"><summary>Advanced: paste an image URL instead</summary><input id="teachingEditArtHero" type="url" placeholder="https://…" /></details>
            </div>
            <div class="admin-subsection-label">Adjust This Image</div>
            <input type="hidden" id="teachingEditFocalX" value="50" />
            <input type="hidden" id="teachingEditFocalY" value="50" />
            <input type="hidden" id="teachingEditZoom" value="100" />
            <input type="hidden" id="teachingEditOverlayStrength" value="45" />
            <div class="admin-image-adjust">
              <div class="admin-image-adjust-preview-wrap">
                <div class="admin-image-adjust-preview" id="teachingEditHeroLivePreview">
                  <div class="teaching-hero-overlay" id="teachingEditHeroLiveOverlay"></div>
                  <span class="admin-image-adjust-preview-label">Live Preview</span>
                </div>
              </div>
              <div class="admin-image-adjust-controls">
                <div class="admin-adjust-group">
                  <span class="admin-microlabel">Move Image</span>
                  <div class="admin-dpad">
                    <button type="button" class="admin-btn-ghost" data-nudge="up">Move Up</button>
                    <div class="admin-dpad-row">
                      <button type="button" class="admin-btn-ghost" data-nudge="left">Move Left</button>
                      <button type="button" class="admin-btn-ghost" data-nudge="center">Center</button>
                      <button type="button" class="admin-btn-ghost" data-nudge="right">Move Right</button>
                    </div>
                    <button type="button" class="admin-btn-ghost" data-nudge="down">Move Down</button>
                  </div>
                </div>
                <div class="admin-adjust-group">
                  <span class="admin-microlabel">Zoom</span>
                  <div class="admin-adjust-btn-row">
                    <button type="button" class="admin-btn-ghost" data-zoom="out">Zoom Out</button>
                    <button type="button" class="admin-btn-ghost" data-zoom="in">Zoom In</button>
                  </div>
                </div>
                <div class="admin-adjust-group">
                  <span class="admin-microlabel">Image Brightness</span>
                  <div class="admin-adjust-btn-row">
                    <button type="button" class="admin-btn-ghost" data-brightness="lighten">Lighten Image</button>
                    <button type="button" class="admin-btn-ghost" data-brightness="darken">Darken Image</button>
                  </div>
                  <p class="admin-hint">Darkening makes the title easier to read over a busy photo.</p>
                </div>
                <button type="button" class="admin-btn-ghost" id="teachingEditResetImageBtn">Reset</button>
              </div>
            </div>
          </div>

          <div class="admin-image-card">
            <div class="admin-image-card-head">
              <span class="admin-image-card-title">Class Card Image</span>
              <p class="admin-hint">This image appears on the smaller upcoming class cards.</p>
            </div>
            <div class="admin-image-field" data-image-field="card">
              <div class="admin-image-preview" id="teachingEditArtCardPreview"></div>
              <div class="admin-image-actions">
                <label class="admin-image-upload-btn"><span class="admin-image-upload-btn-text">Upload Image</span><input type="file" accept="image/*" id="teachingEditArtCardFile" hidden /></label>
                <button type="button" class="admin-image-remove-btn" id="teachingEditArtCardRemove">Remove Image</button>
              </div>
              <details class="admin-image-advanced"><summary>Advanced: paste an image URL instead</summary><input id="teachingEditArtCard" type="url" placeholder="https://… (blank = use Featured Teaching Image)" /></details>
            </div>
          </div>

          <div class="admin-image-card">
            <div class="admin-image-card-head">
              <span class="admin-image-card-title">Mobile Image <span class="admin-hint">(optional)</span></span>
              <p class="admin-hint">Optional. Use this if the phone version needs a different crop. If no mobile image is added, the Featured Teaching Image is used automatically.</p>
            </div>
            <div class="admin-image-field" data-image-field="mobile">
              <div class="admin-image-preview" id="teachingEditArtHeroMobilePreview"></div>
              <div class="admin-image-actions">
                <label class="admin-image-upload-btn"><span class="admin-image-upload-btn-text">Upload Image</span><input type="file" accept="image/*" id="teachingEditArtHeroMobileFile" hidden /></label>
                <button type="button" class="admin-image-remove-btn" id="teachingEditArtHeroMobileRemove">Remove Image</button>
              </div>
              <details class="admin-image-advanced"><summary>Advanced: paste an image URL instead</summary><input id="teachingEditArtHeroMobile" type="url" placeholder="https://… (blank = use Featured Teaching Image)" /></details>
            </div>
          </div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="registration" hidden>
          <div class="admin-stat-row">
            <div class="admin-stat-tile"><span>Status</span><strong id="teachingEditRegStatus">—</strong></div>
            <div class="admin-stat-tile"><span>Registered</span><strong id="teachingEditRegCount">—</strong></div>
            <div class="admin-stat-tile"><span>Capacity</span><strong id="teachingEditRegCapacity">—</strong></div>
            <div class="admin-stat-tile"><span>Revenue (once paid)</span><strong id="teachingEditRegRevenue">—</strong></div>
          </div>
          <button class="admin-btn-ghost" type="button" id="teachingEditOpenRegistrantsBtn" style="margin-top:16px">View Registrants</button>
          <p class="admin-hint" style="margin-top:14px">Registration opens to visitors once this teaching's status is "Registration Open" — set that at the bottom of this window.</p>
        </div>

        <div class="admin-edit-panel" data-edit-panel="classroom" hidden>
          <div class="admin-subsection-label" style="border-top:0;padding-top:0">Preparation Checklist</div>
          <p class="admin-hint" style="margin-bottom:10px">One item per line — shown to enrolled members in their Classroom → Preparation tab.</p>
          <div class="booking-field full">
            <textarea id="teachingEditPrepChecklist" rows="4" placeholder="Download Study Guide&#10;Test Zoom Link&#10;Prepare Bible + Notebook&#10;Submit A Question&#10;Confirm Attendance"></textarea>
          </div>
          <button class="admin-btn-ghost" type="button" id="teachingEditPrepChecklistSaveBtn" style="margin-top:8px">Save Checklist</button>
          <div class="form-status" id="teachingEditPrepChecklistStatus" style="margin-top:6px"></div>

          <div class="admin-subsection-label">Notes &amp; Resources</div>
          <p class="admin-hint" style="margin-bottom:16px">Published here, visible only to students currently registered for this class (registration status not cancelled) — not the general public, and not students in other classes.</p>
          <div class="booking-grid">
            <div class="booking-field"><label for="classroomAddKind">Type</label>
              <select id="classroomAddKind">
                <option value="note">Text Note</option>
                <option value="lesson-summary">Lesson Summary</option>
                <option value="study-guide">Study Guide</option>
                <option value="scripture">Scripture Focus</option>
                <option value="resource">Resource / Downloadable File (link)</option>
              </select>
            </div>
            <div class="booking-field"><label for="classroomAddTitle">Title</label><input id="classroomAddTitle" type="text" placeholder="e.g. Lesson Summary — Week 1" /></div>
            <div class="booking-field full" id="classroomAddBodyField"><label for="classroomAddBody">Content</label><textarea id="classroomAddBody" rows="4" placeholder="Note text, study guide content, or scripture quote…"></textarea></div>
            <div class="booking-field" id="classroomAddRefField" hidden><label for="classroomAddRef">Scripture Reference</label><input id="classroomAddRef" type="text" placeholder="e.g. 1 Thessalonians 5:21" /></div>
            <div class="booking-field full" id="classroomAddUrlField" hidden><label for="classroomAddUrl">File / Resource URL</label><input id="classroomAddUrl" type="url" placeholder="https://… (PDF, doc, or shared link)" /></div>
            <div class="booking-field"><label for="classroomAddReleaseMode">Release</label>
              <select id="classroomAddReleaseMode">
                <option value="immediate">Immediately</option>
                <option value="hours-before-class">Hours Before Class</option>
                <option value="fixed-datetime">Specific Date &amp; Time</option>
              </select>
            </div>
            <div class="booking-field" id="classroomAddReleaseHoursField" hidden><label for="classroomAddReleaseHours">Hours Before Class</label><input id="classroomAddReleaseHours" type="number" min="1" value="24" /></div>
            <div class="booking-field" id="classroomAddReleaseAtField" hidden><label for="classroomAddReleaseAt">Release At</label><input id="classroomAddReleaseAt" type="datetime-local" /></div>
          </div>
          <button class="admin-btn-solid" type="button" id="classroomAddPublishBtn" style="margin-top:8px">Publish To Class</button>
          <button class="admin-btn-ghost" type="button" id="classroomAddPreviewBtn" style="margin-top:8px">Preview In Member View</button>
          <div class="form-status" id="classroomAddStatus" style="margin-top:8px"></div>
          <div class="admin-microlabel" style="margin:24px 0 10px">Published Content</div>
          <div id="teachingEditClassroomList"></div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="questions" hidden>
          <p class="admin-hint" style="margin-bottom:16px">Private questions from members enrolled in this class. Answering here also shows the answer inside their Classroom.</p>
          <div id="teachingEditQuestionsList"></div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="announcements" hidden>
          <p class="admin-hint" style="margin-bottom:16px">Shown inside this class's Classroom → Announcements. A pinned announcement also appears at the top of the Overview tab.</p>
          <div class="booking-grid">
            <div class="booking-field full"><label for="classAnnTitle">Title</label><input id="classAnnTitle" type="text" placeholder="e.g. Zoom room opens 15 minutes early" /></div>
            <div class="booking-field full"><label for="classAnnBody">Body</label><textarea id="classAnnBody" rows="3"></textarea></div>
            <div class="booking-field"><label for="classAnnStatus">Status</label>
              <select id="classAnnStatus"><option value="draft">Draft</option><option value="scheduled">Scheduled</option><option value="published" selected>Published</option></select>
            </div>
            <div class="booking-field" id="classAnnScheduleField" hidden><label for="classAnnPublishAt">Publish At</label><input id="classAnnPublishAt" type="datetime-local" /></div>
            <label class="admin-checkbox-field"><input id="classAnnPinned" type="checkbox" /> Pin to top of Overview</label>
          </div>
          <button class="admin-btn-solid" type="button" id="classAnnPublishBtn" style="margin-top:8px">Save Announcement</button>
          <button class="admin-btn-ghost" type="button" id="classAnnPreviewBtn" style="margin-top:8px">Preview In Member View</button>
          <div class="form-status" id="classAnnStatusMsg" style="margin-top:8px"></div>
          <div class="admin-microlabel" style="margin:24px 0 10px">All Announcements</div>
          <div id="teachingEditAnnouncementsList"></div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="waitlist" hidden>
          <p class="admin-hint" style="margin-bottom:16px">Fills automatically once this class reaches capacity — the public "Register Now" button becomes "Join Waitlist." Position is always live, based on join order among people still waiting.</p>
          <div class="admin-stat-row" id="teachingEditWaitlistStats"></div>
          <div id="teachingEditWaitlistList" style="margin-top:16px"></div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="zoomlocation" hidden>
          <div class="booking-grid">
            <div class="booking-field"><label for="teachingEditFormat">Format</label>
              <select id="teachingEditFormat">
                <option value="zoom">Zoom</option><option value="in-person">In Person</option>
                <option value="hybrid">Hybrid</option><option value="other">Other</option>
              </select>
            </div>
            <div class="booking-field"><label for="teachingEditLocation">Location <span class="admin-hint">(if in person/hybrid)</span></label><input id="teachingEditLocation" type="text" /></div>
            <div class="booking-field"><label for="teachingEditCapacity">Capacity</label><input id="teachingEditCapacity" type="number" min="1" /></div>
            <label class="admin-checkbox-field"><input id="teachingEditUnlimited" type="checkbox" /> Unlimited capacity</label>
          </div>
          <div class="admin-subsection-label">Zoom Details <span class="admin-hint">— private, never shown publicly before someone registers</span></div>
          <div class="booking-grid">
            <div class="booking-field full"><label for="teachingEditZoomUrl">Private Zoom Link</label><input id="teachingEditZoomUrl" type="url" placeholder="https://zoom.us/j/..." /></div>
            <div class="booking-field"><label for="teachingEditZoomId">Meeting ID</label><input id="teachingEditZoomId" type="text" /></div>
            <div class="booking-field"><label for="teachingEditZoomPasscode">Passcode</label><input id="teachingEditZoomPasscode" type="text" /></div>
          </div>
        </div>

        <div class="admin-edit-panel" data-edit-panel="preview" hidden>
          <p class="admin-hint" style="margin-bottom:14px">This is what the Featured Teaching section looks like with your current changes — before you publish.</p>
          <div id="teachingEditFullPreview"></div>
        </div>

        </div>
        </div>

        <div class="admin-editor-footer">
          <label class="admin-checkbox-field"><input id="teachingEditFeatured" type="checkbox" /> Make this the Featured Teaching</label>
          <div class="booking-field" style="max-width:220px">
            <label for="teachingEditStatus">Status</label>
            <select id="teachingEditStatus">
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="registration-open">Registration Open</option>
              <option value="sold-out">Sold Out</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        </div>

        <div class="booking-actions admin-editor-actions">
          <button class="btn on-light" type="button" id="teachingEditSaveDraftBtn">Save Draft</button>
          <button class="btn on-light" type="button" id="teachingEditPreviewBtn">Preview Class</button>
          <button class="btn on-light fill" type="submit" id="teachingEditSubmitBtn">Publish Class</button>
          <button class="btn on-light" type="button" id="teachingEditDuplicateBtn">Duplicate As New</button>
          <div class="booking-status" id="teachingEditStatusMsg" role="status" aria-live="polite"></div>
        </div>
      </form>
    </div>
  </dialog>

  <dialog class="booking-dialog" id="teachingRegistrantsDialog" aria-labelledby="teachingRegistrantsTitle">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">Registrations</div>
        <h3 id="teachingRegistrantsTitle">Registrants</h3>
      </div>
      <button class="booking-close" id="closeTeachingRegistrants" type="button" aria-label="Close registrants list">×</button>
    </div>
    <div class="booking-body">
      <div id="teachingRegistrantsSummary" style="margin-bottom:14px;color:var(--ink-muted)"></div>
      <input id="teachingRegistrantsSearch" type="text" placeholder="Search registrants…" style="width:100%;margin-bottom:14px" />
      <div id="teachingRegistrantsList"></div>
    </div>
  </dialog>

  <dialog class="booking-dialog detail-drawer" id="classRegDetailDialog" aria-labelledby="classRegDetailTitle">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">Class Registration</div>
        <h3 id="classRegDetailTitle">Registrant</h3>
      </div>
      <button class="booking-close" id="closeClassRegDetail" type="button" aria-label="Close registration detail">×</button>
    </div>
    <div class="booking-body detail-drawer-body">
      <div id="classRegDetailFields"></div>
      <div class="detail-section">
        <div class="detail-section-title">Registration Status</div>
        <div class="detail-action-row" id="classRegDetailStatusBtns">
          <button class="admin-btn-ghost" type="button" data-classreg-status="confirmed">Confirm / Grant Access</button>
          <button class="admin-btn-ghost" type="button" data-classreg-status="pending_payment">Mark Pending</button>
          <button class="admin-btn-ghost" type="button" data-classreg-status="cancelled">Cancel Registration</button>
          <button class="admin-btn-ghost" type="button" data-classreg-status="refunded">Record Refund Status</button>
        </div>
      </div>
      <div class="detail-section">
        <div class="detail-section-title">Attendance</div>
        <div class="detail-action-row" id="classRegDetailAttendanceBtns">
          <button class="admin-btn-ghost" type="button" data-classreg-attendance="not-marked">Not Marked</button>
          <button class="admin-btn-ghost" type="button" data-classreg-attendance="attended">Mark Attended</button>
          <button class="admin-btn-ghost" type="button" data-classreg-attendance="no-show">Mark No-Show</button>
        </div>
      </div>
      <div class="detail-section">
        <div class="detail-section-title-row">
          <div class="detail-section-title">Confirmation History <span class="detail-section-note">— Preview Mode simulation, not real delivery</span></div>
          <button class="admin-btn-ghost" type="button" id="classRegResendBtn">Resend Confirmation</button>
        </div>
        <div class="admin-hint" id="classRegResendStatus" style="margin-bottom:10px"></div>
        <div id="classRegDetailNotifLog"></div>
      </div>
      <div class="detail-section">
        <div class="detail-section-title">Internal Notes <span class="detail-section-note">— visible only to the ministry team</span></div>
        <textarea id="classRegDetailNotes" rows="3" style="margin-bottom:12px" placeholder="Add a private note about this registrant or their registration…"></textarea>
        <button class="admin-btn-solid" type="button" id="classRegDetailSaveNotesBtn">Save Notes</button>
      </div>
      <div class="form-status" id="classRegDetailStatus" role="status" aria-live="polite" style="margin-top:10px"></div>
    </div>
  </dialog>

  <dialog class="booking-dialog detail-drawer" id="bookingDetailDialog" aria-labelledby="bookingDetailTitle">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">One-on-One Booking</div>
        <h3 id="bookingDetailTitle">Appointment</h3>
      </div>
      <button class="booking-close" id="closeBookingDetail" type="button" aria-label="Close booking detail">×</button>
    </div>
    <div class="booking-body detail-drawer-body">
      <div id="bookingDetailFields"></div>
      <div class="detail-section">
        <div class="detail-section-title-row">
          <div class="detail-section-title">Confirmation History <span class="detail-section-note">— Preview Mode simulation, not real delivery</span></div>
          <button class="admin-btn-ghost" type="button" id="bookingDetailResendBtn">Resend Confirmation</button>
        </div>
        <div class="admin-hint" id="bookingDetailResendStatus" style="margin-bottom:10px"></div>
        <div id="bookingDetailNotifLog"></div>
      </div>
      <div class="detail-section">
        <div class="detail-section-title">Internal Notes <span class="detail-section-note">— visible only to the ministry team</span></div>
        <textarea id="bookingDetailNotes" rows="3" style="margin-bottom:12px" placeholder="Add a private note about this appointment…"></textarea>
        <button class="admin-btn-solid" type="button" id="bookingDetailSaveNotesBtn">Save Notes</button>
      </div>
      <div class="form-status" id="bookingDetailStatus" role="status" aria-live="polite" style="margin-top:10px"></div>
    </div>
  </dialog>

  <dialog class="booking-dialog detail-drawer" id="personProfileDialog" aria-labelledby="personProfileTitle" style="width:min(560px,100vw)">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">People</div>
        <h3 id="personProfileTitle">Member</h3>
        <p class="admin-hint" id="personProfileMeta" style="margin-top:4px"></p>
      </div>
      <button class="booking-close" id="closePersonProfile" type="button" aria-label="Close member profile">×</button>
    </div>
    <div class="booking-body detail-drawer-body">
      <div class="admin-tabs" id="personProfileTabs" role="tablist" style="margin-bottom:18px">
        <button type="button" class="admin-tab active" data-person-tab="overview">Overview</button>
        <button type="button" class="admin-tab" data-person-tab="classes">Classes</button>
        <button type="button" class="admin-tab" data-person-tab="sessions">Sessions</button>
        <button type="button" class="admin-tab" data-person-tab="payments">Payments</button>
        <button type="button" class="admin-tab" data-person-tab="activity">Activity</button>
        <button type="button" class="admin-tab" data-person-tab="notes">Notes</button>
      </div>
      <div data-person-panel="overview">
        <div class="admin-profile-photo-row" style="margin-bottom:18px">
          <div class="admin-profile-photo" id="personProfilePhoto">?</div>
          <div id="personProfileDetails" style="font-size:13px;color:var(--owner-text-muted);line-height:1.7"></div>
        </div>
        <div class="admin-stat-row" id="personProfileStats"></div>
      </div>
      <div data-person-panel="classes" hidden><div id="personProfileClasses"></div></div>
      <div data-person-panel="sessions" hidden><div id="personProfileSessions"></div></div>
      <div data-person-panel="payments" hidden><div id="personProfilePayments"></div></div>
      <div data-person-panel="activity" hidden>
        <p class="admin-hint" style="margin-bottom:14px">A private prayer request appears here only as an event — open Prayer Requests to read its content.</p>
        <div id="personProfileActivity"></div>
      </div>
      <div data-person-panel="notes" hidden>
        <textarea id="personProfileNotes" rows="4" style="margin-bottom:10px" placeholder="Add a private note about this person…"></textarea>
        <button class="admin-btn-solid" type="button" id="personProfileSaveNotesBtn">Save Notes</button>
        <div class="form-status" id="personProfileNotesStatus" style="margin-top:8px"></div>
      </div>
    </div>
  </dialog>

  <dialog class="booking-dialog classroom-dialog" id="classroomDialog" aria-labelledby="classroomTitle" style="max-width:760px">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0" id="classroomBreadcrumb">My Classes</div>
        <h3 class="serif-heading" id="classroomTitle">Classroom</h3>
        <p class="admin-hint" id="classroomSubtitle" style="margin-top:4px"></p>
      </div>
      <button class="booking-close" id="closeClassroom" type="button" aria-label="Close classroom">×</button>
    </div>
    <div class="booking-body">
      <div class="classroom-meta-row" id="classroomMetaRow"></div>
      <p class="member-preview-inline-note" id="classroomPreviewNote" hidden>Owner Preview — actions in this classroom (questions, attendance, checklist) are disabled while previewing.</p>
      <div class="admin-tabs" id="classroomTabs" style="margin:18px 0 20px">
        <button type="button" class="admin-tab active" data-classroom-tab="overview">Overview</button>
        <button type="button" class="admin-tab" data-classroom-tab="preparation">Preparation</button>
        <button type="button" class="admin-tab" data-classroom-tab="notes">Notes</button>
        <button type="button" class="admin-tab" data-classroom-tab="resources">Resources</button>
        <button type="button" class="admin-tab" data-classroom-tab="questions">Questions</button>
        <button type="button" class="admin-tab" data-classroom-tab="announcements">Announcements</button>
      </div>
      <div data-classroom-panel="overview">
        <div id="classroomPinnedAnnouncement" hidden></div>
        <div class="admin-microlabel" style="margin-bottom:8px">About This Class</div>
        <p class="admin-hint" id="classroomAbout" style="margin-bottom:20px"></p>
        <div class="admin-microlabel" style="margin-bottom:8px" id="classroomScriptureLabel" hidden>Scripture Focus</div>
        <blockquote class="classroom-scripture" id="classroomScripture" hidden></blockquote>
        <div class="admin-microlabel" style="margin:20px 0 8px" id="classroomZoomLabel" hidden>Zoom Access</div>
        <div id="classroomZoomInfo" hidden></div>
        <div class="admin-microlabel" style="margin:20px 0 8px">Lesson Summary</div>
        <div id="classroomLessonSummary"></div>
      </div>
      <div data-classroom-panel="preparation" hidden>
        <div class="admin-microlabel" style="margin-bottom:10px">Class Preparation</div>
        <div id="classroomPrepChecklist"></div>
        <div class="admin-microlabel" style="margin:24px 0 10px">Confirm Attendance</div>
        <p class="admin-hint" style="margin-bottom:12px">Let us know if you're able to make it — this updates the class roster and does not cancel your registration.</p>
        <div class="detail-action-row">
          <button type="button" class="admin-btn-ghost" data-attendance-confirm="plan-to-attend">I Plan To Attend</button>
          <button type="button" class="admin-btn-ghost" data-attendance-confirm="cannot-attend">I Cannot Attend</button>
        </div>
        <p class="admin-hint" id="classroomAttendanceConfirmStatus" style="margin-top:10px"></p>
      </div>
      <div data-classroom-panel="notes" hidden>
        <div id="classroomNotesList"></div>
      </div>
      <div data-classroom-panel="resources" hidden>
        <div id="classroomResourcesList"></div>
      </div>
      <div data-classroom-panel="questions" hidden>
        <div class="admin-microlabel" style="margin-bottom:8px">Ask A Question</div>
        <p class="admin-hint" style="margin-bottom:14px">Private — only the ministry team can see your question. They'll answer here in your classroom.</p>
        <form id="classroomQuestionForm">
          <div class="booking-grid">
            <div class="booking-field"><label for="classroomQuestionTiming">When</label>
              <select id="classroomQuestionTiming"><option value="before">Ask Before Class</option><option value="after">Ask After Class</option></select>
            </div>
            <div class="booking-field"><label for="classroomQuestionTopic">Topic (optional)</label><input id="classroomQuestionTopic" type="text" placeholder="e.g. Discernment vs. Anxiety" /></div>
            <div class="booking-field full"><label for="classroomQuestionText">Your question</label><textarea id="classroomQuestionText" rows="3" required></textarea></div>
          </div>
          <button class="admin-btn-solid" type="submit" style="margin-top:8px">Submit Question</button>
          <div class="form-status" id="classroomQuestionStatus" style="margin-top:8px"></div>
        </form>
        <div class="admin-microlabel" style="margin:24px 0 10px">Your Questions</div>
        <div id="classroomQuestionsList"></div>
      </div>
      <div data-classroom-panel="announcements" hidden>
        <div id="classroomAnnouncementsList"></div>
      </div>
    </div>
  </dialog>

  <dialog class="booking-dialog admin-dialog" id="mediaUseDialog" aria-labelledby="mediaUseTitle" style="max-width:420px">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">Media Library</div>
        <h3 id="mediaUseTitle">Use This Image For…</h3>
      </div>
    </div>
    <div class="booking-body">
      <div class="form-field" style="margin-bottom:14px">
        <label for="mediaUseTeachingSelect">Class</label>
        <select id="mediaUseTeachingSelect"></select>
      </div>
      <div class="form-field" style="margin-bottom:6px">
        <label for="mediaUseSlotSelect">Use As</label>
        <select id="mediaUseSlotSelect"></select>
      </div>
      <p class="admin-hint" style="margin-bottom:16px">This replaces whatever image is currently there for that class.</p>
      <div class="booking-actions">
        <button class="admin-btn-solid" type="button" id="mediaUseApplyBtn">Use This Image</button>
        <button class="admin-btn-ghost" type="button" id="mediaUseCancelBtn">Cancel</button>
      </div>
      <div class="booking-status" id="mediaUseStatus" role="status" aria-live="polite"></div>
    </div>
  </dialog>

  <dialog class="booking-dialog" id="policyViewDialog" aria-labelledby="policyViewTitle" style="max-width:520px">
    <div class="booking-head">
      <div>
        <div class="kicker" style="margin-bottom:0">Policy</div>
        <h3 id="policyViewTitle">Terms and Conditions</h3>
      </div>
      <button class="booking-close" id="closePolicyView" type="button" aria-label="Close policy">×</button>
    </div>
    <div class="booking-body">
      <p id="policyViewText" style="color:var(--ink-muted);line-height:1.7;white-space:pre-wrap"></p>
      <p class="admin-hint" id="policyViewUpdated" style="margin-top:14px"></p>
    </div>
  </dialog>`;
}

// Inject nav (start of body), dialogs + footer (end of body), before
// anything below tries to query them.
document.body.insertAdjacentHTML('afterbegin', navHtml());
document.body.insertAdjacentHTML('beforeend', dialogsHtml() + footerHtml());
// Paint with the safe default (everything visible) immediately, then
// reconcile against the owner's real toggle state once it arrives —
// never hold the page open waiting on this.
applyPageVisibility();
loadPageVisibility().then(applyPageVisibility).catch(() => {});
// Belt-and-suspenders fallback for every "logo image next to text
// branding" spot in the header/portals: if the PNG ever fails to load
// again for any reason, the image is hidden and the text branding
// already sitting right next to it (never removed) is what's left
// visible — never a broken-image icon. Setting `.style.display` here
// rather than the `hidden` attribute matters: `.brand-logo{display:block}`
// in styles.css is an AUTHOR rule, and author rules always beat the
// browser's own built-in `[hidden]{display:none}` UA-stylesheet rule
// regardless of selector specificity — so `img.hidden = true` alone
// looked like it should work but silently didn't actually hide anything.
function hideBrokenLogoImage(img){ img.style.display = 'none'; }
document.querySelectorAll('.brand-logo, .portal-brand img, .member-topnav-brand img').forEach(img => {
  img.addEventListener('error', () => hideBrokenLogoImage(img));
});
// Mark the current page's nav link, driven by <body data-page="...">.
const currentPage = document.body.dataset.page;
if(currentPage){
  const match = document.querySelector('#navMobilePanel [data-page="' + currentPage + '"]');
  if(match){
    match.classList.add('current');
    match.closest('.nav-group')?.querySelector('.nav-group-toggle')?.classList.add('current');
  }
}
document.querySelectorAll('.nav-group').forEach(group => {
  const toggle = group.querySelector('.nav-group-toggle');
  const setOpen = open => { group.classList.toggle('open', open); toggle.setAttribute('aria-expanded', String(open)); };
  toggle.addEventListener('click', () => setOpen(!group.classList.contains('open')));
  group.addEventListener('keydown', event => {
    if(event.key === 'Escape' && group.classList.contains('open')){ setOpen(false); toggle.focus(); }
  });
  group.addEventListener('focusout', event => { if(!group.contains(event.relatedTarget)) setOpen(false); });
  document.addEventListener('click', event => { if(!group.contains(event.target)) setOpen(false); });
});

/* ---------------------------------------------------------------
   Firebase
   --------------------------------------------------------------- */
const firebaseConfig = {
  apiKey: "AIzaSyBn7fbRhrTXcgeUrfiQjWZh0YDMg5Kr57Y",
  authDomain: "unveiledassembly.firebaseapp.com",
  projectId: "unveiledassembly",
  storageBucket: "unveiledassembly.firebasestorage.app",
  messagingSenderId: "566883024840",
  appId: "1:566883024840:web:69c1a65e3bfede28a04afd"
};
const ADMIN_EMAIL = 'contactunveiledassembly@gmail.com';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

/* ---------------------------------------------------------------
   Stripe Checkout. The browser never sees a price it can change or a
   card number: it names what is being paid for, the createCheckoutSession
   Cloud Function (functions/index.js) recomputes the total from
   Firestore and returns a Stripe-hosted checkout URL, and the
   stripeWebhook function marks the record paid once Stripe confirms.
   DEMO_MODE (every host but the real domain) never calls it — preview
   checkouts keep their existing simulated behavior.
   --------------------------------------------------------------- */
// Stripe Checkout only runs where the loaded Stripe keys allow it. While
// the functions hold TEST keys that is the private sandbox alone; the
// public domain shows "Purchases Coming Soon" instead. Phase 2B flips
// PUBLIC_PAYMENTS_ENABLED together with live keys — and the server
// (assertCheckoutAllowed in functions/index.js) enforces the same rule.
const PUBLIC_PAYMENTS_ENABLED = false;
const LIVE_PAYMENTS = IS_SANDBOX_PREVIEW || (!DEMO_MODE && PUBLIC_PAYMENTS_ENABLED);
// Sandbox purchases share the real database; Stripe test-mode session ids
// start with cs_test_, so they are labeled and kept out of revenue.
function isStripeTestRecord(r){ return /^cs_test_/.test((r && r.stripeSessionId) || ''); }
if(IS_SANDBOX_PREVIEW){
  document.body.insertAdjacentHTML('afterbegin', '<div role="note" style="position:fixed;left:0;right:0;bottom:0;z-index:2000;padding:8px 16px;background:#5a1d1d;color:#fff;font:600 11px/1.4 Inter,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;text-align:center">Stripe sandbox preview — test cards only. Not the public website.</div>');
}
const createCheckoutSessionFn = LIVE_PAYMENTS ? httpsCallable(getFunctions(fbApp), 'createCheckoutSession') : null;

// Resolves { url } (caller should redirect) or { free: true } (a
// discount brought the total to $0 — the record stays pending for the
// owner, as before payments existed). Throws with a visitor-safe message.
async function startStripeCheckout(payload){
  if(!createCheckoutSessionFn) throw new Error('Online payment is not available in the preview build.');
  const returnUrl = window.location.origin + window.location.pathname + window.location.search;
  try {
    // The Shop sends digital orders to shop/confirmation.html instead.
    const result = await createCheckoutSessionFn({ returnUrl, ...payload });
    return result.data || {};
  } catch (err) {
    console.error('[checkout] createCheckoutSession failed', err);
    // HttpsError messages from our own function are written for visitors;
    // anything else (network, internal) gets a generic one.
    const known = err && err.code && !/internal|unavailable|unknown/.test(err.code);
    throw new Error(known && err.message ? err.message : 'We could not open secure checkout. Please check your connection and try again.');
  }
}
async function redirectToStripeCheckout(payload){
  const result = await startStripeCheckout(payload);
  if(result.url){ window.location.assign(result.url); return 'redirecting'; }
  return result.free ? 'free' : 'none';
}
window.startStripeCheckout = startStripeCheckout; // for page-level scripts; app.js itself uses redirectToStripeCheckout

// Shown when Stripe sends the visitor back (?checkout=success|cancelled),
// or when a checkout can't be started. A cancelled booking/class keeps
// its time or seat until the 30-minute Stripe session expires, so it
// offers to resume rather than start over.
const CHECKOUT_RETURN_COPY = {
  // Returning from Stripe alone proves nothing, so these say what
  // happens next; the verified webhook is what confirms and unlocks.
  booking: { thing: 'session', success: 'Thank you — we received your checkout. Your session shows as confirmed in My Assembly → Sessions as soon as Stripe verifies the payment, usually within a minute.' },
  teaching: { thing: 'class seat', success: 'Thank you — we received your checkout. Your seat and classroom access appear in My Assembly → Classes as soon as Stripe verifies the payment, usually within a minute.' },
  shop: { thing: 'order', success: 'Thank you — we received your checkout. Your order and receipt appear in My Assembly → Purchases & Downloads as soon as Stripe verifies the payment.' },
  donation: { thing: 'gift', success: 'Thank you for your generosity. Your gift is recorded as soon as Stripe verifies the payment.' }
};
function showCheckoutNotice({ title, message, resume }){
  let dialog = document.getElementById('checkoutNoticeDialog');
  if(!dialog){
    dialog = document.createElement('dialog');
    dialog.id = 'checkoutNoticeDialog';
    dialog.className = 'checkout-notice-dialog';
    dialog.setAttribute('aria-labelledby', 'checkoutNoticeTitle');
    dialog.innerHTML =
      '<div class="admin-microlabel">Secure Checkout</div>' +
      '<h2 id="checkoutNoticeTitle"></h2>' +
      '<p id="checkoutNoticeMessage"></p>' +
      '<p class="checkout-notice-status" id="checkoutNoticeStatus" role="status" aria-live="polite"></p>' +
      '<div class="checkout-notice-actions">' +
        '<button type="button" class="btn fill" id="checkoutNoticeResume" hidden>Resume Payment</button>' +
        '<button type="button" class="admin-btn-ghost" id="checkoutNoticeClose">Close</button>' +
      '</div>';
    document.body.appendChild(dialog);
    dialog.querySelector('#checkoutNoticeClose').addEventListener('click', () => dialog.close());
  }
  dialog.querySelector('#checkoutNoticeTitle').textContent = title;
  dialog.querySelector('#checkoutNoticeMessage').textContent = message;
  const status = dialog.querySelector('#checkoutNoticeStatus');
  status.textContent = '';
  const resumeBtn = dialog.querySelector('#checkoutNoticeResume');
  resumeBtn.hidden = !resume;
  resumeBtn.onclick = resume ? async () => {
    resumeBtn.disabled = true;
    status.textContent = 'Opening secure checkout…';
    try {
      const outcome = await redirectToStripeCheckout(resume);
      if(outcome !== 'redirecting') status.textContent = 'Nothing is due — the ministry will confirm your request.';
    } catch (err) {
      status.textContent = err.message;
    } finally {
      resumeBtn.disabled = false;
    }
  } : null;
  if(!dialog.open) dialog.showModal();
}
function handleCheckoutReturn(){
  const params = new URLSearchParams(window.location.search);
  // The confirmation page shows its own verified-payment state.
  if(document.body.dataset.page === 'shop-confirmation'){
    if(params.get('checkout') === 'success' && shopSystem) shopSystem.clearCart();
    return;
  }
  const outcome = params.get('checkout');
  if(!outcome) return;
  const kind = params.get('kind');
  const ref = params.get('ref');
  ['checkout', 'kind', 'ref', 'session_id'].forEach(key => params.delete(key));
  const clean = window.location.pathname + (params.toString() ? '?' + params : '') + window.location.hash;
  window.history.replaceState(null, '', clean);
  const copy = CHECKOUT_RETURN_COPY[kind];
  if(!copy) return;
  if(outcome === 'success'){
    if(kind === 'shop' && shopSystem && shopSystem.clearCart) shopSystem.clearCart();
    showCheckoutNotice({ title: 'Thank You', message: copy.success });
  } else if(outcome === 'cancelled'){
    const resumable = (kind === 'booking' || kind === 'teaching') && ref;
    showCheckoutNotice({
      title: 'Payment Not Completed',
      message: resumable
        ? 'No payment was taken. Your ' + copy.thing + ' is held for a short time — resume payment to keep it. If you leave it, the hold is released automatically.'
        : 'No payment was taken. You can try again whenever you are ready.',
      resume: resumable ? { kind, id: ref } : null
    });
  }
}
// Rewrites the "not yet connected" preview copy in the booking and class
// checkout dialogs once real payments are live on this host.
function applyLivePaymentCopy(){
  if(!LIVE_PAYMENTS) return;
  document.querySelectorAll('#bookingDialog .checkout-payment-demo, #teachingRegisterDialog .checkout-payment-demo, #teachingRegisterDialog .checkout-payment-note').forEach(node => node.remove());
  document.querySelectorAll('#bookingDialog .checkout-payment-methods, #teachingRegisterDialog .checkout-payment-methods').forEach(node => {
    const note = document.createElement('p');
    note.className = 'payment-demo-note checkout-payment-note';
    note.textContent = "You'll pay on Stripe's secure checkout page next. Card, Apple Pay, and Google Pay are accepted, and card details never touch this website.";
    node.after(note);
  });
  const bookingLabel = document.querySelector('#bookingSubmitBtn span');
  if(bookingLabel) bookingLabel.textContent = 'Continue To Payment';
  const bookingNote = document.querySelector('#bookingDialog .checkout-note');
  if(bookingNote) bookingNote.textContent = 'Your time is held while you pay, and confirmed the moment payment goes through.';
  const teachingNote = document.querySelector('#teachingRegisterDialog .checkout-note');
  if(teachingNote) teachingNote.textContent = 'Your seat is held while you pay, and confirmed the moment payment goes through. Private class access details are never posted publicly — only sent to confirmed registrants.';
  wireGiveCardPayment();
}
// Give page: replaces the "Card Payment — Soon" preview panel with a
// real Stripe button. Reads the amount from give.html's own amount
// picker so Cash App and card always agree on the selected gift.
function wireGiveCardPayment(){
  const panel = document.getElementById('giveMethodPanel-card');
  if(!panel) return;
  const tab = document.querySelector('.gv-payment-method[data-method="card"] .coming-soon');
  if(tab) tab.remove();
  panel.innerHTML =
    '<button type="button" class="btn fill" id="giveCardBtn" style="width:100%;margin-top:18px">Give $50 by Card</button>' +
    '<p class="admin-hint">Opens Stripe\'s secure checkout. Card, Apple Pay, and Google Pay are accepted.</p>' +
    '<p class="checkout-discount-status" id="giveCardStatus" role="status" aria-live="polite"></p>';
  const btn = document.getElementById('giveCardBtn');
  const status = document.getElementById('giveCardStatus');
  const selectedAmount = () => {
    const custom = document.getElementById('giveCustomAmount');
    const active = document.querySelector('.give-amount-btn.active');
    const value = custom && custom.value ? custom.value : active ? active.dataset.amount : 0;
    return Math.round(Number(value) || 0);
  };
  const syncLabel = () => { btn.textContent = 'Give $' + Math.max(1, selectedAmount()) + ' by Card'; };
  document.querySelectorAll('.give-amount-btn').forEach(b => b.addEventListener('click', () => setTimeout(syncLabel)));
  document.getElementById('giveCustomAmount')?.addEventListener('input', syncLabel);
  syncLabel();
  btn.addEventListener('click', async () => {
    if(!document.getElementById('giveAgreeTerms').checked){
      status.textContent = 'Please agree to the Giving Terms to continue.';
      return;
    }
    const dollars = selectedAmount();
    if(dollars < 1 || dollars > 10000){ status.textContent = 'Choose a gift between $1 and $10,000.'; return; }
    btn.disabled = true;
    status.textContent = 'Opening secure checkout…';
    try {
      await redirectToStripeCheckout({ kind: 'donation', amountCents: dollars * 100 });
    } catch (err) {
      status.textContent = err.message;
      btn.disabled = false;
    }
  });
}

// Keep a signed-in member/owner signed in across visits (real Firebase
// auth already defaults to this, but it's made explicit here on purpose).
setPersistence(auth, browserLocalPersistence).catch(() => {});

let currentUser = null;
let currentProfile = null;
let siteManagement = null;
let eventsSystem = null;
let shopSystem = null;
let shopAdmin = null;
// Ministry's scheduling timezone. The Scheduling Settings panel (below)
// can change this in-memory for preview purposes; loadSchedulingConfig()
// would also assign it once that panel is reconnected to Firestore.
let BUSINESS_TZ = 'America/New_York';

/* ---------------------------------------------------------------
   Admin-controlled scheduling configuration (Firestore-backed).
   These defaults exactly match today's hardcoded behavior (Tue/Thu
   2-6PM ET, 30/15-minute sessions) — so until an admin actually opens
   Scheduling Settings and saves something, the booking system behaves
   identically to before. Nothing regresses if the collections are
   still empty on first load.
   --------------------------------------------------------------- */
let SCHEDULING_SETTINGS = {
  ministryTimeZone: 'America/New_York',
  bookingPaused: false,
  defaultCapacityPerSlot: 1,
  minNoticeHours: null,
  maxAdvanceDays: null,
  maxBookingsPerDay: null,
  backToBackAllowed: true,
  notifications: { confirmation: true, reminder24: true, reminder1: true, cancellation: true, reschedule: true }
};
// Public-facing booking policies (Terms & Conditions, No Refund Policy).
// A separate small collection from schedulingSettings since these are
// legal/consent text the Owner edits far less often, shown verbatim to
// visitors — not scheduling behavior.
let BOOKING_POLICIES = {
  terms: {
    title: 'Terms and Conditions',
    text: 'By booking a one-on-one session, you agree to arrive on time, provide accurate contact information, and communicate respectfully during your session. The Unveiled Assembly reserves the right to reschedule or cancel a session with reasonable notice.',
    lastUpdated: '', active: true
  },
  noRefund: {
    title: 'No Refund Policy',
    text: 'All one-on-one bookings and teaching purchases are final and non-refundable. If you are unable to attend, you may request a reschedule based on availability, but refunds are not guaranteed.',
    lastUpdated: '', active: true
  }
};
let SESSION_TYPES = {
  '15-minute': { name: '15-Minute One-on-One', durationMinutes: 15, price: 30, description: 'A focused conversation for one question, quick counsel, or a specific area of clarity.', active: true, order: 1, bufferBeforeMin: 0, bufferAfterMin: 0, format: 'zoom', capacity: null, imageUrl: '' },
  '30-minute': { name: '30-Minute One-on-One', durationMinutes: 30, price: 50, description: 'A deeper conversation for discernment, prayer, guidance, and personal direction.', active: true, order: 2, bufferBeforeMin: 0, bufferAfterMin: 0, format: 'zoom', capacity: null, imageUrl: '' }
};
// This Tue/Thu 2–6pm sample ONLY seeds DEMO_MODE (clearly labeled
// "Preview build" in the footer). Production starts with NO availability
// rules at all and stays that way until the Ministry owner actually
// configures real weekly hours in the portal — computeOpenSlots() below
// shows the required "No booking times are currently available" message
// rather than ever silently using this sample schedule as if it were
// real. Before this, production and preview shared the exact same
// hardcoded fallback with no way to tell them apart.
let AVAILABILITY_RULES = DEMO_MODE ? [
  { id: 'default-tue', dayOfWeek: 2, startTime: '14:00', endTime: '18:00', sessionTypeIds: [], capacity: 1 },
  { id: 'default-thu', dayOfWeek: 4, startTime: '14:00', endTime: '18:00', sessionTypeIds: [], capacity: 1 }
] : [];
// Vacations/holidays spanning multiple days (single-day blocks still use
// the existing `blockouts` collection/DEMO_BLOCKED_DATES unchanged).
let BLOCKOUT_RANGES = [];
// One-off overrides: a date present here replaces that date's normal
// weekly windows entirely — used for "special availability for a
// specific date" (extra hours, or reduced/closed for part of a day).
let AVAILABILITY_OVERRIDES = {};
// Upcoming single-date blocks as last loaded/saved (production mirror of
// the `blockouts` collection; DEMO_MODE uses DEMO_BLOCKED_DATES). The
// scheduling draft copies this so blocks are staged until Save.
let BLOCKED_DATES_LIVE = [];

/* Availability schedules (2026-11-17). A schedule says WHEN the ministry
   is available (weekly hours + special-date hours); a session type says
   WHAT is booked (title, duration, buffers, price…) and points at one
   schedule via `scheduleId`. Several types can share a schedule. The
   list lives in schedulingSettings/global.schedules. Anything without a
   scheduleId — every rule, override and type created before this — is
   on the main schedule, so existing data behaves exactly as before.
   Special-date hours for the main schedule keep their plain date key
   (availabilityOverrides/{date}); other schedules use "{date}@{id}". */
const DEFAULT_SCHEDULE_ID = 'default';
function availabilitySchedules(settings){
  const list = ((settings || SCHEDULING_SETTINGS).schedules || []).filter(x => x && x.id);
  return list.some(x => x.id === DEFAULT_SCHEDULE_ID) ? list : [{ id: DEFAULT_SCHEDULE_ID, name: 'Main availability' }, ...list];
}
function scheduleIdOf(record){ return (record && record.scheduleId) || DEFAULT_SCHEDULE_ID; }
function scheduleIdForType(typeId, types){ return scheduleIdOf((types || SESSION_TYPES)[typeId]); }
function overrideKey(dateStr, scheduleId){ return (!scheduleId || scheduleId === DEFAULT_SCHEDULE_ID) ? dateStr : dateStr + '@' + scheduleId; }
function parseOverrideKey(key){ const i = key.indexOf('@'); return i === -1 ? { date: key, scheduleId: DEFAULT_SCHEDULE_ID } : { date: key.slice(0, i), scheduleId: key.slice(i + 1) }; }
// "Today" and "now" on the MINISTRY's clock — not UTC (toISOString), which
// is already tomorrow during US evenings, and not the visitor's zone.
function ministryNowParts(){
  const map = {};
  new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date()).forEach(p => { map[p.type] = p.value; });
  return { date: map.year + '-' + map.month + '-' + map.day, minutes: (Number(map.hour) % 24) * 60 + Number(map.minute) };
}
function ministryToday(){ return ministryNowParts().date; }

async function loadSchedulingConfig(){
  try {
    const settingsSnap = await getDoc(doc(db, 'schedulingSettings', 'global'));
    if(settingsSnap.exists()) SCHEDULING_SETTINGS = { ...SCHEDULING_SETTINGS, ...settingsSnap.data() };
  } catch (err) { /* keep defaults */ }
  try {
    const typesSnap = await getDocs(collection(db, 'sessionTypes'));
    if(!typesSnap.empty){
      const types = {};
      typesSnap.forEach(d => { types[d.id] = d.data(); });
      SESSION_TYPES = types;
    }
  } catch (err) { /* keep defaults */ }
  try {
    const rulesSnap = await getDocs(collection(db, 'availabilityRules'));
    if(!rulesSnap.empty){
      const rules = [];
      rulesSnap.forEach(d => rules.push({ id: d.id, ...d.data() }));
      AVAILABILITY_RULES = rules;
    }
  } catch (err) { /* keep defaults */ }
  try {
    const rangesSnap = await getDocs(collection(db, 'blockoutRanges'));
    const ranges = [];
    rangesSnap.forEach(d => ranges.push({ id: d.id, ...d.data() }));
    BLOCKOUT_RANGES = ranges;
  } catch (err) { /* keep defaults */ }
  try {
    const overridesSnap = await getDocs(collection(db, 'availabilityOverrides'));
    const overrides = {};
    overridesSnap.forEach(d => { overrides[d.id] = d.data(); });
    AVAILABILITY_OVERRIDES = overrides;
  } catch (err) { /* keep defaults */ }
  try {
    const [termsSnap, noRefundSnap] = await Promise.all([
      getDoc(doc(db, 'bookingPolicies', 'terms')),
      getDoc(doc(db, 'bookingPolicies', 'noRefund'))
    ]);
    if(termsSnap.exists()) BOOKING_POLICIES.terms = termsSnap.data();
    if(noRefundSnap.exists()) BOOKING_POLICIES.noRefund = noRefundSnap.data();
  } catch (err) { /* keep defaults */ }
  BUSINESS_TZ = SCHEDULING_SETTINGS.ministryTimeZone || 'America/New_York';
}
// Only ever reads real Firestore on the production domain — the preview
// safety lock (DEMO_MODE) keeps this panel fully local/sample on every
// other host, same as every other admin feature.
let schedulingConfigLoad = Promise.resolve();
if(!DEMO_MODE){
  // Never hold the public page hostage to network/database latency.
  // Render with safe defaults now, then quietly refresh when live
  // scheduling data arrives.
  schedulingConfigLoad = loadSchedulingConfig()
    .then(() => {
      renderPublicTeachingPages();
      requestAnimationFrame(observeRevealTargets);
    })
    .catch(() => {});
}

/* ---------------------------------------------------------------
   Teaching Manager configuration + public teaching data. Same
   real/demo split as scheduling above. Zoom details are deliberately
   NOT part of this public load — they live in a separate admin-only
   `teachingZoomInfo` collection so a public page read can never see
   them, and are fetched only when the admin opens a teaching to edit
   it (see wireTeachingManager below).
   --------------------------------------------------------------- */
let TEACHING_PAGE_SETTINGS = {
  featuredTeachingId: 'demo-discernment', showFeatured: true, showUpcoming: true, upcomingCount: 6,
  showLibrary: false, showScripture: true, showNewsletter: true,
  defaultThursdayTime: '19:30', defaultTimeZone: 'America/New_York', autoArchiveCompleted: true,
  scriptureText: 'But the natural man receiveth not the things of the Spirit of God: for they are foolishness unto him: neither can he know them, because they are spiritually discerned.',
  // Scenery placeholder, not new/stock photography — reuses an
  // already-approved site photo so the Foundation section isn't a
  // flat gradient. Owner-editable anytime from Teaching Manager ->
  // Page Settings -> Scripture Image.
  scriptureReference: '1 Corinthians 2:14', scriptureImage: 'assets/one-on-one/booking-v2.jpg'
};
// The live site never shows the sample teachings — an empty
// collection renders the intentional "coming soon" states instead.
// Preview-only (DEMO_MODE) samples for the teaching platform: one
// series in progress, one not yet started, and a recurring study group
// with a cancelled and a rescheduled meeting. Never reaches the live site
// (production starts with TEACHINGS = {} and reads published records).
(function addTeachingPlatformSamples(){
  const rel = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  Object.assign(DEMO_TEACHINGS['demo-foundations'], {
    kind: 'series', status: 'registration-open', date: rel(-14), registration: { lateJoin: true },
    sessions: [
      { id: 's1', title: 'Session 1 · Grace', date: rel(-14), startTime: '19:30', endTime: '20:45' },
      { id: 's2', title: 'Session 2 · Identity', date: rel(-7), startTime: '19:30', endTime: '20:45' },
      { id: 's3', title: 'Session 3 · Prayer', date: rel(7), startTime: '19:30', endTime: '20:45' },
      { id: 's4', title: 'Session 4 · Spiritual Maturity', date: rel(14), startTime: '19:30', endTime: '20:45' }
    ]
  });
  Object.assign(DEMO_TEACHINGS['demo-prophetic'], {
    kind: 'series', status: 'registration-open', date: rel(5), registration: { lateJoin: false },
    sessions: [
      { id: 's1', title: 'Session 1 · What the prophetic gift is', date: rel(5), startTime: '19:30', endTime: '20:45' },
      { id: 's2', title: 'Session 2 · How prophetic sensitivity develops', date: rel(12), startTime: '19:30', endTime: '20:45' },
      { id: 's3', title: 'Session 3 · Testing and confirming what you sense', date: rel(19), startTime: '19:30', endTime: '20:45' }
    ]
  });
  Object.assign(DEMO_TEACHINGS['demo-identity'], {
    kind: 'group', status: 'registration-open', isFree: true, price: 0, date: rel(-28),
    registration: { approval: 'automatic' },
    recurrence: { frequency: 'biweekly', startDate: rel(-28), startTime: '19:30', endTime: '20:30' },
    sessionChanges: {
      ['r-' + rel(14)]: { status: 'cancelled', note: 'No meeting this week.' },
      ['r-' + rel(28)]: { status: 'rescheduled', date: rel(29), startTime: '19:00', note: 'Moved one day later.' }
    }
  });
})();
let TEACHINGS = DEMO_MODE ? DEMO_TEACHINGS : {};
const SAMPLE_TEACHING_IDS = new Set(Object.keys(DEMO_TEACHINGS));
// False on the live site until the first Firestore load settles, so the
// page doesn't flash a "coming soon" state before real classes arrive.
let teachingsLoaded = DEMO_MODE;
// Seeded so the Media Library doesn't read as empty/fake on a fresh
// preview session — reuses real site photography, not placeholder
// art, same reasoning as the Teachings/Testimonials demo seeds.
const DAY_MS = 24 * 60 * 60 * 1000;
let MEDIA_LIBRARY = [
  { id: 'media-seed-1', url: 'assets/assembly-nights-concept-v2.jpg', label: 'Assembly Night', createdAtMs: Date.now() - 3 * DAY_MS },
  { id: 'media-seed-2', url: 'assets/story-v5/service-meals-v1.jpg', label: 'Community Meal Night', createdAtMs: Date.now() - 9 * DAY_MS },
  { id: 'media-seed-3', url: 'assets/story-v5/testimony-still-v1.png', label: 'Testimony Night', createdAtMs: Date.now() - 16 * DAY_MS },
  { id: 'media-seed-4', url: 'assets/give/community-meals-v2.jpg', label: 'Fellowship Gathering', createdAtMs: Date.now() - 24 * DAY_MS },
  { id: 'media-seed-5', url: 'assets/story-v5/service-provisions-v1.jpg', label: 'Outreach & Provisions Drive', createdAtMs: Date.now() - 31 * DAY_MS }
];

/* ---------------------------------------------------------------
   Preview persistence (DEMO_MODE only). Saves Teaching Manager edits
   into this browser's localStorage — never the network, never the
   real database — so a preview session survives navigating around
   the site and reloading the page, the way editing on the real site
   would feel, without writing anywhere outside this one browser.
   "Reset Preview Data" clears it and returns to the original sample
   content. Snapshotting the defaults has to happen right here, before
   anything can mutate TEACHINGS in place — TEACHINGS *is* DEMO_TEACHINGS
   (same object), so editing one edits the other unless we keep a
   separate deep-cloned copy purely for resetting back to.
   --------------------------------------------------------------- */
const TEACHING_PREVIEW_DEFAULTS = {
  teachings: JSON.parse(JSON.stringify(DEMO_TEACHINGS)),
  settings: JSON.parse(JSON.stringify(TEACHING_PAGE_SETTINGS)),
  zoom: JSON.parse(JSON.stringify(DEMO_TEACHING_ZOOM)),
  media: JSON.parse(JSON.stringify(MEDIA_LIBRARY)),
  profilePhoto: '',
  sessionTypes: JSON.parse(JSON.stringify(SESSION_TYPES)),
  schedulingSettings: JSON.parse(JSON.stringify(SCHEDULING_SETTINGS)),
  availabilityRules: JSON.parse(JSON.stringify(AVAILABILITY_RULES)),
  blockoutRanges: JSON.parse(JSON.stringify(BLOCKOUT_RANGES)),
  availabilityOverrides: JSON.parse(JSON.stringify(AVAILABILITY_OVERRIDES)),
  bookings: JSON.parse(JSON.stringify(DEMO_BOOKINGS)),
  blockedDates: JSON.parse(JSON.stringify(DEMO_BLOCKED_DATES)),
  policies: JSON.parse(JSON.stringify(BOOKING_POLICIES)),
  classRegistrations: JSON.parse(JSON.stringify(DEMO_TEACHING_REGISTRATIONS))
};
const PREVIEW_STORAGE_KEYS = {
  teachings: 'ua_preview_teachings_v1',
  settings: 'ua_preview_teaching_settings_v1',
  zoom: 'ua_preview_teaching_zoom_v1',
  media: 'ua_preview_media_v1',
  profilePhoto: 'ua_preview_profile_photo_v1',
  memberProfilePhoto: 'ua_preview_member_profile_photo_v1',
  sessionTypes: 'ua_preview_session_types_v1',
  schedulingSettings: 'ua_preview_scheduling_settings_v1',
  availabilityRules: 'ua_preview_availability_rules_v1',
  blockoutRanges: 'ua_preview_blockout_ranges_v1',
  availabilityOverrides: 'ua_preview_availability_overrides_v1',
  bookings: 'ua_preview_bookings_v1',
  blockedDates: 'ua_preview_blocked_dates_v1',
  policies: 'ua_preview_booking_policies_v1',
  classRegistrations: 'ua_preview_class_registrations_v1'
};
function saveTeachingRegistrationsToStorage(){
  if(!DEMO_MODE) return true;
  try {
    localStorage.setItem(PREVIEW_STORAGE_KEYS.classRegistrations, JSON.stringify(DEMO_TEACHING_REGISTRATIONS));
    return true;
  } catch (err) {
    console.error('Could not save class registrations to this browser', err);
    return false;
  }
}
function savePreviewToStorage(){
  if(!DEMO_MODE) return true;
  try {
    localStorage.setItem(PREVIEW_STORAGE_KEYS.teachings, JSON.stringify(TEACHINGS));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.settings, JSON.stringify(TEACHING_PAGE_SETTINGS));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.zoom, JSON.stringify(DEMO_TEACHING_ZOOM));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.media, JSON.stringify(MEDIA_LIBRARY));
    return true;
  } catch (err) {
    console.error('Could not save preview data to this browser', err);
    return false;
  }
}
// Preview only: another open tab may have booked since this page
// loaded. Re-reading the stored bookings right before the slot check
// (like the live site's transaction re-reads the slot) stops two tabs
// double-booking one time, and stops this tab writing an older list
// back over the other tab's booking. Ids continue after the highest
// stored one so a reload can't reuse an id.
function refreshDemoBookingsFromStorage(){
  if(!DEMO_MODE) return;
  try {
    const bk = localStorage.getItem(PREVIEW_STORAGE_KEYS.bookings);
    if(bk) DEMO_BOOKINGS = JSON.parse(bk);
  } catch (err) { /* keep the in-memory list */ }
  DEMO_BOOKINGS.forEach(b => {
    const n = Number((String(b.id).match(/^demo-(\d+)$/) || [])[1]) || 0;
    if(n > DEMO_BOOKING_SEQ) DEMO_BOOKING_SEQ = n;
  });
}
function saveBookingsPreviewToStorage(){
  if(!DEMO_MODE) return true;
  try {
    localStorage.setItem(PREVIEW_STORAGE_KEYS.sessionTypes, JSON.stringify(SESSION_TYPES));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.schedulingSettings, JSON.stringify(SCHEDULING_SETTINGS));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.availabilityRules, JSON.stringify(AVAILABILITY_RULES));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.blockoutRanges, JSON.stringify(BLOCKOUT_RANGES));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.availabilityOverrides, JSON.stringify(AVAILABILITY_OVERRIDES));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.bookings, JSON.stringify(DEMO_BOOKINGS));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.blockedDates, JSON.stringify(DEMO_BLOCKED_DATES));
    localStorage.setItem(PREVIEW_STORAGE_KEYS.policies, JSON.stringify(BOOKING_POLICIES));
    return true;
  } catch (err) {
    console.error('Could not save booking preview data to this browser', err);
    return false;
  }
}
function loadPreviewFromStorage(){
  try {
    const t = localStorage.getItem(PREVIEW_STORAGE_KEYS.teachings);
    const s = localStorage.getItem(PREVIEW_STORAGE_KEYS.settings);
    const z = localStorage.getItem(PREVIEW_STORAGE_KEYS.zoom);
    const m = localStorage.getItem(PREVIEW_STORAGE_KEYS.media);
    if(t) TEACHINGS = JSON.parse(t);
    if(s) TEACHING_PAGE_SETTINGS = JSON.parse(s);
    if(z) DEMO_TEACHING_ZOOM = JSON.parse(z);
    if(m) MEDIA_LIBRARY = JSON.parse(m);
    const st = localStorage.getItem(PREVIEW_STORAGE_KEYS.sessionTypes);
    const ss = localStorage.getItem(PREVIEW_STORAGE_KEYS.schedulingSettings);
    const ar = localStorage.getItem(PREVIEW_STORAGE_KEYS.availabilityRules);
    const br = localStorage.getItem(PREVIEW_STORAGE_KEYS.blockoutRanges);
    const ao = localStorage.getItem(PREVIEW_STORAGE_KEYS.availabilityOverrides);
    const bk = localStorage.getItem(PREVIEW_STORAGE_KEYS.bookings);
    const bd = localStorage.getItem(PREVIEW_STORAGE_KEYS.blockedDates);
    const pol = localStorage.getItem(PREVIEW_STORAGE_KEYS.policies);
    if(st) SESSION_TYPES = JSON.parse(st);
    if(ss) SCHEDULING_SETTINGS = JSON.parse(ss);
    if(ar) AVAILABILITY_RULES = JSON.parse(ar);
    if(br) BLOCKOUT_RANGES = JSON.parse(br);
    if(ao) AVAILABILITY_OVERRIDES = JSON.parse(ao);
    if(bk) DEMO_BOOKINGS = JSON.parse(bk);
    if(bd) DEMO_BLOCKED_DATES = JSON.parse(bd);
    if(pol) BOOKING_POLICIES = JSON.parse(pol);
    const cr = localStorage.getItem(PREVIEW_STORAGE_KEYS.classRegistrations);
    if(cr) DEMO_TEACHING_REGISTRATIONS = JSON.parse(cr);
  } catch (err) { /* keep current defaults if storage is corrupt/unavailable */ }
}
function resetPreviewData(){
  try {
    Object.values(PREVIEW_STORAGE_KEYS).forEach(key => localStorage.removeItem(key));
  } catch (err) { /* ignore */ }
  TEACHINGS = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.teachings));
  TEACHING_PAGE_SETTINGS = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.settings));
  DEMO_TEACHING_ZOOM = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.zoom));
  MEDIA_LIBRARY = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.media));
  SESSION_TYPES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.sessionTypes));
  SCHEDULING_SETTINGS = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.schedulingSettings));
  AVAILABILITY_RULES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.availabilityRules));
  BLOCKOUT_RANGES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.blockoutRanges));
  AVAILABILITY_OVERRIDES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.availabilityOverrides));
  DEMO_BOOKINGS = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.bookings));
  DEMO_BLOCKED_DATES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.blockedDates));
  BOOKING_POLICIES = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.policies));
  DEMO_TEACHING_REGISTRATIONS = JSON.parse(JSON.stringify(TEACHING_PREVIEW_DEFAULTS.classRegistrations));
  BUSINESS_TZ = SCHEDULING_SETTINGS.ministryTimeZone || 'America/New_York';
  if(currentProfile) currentProfile.photoURL = '';
  backfillPreviewConfirmationFields();
}
// The confirmation ID / notification log / payment fields used by the
// Owner Portal's Lookup, Payments, and Confirmation History views were
// added after these registrations/bookings' seed data (and this
// browser's already-saved preview data) existed — this fills in
// anything missing exactly once, so old records behave identically to
// ones created through the live forms instead of showing blank fields.
function backfillPreviewConfirmationFields(){
  let changed = false;
  DEMO_TEACHING_REGISTRATIONS.forEach(r => {
    if(!r.confirmationId){ r.confirmationId = generateConfirmationId(classConfirmationPrefix(TEACHINGS[r.teachingId] || { title: r.teachingTitle })); changed = true; }
    if(!r.notificationLog){ r.notificationLog = buildInitialNotificationLog(false); changed = true; }
    if(r.transactionId === undefined){ r.transactionId = Number(r.amountPaid) > 0 ? synthesizeTransactionId() : null; changed = true; }
    if(r.smsConsent === undefined){ r.smsConsent = false; changed = true; }
  });
  DEMO_BOOKINGS.forEach(b => {
    if(!b.confirmationId){ b.confirmationId = generateConfirmationId('1ON1'); changed = true; }
    if(!b.notificationLog){ b.notificationLog = buildInitialNotificationLog(false); changed = true; }
    if(b.amountPaid === undefined){ b.amountPaid = 0; changed = true; }
    if(b.transactionId === undefined){ b.transactionId = null; changed = true; }
    if(b.paymentRefunded === undefined){ b.paymentRefunded = false; changed = true; }
    if(b.status === 'confirmed' && !b.amountPaid){ markBookingPaid(b); changed = true; }
    if(b.notes === undefined){ b.notes = ''; changed = true; }
    if(b.bookedAt === undefined){ b.bookedAt = new Date().toISOString(); changed = true; }
    if(b.smsConsent === undefined){ b.smsConsent = false; changed = true; }
  });
  if(changed){ saveTeachingRegistrationsToStorage(); saveBookingsPreviewToStorage(); }
}
// Preview seed-data version: loadPreviewFromStorage() above
// unconditionally trusts whatever this browser already saved,
// overriding the fresh hardcoded DEMO_* defaults with it — normally
// correct (it's how a visitor's own test bookings survive a reload),
// but it means a browser that saved a snapshot before Maya Johnson's
// example data existed would keep silently hiding it forever, no
// matter how many times that seed data gets updated in code. This is
// exactly what happened: "Member View" showed a blank "Demo Account"
// because the owner's own browser had an older, Maya-less snapshot of
// DEMO_BOOKINGS/DEMO_TEACHING_REGISTRATIONS saved from an earlier
// visit. Bumping PREVIEW_DATA_VERSION below forces every returning
// browser to discard its old saved preview data and start fresh from
// the current seed data instead — the same cache-busting idea already
// used for app.js/styles.css (see every page's `?v=` query string),
// applied to localStorage. Bump this again any time the DEMO_*
// content changes in a way visitors should actually see.
const PREVIEW_DATA_VERSION = '2026-10-27-teachings-redesign';
const PREVIEW_DATA_VERSION_KEY = 'ua_preview_data_version_v1';
if(DEMO_MODE){
  try {
    if(localStorage.getItem(PREVIEW_DATA_VERSION_KEY) !== PREVIEW_DATA_VERSION){
      Object.values(PREVIEW_STORAGE_KEYS).forEach(key => localStorage.removeItem(key));
      localStorage.setItem(PREVIEW_DATA_VERSION_KEY, PREVIEW_DATA_VERSION);
    }
  } catch (err) { /* storage unavailable — loadPreviewFromStorage()'s own try/catch below already handles this gracefully */ }
}
if(DEMO_MODE){ loadPreviewFromStorage(); backfillPreviewConfirmationFields(); }

async function loadTeachingPageConfig(){
  try {
    const settingsSnap = await getDoc(doc(db, 'teachingPageSettings', 'global'));
    if(settingsSnap.exists()) TEACHING_PAGE_SETTINGS = { ...TEACHING_PAGE_SETTINGS, ...settingsSnap.data() };
  } catch (err) { /* keep defaults */ }
  try {
    // A plain collection-wide read can't satisfy the `teachings` rule
    // (resource.data.status != 'draft') for a signed-out visitor — Firestore
    // can only allow a list query like that when a matching where() lets it
    // prove every possible result passes, so this came back empty/denied
    // for the public page (same class of bug as eventAnnouncements).
    // The admin IS allowed to list everything unfiltered (the rule's
    // isAdmin() branch doesn't depend on resource.data at all), which this
    // function also serves — loadOwnerData() awaits it again once signed in
    // — so only the signed-out path needs the status filter, and Teaching
    // Manager still sees drafts once the owner is actually signed in.
    const isAdminContext = currentProfile && currentProfile.role === 'admin';
    const teachingsQuery = isAdminContext
      ? collection(db, 'teachings')
      : query(collection(db, 'teachings'), where('status', '!=', 'draft'));
    const snap = await getDocs(teachingsQuery);
    const map = {};
    snap.forEach(d => { map[d.id] = { id: d.id, ...d.data() }; });
    // Real classes always win. Until the first one is published, the live
    // site shows the sample classes so the owner can see the full design
    // (owner request, Oct 27 2026); their Register buttons can't create
    // real registrations (see SAMPLE_TEACHING_IDS).
    TEACHINGS = Object.keys(map).length ? map : DEMO_TEACHINGS;
  } catch (err) {
    if(!Object.keys(TEACHINGS).length) TEACHINGS = DEMO_TEACHINGS;
  }
}
let teachingPageConfigLoad = Promise.resolve();
if(!DEMO_MODE){
  // Paint the approved fallback content immediately. Live teaching
  // settings/classes hydrate in the background and then refresh the page.
  teachingPageConfigLoad = loadTeachingPageConfig()
    .finally(() => { teachingsLoaded = true; })
    .then(() => {
      renderPublicTeachingPages();
      requestAnimationFrame(observeRevealTargets);
    })
    .catch(() => {});
}

async function loadMediaLibrary(){
  if(DEMO_MODE) return;
  try {
    const snap = await getDocs(collection(db, 'mediaLibrary'));
    const items = [];
    snap.forEach(d => items.push({ id: d.id, ...d.data() }));
    items.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    // Same reasoning as Teachings above: once something real is
    // uploaded it always replaces the seeded examples, but until then
    // keep showing those instead of an empty gallery.
    if(items.length) MEDIA_LIBRARY = items;
  } catch (err) { /* keep whatever we had */ }
}

function teachingIsPast(t){
  if(!t.date) return false;
  const end = t.date + 'T' + (t.endTime || t.startTime || '23:59');
  return new Date(end) < new Date();
}
function visibleTeachingsList(){
  // Drafts never render publicly even in demo mode, so the preview
  // behaves the same as production would for a non-admin visitor.
  return Object.values(TEACHINGS).filter(teachingIsPublic);
}
function teachingIsPublic(t){
  return !!t && t.status !== 'draft' && t.status !== 'cancelled' && !t.archived;
}
function teachingIsUpcoming(t){
  return !teachingIsPast(t) && t.status !== 'completed';
}
function upcomingTeachingsList(){
  return visibleTeachingsList().filter(t => !teachingIsPast(t)).sort((a, b) => (a.date + (a.startTime || '')).localeCompare(b.date + (b.startTime || '')));
}
function pastTeachingsList(){
  return visibleTeachingsList().filter(t => !teachingIsUpcoming(t)).sort((a, b) => (b.date + (b.startTime || '')).localeCompare(a.date + (a.startTime || '')));
}
// Automatic pick when the owner hasn't chosen one (or their choice is
// no longer public): next upcoming class, then the most recent past one.
function automaticFeaturedTeaching(){
  return upcomingTeachingsList().filter(teachingIsUpcoming)[0] || pastTeachingsList()[0] || null;
}
function featuredTeaching(){
  if(TEACHING_PAGE_SETTINGS.showFeatured === false) return null;
  const id = TEACHING_PAGE_SETTINGS.featuredTeachingId;
  return (id && teachingIsPublic(TEACHINGS[id])) ? TEACHINGS[id] : automaticFeaturedTeaching();
}
function teachingStatusButtonLabel(t){
  if(t.status === 'completed') return 'CLASS COMPLETED';
  if(t.status === 'cancelled') return 'CANCELLED';
  if(t.status === 'sold-out' || classIsFull(t)) return 'JOIN WAITLIST';
  return 'REGISTER NOW';
}
function teachingStatusButtonDisabled(t){
  return t.status === 'completed' || t.status === 'cancelled';
}
function formatTeachingDate(dateStr){
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(y, m - 1, d));
  } catch (err) { return dateStr; }
}
function formatTeachingDateShort(dateStr){
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(y, m - 1, d));
  } catch (err) { return dateStr; }
}
function formatTeachingTime(hhmm, tz){
  if(!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  const label = minutesToLabel(h * 60 + m);
  const abbr = tz ? tzAbbrFor(tz) : '';
  return label + (abbr ? ' ' + abbr : '');
}
function teachingArtworkUrl(t, key){
  return (t.artwork && t.artwork[key]) || (t.artwork && t.artwork.hero) || '';
}
function teachingCardArt(t){
  return (t.artwork && (t.artwork.card || t.artwork.hero)) || '';
}

/* ---------------------------------------------------------------
   Nav / mobile menu
   --------------------------------------------------------------- */
const nav = document.getElementById('nav');
const btn = document.getElementById('menuBtn');
const links = document.getElementById('links');
const navMobilePanel = document.getElementById('navMobilePanel');
const navAccountBtn = document.getElementById('navMemberPortal');
const navAccountBtnLabel = navAccountBtn.querySelector('.account-btn-label');

// The account control is icon-only on desktop (accessible name via
// aria-label/title) and shows a visible text label only inside the
// mobile menu, where the icon-only circle would be ambiguous.
function setAccountControlLabel(text){
  navAccountBtn.setAttribute('aria-label', text);
  navAccountBtn.setAttribute('title', text);
  navAccountBtnLabel.textContent = text;
}

window.addEventListener('scroll', () => {
  nav.classList.toggle('scrolled', window.scrollY > 30);
});

function setMenuOpen(isOpen){
  nav.classList.toggle('open', isOpen);
  btn.textContent = isOpen ? '×' : '☰';
  btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  btn.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu');
}
btn.addEventListener('click', () => setMenuOpen(!nav.classList.contains('open')));
navMobilePanel.querySelectorAll('a:not(.is-placeholder)').forEach(a => a.addEventListener('click', () => setMenuOpen(false)));
// The Shop module owns the cart button. This shared click still closes the
// mobile navigation first so opening the cart never leaves two overlays up.
document.getElementById('cartBtn').addEventListener('click', () => setMenuOpen(false));

/* ---------------------------------------------------------------
   Story / testimony dialog (not connected to storage — known gap,
   unchanged from the original build)
   --------------------------------------------------------------- */
const storyDialog = document.getElementById('storyDialog');
const openStoryForm = document.getElementById('openStoryForm');
const closeStoryForm = document.getElementById('closeStoryForm');
const testimonyForm = document.getElementById('testimonyForm');
const formStatus = document.getElementById('formStatus');

const MINISTRY_STORAGE_KEYS = {
  prayerRequests: 'ua_ministry_prayer_requests_v1',
  testimonials: 'ua_ministry_testimonials_v1',
  classReviews: 'ua_ministry_class_reviews_v1',
  policies: 'ua_ministry_policies_v1'
};

const DEFAULT_MINISTRY_POLICIES = {
  prayerTerms: {
    title: 'Prayer Request Terms and Conditions',
    text: 'I agree that my prayer request is offered with a sincere heart and may be reviewed by the ministry team. I understand that a prayer request does not guarantee a personal response and may be handled publicly, anonymously, or privately depending on the option I selected. I understand that my submitted information is kept private when I choose privacy or anonymity.',
    lastUpdated: '2026-09-16', active: true
  },
  testimonyTerms: {
    title: 'Testimony Submission Terms',
    text: 'I agree that my testimony may be reviewed before publication. I understand that my information may be kept private or hidden in public or anonymous display. I understand that publication is at the discretion of The Unveiled Assembly and does not guarantee public posting.',
    lastUpdated: '2026-09-16', active: true
  },
  reviewTerms: {
    title: 'Class Review Terms',
    text: 'I agree that my class review may be reviewed before publication. I understand that public posting is optional and that The Unveiled Assembly may choose to keep a review private or anonymous.',
    lastUpdated: '2026-09-16', active: true
  },
  generalTerms: {
    title: 'General Terms and Conditions',
    text: 'All ministry forms are intended for prayer, testimony, and class feedback. Information is reviewed by The Unveiled Assembly and may be kept private or published only with ministry approval. No information submitted through these forms is a guarantee of pastoral response or publication.',
    lastUpdated: '2026-09-16', active: true
  },
  givingTerms: {
    title: 'Giving Terms and Conditions',
    text: 'All gifts and donations given through this website are voluntary and non-refundable. Giving does not purchase a service, product, or guaranteed outcome. Funds are used to support the ongoing work of The Unveiled Assembly, including outreach, ministry resources, and operational needs.',
    lastUpdated: '2026-09-16', active: true
  }
  // 'noRefund' and 'terms' are intentionally NOT here — they live in
  // BOOKING_POLICIES instead (see the unified policy editor comment
  // near renderMinistryPolicySettings), which is the one with real
  // Firestore persistence. Keeping a second noRefund copy here was
  // the actual cause of the "two different No Refund Policy screens"
  // confusion — don't re-add it.
};

const DEFAULT_PRAYER_REQUESTS = [
  {
    id: 'prayer-demo-1',
    firstName: 'Kendra',
    lastName: 'M.',
    email: 'kendra@example.com',
    phone: '+1-555-0100',
    message: 'Please pray for clarity and peace as I navigate a season of transition and unanswered questions.',
    visibility: 'private',
    status: 'new',
    notes: 'Follow-up to be offered by the prayer team.',
    createdAt: '2026-09-12T10:15:00.000Z'
  },
  {
    id: 'prayer-demo-2',
    firstName: 'Anonymous',
    lastName: '',
    email: '',
    phone: '',
    message: 'I am asking for strength and protection during a difficult financial season.',
    visibility: 'anonymous',
    status: 'completed',
    notes: 'Prayer is complete and archived for follow-up.',
    createdAt: '2026-09-10T09:30:00.000Z'
  }
];

const DEFAULT_TESTIMONIALS = [
  {
    id: 'story-demo-1',
    firstName: 'Sarah',
    lastName: 'M.',
    email: 'sarah@example.com',
    phone: '+1-555-0311',
    message: 'During the teaching, I felt a deeper sense of peace and clarity about decisions I had been wrestling with for months.',
    visibility: 'public',
    status: 'published',
    title: 'Peace In The Middle Of The Decision',
    publicDisplayText: 'During the teaching, I felt a deeper sense of peace and clarity about decisions I had been wrestling with for months.',
    hasVideoPreview: false,
    createdAt: '2026-09-08T17:00:00.000Z'
  },
  {
    id: 'story-demo-2',
    firstName: 'Anonymous',
    lastName: '',
    email: '',
    phone: '',
    message: 'I did not know how to pray for my situation until I heard the teaching and felt God direct my heart.',
    visibility: 'anonymous',
    status: 'private',
    publicDisplayText: 'Anonymous',
    createdAt: '2026-09-06T13:14:00.000Z'
  },
  {
    id: 'story-demo-3',
    firstName: 'Kayla',
    lastName: 'R.',
    email: 'kayla@example.com',
    phone: '',
    message: 'I recorded a short video to share what changed for me after joining The Gathering.',
    visibility: 'public',
    status: 'published',
    title: 'A Video Testimony',
    publicDisplayText: 'I recorded a short video to share what changed for me after joining The Gathering.',
    hasVideoPreview: true,
    createdAt: '2026-09-13T20:00:00.000Z'
  }
];

const DEFAULT_CLASS_REVIEWS = [
  {
    id: 'review-demo-1',
    className: 'Discernment',
    firstName: 'Marcus',
    lastName: 'R.',
    email: 'marcus@example.com',
    phone: '+1-555-0700',
    message: 'This class brought much-needed clarity to the way I pray and discern what God is speaking.',
    visibility: 'public',
    status: 'published',
    publicDisplayText: 'This class brought much-needed clarity to the way I pray and discern what God is speaking.',
    rating: 5,
    recommendation: 'Yes',
    reviewDate: '2026-09-04',
    createdAt: '2026-09-04T08:20:00.000Z'
  },
  {
    id: 'review-demo-2',
    className: 'Identity in Christ',
    firstName: 'Jasmine',
    lastName: 'T.',
    email: 'jasmine@example.com',
    phone: '',
    message: 'I finally understood who I am in Christ instead of just hearing the phrase. Practical and rooted in Scripture.',
    visibility: 'public',
    status: 'published',
    publicDisplayText: 'I finally understood who I am in Christ instead of just hearing the phrase. Practical and rooted in Scripture.',
    rating: 5,
    recommendation: 'Yes',
    reviewDate: '2026-08-27',
    createdAt: '2026-08-27T14:05:00.000Z'
  },
  {
    id: 'review-demo-3',
    className: 'Hearing the Voice of God',
    firstName: 'Anonymous',
    lastName: '',
    email: '',
    phone: '',
    message: 'Helped me recognize how God has already been speaking to me — I just didn’t have the language for it before.',
    visibility: 'anonymous',
    status: 'published',
    publicDisplayText: 'Helped me recognize how God has already been speaking to me — I just didn’t have the language for it before.',
    rating: 4,
    recommendation: 'Yes',
    reviewDate: '2026-08-19',
    createdAt: '2026-08-19T19:40:00.000Z'
  }
];

// Sample data (clearly labeled "Preview build" in the footer, and never
// this file's only copy — see submitMinistryRecord()/saveMinistryRecordEdit())
// ONLY ever seeds these in DEMO_MODE. Production starts empty and stays empty until
// loadMinistryInboxData()/loadPublishedMinistryContent() below actually
// fetch the real thing — a visitor must never see DEFAULT_TESTIMONIALS'
// sample "Sarah..." story rendered as if it were real, even for the one
// frame before a real fetch resolves.
// Prayer requests are private submissions, never shown to visitors, so
// production starts that one genuinely empty — nothing to preview there.
// Testimonials and class reviews: production shows ONLY genuine,
// owner-published items (Nov 2026 owner direction). The fictional sample
// cards stay in the local preview; until a real testimony is published
// the public section stays hidden.
let PRAYER_REQUESTS = DEMO_MODE ? loadStoredJson(MINISTRY_STORAGE_KEYS.prayerRequests, DEFAULT_PRAYER_REQUESTS) : [];
let TESTIMONIALS = DEMO_MODE ? loadStoredJson(MINISTRY_STORAGE_KEYS.testimonials, DEFAULT_TESTIMONIALS) : [];
// The live site only ever shows real, owner-published class reviews —
// the sample cards stay in the preview build (Oct 2026 owner brief).
let CLASS_REVIEWS = DEMO_MODE ? loadStoredJson(MINISTRY_STORAGE_KEYS.classReviews, DEFAULT_CLASS_REVIEWS) : [];
let MINISTRY_POLICIES = loadStoredJson(MINISTRY_STORAGE_KEYS.policies, DEFAULT_MINISTRY_POLICIES);

function loadStoredJson(key, fallback){
  try {
    const raw = localStorage.getItem(key);
    if(!raw) return JSON.parse(JSON.stringify(fallback));
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) || parsed && typeof parsed === 'object' ? parsed : JSON.parse(JSON.stringify(fallback));
  } catch (err) {
    return JSON.parse(JSON.stringify(fallback));
  }
}

// Preview/demo cache only — never the source of truth in production (see
// submitMinistryRecord()/saveMinistryRecordEdit() below, which are the
// only things that actually reach Firestore). Renamed from the old
// persistMinistryData() to make that split explicit: this used to be
// called after EVERY mutation, in every environment, with no await and
// no way to know if a real write actually happened underneath it — a
// visitor could be told their prayer request was received when Firestore
// had in fact rejected it (e.g. offline, a rules mismatch). It's kept for
// the local in-memory cache staying warm across ministry-inbox actions,
// but never stands in for confirmation that Firestore accepted anything.
function persistMinistryDataLocal(){
  try {
    localStorage.setItem(MINISTRY_STORAGE_KEYS.prayerRequests, JSON.stringify(PRAYER_REQUESTS));
    localStorage.setItem(MINISTRY_STORAGE_KEYS.testimonials, JSON.stringify(TESTIMONIALS));
    localStorage.setItem(MINISTRY_STORAGE_KEYS.classReviews, JSON.stringify(CLASS_REVIEWS));
    localStorage.setItem(MINISTRY_STORAGE_KEYS.policies, JSON.stringify(MINISTRY_POLICIES));
  } catch (err) {
    console.warn('Preview ministry data could not be saved in localStorage.', err);
  }
}

// The ONE place a new prayer request / testimony / class review actually
// reaches the ministry in production — awaited, writes ONLY the one new
// document (never the rest of the array the way the old whole-collection
// resync did), and hands the caller a real ok/not-ok result instead of
// assuming success. Demo mode keeps the old in-memory-array + localStorage
// behavior, unchanged, and is also always "ok" (there's nothing to fail).
async function submitMinistryRecord(collectionName, targetArray, item){
  if(DEMO_MODE){
    targetArray.unshift(item);
    persistMinistryDataLocal();
    return { ok: true };
  }
  try {
    await setDoc(doc(db, collectionName, item.id), item);
    return { ok: true };
  } catch (err) {
    console.error('[ministry] could not submit to ' + collectionName, err.code || err);
    return { ok: false };
  }
}

// The admin-inbox counterpart: a status change, internal note, publish-
// text edit, or video-preview flag writes JUST that one already-mutated
// item back to Firestore, awaited, with failure surfaced to the caller —
// replaces the old pattern of firing persistMinistryData() (unawaited)
// after every such edit and never checking whether it actually landed.
async function saveMinistryRecordEdit(collectionName, item){
  // Demo Mode (simulation) edits in-memory sim records directly — never
  // touch real Firestore or this browser's real localStorage preview data.
  if(ownerSim.isActive()) return { ok: true };
  persistMinistryDataLocal();
  if(DEMO_MODE) return { ok: true };
  try {
    await setDoc(doc(db, collectionName, item.id), item);
    return { ok: true };
  } catch (err) {
    console.error('[ministry] could not save edit to ' + collectionName + '/' + item.id, err.code || err);
    return { ok: false };
  }
}

// A Firestore document is returned whole — there is no way to hand back
// only some fields of an otherwise-readable doc. That's exactly why
// `testimonials`/`classReviews` (full submissions: email, phone, notes,
// raw private text) are admin-only readable even once "published" (see
// firestore.rules), and a SEPARATE, deliberately narrow sanitized copy is
// what the public actually reads. This is the only place that copy gets
// built — every field on it is named explicitly; nothing is ever copied
// over by accident the way spreading the source object would risk.
function sanitizePublicMinistryRecord(item, kind){
  const displayName = item.visibility === 'anonymous' ? 'Anonymous'
    : item.visibility === 'public' ? (getPublicPreviewLegacy(item) || 'Anonymous')
    : 'Anonymous'; // shouldn't be reachable for visibility:'private' — publish is blocked before this runs
  const sanitized = {
    sourceId: item.id,
    displayName,
    publicText: (item.publicDisplayText || item.message || '').slice(0, 2000),
    reviewDate: item.reviewDate || (item.createdAt || '').slice(0, 10) || '',
    status: 'published'
  };
  if(kind === 'testimonial'){ sanitized.title = item.title || ''; }
  if(kind === 'review'){ sanitized.className = item.className || ''; sanitized.rating = item.rating ? Number(item.rating) : null; }
  return sanitized;
}
async function publishPublicMirror(publicCollectionName, item, kind){
  if(ownerSim.isActive()) return { ok: true }; // never publish a simulated record publicly
  if(DEMO_MODE) return { ok: true };
  try {
    await setDoc(doc(db, publicCollectionName, item.id), sanitizePublicMinistryRecord(item, kind));
    return { ok: true };
  } catch (err) {
    console.error('[ministry] could not publish to ' + publicCollectionName, err.code || err);
    return { ok: false };
  }
}
async function unpublishPublicMirror(publicCollectionName, itemId){
  if(ownerSim.isActive()) return { ok: true }; // nothing simulated was ever actually published
  if(DEMO_MODE) return { ok: true };
  try {
    await deleteDoc(doc(db, publicCollectionName, itemId));
    return { ok: true };
  } catch (err) {
    console.error('[ministry] could not unpublish from ' + publicCollectionName, err.code || err);
    return { ok: false };
  }
}

// Admin-only load: the Ministry inbox panels call this once when opened
// so PRAYER_REQUESTS/TESTIMONIALS/CLASS_REVIEWS — read synchronously
// everywhere else in this file — are populated from the real private
// data instead of whatever was last cached in this browser's
// localStorage. Public pages never call this (and couldn't — a guest
// can't read these collections per firestore.rules); they use
// loadPublishedMinistryContent() below instead.
async function loadMinistryInboxData(){
  if(DEMO_MODE) return;
  try {
    const [prayerSnap, testimonySnap, reviewSnap] = await Promise.all([
      getDocs(collection(db, 'prayerRequests')),
      getDocs(collection(db, 'testimonials')),
      getDocs(collection(db, 'classReviews'))
    ]);
    PRAYER_REQUESTS = []; prayerSnap.forEach(d => PRAYER_REQUESTS.push({ id: d.id, ...d.data() }));
    TESTIMONIALS = []; testimonySnap.forEach(d => TESTIMONIALS.push({ id: d.id, ...d.data() }));
    CLASS_REVIEWS = []; reviewSnap.forEach(d => CLASS_REVIEWS.push({ id: d.id, ...d.data() }));
    PRAYER_REQUESTS.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    TESTIMONIALS.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    CLASS_REVIEWS.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (err) {
    console.error('[ministry] could not load prayer/testimony/review inbox', err);
  }
}

// Public pages (testimonials.html, teachings.html) read the SANITIZED
// public mirror collections — publicTestimonials/publicClassReviews —
// never the private testimonials/classReviews source collections, which
// firestore.rules now correctly refuse to let a guest read at all (a
// Firestore doc comes back whole, so "published" alone was never a safe
// public-read condition on a doc that also carries email/phone/notes).
// testimonialCardHtml()/classReviewCardHtml() read `displayName`/
// `publicText` off these sanitized docs directly (falling back to the
// legacy field names for DEMO_MODE's differently-shaped sample data).
async function loadPublishedMinistryContent(){
  if(DEMO_MODE) return;
  try {
    const [testimonySnap, reviewSnap] = await Promise.all([
      getDocs(collection(db, 'publicTestimonials')),
      getDocs(collection(db, 'publicClassReviews'))
    ]);
    const testimonials = []; testimonySnap.forEach(d => testimonials.push({ id: d.id, ...d.data() }));
    const reviews = []; reviewSnap.forEach(d => reviews.push({ id: d.id, ...d.data() }));
    TESTIMONIALS = testimonials;
    if(reviews.length) CLASS_REVIEWS = reviews;
  } catch (err) {
    console.error('[ministry] could not load published testimonials/reviews', err);
  }
}

function shortDate(dateText){
  if(!dateText) return 'Recently';
  const date = typeof dateText.toDate === 'function' ? dateText.toDate() : new Date(dateText);
  if(Number.isNaN(date.getTime())) return typeof dateText === 'string' ? dateText : 'Recently';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function getNameLabel(item, fallback = 'Anonymous'){
  if(!item) return fallback;
  const visibility = item.visibility || 'public';
  if(visibility === 'anonymous') return fallback;
  if(visibility === 'private') return item.firstName ? item.firstName + ' ' + (item.lastName || '').trim() : 'Private submission';
  return [item.firstName, item.lastName].filter(Boolean).join(' ') || fallback;
}

function getPublicPreviewLegacy(item){
  if(!item) return 'Anonymous';
  if(item.visibility === 'anonymous') return 'Anonymous';
  if(item.visibility === 'private') return 'Private';
  const name = [item.firstName, item.lastName].filter(Boolean).join(' ').trim();
  return name ? name : 'Anonymous';
}

// DEMO_MODE-only fallback for testimonialCardHtml()/classReviewCardHtml()
// — production items carry a precomputed `displayName` from
// sanitizePublicMinistryRecord() instead (built from the submitter's
// actual visibility choice: public/anonymous/private), which those
// functions prefer when present. This just shows first name + last
// initial (e.g. "Kayla R.") for demo sample data, which never goes
// through that sanitization step.
function publicNameLabel(item){
  if(!item) return 'Anonymous';
  const first = (item.firstName || '').trim();
  const lastInitial = (item.lastName || '').trim().charAt(0);
  if(!first && !lastInitial) return 'Anonymous';
  return (first + (lastInitial ? ' ' + lastInitial + '.' : '')).trim();
}

function formatVisibilityBadge(visibility){
  const map = {
    public: 'Public',
    anonymous: 'Anonymous',
    private: 'Private'
  };
  return map[visibility] || 'Public';
}

// Sidebar badges now show UNRESOLVED items only (red alerts), not the
// total number of records — see refreshOwnerAlerts().
function renderOwnerInboxBadges(){
  refreshOwnerAlerts();
}

function initOwnerInboxNavigation(){
  const sidebar = document.getElementById('ownerSidebar');
  const content = document.querySelector('.owner-content');
  if(!sidebar || !content) return;
  // Each inbox gets its own slot in the redesigned sidebar: Prayer
  // Requests and Testimonials under Community, Class Reviews under
  // Classroom. The badge shows unresolved (red) items only.
  const INBOX_NAV = {
    'prayer-requests': ['Prayer Requests', '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11A2.5 2.5 0 0 1 17.5 20H6.5A2.5 2.5 0 0 1 4 17.5zm0 0 8 6 8-6"/>'],
    'testimonials': ['Testimonies', '<path d="M5 18.5V5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5v8A1.5 1.5 0 0 1 17.5 15H9l-4 3.5z"/><path d="M9 8h6M9 11h6"/>'],
    'class-reviews': ['Class Reviews', '<path d="M12 3.5 14.7 8l5 .7-3.6 3.5 1 4.9-4.7-2.4-4.7 2.4 1-4.9L4.3 8.7l5-.7L12 3.5z"/>']
  };
  Object.entries(INBOX_NAV).forEach(([nav, [label, icon]]) => {
    if(sidebar.querySelector('[data-owner-nav="' + nav + '"]')) return;
    const html = '<button type="button" class="owner-sidebar-item" data-owner-nav="' + nav + '"><svg viewBox="0 0 24 24" stroke-width="1.8">' + icon + '</svg>' +
      '<span class="owner-nav-label">' + label + '</span><span class="owner-alert-count" data-alert-nav="' + nav + '" hidden></span></button>';
    const slot = sidebar.querySelector('[data-owner-sidebar-slot="' + nav + '"]');
    if(slot) slot.outerHTML = html; else sidebar.querySelector('.owner-sidebar-profile').insertAdjacentHTML('beforebegin', html);
  });

  if(!content.querySelector('[data-owner-section="prayer-requests"]')) {
    content.insertAdjacentHTML('beforeend', '<article class="portal-panel ministry-inbox" style="grid-column:1/-1" data-owner-section="prayer-requests"><div class="admin-panel-head"><div><span class="portal-label">Prayer Requests</span><p class="admin-panel-intro">Prayer submissions, status tracking, private handling, and ministry follow-up.</p></div></div><div class="admin-tabs" role="tablist" style="margin:16px 0"><button type="button" class="admin-tab active" data-prayer-filter="all">All</button><button type="button" class="admin-tab" data-prayer-filter="new">New</button><button type="button" class="admin-tab" data-prayer-filter="in-progress">In Progress</button><button type="button" class="admin-tab" data-prayer-filter="completed">Completed</button><button type="button" class="admin-tab" data-prayer-filter="archived">Archived</button></div><div id="prayerInboxList"></div><div class="admin-subsection-label">Prayer Request Terms</div><p class="admin-hint">Shown to visitors on the Prayer Request form. Editing here or from Policies changes the same real thing.</p><div id="prayerPolicyTermsEmbed"></div></article>');
    renderPolicyCardInto('prayerPolicyTermsEmbed', 'prayerTerms');
  }
  if(!content.querySelector('[data-owner-section="testimonials"]')) {
    content.insertAdjacentHTML('beforeend', '<article class="portal-panel ministry-inbox" style="grid-column:1/-1" data-owner-section="testimonials"><div class="admin-panel-head"><div><span class="portal-label">Testimonials</span><p class="admin-panel-intro">Review, publish, keep private, and manage personal testimony submissions.</p></div></div><div class="admin-tabs" role="tablist" style="margin:16px 0"><button type="button" class="admin-tab active" data-story-filter="all">All</button><button type="button" class="admin-tab" data-story-filter="pending">Pending</button><button type="button" class="admin-tab" data-story-filter="published">Published</button><button type="button" class="admin-tab" data-story-filter="private">Private</button><button type="button" class="admin-tab" data-story-filter="archived">Archived</button></div><div id="testimonyInboxList"></div><div class="admin-subsection-label">Testimony Submission Terms</div><p class="admin-hint">Shown to visitors on the Testimony form. Editing here or from Policies changes the same real thing.</p><div id="testimonyPolicyTermsEmbed"></div></article>');
    renderPolicyCardInto('testimonyPolicyTermsEmbed', 'testimonyTerms');
  }
  if(!content.querySelector('[data-owner-section="class-reviews"]')) {
    content.insertAdjacentHTML('beforeend', '<article class="portal-panel ministry-inbox" style="grid-column:1/-1" data-owner-section="class-reviews"><div class="admin-panel-head"><div><span class="portal-label">Class Reviews</span><p class="admin-panel-intro">Review class feedback, publish approved responses, and keep private entries out of sight.</p></div></div><div class="admin-tabs" role="tablist" style="margin:16px 0"><button type="button" class="admin-tab active" data-review-filter="all">All</button><button type="button" class="admin-tab" data-review-filter="pending">Pending</button><button type="button" class="admin-tab" data-review-filter="published">Published</button><button type="button" class="admin-tab" data-review-filter="private">Private</button><button type="button" class="admin-tab" data-review-filter="archived">Archived</button></div><div id="classReviewInboxList"></div><div class="admin-subsection-label">Class Review Terms</div><p class="admin-hint">Shown to visitors on the Class Review form. Editing here or from Policies changes the same real thing.</p><div id="reviewPolicyTermsEmbed"></div></article>');
    renderPolicyCardInto('reviewPolicyTermsEmbed', 'reviewTerms');
  }
  if(!content.querySelector('[data-ministry-policy-settings]')) {
    content.insertAdjacentHTML('beforeend', '<article class="portal-panel" style="grid-column:1/-1" data-owner-section="policies" data-ministry-policy-settings><div class="admin-panel-head"><div><span class="portal-label">Policies &amp; Agreements</span><p class="admin-panel-intro">Edit the terms visitors see on ministry forms (prayer, testimonies, class reviews) and the no-refund policy shown at booking checkout. Preview changes persist in this browser only.</p></div></div><div id="ministryPolicySettings"></div></article>');
    renderMinistryPolicySettings();
  }
  renderOwnerInboxBadges();
}

function renderPrayerInbox(filter = 'all'){
  const wrap = document.getElementById('prayerInboxList');
  if(!wrap) return;
  const items = PRAYER_REQUESTS.filter(item => {
    if(filter === 'all') return true;
    if(filter === 'new') return item.status === 'new';
    if(filter === 'in-progress') return item.status === 'in-progress';
    if(filter === 'completed') return item.status === 'completed';
    if(filter === 'archived') return item.status === 'archived';
    return true;
  });
  if(items.length === 0){ wrap.innerHTML = '<p class="admin-hint">No prayer requests in this view yet.</p>'; return; }
  wrap.innerHTML = items.map(item => '<div class="admin-teaching-row"><div class="admin-teaching-info"><div class="admin-teaching-title-row"><strong>' + escapeHtml(getNameLabel(item, 'Anonymous')) + '</strong><span class="admin-status-pill ' + (item.status === 'completed' ? 'completed' : item.status === 'archived' ? 'cancelled' : item.status === 'in-progress' ? 'pending' : 'action') + '">' + escapeHtml((item.status || 'new').replace('-', ' ')) + '</span></div><div class="admin-teaching-meta">' + escapeHtml(shortDate(item.createdAt)) + ' · ' + escapeHtml(formatVisibilityBadge(item.visibility)) + '</div><p style="margin:8px 0 0;color:var(--owner-text-muted);max-width:60ch">' + escapeHtml((item.message || '').slice(0, 130)) + (item.message && item.message.length > 130 ? '…' : '') + '</p></div><div class="admin-teaching-actions"><button type="button" class="admin-btn-ghost" data-prayer-view="' + item.id + '">View</button><button type="button" class="admin-btn-ghost" data-prayer-delete="' + item.id + '">Delete</button></div></div>').join('');
}

function renderTestimonyInbox(filter = 'all'){
  const wrap = document.getElementById('testimonyInboxList');
  if(!wrap) return;
  const items = TESTIMONIALS.filter(item => {
    if(filter === 'all') return true;
    return item.status === filter;
  });
  if(items.length === 0){ wrap.innerHTML = '<p class="admin-hint">No testimonies in this view yet.</p>'; return; }
  wrap.innerHTML = items.map(item => '<div class="admin-teaching-row"><div class="admin-teaching-info"><div class="admin-teaching-title-row"><strong>' + escapeHtml(getPublicPreviewLegacy(item)) + '</strong><span class="admin-status-pill ' + (item.status === 'published' ? 'published' : item.status === 'private' ? 'draft' : item.status === 'archived' ? 'cancelled' : 'action') + '">' + escapeHtml((item.status || 'pending').replace('-', ' ')) + '</span></div><div class="admin-teaching-meta">' + escapeHtml(shortDate(item.createdAt)) + ' · ' + escapeHtml(formatVisibilityBadge(item.visibility)) + '</div><p style="margin:8px 0 0;color:var(--owner-text-muted);max-width:60ch">' + escapeHtml((item.message || '').slice(0, 150)) + (item.message && item.message.length > 150 ? '…' : '') + '</p></div><div class="admin-teaching-actions"><button type="button" class="admin-btn-ghost" data-testimony-view="' + item.id + '">View</button><button type="button" class="admin-btn-ghost" data-testimony-delete="' + item.id + '">Delete</button></div></div>').join('');
}

function renderClassReviewInbox(filter = 'all'){
  const wrap = document.getElementById('classReviewInboxList');
  if(!wrap) return;
  const items = CLASS_REVIEWS.filter(item => {
    if(filter === 'all') return true;
    return item.status === filter;
  });
  if(items.length === 0){ wrap.innerHTML = '<p class="admin-hint">No class reviews in this view yet.</p>'; return; }
  wrap.innerHTML = items.map(item => '<div class="admin-teaching-row"><div class="admin-teaching-info"><div class="admin-teaching-title-row"><strong>' + escapeHtml(item.className || 'Class Review') + '</strong><span class="admin-status-pill ' + (item.status === 'published' ? 'published' : item.status === 'private' ? 'draft' : item.status === 'archived' ? 'cancelled' : 'action') + '">' + escapeHtml((item.status || 'pending').replace('-', ' ')) + '</span></div><div class="admin-teaching-meta">' + escapeHtml(shortDate(item.createdAt)) + ' · ' + escapeHtml(getPublicPreviewLegacy(item)) + ' · ' + escapeHtml(formatVisibilityBadge(item.visibility)) + '</div><p style="margin:8px 0 0;color:var(--owner-text-muted);max-width:60ch">' + escapeHtml((item.message || '').slice(0, 150)) + (item.message && item.message.length > 150 ? '…' : '') + '</p></div><div class="admin-teaching-actions"><button type="button" class="admin-btn-ghost" data-review-view="' + item.id + '">View</button><button type="button" class="admin-btn-ghost" data-review-delete="' + item.id + '">Delete</button></div></div>').join('');
}

function renderMinistryInboxViews(){
  renderPrayerInbox();
  renderTestimonyInbox();
  renderClassReviewInbox();
  renderOwnerInboxBadges();
}

/* ---------------------------------------------------------------
   Unified policy editor. Two backends share one card UI/one save
   button so there is only ever one real place each policy's data
   lives, no matter how many sections embed a card for it:
     - 'terms'/'noRefund' are BOOKING_POLICIES, which is the one that
       was already real (Firestore doc per key in production, same
       localStorage preview as everything else in DEMO_MODE) — see
       loadSchedulingConfig()/saveBookingPolicy() above. Kept as the
       source of truth rather than folding it into the newer,
       preview-only ministry list, so nothing regresses.
     - everything else (prayerTerms, testimonyTerms, reviewTerms,
       generalTerms, givingTerms) is MINISTRY_POLICIES, preview-only
       (persistMinistryDataLocal — this browser only), same as it's
       always been and same as it's labeled in the UI.
   A card embedded in, say, Bookings and a card embedded in the
   central Policies list for the same key read/write the exact same
   object — editing either one is editing the real thing, not a copy.
   --------------------------------------------------------------- */
const BOOKING_BACKED_POLICY_KEYS = ['terms', 'noRefund'];
const POLICY_DEFAULT_TITLES = {
  terms: 'Terms and Conditions', noRefund: 'No Refund Policy',
  prayerTerms: 'Prayer Request Terms', testimonyTerms: 'Testimony Submission Terms',
  reviewTerms: 'Class Review Terms', generalTerms: 'General Terms and Conditions',
  givingTerms: 'Giving Terms and Conditions'
};
// Answers "which system is this under" directly on the card, since
// the central Policies list otherwise shows 7 similarly-named cards
// with no indication of where each one actually appears to a visitor.
const POLICY_LOCATIONS = {
  terms: 'Shown at One-on-One booking checkout.',
  noRefund: 'Shown at both One-on-One booking checkout and Teaching class registration checkout.',
  prayerTerms: 'Shown on the Prayer Request form.',
  testimonyTerms: 'Shown on the Testimony submission form.',
  reviewTerms: 'Shown on the Class Review form.',
  givingTerms: 'Shown on the Give page, before the Cash App button.',
  generalTerms: 'Not currently shown to visitors anywhere — reference text only.'
};
function policyRecord(key){
  const store = BOOKING_BACKED_POLICY_KEYS.includes(key) ? BOOKING_POLICIES : MINISTRY_POLICIES;
  return store[key] || { title: POLICY_DEFAULT_TITLES[key] || key, text: '', lastUpdated: '', active: true };
}
function policyLastUpdatedDisplay(value){
  if(!value) return '';
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  if(!iso) return value; // already a formatted string from older data — show as-is
  const parsed = new Date(iso + 'T00:00:00');
  return isNaN(parsed) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(parsed);
}
function policyCardHtml(key){
  const p = policyRecord(key);
  const dateValue = /^\d{4}-\d{2}-\d{2}$/.test(p.lastUpdated || '') ? p.lastUpdated : '';
  return '<div class="ministry-policy-editor" data-policy-key="' + key + '">' +
    '<div class="ministry-policy-editor-head"><strong>' + escapeHtml(p.title || POLICY_DEFAULT_TITLES[key] || key) + '</strong><label><input type="checkbox" data-policy-active ' + (p.active !== false ? 'checked' : '') + ' /> Active</label></div>' +
    '<p class="admin-hint" style="margin:-4px 0 12px">' + escapeHtml(POLICY_LOCATIONS[key] || '') + '</p>' +
    '<div class="booking-grid"><div class="booking-field"><label>Title</label><input data-policy-title value="' + escapeHtml(p.title || '') + '" /></div><div class="booking-field"><label>Last Updated</label><input data-policy-date type="date" value="' + escapeHtml(dateValue) + '" /></div><div class="booking-field full"><label>Policy Text</label><textarea data-policy-text rows="4">' + escapeHtml(p.text || '') + '</textarea></div></div>' +
    '<button type="button" class="admin-btn-solid" data-policy-save="' + key + '">Save Policy</button><span class="form-status" data-policy-status></span></div>';
}
function renderPolicyCardInto(containerId, key){
  const el = document.getElementById(containerId);
  if(!el) return;
  el.innerHTML = policyCardHtml(key);
}
function renderMinistryPolicySettings(){
  const wrap = document.getElementById('ministryPolicySettings');
  if(!wrap) return;
  const keys = ['terms', 'noRefund', 'prayerTerms', 'testimonyTerms', 'reviewTerms', 'givingTerms', 'generalTerms'];
  wrap.innerHTML = keys.map(key => policyCardHtml(key)).join('');
}

async function saveMinistryPolicy(editorEl){
  const key = editorEl.dataset.policyKey;
  if(!key) return;
  const title = editorEl.querySelector('[data-policy-title]').value.trim();
  const text = editorEl.querySelector('[data-policy-text]').value.trim();
  const lastUpdated = editorEl.querySelector('[data-policy-date]').value || new Date().toISOString().slice(0, 10);
  const active = editorEl.querySelector('[data-policy-active]').checked;
  const data = { title, text, lastUpdated, active };
  const status = editorEl.querySelector('[data-policy-status]');
  if(status) status.textContent = 'Saving…';
  if(BOOKING_BACKED_POLICY_KEYS.includes(key)){
    BOOKING_POLICIES[key] = data;
    if(DEMO_MODE) saveBookingsPreviewToStorage();
    else {
      try { await setDoc(doc(db, 'bookingPolicies', key), data); }
      catch (err) { if(status) status.textContent = 'Could not save that policy.'; return; }
    }
    if(status) status.textContent = SCHED_SAVE_NOTE;
  } else {
    MINISTRY_POLICIES[key] = data;
    persistMinistryDataLocal();
    if(status) status.textContent = 'Saved in preview.';
  }
  // Refresh every other rendered copy of this same card (e.g. the
  // central Policies list and an embedded one in Bookings can both be
  // in the DOM) so none of them show stale values after this save.
  document.querySelectorAll('[data-policy-key="' + key + '"]').forEach(other => {
    if(other !== editorEl) other.outerHTML = policyCardHtml(key);
  });
}

function setMinistryFilter(type, filter){
  if(type === 'prayer') renderPrayerInbox(filter);
  if(type === 'story') renderTestimonyInbox(filter);
  if(type === 'review') renderClassReviewInbox(filter);
}

function openPrayerDetailWindow(itemId){
  const item = PRAYER_REQUESTS.find(p => p.id === itemId);
  if(!item) return;
  const dialog = document.getElementById('prayerDetailDialog');
  const detailFields = document.getElementById('prayerDetailFields');
  if(!dialog || !detailFields) return;
  detailFields.innerHTML = '<div class="form-field full"><label>Name</label><input value="' + escapeHtml(getNameLabel(item, 'Anonymous')) + '" readonly /></div>' +
    '<div class="form-field"><label>Email</label><input value="' + escapeHtml(item.visibility === 'anonymous' ? 'Hidden for anonymous request' : (item.email || 'No email')) + '" readonly /></div>' +
    '<div class="form-field"><label>Phone</label><input value="' + escapeHtml(item.visibility === 'anonymous' ? 'Hidden for anonymous request' : (item.phone || 'No phone')) + '" readonly /></div>' +
    '<div class="form-field"><label>Visibility</label><input value="' + escapeHtml(formatVisibilityBadge(item.visibility)) + '" readonly /></div>' +
    '<div class="form-field"><label>Status</label><input value="' + escapeHtml((item.status || 'new').replace('-', ' ')) + '" readonly /></div>' +
    '<div class="form-field full"><label>Prayer Request</label><textarea readonly>' + escapeHtml(item.message || '') + '</textarea></div>' +
    '<div class="form-field full"><label>Internal Note</label><textarea id="prayerInternalNote">' + escapeHtml(item.notes || '') + '</textarea></div>';
  const saveNoteButton = document.getElementById('savePrayerNoteBtn');
  if(saveNoteButton) saveNoteButton.onclick = async () => {
    item.notes = document.getElementById('prayerInternalNote').value;
    saveNoteButton.disabled = true;
    const result = await saveMinistryRecordEdit('prayerRequests', item);
    saveNoteButton.disabled = false;
    renderMinistryInboxViews();
    document.getElementById('prayerStatusMessage').textContent = result.ok ? 'Internal note saved.' : 'Could not save — please try again.';
  };
  document.getElementById('prayerStatusMessage').textContent = '';
  dialog.dataset.prayerId = item.id;
  dialog.showModal();
}

function visibilitySelectHtml(selectId, current){
  const opts = [['public', 'Public with name'], ['anonymous', 'Public, anonymous'], ['private', 'Private — never published']];
  return '<select id="' + selectId + '">' + opts.map(([v, label]) =>
    '<option value="' + v + '"' + (v === current ? ' selected' : '') + '>' + escapeHtml(label) + '</option>'
  ).join('') + '</select>';
}
function openTestimonyDetailWindow(itemId){
  const item = TESTIMONIALS.find(t => t.id === itemId);
  if(!item) return;
  const dialog = document.getElementById('testimonyDetailDialog');
  const fields = document.getElementById('testimonyDetailFields');
  if(!dialog || !fields) return;
  const videoLine = item.hasVideoPreview
    ? (VIDEO_PREVIEW_URLS[item.id] ? 'Video attached (preview only, this browser session)' : 'Video attached previously — preview expired, re-upload below to preview again')
    : 'No video attached';
  // Publishing a submission marked 'private' is blocked in
  // setTestimonyStatus() unless this is changed first — per ministry
  // policy, private never goes public on its own. Public/anonymous can
  // still be adjusted here too (e.g. the admin and submitter agreed on a
  // different display preference after the fact).
  fields.innerHTML = '<div class="form-field full"><label>Display Name</label><input value="' + escapeHtml(item.visibility === 'anonymous' ? 'Anonymous' : getPublicPreviewLegacy(item)) + '" readonly /></div>' +
    '<div class="form-field"><label>Visibility</label>' + visibilitySelectHtml('testimonyVisibilitySelect', item.visibility) + '</div>' +
    '<div class="form-field"><label>Status</label><input value="' + escapeHtml((item.status || 'pending').replace('-', ' ')) + '" readonly /></div>' +
    '<div class="form-field"><label>Date Shown Publicly</label><input type="date" id="testimonyDateInput" value="' + escapeHtml((item.reviewDate || (item.createdAt || '').slice(0, 10))) + '" /></div>' +
    '<div class="form-field full"><label>Full Testimony</label><textarea readonly>' + escapeHtml(item.message || '') + '</textarea></div>' +
    '<div class="form-field full"><label>Public Display Text</label><textarea id="testimonyPublicDisplayText">' + escapeHtml(item.publicDisplayText || item.message || '') + '</textarea></div>' +
    (DEMO_MODE ? '<div class="form-field full"><label>Video (Preview Only)</label><p class="admin-hint">' + escapeHtml(videoLine) + '</p><input id="testimonyReplaceVideoInput" type="file" accept="video/*" /></div>'
      : '<div class="form-field full"><label>Video</label><p class="admin-hint">No durable video storage is connected yet — see PROJECT-CONTEXT.md.</p></div>');
  document.getElementById('testimonyStatusMessage').textContent = '';
  dialog.dataset.testimonyId = item.id;
  dialog.showModal();
}

function openReviewDetailWindow(itemId){
  const item = CLASS_REVIEWS.find(r => r.id === itemId);
  if(!item) return;
  const dialog = document.getElementById('reviewDetailDialog');
  const fields = document.getElementById('reviewDetailFields');
  if(!dialog || !fields) return;
  fields.innerHTML = '<div class="form-field"><label>Class</label><input value="' + escapeHtml(item.className || 'Class Review') + '" readonly /></div>' +
    '<div class="form-field"><label>Reviewer</label><input value="' + escapeHtml(item.visibility === 'anonymous' ? 'Anonymous' : getPublicPreviewLegacy(item)) + '" readonly /></div>' +
    '<div class="form-field"><label>Visibility</label>' + visibilitySelectHtml('reviewVisibilitySelect', item.visibility) + '</div>' +
    '<div class="form-field"><label>Status</label><input value="' + escapeHtml((item.status || 'pending').replace('-', ' ')) + '" readonly /></div>' +
    '<div class="form-field"><label>Date Shown Publicly</label><input type="date" id="reviewDateInput" value="' + escapeHtml((item.reviewDate || (item.createdAt || '').slice(0, 10))) + '" /></div>' +
    '<div class="form-field full"><label>Review</label><textarea readonly>' + escapeHtml(item.message || '') + '</textarea></div>' +
    '<div class="form-field full"><label>Public Display Text</label><textarea id="reviewPublicDisplayText">' + escapeHtml(item.publicDisplayText || item.message || '') + '</textarea></div>';
  document.getElementById('reviewStatusMessage').textContent = '';
  dialog.dataset.reviewId = item.id;
  dialog.showModal();
}

// Minimal audit trail (see auditLog rules in firestore.rules): write-only,
// nobody — including the admin who made it — can edit or delete an entry
// once written. This covers the highest-value actions for now (booking
// cancel/decline, prayer/testimony/review status changes); extending it
// to every admin action across the app is real, separate follow-up work
// — see PROJECT-CONTEXT.md's Roles and Permissions section.
async function logAdminAction(action, details){
  if(DEMO_MODE || !currentUser) return;
  try {
    await setDoc(doc(collection(db, 'auditLog')), {
      action, details: details || null,
      actorUid: currentUser.uid, actorEmail: currentUser.email || null,
      at: serverTimestamp()
    });
  } catch (err) {
    console.error('[audit] could not record admin action', action, err);
  }
}

async function setPrayerStatus(itemId, nextStatus){
  const item = PRAYER_REQUESTS.find(p => p.id === itemId);
  if(!item) return { ok: true };
  item.status = nextStatus;
  const result = await saveMinistryRecordEdit('prayerRequests', item);
  logAdminAction('prayer-status-change', { itemId, nextStatus });
  renderMinistryInboxViews();
  if(result.ok && document.getElementById('prayerDetailDialog')) document.getElementById('prayerDetailDialog').close();
  return result;
}

// Publishing creates/updates the sanitized public mirror; moving away
// from 'published' removes it — the private source item is never itself
// publicly readable (see firestore.rules). A submission marked 'private'
// can never be published as-is: per ministry policy, that requires the
// owner to explicitly change the visibility first (the select in
// openTestimonyDetailWindow() lets them do exactly that before clicking
// Publish — see the click handler, which updates item.visibility from
// that select before calling this).
async function setTestimonyStatus(itemId, nextStatus){
  const item = TESTIMONIALS.find(t => t.id === itemId);
  if(!item) return { ok: true };
  if(nextStatus === 'published' && item.visibility === 'private'){
    return { ok: false, reason: 'This submission is marked Private — change its visibility above before publishing.' };
  }
  if(nextStatus !== 'published'){
    // Privacy-favoring order: the public copy comes down FIRST, always
    // attempted regardless of what the local item currently thinks its
    // status is (Firestore's delete is a no-op on a doc that's already
    // gone, so this is safe and correct to retry). item.status is only
    // ever changed once that's confirmed — on failure the in-memory item
    // is left exactly as it was, never showing an unsaved status change,
    // and the same action can just be clicked again.
    const mirrorResult = await unpublishPublicMirror('publicTestimonials', itemId);
    if(!mirrorResult.ok){
      renderMinistryInboxViews();
      return { ok: false, reason: "Could not remove the public copy — please try again. Nothing was changed yet." };
    }
    item.status = nextStatus;
    const saveResult = await saveMinistryRecordEdit('testimonials', item);
    logAdminAction('testimony-status-change', { itemId, nextStatus });
    renderMinistryInboxViews();
    if(DEMO_MODE){ renderPublishedTestimonials(); renderPublishedClassReviews(); }
    if(!saveResult.ok) return { ok: false, reason: 'The public copy was removed, but saving the new status failed — please try again.' };
    if(document.getElementById('testimonyDetailDialog')) document.getElementById('testimonyDetailDialog').close();
    return { ok: true };
  }
  item.status = 'published';
  item.publicDisplayText = item.publicDisplayText || item.message;
  const saveResult = await saveMinistryRecordEdit('testimonials', item);
  if(!saveResult.ok) return { ok: false, reason: 'Could not save — please try again.' };
  const mirrorResult = await publishPublicMirror('publicTestimonials', item, 'testimonial');
  logAdminAction('testimony-status-change', { itemId, nextStatus });
  renderMinistryInboxViews();
  if(DEMO_MODE){ renderPublishedTestimonials(); renderPublishedClassReviews(); }
  if(mirrorResult.ok && document.getElementById('testimonyDetailDialog')) document.getElementById('testimonyDetailDialog').close();
  return mirrorResult.ok ? { ok: true } : { ok: false, reason: 'Saved, but the public page could not be updated — please try again.' };
}

async function setReviewStatus(itemId, nextStatus){
  const item = CLASS_REVIEWS.find(r => r.id === itemId);
  if(!item) return { ok: true };
  if(nextStatus === 'published' && item.visibility === 'private'){
    return { ok: false, reason: 'This submission is marked Private — change its visibility above before publishing.' };
  }
  if(nextStatus !== 'published'){
    const mirrorResult = await unpublishPublicMirror('publicClassReviews', itemId);
    if(!mirrorResult.ok){
      renderMinistryInboxViews();
      return { ok: false, reason: "Could not remove the public copy — please try again. Nothing was changed yet." };
    }
    item.status = nextStatus;
    const saveResult = await saveMinistryRecordEdit('classReviews', item);
    logAdminAction('class-review-status-change', { itemId, nextStatus });
    renderMinistryInboxViews();
    if(DEMO_MODE){ renderPublishedTestimonials(); renderPublishedClassReviews(); }
    if(!saveResult.ok) return { ok: false, reason: 'The public copy was removed, but saving the new status failed — please try again.' };
    if(document.getElementById('reviewDetailDialog')) document.getElementById('reviewDetailDialog').close();
    return { ok: true };
  }
  item.status = 'published';
  item.publicDisplayText = item.publicDisplayText || item.message;
  const saveResult = await saveMinistryRecordEdit('classReviews', item);
  if(!saveResult.ok) return { ok: false, reason: 'Could not save — please try again.' };
  const mirrorResult = await publishPublicMirror('publicClassReviews', item, 'review');
  logAdminAction('class-review-status-change', { itemId, nextStatus });
  renderMinistryInboxViews();
  if(DEMO_MODE){ renderPublishedTestimonials(); renderPublishedClassReviews(); }
  if(mirrorResult.ok && document.getElementById('reviewDetailDialog')) document.getElementById('reviewDetailDialog').close();
  return mirrorResult.ok ? { ok: true } : { ok: false, reason: 'Saved, but the public page could not be updated — please try again.' };
}

// Video testimony preview only: the file itself lives in memory for the
// current browser tab (object URL), never in localStorage — a real video
// upload/host is not connected yet. item.hasVideoPreview persists so the
// Owner Portal can still show "video attached" after a reload, even once
// the object URL itself is gone.
const VIDEO_PREVIEW_URLS = {};

// Reads the sanitized public shape (displayName/publicText — see
// sanitizePublicMinistryRecord()) when present, falling back to the
// legacy full-item shape for DEMO_MODE's sample data, which never goes
// through the mirror-collection step. Production items never carry
// hasVideoPreview at all (deliberately excluded from the sanitized
// mirror — no video was ever durably stored, so nothing is shown for
// it), so the video branch below only ever fires for demo/preview data.
function testimonialCardHtml(item){
  const name = item.displayName || publicNameLabel(item);
  const dateLabel = shortDate(item.reviewDate || item.createdAt);
  const title = item.title ? '<h4>' + escapeHtml(item.title) + '</h4>' : '';
  const text = item.publicText || item.publicDisplayText || item.message || '';
  const videoUrl = VIDEO_PREVIEW_URLS[item.id];
  let media = '';
  // A testimony video has never been durably stored (no upload backend
  // yet), so outside the local preview a "video attached" flag can only
  // ever produce the broken "preview expired" box. Production shows the
  // testimony's text only; the record itself is untouched.
  if(item.hasVideoPreview && (videoUrl || DEMO_MODE)){
    media = videoUrl
      ? '<div class="testimony-video-frame" data-video-play="' + item.id + '"><video src="' + escapeHtml(videoUrl) + '" muted playsinline preload="metadata"></video><span class="video-play-overlay">▶</span></div>'
      : '<div class="testimony-video-frame testimony-video-expired"><span class="video-play-overlay">▶</span><p>Video preview only available during this browser session — re-upload to preview again.</p></div>';
  }
  return '<article class="preview-card testimony-card">' + media +
    '<span>' + escapeHtml(name) + ' · ' + escapeHtml(dateLabel) + '</span>' +
    title +
    '<p>' + escapeHtml(text.slice(0, 220)) + '</p>' +
  '</article>';
}

function renderPublishedTestimonials(){
  // Never show simulated content to a real visitor, however it got
  // flipped on (reload, another tab, admin forgot it was active, etc).
  if(ownerSim && ownerSim.isActive()) return;
  const page = document.body.dataset.page;
  if(page !== 'testimonials' && !document.getElementById('publishedTestimonialsSection')) return;
  const section = document.getElementById('publishedTestimonialsSection');
  const list = document.getElementById('publishedTestimonialsList');
  if(!section || !list) return;
  const items = TESTIMONIALS.filter(t => t.status === 'published');
  section.hidden = items.length === 0;
  if(items.length === 0){ list.innerHTML = ''; return; }
  list.innerHTML = items.map(testimonialCardHtml).join('');
}

let classReviewsExpanded = false;
function classReviewCardHtml(item){
  const rating = Number(item.rating) || 0;
  const stars = rating ? '<span class="review-stars" aria-label="' + rating + ' out of 5 stars">' + '★'.repeat(rating) + '☆'.repeat(5 - rating) + '</span>' : '';
  const name = item.displayName || publicNameLabel(item);
  const text = item.publicText || item.publicDisplayText || item.message || '';
  return '<article class="preview-card review-card">' +
    '<span>' + escapeHtml(item.className || 'Class Review') + ' · ' + escapeHtml(shortDate(item.reviewDate || item.createdAt)) + '</span>' +
    '<h4>' + escapeHtml(name) + '</h4>' +
    stars +
    '<p>' + escapeHtml(text.slice(0, 220)) + '</p>' +
  '</article>';
}

function renderPublishedClassReviews(){
  if(ownerSim && ownerSim.isActive()) return; // never show simulated content to a real visitor
  const list = document.getElementById('publishedClassReviewsList');
  const section = document.getElementById('publishedClassReviewsSection');
  if(!list) return;
  const items = CLASS_REVIEWS.filter(r => r.status === 'published');
  if(section) section.hidden = items.length === 0;
  if(items.length === 0){ list.innerHTML = ''; return; }
  const visible = classReviewsExpanded ? items : items.slice(0, 3);
  list.innerHTML = visible.map(classReviewCardHtml).join('');
  const moreWrap = document.getElementById('publishedClassReviewsMore');
  if(moreWrap){
    moreWrap.innerHTML = (!classReviewsExpanded && items.length > 3)
      ? '<button type="button" class="btn" id="viewMoreClassReviews">View More Reviews</button>' : '';
  }
}
document.addEventListener('click', event => {
  if(event.target.closest('#viewMoreClassReviews')){
    classReviewsExpanded = true;
    renderPublishedClassReviews();
  }
  const videoFrame = event.target.closest('[data-video-play]');
  if(videoFrame){
    const video = videoFrame.querySelector('video');
    if(video){
      video.controls = true;
      video.muted = false;
      video.play();
      videoFrame.querySelector('.video-play-overlay')?.remove();
    }
  }
});

function ensurePublicMinistrySections(){
  if(document.body.dataset.page === 'testimonials'){
    const hasSection = document.getElementById('publishedTestimonialsSection');
    if(!hasSection){
      const anchor = document.querySelector('section.on-light-section');
      const html = '<section class="on-light-section" id="publishedTestimonialsSection" style="padding-top:0"><div class="section-inner"><div class="eyebrow reveal" style="margin-bottom:24px">Published Stories</div><div class="preview-cards reveal" id="publishedTestimonialsList"></div></div></section>';
      if(anchor) anchor.insertAdjacentHTML('afterend', html); else document.body.insertAdjacentHTML('beforeend', html);
    }
  }
  const reviewSection = document.getElementById('publishedClassReviewsSection');
  if(!reviewSection && document.body.dataset.page === 'teachings'){
    const target = document.getElementById('teachingLibrary');
    const html = '<section class="class-reviews-section tx-reviews" id="publishedClassReviewsSection"><div class="section-inner"><div class="eyebrow reveal" style="margin-bottom:24px">Class Reviews</div><div class="preview-cards reveal" id="publishedClassReviewsList"></div><div style="margin-top:24px;text-align:center" id="publishedClassReviewsMore"></div></div></section>';
    if(target) target.insertAdjacentHTML('afterend', html); else document.body.insertAdjacentHTML('beforeend', html);
  }
  if(!document.getElementById('openClassReviewFromTestimonial')){
    const testimonialArea = document.querySelector('section.on-light-section:last-of-type .reveal');
    if(testimonialArea && document.body.dataset.page === 'testimonials'){
      testimonialArea.insertAdjacentHTML('beforeend', '<button class="text-link secondary-cta-link" id="openClassReviewFromTestimonial" type="button" style="color:var(--ink-muted);border-color:var(--line-light)">Leave A Class Review →</button>');
    }
  }
}

// Guards each form independently against a second overlapping submit —
// disabling the submit button already stops a second click, but this
// also covers Enter-to-submit and any other path back into the same
// handler while the first write is still in flight, without dropping or
// silently ignoring the second attempt (it just has to wait its turn:
// checked at the very top, before anything else runs).
const ministrySubmitInFlight = { prayer: false, testimony: false, review: false };

function bindMinistryFormDialogEvents(){
  // No durable media storage exists yet (see PROJECT-CONTEXT.md) — the
  // field only ever produced an object URL that dies with the browser
  // tab, so on the real production domain it's disabled outright with a
  // clear "coming soon" explanation rather than left up and silently
  // discarding whatever a visitor attaches. DEMO_MODE keeps showing the
  // in-session preview, clearly labeled as such, for evaluation purposes.
  const storyMediaInput = document.getElementById('storyMedia');
  const storyMediaHint = document.getElementById('storyMediaHint');
  if(storyMediaInput && !DEMO_MODE){
    storyMediaInput.disabled = true;
    storyMediaInput.value = '';
    if(storyMediaHint) storyMediaHint.textContent = 'Photo and video attachments are coming soon — not available yet. Use the video link field below, or mention it in your testimony.';
  }

  const reviewRatingGroup = document.getElementById('reviewRatingGroup');
  const reviewRatingHint = document.getElementById('reviewRatingHint');
  const clearReviewRating = document.getElementById('clearReviewRating');
  const updateReviewRatingState = () => {
    if(!reviewRatingGroup) return;
    const selected = reviewRatingGroup.querySelector('input[name="rating"]:checked');
    if(reviewRatingHint){
      reviewRatingHint.textContent = selected
        ? selected.value + ' out of 5 stars selected'
        : 'Optional — select a star rating';
    }
    if(clearReviewRating) clearReviewRating.hidden = !selected;
  };
  if(reviewRatingGroup){
    reviewRatingGroup.addEventListener('change', updateReviewRatingState);
    clearReviewRating?.addEventListener('click', () => {
      const selected = reviewRatingGroup.querySelector('input[name="rating"]:checked');
      if(selected) selected.checked = false;
      updateReviewRatingState();
      reviewRatingGroup.querySelector('input[name="rating"][value="1"]')?.focus();
    });
    document.getElementById('classReviewForm')?.addEventListener('reset', () => {
      setTimeout(updateReviewRatingState, 0);
    });
    updateReviewRatingState();
  }
  if(document.getElementById('prayerRequestForm')) {
    document.getElementById('prayerRequestForm').addEventListener('submit', async event => {
      event.preventDefault();
      if(ministrySubmitInFlight.prayer) return;
      const form = event.currentTarget;
      const formData = new FormData(form);
      const status = document.getElementById('prayerFormStatus');
      const request = {
        id: 'prayer-' + Date.now().toString(36),
        uid: currentUser ? currentUser.uid : null,
        firstName: String(formData.get('firstName') || '').trim(),
        lastName: String(formData.get('lastName') || '').trim(),
        email: String(formData.get('email') || '').trim(),
        phone: String(formData.get('phone') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        visibility: 'private',
        status: 'new',
        notes: '',
        createdAt: new Date().toISOString()
      };
      if(!request.message || !formData.get('terms')){
        status.textContent = 'Please complete the form and agree to the terms.';
        return;
      }
      ministrySubmitInFlight.prayer = true;
      const submitBtn = form.querySelector('[type="submit"]');
      if(submitBtn) submitBtn.disabled = true;
      status.textContent = 'Sending…';
      const result = await submitMinistryRecord('prayerRequests', PRAYER_REQUESTS, request);
      ministrySubmitInFlight.prayer = false;
      if(submitBtn) submitBtn.disabled = false;
      if(!result.ok){
        // Form data is left exactly as the visitor typed it — no reset,
        // no close, nothing implying this succeeded.
        status.textContent = "We couldn't securely send your submission. Please try again.";
        return;
      }
      if(DEMO_MODE) renderMinistryInboxViews();
      else if(currentUser) await loadMemberOwnSubmissions();
      form.reset();
      status.textContent = 'We received your prayer request and we are praying for you.';
      const dialog = document.getElementById('prayerRequestDialog');
      if(dialog) setTimeout(() => dialog.close(), 1200);
    });
  }

  if(document.getElementById('testimonyForm')) {
    document.getElementById('testimonyForm').addEventListener('submit', async event => {
      event.preventDefault();
      if(ministrySubmitInFlight.testimony) return;
      const form = event.currentTarget;
      const formData = new FormData(form);
      const status = document.getElementById('formStatus');
      const item = {
        id: 'story-' + Date.now().toString(36),
        uid: currentUser ? currentUser.uid : null,
        firstName: String(formData.get('firstName') || '').trim(),
        lastName: String(formData.get('lastName') || '').trim(),
        email: String(formData.get('email') || '').trim(),
        phone: String(formData.get('phone') || '').trim(),
        title: String(formData.get('title') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        visibility: ['public', 'anonymous', 'private'].includes(formData.get('visibility')) ? formData.get('visibility') : 'private',
        status: 'pending',
        publicDisplayText: '',
        hasVideoPreview: false,
        createdAt: new Date().toISOString()
      };
      // Exactly one consent checkbox is presented on this form
      // ("permission") — checking it is required, full stop, not
      // interchangeable with some other checkbox the form doesn't
      // actually have.
      if(!item.message || !formData.get('permission')){
        status.textContent = 'Please complete the form and agree to the terms.';
        return;
      }
      // Media uploads have no durable backend yet (see PROJECT-CONTEXT.md)
      // — DEMO_MODE may still show the in-session preview for evaluation
      // purposes, but production never claims a video was "attached"
      // when the object URL dies with this browser tab.
      if(DEMO_MODE){
        const mediaFile = formData.get('media');
        if(mediaFile && mediaFile instanceof File && mediaFile.type.startsWith('video/') && mediaFile.size > 0){
          VIDEO_PREVIEW_URLS[item.id] = URL.createObjectURL(mediaFile);
          item.hasVideoPreview = true;
        }
      }
      ministrySubmitInFlight.testimony = true;
      const submitBtn = form.querySelector('[type="submit"]');
      if(submitBtn) submitBtn.disabled = true;
      status.textContent = 'Sending…';
      const result = await submitMinistryRecord('testimonials', TESTIMONIALS, item);
      ministrySubmitInFlight.testimony = false;
      if(submitBtn) submitBtn.disabled = false;
      if(!result.ok){
        status.textContent = "We couldn't securely send your submission. Please try again.";
        return;
      }
      if(DEMO_MODE){ renderMinistryInboxViews(); renderPublishedTestimonials(); }
      else if(currentUser) await loadMemberOwnSubmissions();
      form.reset();
      status.textContent = 'Thank you for sharing your testimony.';
      const dialog = document.getElementById('storyDialog');
      if(dialog) setTimeout(() => dialog.close(), 1200);
    });
  }

  if(document.getElementById('classReviewForm')) {
    document.getElementById('classReviewForm').addEventListener('submit', async event => {
      event.preventDefault();
      if(ministrySubmitInFlight.review) return;
      const form = event.currentTarget;
      const formData = new FormData(form);
      const status = document.getElementById('classReviewFormStatus');
      const item = {
        id: 'review-' + Date.now().toString(36),
        className: String(formData.get('className') || 'Other / type class name').trim(),
        firstName: String(formData.get('firstName') || '').trim(),
        lastName: String(formData.get('lastName') || '').trim(),
        email: String(formData.get('email') || '').trim(),
        phone: String(formData.get('phone') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        visibility: ['public', 'anonymous', 'private'].includes(formData.get('visibility')) ? formData.get('visibility') : 'private',
        status: 'pending',
        publicDisplayText: '',
        rating: String(formData.get('rating') || ''),
        recommendation: String(formData.get('recommendation') || ''),
        createdAt: new Date().toISOString()
      };
      if(!item.message || !formData.get('terms')){
        status.textContent = 'Please complete the form and agree to the review terms.';
        return;
      }
      ministrySubmitInFlight.review = true;
      const submitBtn = form.querySelector('[type="submit"]');
      if(submitBtn) submitBtn.disabled = true;
      status.textContent = 'Sending…';
      const result = await submitMinistryRecord('classReviews', CLASS_REVIEWS, item);
      ministrySubmitInFlight.review = false;
      if(submitBtn) submitBtn.disabled = false;
      if(!result.ok){
        status.textContent = "We couldn't securely send your submission. Please try again.";
        return;
      }
      if(DEMO_MODE){ renderMinistryInboxViews(); renderPublishedClassReviews(); }
      form.reset();
      status.textContent = 'Thank you for sharing your class review.';
      const dialog = document.getElementById('classReviewDialog');
      if(dialog) setTimeout(() => dialog.close(), 1200);
    });
  }

  document.addEventListener('click', event => {
    const prayerView = event.target.closest('[data-prayer-view]');
    if(prayerView){ openPrayerDetailWindow(prayerView.dataset.prayerView); return; }
    const testimonyView = event.target.closest('[data-testimony-view]');
    if(testimonyView){ openTestimonyDetailWindow(testimonyView.dataset.testimonyView); return; }
    const reviewView = event.target.closest('[data-review-view]');
    if(reviewView){ openReviewDetailWindow(reviewView.dataset.reviewView); return; }
    const prayerFilterBtn = event.target.closest('[data-prayer-filter]');
    if(prayerFilterBtn){
      document.querySelectorAll('[data-prayer-filter]').forEach(btn => btn.classList.toggle('active', btn === prayerFilterBtn));
      setMinistryFilter('prayer', prayerFilterBtn.dataset.prayerFilter);
    }
    const storyFilterBtn = event.target.closest('[data-story-filter]');
    if(storyFilterBtn){
      document.querySelectorAll('[data-story-filter]').forEach(btn => btn.classList.toggle('active', btn === storyFilterBtn));
      setMinistryFilter('story', storyFilterBtn.dataset.storyFilter);
    }
    const reviewFilterBtn = event.target.closest('[data-review-filter]');
    if(reviewFilterBtn){
      document.querySelectorAll('[data-review-filter]').forEach(btn => btn.classList.toggle('active', btn === reviewFilterBtn));
      setMinistryFilter('review', reviewFilterBtn.dataset.reviewFilter);
    }
    if(event.target.closest('[data-open-prayer-form]')){
      document.getElementById('prayerRequestDialog').showModal();
    }
    const classReviewOpenBtn = event.target.closest('[data-open-class-review-form]');
    if(classReviewOpenBtn){
      // Opened from a specific class's own page (teaching-detail.html) —
      // pre-select the matching option in the fixed class list so the
      // review is associated with the right class without the visitor
      // having to find it themselves. Falls back to the generic "Other"
      // option if this class isn't one of the ones listed there yet
      // (the class list itself is still a fixed set, not dynamic — see
      // PROJECT-CONTEXT.md's "final class structure" note).
      const classTitle = classReviewOpenBtn.dataset.reviewClassTitle;
      const classSelect = document.getElementById('reviewClassName');
      if(classTitle && classSelect){
        const match = Array.from(classSelect.options).find(o => o.value.toLowerCase() === classTitle.toLowerCase());
        classSelect.value = match ? match.value : classSelect.options[classSelect.options.length - 1].value;
      }
      document.getElementById('classReviewDialog').showModal();
    }
  });
}

function setupPublicFormButtons(){
  const buttonTargets = [
    { page: 'prayer', buttonId: 'prayerOpenRequest', action: 'prayer' },
    { page: 'connect', buttonId: 'connectOpenPrayer', action: 'prayer' },
    { page: 'testimonials', buttonId: 'openClassReviewFromTestimonial', action: 'classReview' },
    { page: 'teachings', buttonId: 'openClassReviewFromTeachings', action: 'classReview' }
  ];
  buttonTargets.forEach(({ buttonId, action }) => {
    // Matched on element existence alone — each id only exists on the
    // page(s) that render it, so a page-name check here was one more
    // way this could silently fail to wire up.
    const btn = document.getElementById(buttonId);
    if(!btn) return;
    btn.addEventListener('click', () => {
      const dialog = action === 'prayer' ? document.getElementById('prayerRequestDialog') : document.getElementById('classReviewDialog');
      console.log(action === 'prayer' ? 'Prayer request form opened' : 'Class review form opened');
      if(dialog) dialog.showModal();
    });
  });
  if(document.body.dataset.page === 'connect'){
    const prayerButton = document.getElementById('connectOpenPrayer');
    if(prayerButton) prayerButton.addEventListener('click', () => document.getElementById('prayerRequestDialog').showModal());
  }
}

function addMinistryDialogs(){
  document.body.insertAdjacentHTML('beforeend', `
    <dialog class="story-dialog prayer-simple-dialog" id="prayerRequestDialog" aria-labelledby="prayerRequestTitle">
      <div class="dialog-head"><div><h3 id="prayerRequestTitle">Prayer Request</h3></div><button class="dialog-close" id="closePrayerRequestDialog" type="button" aria-label="Close prayer form">×</button></div>
      <div class="dialog-body">
        <p class="dialog-intro">Share your prayer request below. We are honored to pray with you.</p>
        <form id="prayerRequestForm">
          <div class="story-form-grid">
            <div class="form-field full"><textarea id="prayerMessage" name="message" rows="6" class="prayer-message-box" placeholder="Type your prayer request here..." required></textarea></div>
            <details class="prayer-optional-fields" style="grid-column:1/-1">
              <summary>Add your name or email (optional)</summary>
              <div class="story-form-grid" style="margin-top:14px">
                <div class="form-field"><label for="prayerFirstName">First Name</label><input id="prayerFirstName" name="firstName" type="text" placeholder="First name" /></div>
                <div class="form-field"><label for="prayerLastName">Last Name</label><input id="prayerLastName" name="lastName" type="text" placeholder="Last name" /></div>
                <div class="form-field"><label for="prayerEmail">Email</label><input id="prayerEmail" name="email" type="email" placeholder="Email address" /></div>
                <div class="form-field"><label for="prayerPhone">Phone</label><input id="prayerPhone" name="phone" type="tel" placeholder="Phone optional" /></div>
              </div>
            </details>
            <div class="form-field full"><label class="permission-label"><input name="terms" type="checkbox" required /><span>I agree to the Prayer Request Terms. <a class="text-link" href="#" id="prayerTermsLink" type="button">Read Terms &amp; Conditions</a></span></label></div>
          </div>
          <div class="form-actions"><button class="btn fill" type="submit">Send Prayer Request</button><div class="form-status" id="prayerFormStatus" role="status" aria-live="polite"></div></div>
        </form>
      </div>
    </dialog>

    <dialog class="story-dialog" id="classReviewDialog" aria-labelledby="classReviewTitle">
      <div class="dialog-head"><div><div class="kicker" style="margin-bottom:0">Class Review</div><h3 id="classReviewTitle">Leave A Class Review</h3></div><button class="dialog-close" id="closeClassReviewDialog" type="button" aria-label="Close class review form">×</button></div>
      <div class="dialog-body">
        <p class="dialog-intro">Your review will be sent to the ministry team for review before anything is shared publicly.</p>
        <form id="classReviewForm">
          <div class="story-form-grid">
            <div class="form-field"><label for="reviewClassName">Select Class</label><select id="reviewClassName" name="className"><option value="Discernment">Discernment</option><option value="The Prophetic">The Prophetic</option><option value="Hearing the Voice of God">Hearing the Voice of God</option><option value="Spiritual Warfare">Spiritual Warfare</option><option value="Identity in Christ">Identity in Christ</option><option value="Other / type class name">Other / type class name</option></select></div>
            <div class="form-field"><label for="reviewFirstName">Reviewer First Name</label><input id="reviewFirstName" name="firstName" type="text" placeholder="First name" required /></div>
            <div class="form-field"><label for="reviewLastName">Reviewer Last Name</label><input id="reviewLastName" name="lastName" type="text" placeholder="Last name" required /></div>
            <div class="form-field"><label for="reviewEmail">Email</label><input id="reviewEmail" name="email" type="email" placeholder="Email address" required /></div>
            <div class="form-field"><label for="reviewPhone">Phone</label><input id="reviewPhone" name="phone" type="tel" placeholder="Phone optional" /></div>
            <fieldset class="form-field star-rating-field">
              <legend>Rating</legend>
              <div class="star-rating-row">
                <div class="star-rating" id="reviewRatingGroup" aria-describedby="reviewRatingHint">
                  <input id="reviewRating5" name="rating" type="radio" value="5" /><label for="reviewRating5" aria-label="5 stars"><span aria-hidden="true">★</span></label>
                  <input id="reviewRating4" name="rating" type="radio" value="4" /><label for="reviewRating4" aria-label="4 stars"><span aria-hidden="true">★</span></label>
                  <input id="reviewRating3" name="rating" type="radio" value="3" /><label for="reviewRating3" aria-label="3 stars"><span aria-hidden="true">★</span></label>
                  <input id="reviewRating2" name="rating" type="radio" value="2" /><label for="reviewRating2" aria-label="2 stars"><span aria-hidden="true">★</span></label>
                  <input id="reviewRating1" name="rating" type="radio" value="1" /><label for="reviewRating1" aria-label="1 star"><span aria-hidden="true">★</span></label>
                </div>
                <button class="star-rating-clear" id="clearReviewRating" type="button" hidden>Clear</button>
              </div>
              <span class="star-rating-hint" id="reviewRatingHint" aria-live="polite">Optional — select a star rating</span>
            </fieldset>
            <div class="form-field"><label for="reviewRecommendation">Would You Recommend?</label><select id="reviewRecommendation" name="recommendation"><option value="">Optional</option><option>Yes</option><option>No</option><option>Maybe</option></select></div>
            <div class="form-field full"><label for="reviewMessage">Review Message</label><textarea id="reviewMessage" name="message" rows="6" placeholder="What changed for you?" required></textarea></div>
            <div class="form-field full">
              <div class="consent-card" role="radiogroup" aria-label="Visibility and consent">
                <div class="consent-card-title">Visibility &amp; Consent</div>
                <label class="consent-option">
                  <input type="radio" name="visibility" value="public" checked />
                  <span><strong>Public</strong><small>May be reviewed and published publicly with your identity.</small></span>
                </label>
                <label class="consent-option">
                  <input type="radio" name="visibility" value="anonymous" />
                  <span><strong>Anonymous</strong><small>May be reviewed and published publicly without identifying information.</small></span>
                </label>
                <label class="consent-option">
                  <input type="radio" name="visibility" value="private" />
                  <span><strong>Private</strong><small>Visible to authorized ministry staff only and never displayed publicly.</small></span>
                </label>
                <label class="consent-option consent-terms">
                  <input name="terms" type="checkbox" required />
                  <span>I agree to the Review Submission Terms — nothing publishes automatically.</span>
                </label>
              </div>
            </div>
          </div>
          <div class="form-actions"><button class="btn fill" type="submit">Submit Review</button><div class="form-status" id="classReviewFormStatus" role="status" aria-live="polite"></div></div>
        </form>
      </div>
    </dialog>

    <dialog class="booking-dialog ministry-detail-dialog" id="prayerDetailDialog" aria-labelledby="prayerDetailTitle" style="max-width:640px">
      <div class="dialog-head"><div><div class="kicker" style="margin-bottom:0">Prayer Request</div><h3 id="prayerDetailTitle">View Request</h3></div><button class="dialog-close" id="closePrayerDetailDialog" type="button" aria-label="Close prayer detail">×</button></div>
      <div class="dialog-body">
        <div class="story-form-grid" id="prayerDetailFields"></div>
        <div class="form-actions" style="margin-top:16px"><button class="admin-btn-solid" type="button" data-prayer-status="in-progress">Mark As In Progress</button><button class="admin-btn-solid" type="button" data-prayer-status="completed">Mark As Completed</button><button class="admin-btn-ghost" type="button" data-prayer-status="archived">Archive</button><button class="admin-btn-ghost" type="button" id="savePrayerNoteBtn">Save Note</button></div>
        <div class="form-status" id="prayerStatusMessage" role="status" aria-live="polite"></div>
      </div>
    </dialog>

    <dialog class="booking-dialog ministry-detail-dialog" id="testimonyDetailDialog" aria-labelledby="testimonyDetailTitle" style="max-width:640px">
      <div class="dialog-head"><div><div class="kicker" style="margin-bottom:0">Testimony</div><h3 id="testimonyDetailTitle">Review Submission</h3></div><button class="dialog-close" id="closeTestimonyDetailDialog" type="button" aria-label="Close testimony detail">×</button></div>
      <div class="dialog-body"><div class="story-form-grid" id="testimonyDetailFields"></div><div class="form-actions" style="margin-top:16px"><button class="admin-btn-solid" type="button" data-testimony-status="published">Publish to Website</button><button class="admin-btn-ghost" type="button" data-testimony-status="published" data-force-anonymous="1">Publish Anonymously</button><button class="admin-btn-ghost" type="button" data-testimony-status="private">Keep Private</button><button class="admin-btn-ghost" type="button" data-testimony-status="archived">Archive</button><button class="admin-btn-ghost" type="button" data-testimony-status="pending">Set Pending</button></div><div class="form-status" id="testimonyStatusMessage"></div></div>
    </dialog>

    <dialog class="booking-dialog ministry-detail-dialog" id="reviewDetailDialog" aria-labelledby="reviewDetailTitle" style="max-width:640px">
      <div class="dialog-head"><div><div class="kicker" style="margin-bottom:0">Class Review</div><h3 id="reviewDetailTitle">Review Submission</h3></div><button class="dialog-close" id="closeReviewDetailDialog" type="button" aria-label="Close review detail">×</button></div>
      <div class="dialog-body"><div class="story-form-grid" id="reviewDetailFields"></div><div class="form-actions" style="margin-top:16px"><button class="admin-btn-solid" type="button" data-review-status="published">Publish to Website</button><button class="admin-btn-ghost" type="button" data-review-status="published" data-force-anonymous="1">Publish Anonymously</button><button class="admin-btn-ghost" type="button" data-review-status="private">Keep Private</button><button class="admin-btn-ghost" type="button" data-review-status="archived">Archive</button><button class="admin-btn-ghost" type="button" data-review-status="pending">Set Pending</button></div><div class="form-status" id="reviewStatusMessage"></div></div>
    </dialog>
  `);

  const prayerTermsLink = document.getElementById('prayerTermsLink');
  if(prayerTermsLink) prayerTermsLink.addEventListener('click', (event) => {
    event.preventDefault();
    openPolicyView('prayerTerms');
  });

  const testimonyTermsLink = document.getElementById('testimonyTermsLink');
  if(testimonyTermsLink) testimonyTermsLink.addEventListener('click', (event) => {
    event.preventDefault();
    openPolicyView('testimonyTerms');
  });

  document.getElementById('closePrayerRequestDialog')?.addEventListener('click', () => document.getElementById('prayerRequestDialog').close());
  document.getElementById('closeClassReviewDialog')?.addEventListener('click', () => document.getElementById('classReviewDialog').close());
  document.getElementById('closePrayerDetailDialog')?.addEventListener('click', () => document.getElementById('prayerDetailDialog').close());
  document.getElementById('closeTestimonyDetailDialog')?.addEventListener('click', () => document.getElementById('testimonyDetailDialog').close());
  document.getElementById('closeReviewDetailDialog')?.addEventListener('click', () => document.getElementById('reviewDetailDialog').close());

  document.addEventListener('click', async event => {
    const policySave = event.target.closest('[data-policy-save]');
    if(policySave){
      const editorEl = policySave.closest('.ministry-policy-editor');
      if(editorEl) saveMinistryPolicy(editorEl);
      return;
    }
    const prayerDelete = event.target.closest('[data-prayer-delete]');
    if(prayerDelete){
      const removedId = prayerDelete.dataset.prayerDelete;
      PRAYER_REQUESTS = PRAYER_REQUESTS.filter(item => item.id !== removedId);
      persistMinistryDataLocal();
      if(!DEMO_MODE){
        try { await deleteDoc(doc(db, 'prayerRequests', removedId)); }
        catch (err) { console.error('[ministry] could not delete prayer request', err.code || err); }
      }
      renderMinistryInboxViews();
      return;
    }
    const testimonyDelete = event.target.closest('[data-testimony-delete]');
    if(testimonyDelete){
      const removedId = testimonyDelete.dataset.testimonyDelete;
      // Mirror first, always attempted regardless of the source's current
      // status (deleting a doc that was never published, or whose mirror
      // is already gone, is a harmless no-op in Firestore — this makes a
      // retry after a partial failure safe). The source is only ever
      // removed once that's confirmed gone, so a failure here can never
      // orphan a public mirror with no private record left to retry from.
      if(!DEMO_MODE){
        const mirrorResult = await unpublishPublicMirror('publicTestimonials', removedId);
        if(!mirrorResult.ok){
          alert("Could not remove this testimony's public copy — nothing was deleted. Please try again.");
          return;
        }
        try { await deleteDoc(doc(db, 'testimonials', removedId)); }
        catch (err) { console.error('[ministry] could not delete testimonial', err.code || err); alert('Could not delete this testimony — please try again.'); return; }
      }
      TESTIMONIALS = TESTIMONIALS.filter(item => item.id !== removedId);
      persistMinistryDataLocal();
      renderMinistryInboxViews();
      if(DEMO_MODE) renderPublishedTestimonials();
      return;
    }
    const reviewDelete = event.target.closest('[data-review-delete]');
    if(reviewDelete){
      const removedId = reviewDelete.dataset.reviewDelete;
      if(!DEMO_MODE){
        const mirrorResult = await unpublishPublicMirror('publicClassReviews', removedId);
        if(!mirrorResult.ok){
          alert("Could not remove this review's public copy — nothing was deleted. Please try again.");
          return;
        }
        try { await deleteDoc(doc(db, 'classReviews', removedId)); }
        catch (err) { console.error('[ministry] could not delete class review', err.code || err); alert('Could not delete this review — please try again.'); return; }
      }
      CLASS_REVIEWS = CLASS_REVIEWS.filter(item => item.id !== removedId);
      persistMinistryDataLocal();
      renderMinistryInboxViews();
      if(DEMO_MODE) renderPublishedClassReviews();
      return;
    }
    const prayerStatusBtn = event.target.closest('[data-prayer-status]');
    if(prayerStatusBtn){
      const id = document.getElementById('prayerDetailDialog').dataset.prayerId;
      const result = await setPrayerStatus(id, prayerStatusBtn.dataset.prayerStatus);
      document.getElementById('prayerStatusMessage').textContent = result.ok ? 'Status updated.' : (result.reason || 'Could not save — please try again.');
    }
    const testimonyStatusBtn = event.target.closest('[data-testimony-status]');
    if(testimonyStatusBtn){
      const id = document.getElementById('testimonyDetailDialog').dataset.testimonyId;
      const item = TESTIMONIALS.find(t => t.id === id);
      const visSelect = document.getElementById('testimonyVisibilitySelect');
      // "Publish Anonymously" is a one-click shortcut for "set visibility
      // to anonymous, then publish" — updates the select too, so what's
      // shown matches what's about to be saved.
      if(testimonyStatusBtn.dataset.forceAnonymous && visSelect) visSelect.value = 'anonymous';
      if(item){
        item.publicDisplayText = document.getElementById('testimonyPublicDisplayText')?.value || item.publicDisplayText || item.message || '';
        item.reviewDate = document.getElementById('testimonyDateInput')?.value || item.reviewDate;
        if(visSelect) item.visibility = visSelect.value;
      }
      const result = await setTestimonyStatus(id, testimonyStatusBtn.dataset.testimonyStatus);
      document.getElementById('testimonyStatusMessage').textContent = result.ok ? 'Status updated.' : (result.reason || 'Could not save — please try again.');
    }
    const reviewStatusBtn = event.target.closest('[data-review-status]');
    if(reviewStatusBtn){
      const id = document.getElementById('reviewDetailDialog').dataset.reviewId;
      const item = CLASS_REVIEWS.find(r => r.id === id);
      const visSelect = document.getElementById('reviewVisibilitySelect');
      if(reviewStatusBtn.dataset.forceAnonymous && visSelect) visSelect.value = 'anonymous';
      if(item){
        item.publicDisplayText = document.getElementById('reviewPublicDisplayText')?.value || item.publicDisplayText || item.message || '';
        item.reviewDate = document.getElementById('reviewDateInput')?.value || item.reviewDate;
        if(visSelect) item.visibility = visSelect.value;
      }
      const result = await setReviewStatus(id, reviewStatusBtn.dataset.reviewStatus);
      document.getElementById('reviewStatusMessage').textContent = result.ok ? 'Status updated.' : (result.reason || 'Could not save — please try again.');
    }
  });
  document.addEventListener('change', event => {
    if(event.target.id !== 'testimonyReplaceVideoInput' || !DEMO_MODE) return;
    const file = event.target.files && event.target.files[0];
    if(!file || !file.type.startsWith('video/')) return;
    const id = document.getElementById('testimonyDetailDialog').dataset.testimonyId;
    const item = TESTIMONIALS.find(t => t.id === id);
    if(!item) return;
    VIDEO_PREVIEW_URLS[item.id] = URL.createObjectURL(file);
    item.hasVideoPreview = true;
    persistMinistryDataLocal();
    document.getElementById('testimonyStatusMessage').textContent = 'Video preview replaced for this browser session.';
    renderPublishedTestimonials();
  });
}

if(openStoryForm) openStoryForm.addEventListener('click', () => { console.log('Testimony form opened'); storyDialog.showModal(); });
document.addEventListener('click', event => {
  if(event.target.closest('[data-open-story-form]')) storyDialog?.showModal();
});
if(closeStoryForm) closeStoryForm.addEventListener('click', () => storyDialog.close());
if(storyDialog) storyDialog.addEventListener('click', event => {
  if(event.target === storyDialog) storyDialog.close();
});
if(storyDialog) storyDialog.addEventListener('close', () => { if(formStatus) formStatus.textContent = ''; });
// Each step runs in its own try/catch: a problem in one (e.g. a
// preview-mode render) must never stop the public Prayer/Testimony/
// Class Review buttons further down from getting wired up.
// ensurePublicMinistrySections() must run BEFORE setupPublicFormButtons()
// — it's what actually inserts the "Leave A Class Review" button on the
// Testimonials/Teachings pages, and a listener can't attach to a button
// that isn't in the DOM yet.
try { addMinistryDialogs(); } catch (err) { console.error('addMinistryDialogs failed', err); }
try { initOwnerInboxNavigation(); } catch (err) { console.error('initOwnerInboxNavigation failed', err); }
try { bindMinistryFormDialogEvents(); } catch (err) { console.error('bindMinistryFormDialogEvents failed', err); }
try { ensurePublicMinistrySections(); } catch (err) { console.error('ensurePublicMinistrySections failed', err); }
try { setupPublicFormButtons(); } catch (err) { console.error('setupPublicFormButtons failed', err); }
try { renderMinistryInboxViews(); } catch (err) { console.error('renderMinistryInboxViews failed', err); }
try { renderPublishedTestimonials(); } catch (err) { console.error('renderPublishedTestimonials failed', err); }
try { renderPublishedClassReviews(); } catch (err) { console.error('renderPublishedClassReviews failed', err); }
// Production starts both arrays with the example cards (see their
// declaration above) — this fetches the real published testimonials/
// reviews and re-renders, replacing the examples only once real ones
// exist. Demo mode already has its sample data synchronously, so this
// is a no-op there (loadPublishedMinistryContent() returns immediately).
if(!DEMO_MODE){
  loadPublishedMinistryContent().then(() => {
    try { renderPublishedTestimonials(); } catch (err) { console.error('renderPublishedTestimonials failed', err); }
    try { renderPublishedClassReviews(); } catch (err) { console.error('renderPublishedClassReviews failed', err); }
  });
}
// Night of Prayer card: render once immediately (correctly shows the
// neutral "announced soon" message, since NIGHT_OF_PRAYER starts unset)
// so the homepage is never blank, then again once the real config loads.
try { renderNightOfPrayerCard(); } catch (err) { console.error('renderNightOfPrayerCard failed', err); }
if(!DEMO_MODE){
  loadNightOfPrayerConfig().then(() => {
    try { renderNightOfPrayerCard(); } catch (err) { console.error('renderNightOfPrayerCard failed', err); }
  });
}

/* ---------------------------------------------------------------
   Helpers
   --------------------------------------------------------------- */
function escapeHtml(str){
  return String(str).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

/* ---------------------------------------------------------------
   Confirmation IDs + notification log — shared by class
   registrations and one-on-one bookings. Short, branded, readable
   codes (UA-<PREFIX>-<4 chars>) stored on the record itself, not
   derived from name/email, so they work as a real lookup key. The
   notification log is a simulated preview of what an email/SMS
   provider would report back — nothing here sends a real message;
   see pushConfirmationNotifications below for the "Preview Mode"
   framing shown next to every entry.
   --------------------------------------------------------------- */
function generateConfirmationId(prefix){
  let code = '';
  for(let i = 0; i < 4; i++) code += CONFIRMATION_ID_CHARS[Math.floor(Math.random() * CONFIRMATION_ID_CHARS.length)];
  return 'UA-' + prefix + '-' + code;
}
// Shown on the confirmation ticket itself. No real payment processor is
// connected yet (see the disabled card-demo fieldset above every
// checkout form), so a price > 0 is honestly "pending" rather than
// "confirmed" here — matches what the Owner Portal shows for the same
// record (classRegPaymentStatus/bookingPaymentStatus), so the public
// ticket and the admin view never contradict each other.
function previewPaymentStatusLabel(price){
  if(!(Number(price) > 0)) return 'No Payment Required';
  return LIVE_PAYMENTS ? 'Pending — Awaiting Payment' : 'Pending — Payment Not Yet Connected';
}
// Small "Copy Confirmation ID" affordance shared by both ticket
// screens and the registrant/booking detail drawers.
function copyConfirmationId(text, btn){
  const done = ok => {
    if(!btn) return;
    const original = btn.dataset.originalLabel || btn.textContent;
    btn.dataset.originalLabel = original;
    btn.textContent = ok ? 'Copied!' : 'Could not copy';
    setTimeout(() => { btn.textContent = original; }, 1800);
  };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false));
  } else {
    try {
      const tmp = document.createElement('textarea');
      tmp.value = text; tmp.style.position = 'fixed'; tmp.style.opacity = '0';
      document.body.appendChild(tmp); tmp.select();
      document.execCommand('copy');
      tmp.remove();
      done(true);
    } catch (err) { done(false); }
  }
}
function classConfirmationPrefix(t){
  const source = ((t && (t.category || t.title)) || 'CLS').toUpperCase().replace(/[^A-Z]/g, '');
  return (source.slice(0, 4) || 'CLS');
}
// Builds the notification log for a brand-new registration/booking:
// a confirmation "sent" the moment it's created (email always, SMS
// only if consent was given), plus a 24-hour reminder in "scheduled"
// state. computeReminderStatus re-evaluates that reminder against the
// actual class/session time on every render, so it flips to "sent"
// once the real preview clock crosses the 24-hour mark — no server,
// no real delivery, just an honest simulated state machine.
function buildInitialNotificationLog(smsConsent){
  const now = new Date().toISOString();
  const log = [{ type: 'confirmation', channel: 'email', status: 'sent', at: now }];
  if(smsConsent) log.push({ type: 'confirmation', channel: 'sms', status: 'sent', at: now });
  log.push({ type: 'reminder-24h', channel: 'email', status: 'scheduled', at: null });
  if(smsConsent) log.push({ type: 'reminder-24h', channel: 'sms', status: 'scheduled', at: null });
  return log;
}
// Recomputes reminder entries' status against a target date/time
// (never mutates stored data — this is display-only, recalculated
// fresh every time so it always reflects "now").
function reminderStatusForTarget(targetDate){
  if(!targetDate || Number.isNaN(targetDate.getTime())) return 'scheduled';
  const hoursUntil = (targetDate.getTime() - Date.now()) / 3600000;
  if(hoursUntil <= 0) return 'passed';
  if(hoursUntil <= 24) return 'sent';
  return 'scheduled';
}
function notificationLogWithLiveReminders(log, targetDate){
  return (log || []).map(entry => entry.type === 'reminder-24h'
    ? { ...entry, status: reminderStatusForTarget(targetDate) }
    : entry);
}

/* ---------------------------------------------------------------
   Member notifications — the member-facing counterpart to the
   Owner's Notification Center. Same "Preview Mode" honesty: these
   are real records kept per-member in this browser's localStorage,
   not real push/email delivery.
   --------------------------------------------------------------- */
const MEMBER_NOTIFICATIONS_KEY = 'ua_preview_member_notifications_v1';
let MEMBER_NOTIFICATIONS = [
  { id:'mn-demo-1', uid:'demo-member', type:'resource', title:'Class materials unlocked', detail:'Your Discernment study guide and preparation notes are ready.', createdAt:demoPastTimestamp(0,9,15), read:false },
  { id:'mn-demo-2', uid:'demo-member', type:'reminder', title:'One-on-one reminder', detail:'Your Spiritual Direction session is coming up. Open My Sessions for details.', createdAt:demoPastTimestamp(1,12,0), read:false },
  { id:'mn-demo-3', uid:'demo-member', type:'announcement', title:'New classroom announcement', detail:'A preparation checklist was added to The Prophetic classroom.', createdAt:demoPastTimestamp(3,17,30), read:true },
  { id:'mn-demo-4', uid:'demo-member', type:'registration', title:'Registration confirmed', detail:'Your seat for Spiritual Warfare is confirmed.', createdAt:demoPastTimestamp(5,10,5), read:true }
];
(function loadMemberNotifications(){
  try {
    const raw = localStorage.getItem(MEMBER_NOTIFICATIONS_KEY);
    if(raw) MEMBER_NOTIFICATIONS = JSON.parse(raw);
  } catch (err) { /* keep empty */ }
})();
if(!MEMBER_NOTIFICATIONS.some(n => n.uid === 'demo-member')){
  MEMBER_NOTIFICATIONS.push(
    { id:'mn-demo-1', uid:'demo-member', type:'resource', title:'Class materials unlocked', detail:'Your Discernment study guide and preparation notes are ready.', createdAt:demoPastTimestamp(0,9,15), read:false },
    { id:'mn-demo-2', uid:'demo-member', type:'reminder', title:'One-on-one reminder', detail:'Your Spiritual Direction session is coming up. Open My Sessions for details.', createdAt:demoPastTimestamp(1,12,0), read:false },
    { id:'mn-demo-3', uid:'demo-member', type:'announcement', title:'New classroom announcement', detail:'A preparation checklist was added to The Prophetic classroom.', createdAt:demoPastTimestamp(3,17,30), read:true }
  );
}
function saveMemberNotifications(){
  try { localStorage.setItem(MEMBER_NOTIFICATIONS_KEY, JSON.stringify(MEMBER_NOTIFICATIONS)); } catch (err) { /* ignore */ }
}
function pushMemberNotification(uid, type, title, detail){
  if(!uid) return; // guests have nowhere to receive it until they have an account
  MEMBER_NOTIFICATIONS.unshift({ id: 'mn-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), uid, type, title, detail, createdAt: new Date().toISOString(), read: false });
  saveMemberNotifications();
  if(currentUser && currentUser.uid === uid) renderMemberNotifications();
}

/* ---------------------------------------------------------------
   Classroom content (notes/resources) — Owner publishes per class;
   only members with a non-cancelled registration for that class can
   see it. No separate "enrollment" table: a live, non-cancelled
   registration IS the enrollment, checked fresh every time.
   --------------------------------------------------------------- */
const CLASSROOM_CONTENT_KEY = 'ua_preview_classroom_content_v1';
const DEFAULT_CLASSROOM_CONTENT = {
  'demo-discernment': [
    { id: 'cc-1', kind: 'note', title: 'Lesson Summary', body: 'Discernment is the Spirit-given ability to distinguish truth from error, and God’s voice from every other voice — instinct, emotion, and assumption included. This week we walked through a simple framework: Test, Weigh, Confirm.', publishedAt: '2026-09-10T14:00:00.000Z' },
    { id: 'cc-2', kind: 'resource', title: 'Study Guide (PDF)', url: 'https://example.com/discernment-study-guide.pdf', publishedAt: '2026-09-10T14:05:00.000Z' },
    { id: 'cc-3', kind: 'scripture', title: 'Scripture Focus', body: '“Test everything; hold fast what is good.”', ref: '1 Thessalonians 5:21', publishedAt: '2026-09-10T14:00:00.000Z' }
  ],
  'demo-prophetic': [
    { id:'cc-p1', kind:'study-guide', title:'Prophetic Sensitivity Workbook', body:'Reflection prompts and practical exercises for testing what you sense with maturity and wisdom.', publishedAt:'2026-09-16T14:00:00.000Z' },
    { id:'cc-p2', kind:'note', title:'Preparation Notes', body:'Read 1 Corinthians 14 and write down your questions before class.', publishedAt:'2026-09-16T14:05:00.000Z' },
    { id:'cc-p3', kind:'resource', title:'Scripture Reference Sheet', url:'#', publishedAt:'2026-09-16T14:10:00.000Z' }
  ],
  'demo-warfare': [
    { id:'cc-w1', kind:'lesson-summary', title:'Armor of God Overview', body:'A Christ-centered overview of Ephesians 6 and what each piece reveals about the character and finished work of Jesus.', publishedAt:'2026-09-17T13:00:00.000Z' },
    { id:'cc-w2', kind:'resource', title:'Weekly Prayer Guide', url:'#', publishedAt:'2026-09-17T13:05:00.000Z' }
  ],
  'demo-foundations': [
    { id:'cc-f1', kind:'lesson-summary', title:'Foundations Class Summary', body:'A recap of grace, identity, prayer, Scripture, and healthy spiritual formation.', publishedAt:'2026-08-30T11:00:00.000Z' },
    { id:'cc-f2', kind:'resource', title:'Completed Course Workbook', url:'#', publishedAt:'2026-08-30T11:05:00.000Z' }
  ]
};
let CLASSROOM_CONTENT = JSON.parse(JSON.stringify(DEFAULT_CLASSROOM_CONTENT));
(function loadClassroomContent(){
  try {
    const raw = localStorage.getItem(CLASSROOM_CONTENT_KEY);
    if(raw) CLASSROOM_CONTENT = JSON.parse(raw);
  } catch (err) { /* keep defaults */ }
})();
function saveClassroomContent(){
  try { localStorage.setItem(CLASSROOM_CONTENT_KEY, JSON.stringify(CLASSROOM_CONTENT)); } catch (err) { /* ignore */ }
}
// A registration request and a classroom enrollment are deliberately
// different states. Paid material, private meeting links, and tickets
// are only available after payment is verified or the owner explicitly
// grants complimentary access.
function registrationGrantsClassroomAccess(registration){
  if(!registration || registration.status === 'cancelled') return false;
  if(!(DEMO_MODE || ownerPreviewActive)){
    return MEMBER_OWN_ENROLLMENTS.some(enrollment =>
      enrollment.teachingId === registration.teachingId &&
      enrollment.status === 'confirmed'
    );
  }
  return registration.status === 'confirmed' ||
    registration.status === 'complimentary' ||
    registration.accessGranted === true ||
    registration.paymentStatus === 'paid';
}
function memberRegistrationsFor(teachingId, uid, email){
  const source = (DEMO_MODE || ownerPreviewActive)
    ? DEMO_TEACHING_REGISTRATIONS
    : MEMBER_OWN_TEACHING_REGISTRATIONS;
  return source.filter(r => r.teachingId === teachingId &&
    ((uid && r.uid === uid) || (!r.uid && email && r.email && r.email.toLowerCase() === email.toLowerCase())));
}
function classroomAccessAllowed(teachingId, uid, email){
  return memberRegistrationsFor(teachingId, uid, email).some(registrationGrantsClassroomAccess);
}

/* ---------------------------------------------------------------
   Member/Owner systems phase — Questions, Announcements, Waitlist,
   Learning Paths, and per-member Preparation Checklist state. Same
   established pattern as CLASSROOM_CONTENT above: one localStorage
   key per system, loaded once at module init, saved on every write.
   Every public feature here has a matching Owner management tool —
   see Teaching Edit's Questions/Announcements/Waitlist tabs below.
   --------------------------------------------------------------- */
const CLASS_QUESTIONS_KEY = 'ua_preview_class_questions_v1';
let CLASS_QUESTIONS = [
  { id: 'q-1', teachingId: 'demo-discernment', uid: null, name: 'Kayla R.', email: 'kayla@example.com',
    question: 'How do I tell the difference between discernment and just being anxious about something?', topic: 'Discernment vs. Anxiety',
    timing: 'before', submittedAt: '2026-09-12T15:00:00.000Z', status: 'answered',
    answer: 'Great question — we\'ll cover this directly in the "Test, Weigh, Confirm" framework. Anxiety tends to spiral and fixate; discernment brings a settled clarity, even about hard things.', answeredAt: '2026-09-13T10:00:00.000Z' },
  { id: 'q-2', teachingId: 'demo-discernment', uid: null, name: 'Marcus J.', email: 'marcus@example.com',
    question: 'Can you go over an example from Scripture where someone had to discern between two voices?', topic: '',
    timing: 'before', submittedAt: '2026-09-14T09:20:00.000Z', status: 'pending', answer: '', answeredAt: null }
];
(function loadClassQuestions(){
  try { const raw = localStorage.getItem(CLASS_QUESTIONS_KEY); if(raw) CLASS_QUESTIONS = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function saveClassQuestions(){
  try { localStorage.setItem(CLASS_QUESTIONS_KEY, JSON.stringify(CLASS_QUESTIONS)); } catch (err) { /* ignore */ }
}

const CLASS_ANNOUNCEMENTS_KEY = 'ua_preview_class_announcements_v1';
let CLASS_ANNOUNCEMENTS = [
  { id: 'ann-1', teachingId: 'demo-discernment', title: 'Zoom room opens 15 minutes early', body: 'Feel free to join the Zoom room starting at 7:15 PM ET to settle in before we begin at 7:30.',
    pinned: true, status: 'published', publishAt: '2026-09-11T12:00:00.000Z', createdAt: '2026-09-11T12:00:00.000Z' },
  // Same reasoning as the DEMO_TEACHING_ZOOM additions above — one
  // pinned announcement per class so every classroom in the sample
  // member's example looks equally complete, not just Discernment's.
  { id: 'ann-p1', teachingId: 'demo-prophetic', title: 'Bring a notebook', body: 'This class involves reflection exercises — bring something to write with, physical or digital.',
    pinned: true, status: 'published', publishAt: '2026-09-16T12:00:00.000Z', createdAt: '2026-09-16T12:00:00.000Z' },
  { id: 'ann-w1', teachingId: 'demo-warfare', title: 'Read Ephesians 6 beforehand', body: 'We will move quickly through the text — reading it once ahead of time will help you follow along.',
    pinned: true, status: 'published', publishAt: '2026-09-17T11:00:00.000Z', createdAt: '2026-09-17T11:00:00.000Z' },
  { id: 'ann-f1', teachingId: 'demo-foundations', title: 'This class has concluded', body: 'Thank you for taking Foundations of Faith — your workbook and class summary remain available below anytime.',
    pinned: true, status: 'published', publishAt: '2026-08-30T10:00:00.000Z', createdAt: '2026-08-30T10:00:00.000Z' }
];
(function loadClassAnnouncements(){
  try { const raw = localStorage.getItem(CLASS_ANNOUNCEMENTS_KEY); if(raw) CLASS_ANNOUNCEMENTS = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function saveClassAnnouncements(){
  try { localStorage.setItem(CLASS_ANNOUNCEMENTS_KEY, JSON.stringify(CLASS_ANNOUNCEMENTS)); } catch (err) { /* ignore */ }
}

const CLASS_WAITLIST_KEY = 'ua_preview_class_waitlist_v1';
let CLASS_WAITLIST = [];
(function loadClassWaitlist(){
  try { const raw = localStorage.getItem(CLASS_WAITLIST_KEY); if(raw) CLASS_WAITLIST = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function saveClassWaitlist(){
  try { localStorage.setItem(CLASS_WAITLIST_KEY, JSON.stringify(CLASS_WAITLIST)); } catch (err) { /* ignore */ }
}
// Teaching platform (Nov 2026): seats are held by confirmed members only
// (the same count the joinTeaching server function enforces). The live
// site reads the owner/server-maintained `seatsTaken` on the public
// teaching record; the preview counts its own sample registrations.
const TEACHING_INACTIVE_REG = ['cancelled', 'declined', 'refunded', 'removed'];
function teachingEnrolledCount(t){
  if(!t) return 0;
  if(!DEMO_MODE && typeof t.seatsTaken === 'number') return t.seatsTaken;
  return DEMO_TEACHING_REGISTRATIONS.filter(r => r.teachingId === t.id && (r.status === 'confirmed' || r.status === 'complimentary')).length;
}
// The visitor's own registration / waitlist status for one teaching.
function viewerTeachingStatus(teachingId){
  if(!currentUser) return null;
  const regs = DEMO_MODE ? DEMO_TEACHING_REGISTRATIONS.filter(r => r.uid === currentUser.uid) : (MEMBER_OWN_TEACHING_REGISTRATIONS || []);
  const active = regs.find(r => r.teachingId === teachingId && !TEACHING_INACTIVE_REG.includes(r.status));
  if(active) return active.status;
  const email = (currentUser.email || '').toLowerCase();
  const wait = CLASS_WAITLIST.find(w => w.teachingId === teachingId && (w.uid === currentUser.uid || (email && (w.email || '').toLowerCase() === email)));
  const ws = wait ? liveWaitlistStatus(wait) : null;
  return ws === 'waiting' || ws === 'offer-sent' ? ws : null;
}
function teachingRegistrationStateFor(t){
  return TeachingCore.registrationState(t, { now: Date.now(), enrolledCount: teachingEnrolledCount(t), memberStatus: viewerTeachingStatus(t.id) });
}
// Owner-side: keep the public seat count in step after any membership
// change (approve, decline, remove, refund). The server is still the
// authority — joinTeaching recounts inside its transaction.
async function refreshTeachingSeatCount(teachingId){
  const t = teachingId ? TEACHINGS[teachingId] : null;
  if(!t) return;
  if(DEMO_MODE || (ownerSim && ownerSim.isActive())){
    t.seatsTaken = DEMO_TEACHING_REGISTRATIONS.filter(r => r.teachingId === teachingId && (r.status === 'confirmed' || r.status === 'complimentary')).length;
    savePreviewToStorage();
    return;
  }
  if(!(currentProfile && currentProfile.role === 'admin')) return;
  try {
    const snap = await getDocs(query(collection(db, 'classEnrollments'), where('teachingId', '==', teachingId), where('status', '==', 'confirmed')));
    await updateDoc(doc(db, 'teachings', teachingId), { seatsTaken: snap.size });
    t.seatsTaken = snap.size;
  } catch (err) { console.warn('[teachings] seat recount failed', err); }
}
function classSeatsRemaining(t){
  if(!t || t.unlimitedCapacity !== false) return null;
  return Math.max(0, (Number(t.capacity) || 0) - teachingEnrolledCount(t));
}
function classIsFull(t){
  const remaining = classSeatsRemaining(t);
  return remaining !== null && remaining <= 0;
}
function waitlistFor(teachingId){
  return CLASS_WAITLIST.filter(w => w.teachingId === teachingId).sort((a, b) => new Date(a.joinedAt) - new Date(b.joinedAt));
}
// Position is always computed live from join order among still-"waiting"
// entries, never stored — so it can never drift out of sync when
// someone ahead is offered a seat, registers, or is removed.
function waitlistPosition(entry){
  const waiting = waitlistFor(entry.teachingId).filter(w => w.status === 'waiting');
  const idx = waiting.findIndex(w => w.id === entry.id);
  return idx === -1 ? null : idx + 1;
}
// Same "recompute live, never mutate stored data" pattern as the
// 24-hour reminder status — an offer's expiry is a function of the
// clock, not an event, so it's derived fresh every time it's checked.
function liveWaitlistStatus(w){
  if(w.status === 'offer-sent' && w.offerExpiresAt && Date.now() > new Date(w.offerExpiresAt).getTime()) return 'expired';
  return w.status;
}
function myWaitlistEntries(){
  if(!currentUser) return [];
  const uid = effectiveMemberUid(), email = effectiveMemberEmail();
  return CLASS_WAITLIST.filter(w => w.uid === uid ||
    (!w.uid && email && w.email && w.email.toLowerCase() === email.toLowerCase()));
}

const LEARNING_PATHS_KEY = 'ua_preview_learning_paths_v1';
let LEARNING_PATHS = [
  { id: 'path-prophetic-development', title: 'Prophetic Development',
    description: 'A guided sequence for growing in hearing God\'s voice, discerning it clearly, and walking it out with maturity.',
    classIds: ['demo-voice', 'demo-discernment', 'demo-prophetic', 'demo-warfare', 'demo-identity'] }
];
(function loadLearningPaths(){
  try { const raw = localStorage.getItem(LEARNING_PATHS_KEY); if(raw) LEARNING_PATHS = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function saveLearningPaths(){
  try { localStorage.setItem(LEARNING_PATHS_KEY, JSON.stringify(LEARNING_PATHS)); } catch (err) { /* ignore */ }
}
function learningPathsForClass(teachingId){
  return LEARNING_PATHS.filter(p => p.classIds.includes(teachingId));
}
// A class counts as "completed" toward a path once the member has a
// non-cancelled registration for it AND the class date has passed —
// real, derivable state rather than a separate flag that could drift
// out of sync with the registration/attendance record.
function learningPathProgress(path, uid, email){
  const total = path.classIds.length;
  const completed = path.classIds.filter(id => {
    const t = TEACHINGS[id];
    if(!t) return false;
    return memberRegistrationsFor(id, uid, email).length > 0 && !isUpcomingTeaching(t);
  }).length;
  return { completed, total };
}

const MEMBER_PREP_STATE_KEY = 'ua_preview_member_prep_state_v1';
let MEMBER_PREP_STATE = {};
(function loadMemberPrepState(){
  try { const raw = localStorage.getItem(MEMBER_PREP_STATE_KEY); if(raw) MEMBER_PREP_STATE = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function saveMemberPrepState(){
  try { localStorage.setItem(MEMBER_PREP_STATE_KEY, JSON.stringify(MEMBER_PREP_STATE)); } catch (err) { /* ignore */ }
}
function prepStateKey(uid, teachingId){ return uid + '|' + teachingId; }

// Timed resource release — a resource item may be "immediate" (the
// default, matches every existing published note/resource), released
// a fixed number of hours before the class starts, or at a specific
// scheduled date/time. isResourceReleased is the single source of
// truth used both to decide what to render AND, in the click handler
// that opens/downloads a resource, to refuse the action outright if
// it isn't released yet — so this isn't just a visually-hidden button.
function resourceReleaseAt(item, teaching){
  if(!item.releaseMode || item.releaseMode === 'immediate') return null;
  if(item.releaseMode === 'fixed-datetime') return item.releaseAt ? new Date(item.releaseAt) : null;
  if(item.releaseMode === 'hours-before-class' && teaching && teaching.date && teaching.startTime){
    const classStart = etWallTimeToDate(teaching.date, hhmmToMinutes(teaching.startTime));
    return new Date(classStart.getTime() - (Number(item.releaseHours) || 0) * 3600000);
  }
  return null;
}
function isResourceReleased(item, teaching){
  const at = resourceReleaseAt(item, teaching);
  return !at || Date.now() >= at.getTime();
}
function resourceReleaseLabel(item, teaching){
  const at = resourceReleaseAt(item, teaching);
  if(!at) return null;
  if(Date.now() >= at.getTime()) return null;
  return 'Available ' + new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at) + ' ET';
}

/* ---------------------------------------------------------------
   Add to Calendar — real .ics download, no external calendar API.
   Start time is computed from the actual ET wall-clock date/time via
   etWallTimeToDate (DST-correct), never a hardcoded EST/EDT offset.
   --------------------------------------------------------------- */
function icsTimestamp(date){
  return date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}
function downloadIcsEvent({ title, description, location, dateStr, hhmm, durationMinutes }){
  const start = etWallTimeToDate(dateStr, hhmmToMinutes(hhmm));
  const end = new Date(start.getTime() + (durationMinutes || 60) * 60000);
  const escapeIcs = s => String(s || '').replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//The Unveiled Assembly//Preview//EN',
    'BEGIN:VEVENT',
    'UID:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '@theunveiledassembly.com',
    'DTSTAMP:' + icsTimestamp(new Date()),
    'DTSTART:' + icsTimestamp(start),
    'DTEND:' + icsTimestamp(end),
    'SUMMARY:' + escapeIcs(title),
    'DESCRIPTION:' + escapeIcs(description || ''),
    'LOCATION:' + escapeIcs(location || ''),
    'END:VEVENT', 'END:VCALENDAR'
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = title.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60) + '.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
function minutesToLabel(mins){
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  let h12 = h24 % 12; if(h12 === 0) h12 = 12;
  return h12 + ':' + String(m).padStart(2, '0') + ' ' + period;
}
function minutesToHHMM(mins){
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
}
function hhmmToMinutes(hhmm){
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function etWallTimeToDate(dateStr, minutes){
  const [y, mo, d] = dateStr.split('-').map(Number);
  const hh = Math.floor(minutes / 60), mm = minutes % 60;
  let guess = new Date(Date.UTC(y, mo - 1, d, hh, mm));
  for(let i = 0; i < 2; i++){
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: BUSINESS_TZ, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(guess);
    const map = {};
    parts.forEach(p => { map[p.type] = p.value; });
    const hourVal = Number(map.hour) === 24 ? 0 : Number(map.hour);
    const asIfET = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), hourVal, Number(map.minute));
    const target = Date.UTC(y, mo - 1, d, hh, mm);
    guess = new Date(guess.getTime() + (target - asIfET));
  }
  return guess;
}
// `tz` is optional everywhere it's used elsewhere in the file — when
// omitted, Intl falls back to the browser's own local time zone exactly
// as before. The booking dialog is the one place that passes an explicit
// (possibly visitor-overridden) zone.
function formatLocalDateTime(dateStr, hhmm, tz){
  try {
    const d = etWallTimeToDate(dateStr, hhmmToMinutes(hhmm));
    const datePart = new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(d);
    const timePart = new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
    return datePart + ' · ' + timePart;
  } catch (err) {
    return dateStr + ' · ' + minutesToLabel(hhmmToMinutes(hhmm)) + ' ET';
  }
}
function formatLocalTime(dateStr, hhmm, tz){
  try {
    const d = etWallTimeToDate(dateStr, hhmmToMinutes(hhmm));
    return new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
  } catch (err) {
    return minutesToLabel(hhmmToMinutes(hhmm)) + ' ET';
  }
}
function friendlyAuthError(err){
  const code = (err && err.code) || '';
  if(code.includes('wrong-password') || code.includes('invalid-credential')) return 'Incorrect email or password.';
  if(code.includes('user-not-found')) return 'No account found with that email — try Create an Account instead.';
  if(code.includes('email-already-in-use')) return 'An account with this email already exists — try signing in instead.';
  if(code.includes('weak-password')) return 'Password should be at least 6 characters.';
  if(code.includes('invalid-email')) return 'Enter a valid email address.';
  if(code.includes('too-many-requests')) return 'Too many attempts — please wait a moment and try again.';
  if(code.includes('invalid-phone-number') || code.includes('missing-phone-number')) return 'Enter a valid phone number, including country code.';
  if(code.includes('invalid-verification-code')) return 'That code is incorrect — check it and try again.';
  if(code.includes('code-expired')) return 'That code expired — request a new one.';
  if(code.includes('credential-already-in-use') || code.includes('phone-number-already-exists')) return 'That phone number is already linked to another account.';
  if(code.includes('quota-exceeded')) return 'Too many verification attempts right now — please try again later.';
  if(code.includes('captcha-check-failed')) return 'Verification check failed — please try again.';
  if(code.includes('requires-recent-login')) return 'Please sign in again to complete this action.';
  return 'Something went wrong. Please try again.';
}

/* ---------------------------------------------------------------
   Member portal dialog
   --------------------------------------------------------------- */
const memberPortalDialog = document.getElementById('memberPortalDialog');
const openMemberPortal = document.getElementById('openMemberPortal'); // optional, page-specific CTA
const navMemberPortal = document.getElementById('navMemberPortal');
const closeMemberPortal = document.getElementById('closeMemberPortal');
const portalViews = memberPortalDialog.querySelectorAll('[data-portal-view]');
const tabProspect = document.getElementById('tabProspect');
const tabMember = document.getElementById('tabMember');
const tabOwner = document.getElementById('tabOwner');
const tabMemberViewPreview = document.getElementById('tabMemberViewPreview');
const portalTabs = [tabProspect, tabMember, tabOwner, tabMemberViewPreview];
const portalMemberStatus = document.getElementById('portalMemberStatus');
const portalOwnerStatus = document.getElementById('portalOwnerStatus');
const portalLoginStatus = document.getElementById('portalLoginStatus');
const portalSignInBtn = document.getElementById('portalSignInBtn');

// Set while the post-registration "verify your account" panel is showing,
// so the auth-state listener doesn't yank the dialog straight to the
// dashboard the instant createUserWithEmailAndPassword signs the new
// account in underneath it.
let awaitingVerifyChoice = false;
// The phone number / email captured at registration (or loaded from the
// signed-in profile when re-entering verification later via the banner).
let pendingVerifyPhone = null;
let pendingVerifyEmail = null;

function showPortalView(name){
  // "memberpreview" (the Owner's Member View tab) renders into the exact
  // same data-portal-view="member" container real members use — it's a
  // different TAB (so it gets its own active state below), not a
  // different view, which is what "render the real Member Portal UI,
  // don't duplicate it" requires.
  const resolvedView = name === 'memberpreview' ? 'member' : name;
  portalViews.forEach(view => { view.hidden = view.dataset.portalView !== resolvedView; });
  portalTabs.forEach(tabButton => {
    if(!tabButton) return;
    const selected = tabButton.dataset.portalTarget === name;
    tabButton.classList.toggle('active', selected);
    tabButton.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
}

function refreshPortalTabs(){
  if(currentUser && currentProfile){
    tabProspect.hidden = true;
    tabMember.hidden = false;
    tabOwner.hidden = currentProfile.role !== 'admin';
    tabMemberViewPreview.hidden = currentProfile.role !== 'admin';
  } else {
    tabProspect.hidden = false;
    tabMember.hidden = true;
    tabOwner.hidden = true;
    tabMemberViewPreview.hidden = true;
  }
}

// Shows the correct dashboard (member or admin) for the current session.
// Shared by the initial dialog open, the auth-state listener, and
// "Continue to My Assembly" at the end of the verify flow — one place
// that knows how to route a signed-in user, rather than duplicating it.
function enterDashboard(){
  showPortalView(currentProfile.role === 'admin' ? 'owner' : 'member');
  if(currentProfile.role === 'admin'){
    const headerSignOut = document.getElementById('ownerHeaderSignOutBtn');
    if(headerSignOut){ headerSignOut.disabled = false; headerSignOut.textContent = 'Sign Out'; }
    loadOwnerData();
  } else {
    renderMemberDashboardPanels();
  }
  updateVerifyBanner();
}

function openPortal(){
  setMenuOpen(false);
  ownerPreviewActive = false;
  refreshPortalTabs();
  if(currentUser && currentProfile){
    enterDashboard();
  } else {
    showAuthPanel('signin');
    showPortalView('prospect');
    // A plain Sign In shouldn't repeat an earlier "continue booking" note.
    const context = memberPortalDialog.querySelector('#memberPortalTitle');
    if(context) context.textContent = '';
  }
  memberPortalDialog.showModal();
}
// One click, straight to the populated sample member ("Maya Johnson" —
// an existing confirmed one-on-one booking, class registrations, and
// notifications), instead of the generic/blank preview — this is the
// owner's own quick "see what a member's experience looks like"
// button, so it should land on a real, populated example every time,
// not an empty dashboard. In production, 'demo-member' won't match any
// real account (resolveAllMemberProfiles() is demo-data-only), so this
// falls back to the same blank preview it always did there — no risk
// of showing a wrong or unintended person's data.
document.getElementById('ownerHeaderMemberViewBtn').addEventListener('click', () => enterOwnerMemberPreview('demo-member'));
document.getElementById('ownerHeaderSignOutBtn').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Signing Out…';
  try {
    ownerPreviewActive = false;
    ownerPreviewMember = null;
    await signOut(auth);
    memberPortalDialog.close();
  } catch (err) {
    button.disabled = false;
    button.textContent = 'Sign Out';
    portalOwnerStatus.textContent = 'Could not sign out. Please try again.';
  }
});
if(openMemberPortal) openMemberPortal.addEventListener('click', openPortal);
navMemberPortal.addEventListener('click', openPortal);
document.addEventListener('click', event => {
  if(event.target.closest('[data-open-account]')) openPortal();
});
closeMemberPortal.addEventListener('click', () => memberPortalDialog.close());
memberPortalDialog.addEventListener('click', event => {
  if(event.target === memberPortalDialog) memberPortalDialog.close();
});
portalTabs.forEach(tabButton => {
  if(!tabButton) return;
  tabButton.addEventListener('click', () => {
    if(tabButton.dataset.portalTarget === 'memberpreview'){
      enterOwnerMemberPreview();
      return;
    }
    // Switching to My Assembly or Ministry View always exits preview —
    // "My Assembly" must show the Owner's own real (typically empty)
    // member records, never leftover preview state.
    ownerPreviewActive = false;
    document.getElementById('memberPreviewBar').hidden = true;
    if(currentProfile){
      document.getElementById('memberWelcomeName').textContent = currentProfile.name ? currentProfile.name.split(' ')[0] : '';
    }
    showPortalView(tabButton.dataset.portalTarget);
    if(tabButton.dataset.portalTarget === 'member'){ renderMemberDashboardPanels(); showMemberTab('dashboard'); }
    if(tabButton.dataset.portalTarget === 'owner') loadOwnerData();
  });
});

/* ---------------------------------------------------------------
   Owner "Member View" — a read-layer preview, not a real sign-in as
   that member (see effectiveMemberUid/Email up top). Renders the exact
   same #memberPortalDialog member view every real member uses; the
   only new UI is the preview bar and the member selector.
   --------------------------------------------------------------- */
function updateMemberPreviewBar(){
  const bar = document.getElementById('memberPreviewBar');
  if(!bar) return;
  bar.hidden = !ownerPreviewActive;
  document.getElementById('memberPreviewViewingName').textContent = effectiveMemberName();
  document.getElementById('memberWelcomeName').textContent = effectiveMemberName();
  document.getElementById('memberAccountLabel').textContent = ownerPreviewMember ? 'Member Account (Preview)' : 'Sample Account (Preview)';
}
// enterOwnerMemberPreview(memberKey, openTeachingId)
// - memberKey undefined/omitted: keep whichever preview member is
//   already selected (sticky), defaulting to "Demo Member" the first
//   time. Lets "Preview As Member" from Classes jump straight to a
//   classroom without resetting who's being previewed.
// - memberKey given (including null from the selector's "Demo Member"
//   option): explicitly set/clear the previewed member.
function enterOwnerMemberPreview(memberKey, openTeachingId){
  if(!currentProfile || currentProfile.role !== 'admin') return;
  ownerPreviewActive = true;
  if(memberKey !== undefined){
    ownerPreviewMember = memberKey ? (resolveAllMemberProfiles().find(m => m.key === memberKey) || null) : null;
  }
  showPortalView('memberpreview');
  updateMemberPreviewBar();
  renderMemberDashboardPanels();
  showMemberTab('dashboard');
  if(!memberPortalDialog.open) memberPortalDialog.showModal();
  if(openTeachingId) openClassroom(openTeachingId);
}
window.enterOwnerMemberPreview = enterOwnerMemberPreview;
document.getElementById('exitMemberPreviewBtn').addEventListener('click', () => {
  ownerPreviewActive = false;
  document.getElementById('memberPreviewBar').hidden = true;
  showPortalView('owner');
  loadOwnerData();
});
// Search across the same People-system identity resolver used by
// Owner → People and Global Search — no separate/duplicate member
// records, per the requirement. Matches name/email/phone AND any
// confirmation ID tied to that person's registrations or bookings.
let memberPreviewSearchCache = [];
function ownerMemberPreviewSearchResults(q){
  q = q.trim().toLowerCase();
  const profiles = resolveAllMemberProfiles();
  if(!q) return profiles.slice(0, 8);
  return profiles.filter(m => {
    const { regs, bookings } = memberRecordsForKey(m.key);
    const confIds = [...regs, ...bookings].map(r => (r.confirmationId || '').toLowerCase()).join(' ');
    return (m.name + ' ' + m.email + ' ' + (m.phone || '') + ' ' + confIds).toLowerCase().includes(q);
  }).slice(0, 12);
}
function renderMemberPreviewSearch(){
  const q = document.getElementById('memberPreviewSearch').value;
  const wrap = document.getElementById('memberPreviewSearchResults');
  memberPreviewSearchCache = ownerMemberPreviewSearchResults(q);
  wrap.hidden = false;
  wrap.innerHTML = '<div class="owner-global-search-row" data-preview-select="demo"><span class="owner-global-search-type">Sample</span><strong>Demo Member</strong></div>' +
    memberPreviewSearchCache.map((m, idx) => '<div class="owner-global-search-row" data-preview-select="' + idx + '"><span class="owner-global-search-type">Member</span><strong>' + escapeHtml(m.name || m.email) + '</strong></div>').join('');
}
document.getElementById('memberPreviewSearch').addEventListener('focus', renderMemberPreviewSearch);
document.getElementById('memberPreviewSearch').addEventListener('input', renderMemberPreviewSearch);
document.getElementById('memberPreviewSearchResults').addEventListener('click', event => {
  const row = event.target.closest('[data-preview-select]');
  if(!row) return;
  const val = row.dataset.previewSelect;
  ownerPreviewMember = val === 'demo' ? null : memberPreviewSearchCache[Number(val)];
  document.getElementById('memberPreviewSearch').value = '';
  document.getElementById('memberPreviewSearchResults').hidden = true;
  updateMemberPreviewBar();
  renderMemberDashboardPanels();
  showMemberTab('dashboard');
});
document.addEventListener('click', event => {
  if(!event.target.closest('.member-preview-selector-wrap')){
    const r = document.getElementById('memberPreviewSearchResults');
    if(r) r.hidden = true;
  }
});

/* ---------------------------------------------------------------
   Auth panel/tab switching (Sign In / Create Account / Forgot / Verify,
   and the Email/Phone method tabs within Sign In)
   --------------------------------------------------------------- */
const authModeTabs = memberPortalDialog.querySelectorAll('.auth-mode-tab');
const authPanels = memberPortalDialog.querySelectorAll('.auth-panel');
function showAuthPanel(name){
  authPanels.forEach(p => { p.hidden = p.dataset.authPanel !== name; });
  authModeTabs.forEach(t => {
    const selected = t.dataset.authMode === name;
    t.classList.toggle('active', selected);
    t.setAttribute('aria-selected', selected ? 'true' : 'false');
  });
}
authModeTabs.forEach(t => t.addEventListener('click', () => showAuthPanel(t.dataset.authMode)));
memberPortalDialog.querySelectorAll('[data-switch-to]').forEach(btn => {
  btn.addEventListener('click', () => showAuthPanel(btn.dataset.switchTo));
});

const authMethodTabs = memberPortalDialog.querySelectorAll('.auth-method-tab');
const authMethodPanels = memberPortalDialog.querySelectorAll('[data-auth-method-panel]');
function showAuthMethod(name){
  authMethodPanels.forEach(p => { p.hidden = p.dataset.authMethodPanel !== name; });
  authMethodTabs.forEach(t => {
    const selected = t.dataset.authMethod === name;
    t.classList.toggle('active', selected);
    t.setAttribute('aria-selected', selected ? 'true' : 'false');
  });
}
authMethodTabs.forEach(t => t.addEventListener('click', () => showAuthMethod(t.dataset.authMethod)));

// Password show/hide — delegated, works for every .password-toggle button.
memberPortalDialog.addEventListener('click', event => {
  const toggle = event.target.closest('.password-toggle');
  if(!toggle) return;
  const input = document.getElementById(toggle.dataset.toggleFor);
  if(!input) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  toggle.innerHTML = showing ? EYE_ICON : EYE_OFF_ICON;
  toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
});

/* ---------------------------------------------------------------
   Validation helpers
   --------------------------------------------------------------- */
function isValidEmail(email){
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
// At least 8 characters with a letter and a number — deliberately stricter
// than Firebase's own 6-character minimum.
function isValidPassword(pw){
  return pw.length >= 8 && /[a-zA-Z]/.test(pw) && /[0-9]/.test(pw);
}
// Combines a country-code <select> and a national-number <input> into an
// E.164 string Firebase Phone Auth requires (e.g. "+15551234567"). The
// "other" option lets someone type the full +<country><number> themselves
// if their country isn't in the short list.
function toE164(countrySelectEl, numberInputEl){
  const country = countrySelectEl.value;
  const raw = numberInputEl.value.trim();
  if(!raw) return null;
  if(country === 'other') return raw.startsWith('+') ? raw : null;
  const digits = raw.replace(/[^0-9]/g, '');
  return digits ? country + digits : null;
}

/* ---------------------------------------------------------------
   Email sign-in
   --------------------------------------------------------------- */
const emailSignInForm = document.getElementById('emailSignInForm');
const signinEmailInput = document.getElementById('signinEmail');
const signinPasswordInput = document.getElementById('signinPassword');

emailSignInForm.addEventListener('submit', async event => {
  event.preventDefault();
  portalLoginStatus.textContent = 'Signing in…';
  portalSignInBtn.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, signinEmailInput.value.trim(), signinPasswordInput.value);
    portalLoginStatus.textContent = '';
    emailSignInForm.reset();
  } catch (err) {
    portalLoginStatus.textContent = friendlyAuthError(err);
  } finally {
    portalSignInBtn.disabled = false;
  }
});

/* ---------------------------------------------------------------
   Forgot password — always shows the same neutral confirmation,
   regardless of whether the email is actually registered.
   --------------------------------------------------------------- */
document.getElementById('showForgotPassword').addEventListener('click', () => {
  document.getElementById('forgotEmail').value = signinEmailInput.value.trim();
  document.getElementById('forgotPasswordStatus').textContent = '';
  showAuthPanel('forgot');
});

document.getElementById('sendResetBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('forgotPasswordStatus');
  const btn = document.getElementById('sendResetBtn');
  const email = document.getElementById('forgotEmail').value.trim();
  if(!isValidEmail(email)){ statusEl.textContent = 'Enter a valid email address.'; return; }
  btn.disabled = true;
  statusEl.textContent = 'Sending…';
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (err) {
    // auth/user-not-found is deliberately swallowed — surfacing it would
    // reveal whether an email is registered. Every other error still shows.
    if(err.code !== 'auth/user-not-found'){
      statusEl.textContent = friendlyAuthError(err);
      btn.disabled = false;
      return;
    }
  }
  statusEl.textContent = 'If an account exists for that email, a reset link has been sent.';
  btn.disabled = false;
});

/* ---------------------------------------------------------------
   Phone sign-in (existing, already-linked accounts only — see the
   duplicate-account guard in the confirm handler below)
   --------------------------------------------------------------- */
let signinRecaptcha = null;
let signinConfirmationResult = null;
let resendCooldownTimer = null;

function startResendCooldown(button, seconds){
  let remaining = seconds;
  button.disabled = true;
  button.textContent = 'Resend Code (' + remaining + 's)';
  if(resendCooldownTimer) clearInterval(resendCooldownTimer);
  resendCooldownTimer = setInterval(() => {
    remaining -= 1;
    if(remaining <= 0){
      clearInterval(resendCooldownTimer);
      button.disabled = false;
      button.textContent = 'Resend Code';
    } else {
      button.textContent = 'Resend Code (' + remaining + 's)';
    }
  }, 1000);
}

async function sendSigninCode(){
  const phone = toE164(document.getElementById('signinPhoneCountry'), document.getElementById('signinPhoneNumber'));
  if(!phone){ portalLoginStatus.textContent = 'Enter a valid phone number.'; return; }
  const sendBtn = document.getElementById('sendSigninCodeBtn');
  sendBtn.disabled = true;
  portalLoginStatus.textContent = 'Sending code…';
  try {
    if(!signinRecaptcha){
      signinRecaptcha = new RecaptchaVerifier(auth, 'recaptcha-container-signin', { size: 'invisible' });
    }
    signinConfirmationResult = await signInWithPhoneNumber(auth, phone, signinRecaptcha);
    document.getElementById('signinCodeStep').hidden = false;
    portalLoginStatus.textContent = 'Code sent to ' + phone + '.';
    startResendCooldown(document.getElementById('resendSigninCodeBtn'), 60);
  } catch (err) {
    portalLoginStatus.textContent = friendlyAuthError(err);
  } finally {
    sendBtn.disabled = false;
  }
}
document.getElementById('sendSigninCodeBtn').addEventListener('click', sendSigninCode);
document.getElementById('resendSigninCodeBtn').addEventListener('click', sendSigninCode);

document.getElementById('verifySigninCodeBtn').addEventListener('click', async () => {
  const code = document.getElementById('signinCode').value.trim();
  if(!signinConfirmationResult || !code){ portalLoginStatus.textContent = 'Enter the 6-digit code.'; return; }
  portalLoginStatus.textContent = 'Verifying…';
  try {
    const result = await signinConfirmationResult.confirm(code);
    // A phone credential with no matching Firestore profile means this
    // number was never linked to a real account (e.g. someone who never
    // registered trying phone sign-in cold). Rather than silently create
    // a blank membership record — a duplicate/orphan account — sign back
    // out and point them to registration instead. Demo mode has no real
    // profile database to check, so it always treats the code as valid.
    if(!DEMO_MODE){
      const profileSnap = await getDoc(doc(db, 'users', result.user.uid));
      if(!profileSnap.exists()){
        await signOut(auth);
        portalLoginStatus.textContent = "We don't have an account linked to that phone number yet. Use Create Account, or sign in by email and verify by text from My Assembly.";
        return;
      }
    }
    portalLoginStatus.textContent = '';
  } catch (err) {
    portalLoginStatus.textContent = friendlyAuthError(err);
  }
});

/* ---------------------------------------------------------------
   Create Account — collects the full profile, creates the Firebase
   Auth account, writes the Firestore profile, then hands off to the
   verify panel. Phone is stored as data immediately; it isn't linked
   as a sign-in method until the person actually verifies by text.
   --------------------------------------------------------------- */
const registerForm = document.getElementById('registerForm');
const registerStatus = document.getElementById('registerStatus');
const registerSubmitBtn = document.getElementById('registerSubmitBtn');

registerForm.addEventListener('submit', async event => {
  event.preventDefault();
  const firstName = document.getElementById('regFirstName').value.trim();
  const lastName = document.getElementById('regLastName').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const phone = toE164(document.getElementById('regPhoneCountry'), document.getElementById('regPhoneNumber'));
  const password = document.getElementById('regPassword').value;
  const confirmPassword = document.getElementById('regConfirmPassword').value;
  const ageConfirmed = document.getElementById('regAgeConfirm').checked;
  const state = document.getElementById('regState').value;
  const city = document.getElementById('regCity').value.trim();

  if(!firstName || !lastName){ registerStatus.textContent = 'Enter your first and last name.'; return; }
  if(!isValidEmail(email)){ registerStatus.textContent = 'Enter a valid email address.'; return; }
  if(!phone){ registerStatus.textContent = 'Enter a valid phone number, including country code.'; return; }
  if(!state){ registerStatus.textContent = 'Select the state you\'re located in.'; return; }
  if(!isValidPassword(password)){ registerStatus.textContent = 'Password must be at least 8 characters and include a letter and a number.'; return; }
  if(password !== confirmPassword){ registerStatus.textContent = 'Passwords do not match.'; return; }
  // Self-attested, not age-verified against an ID — this is the minimum
  // viable gate the ministry decided on; it does not by itself prove age.
  if(!ageConfirmed){ registerStatus.textContent = 'You must confirm you are at least 16 years old to create an account.'; return; }

  registerSubmitBtn.disabled = true;
  registerStatus.textContent = 'Creating your account…';
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const fullName = firstName + ' ' + lastName;
    await updateProfile(cred.user, { displayName: fullName });
    const role = email.toLowerCase() === ADMIN_EMAIL ? 'admin' : 'member';
    if(!DEMO_MODE){
      await setDoc(doc(db, 'users', cred.user.uid), {
        firstName, lastName, name: fullName, email, phone, role,
        emailVerified: false, phoneVerified: false,
        ageConfirmed16Plus: true, createdAt: serverTimestamp(),
        state: state || null, city: city || null
      });
    }
    pendingVerifyPhone = phone;
    pendingVerifyEmail = email;
    awaitingVerifyChoice = true;
    registerForm.reset();
    registerStatus.textContent = '';
    showAuthPanel('verify');
    await startPhoneVerifyStep(); // auto-sends the SMS code — no extra click required
  } catch (err) {
    registerStatus.textContent = friendlyAuthError(err);
  } finally {
    registerSubmitBtn.disabled = false;
  }
});

/* ---------------------------------------------------------------
   Post-registration verification — mandatory phone step first
   (blocking: cannot proceed without the correct code), then email
   (real, non-fakeable: only proceeds once Firebase's own reload()
   confirms emailVerified is actually true).
   --------------------------------------------------------------- */
function showVerifyStep(step){
  memberPortalDialog.querySelectorAll('[data-verify-step]').forEach(el => {
    el.hidden = el.dataset.verifyStep !== step;
  });
  document.getElementById('verifyStatus').textContent = '';
}

let verifyRecaptcha = null;
let verifyConfirmationResult = null;
let verifyPhoneResendTimer = null;

async function startPhoneVerifyStep(){
  const statusEl = document.getElementById('verifyStatus');
  const phone = pendingVerifyPhone || currentProfile?.phone;
  if(!currentUser || !phone){ statusEl.textContent = 'No phone number on file.'; return; }
  document.getElementById('verifyPhoneNumberLabel').textContent = phone;
  statusEl.textContent = 'Sending code…';
  try {
    if(!verifyRecaptcha){
      verifyRecaptcha = new RecaptchaVerifier(auth, 'recaptcha-container-verify', { size: 'invisible' });
    }
    verifyConfirmationResult = await linkWithPhoneNumber(currentUser, phone, verifyRecaptcha);
    statusEl.textContent = 'Code sent to ' + phone + '.';
    startResendCooldown(document.getElementById('resendVerifyPhoneBtn'), 60);
  } catch (err) {
    // A phone already linked to this account (e.g. re-entering after a
    // partial signup) isn't an error the person needs to see — it just
    // means this step is already done; move on to email.
    if(err.code === 'auth/provider-already-linked'){
      if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { phoneVerified: true });
      currentProfile.phoneVerified = true;
      startEmailVerifyStep();
      return;
    }
    statusEl.textContent = friendlyAuthError(err);
  }
}

document.getElementById('resendVerifyPhoneBtn').addEventListener('click', startPhoneVerifyStep);

document.getElementById('changePhoneBtn').addEventListener('click', () => {
  document.getElementById('changePhoneStep').hidden = false;
});
document.getElementById('sendToNewPhoneBtn').addEventListener('click', async () => {
  const phone = toE164(document.getElementById('changePhoneCountry'), document.getElementById('changePhoneNumber'));
  const statusEl = document.getElementById('verifyStatus');
  if(!phone){ statusEl.textContent = 'Enter a valid phone number, including country code.'; return; }
  pendingVerifyPhone = phone;
  if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { phone });
  currentProfile.phone = phone;
  document.getElementById('changePhoneStep').hidden = true;
  document.getElementById('changePhoneNumber').value = '';
  await startPhoneVerifyStep();
});

document.getElementById('confirmVerifyPhoneBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('verifyStatus');
  const code = document.getElementById('verifyPhoneCode').value.trim();
  if(!verifyConfirmationResult || !code){ statusEl.textContent = 'Enter the 6-digit code.'; return; }
  statusEl.textContent = 'Verifying…';
  try {
    await verifyConfirmationResult.confirm(code);
    if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { phoneVerified: true });
    currentProfile.phoneVerified = true;
    updateVerifyBanner();
    updateAccountSettingsDisplay('member');
    updateAccountSettingsDisplay('owner');
    document.getElementById('verifyPhoneCode').value = '';
    startEmailVerifyStep();
  } catch (err) {
    statusEl.textContent = friendlyAuthError(err); // covers incorrect/expired/quota/etc — see friendlyAuthError
  }
});

async function startEmailVerifyStep(){
  const statusEl = document.getElementById('verifyStatus');
  const email = pendingVerifyEmail || currentProfile?.email || currentUser?.email;
  document.getElementById('verifyEmailLabel').textContent = email;
  showVerifyStep('email');
  try {
    await sendEmailVerification(currentUser);
    statusEl.textContent = 'Verification email sent.';
    startResendCooldown(document.getElementById('resendVerifyEmailBtn'), 60);
  } catch (err) {
    statusEl.textContent = friendlyAuthError(err);
  }
}
document.getElementById('resendVerifyEmailBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('verifyStatus');
  try {
    await sendEmailVerification(currentUser);
    statusEl.textContent = 'Verification email re-sent.';
    startResendCooldown(document.getElementById('resendVerifyEmailBtn'), 60);
  } catch (err) {
    statusEl.textContent = friendlyAuthError(err);
  }
});

document.getElementById('changeEmailInVerifyBtn').addEventListener('click', () => {
  document.getElementById('changeEmailInVerifyStep').hidden = false;
});
document.getElementById('sendToNewEmailBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('verifyStatus');
  const newEmail = document.getElementById('changeEmailNewAddress').value.trim();
  if(!isValidEmail(newEmail)){ statusEl.textContent = 'Enter a valid email address.'; return; }
  statusEl.textContent = 'Sending…';
  try {
    // At this point in registration the account's own email hasn't been
    // verified yet, so Firebase doesn't require reauthentication here —
    // it does for changing an already-verified email later (see
    // Account Settings, which does reauthenticate).
    await verifyBeforeUpdateEmail(currentUser, newEmail);
    if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { email: newEmail });
    currentProfile.email = newEmail;
    pendingVerifyEmail = newEmail;
    document.getElementById('verifyEmailLabel').textContent = newEmail;
    document.getElementById('changeEmailInVerifyStep').hidden = true;
    statusEl.textContent = 'Verification link sent to ' + newEmail + '.';
  } catch (err) {
    statusEl.textContent = friendlyAuthError(err);
  }
});

document.getElementById('checkEmailVerifiedBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('verifyStatus');
  statusEl.textContent = 'Checking…';
  try {
    await currentUser.reload();
    if(currentUser.emailVerified){
      if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { emailVerified: true });
      currentProfile.emailVerified = true;
      awaitingVerifyChoice = false;
      updateVerifyBanner();
      updateAccountSettingsDisplay('member');
      updateAccountSettingsDisplay('owner');
      enterDashboard();
    } else {
      statusEl.textContent = "We haven't detected your email verification yet — click the link in your inbox, then try again.";
    }
  } catch (err) {
    statusEl.textContent = friendlyAuthError(err);
  }
});

// Reopens the verify flow for an already-signed-in member from the
// dashboard banner (see updateVerifyBanner). Resumes at whichever step
// still isn't verified.
document.getElementById('verifyBannerBtn').addEventListener('click', async () => {
  pendingVerifyPhone = currentProfile?.phone || null;
  pendingVerifyEmail = currentProfile?.email || null;
  awaitingVerifyChoice = true;
  showPortalView('prospect');
  showAuthPanel('verify');
  document.getElementById('changePhoneStep').hidden = true;
  document.getElementById('changeEmailInVerifyStep').hidden = true;
  if(currentProfile?.phoneVerified !== true){
    showVerifyStep('phone');
    await startPhoneVerifyStep();
  } else {
    await startEmailVerifyStep();
  }
});

// Grandfathers every pre-upgrade account (emailVerified/phoneVerified were
// never set, so both read as `undefined`, not `false`) — only accounts
// that went through the new registration flow and explicitly haven't
// verified yet (both fields present and false) see the banner.
function updateVerifyBanner(){
  const banner = document.getElementById('verifyBanner');
  if(!banner || !currentProfile) return;
  // Grandfathers pre-upgrade accounts (fields never set at all — both read
  // `undefined`). Any account that has these fields (went through the new
  // registration flow) needs BOTH email and phone verified, not just one.
  const hasVerificationFields = currentProfile.emailVerified !== undefined || currentProfile.phoneVerified !== undefined;
  const needsVerification = hasVerificationFields &&
    !(currentProfile.emailVerified === true && currentProfile.phoneVerified === true);
  banner.hidden = !needsVerification;
}

document.getElementById('memberBookNew').addEventListener('click', () => {
  memberPortalDialog.close();
  openBooking('30-minute');
});

/* ---------------------------------------------------------------
   Account Settings — identical wiring for the 'member' and 'owner'
   dashboard copies of the settings panel (see accountSettingsHtml above).
   --------------------------------------------------------------- */
function updateAccountSettingsDisplay(p){
  if(!currentProfile) return;
  const emailEl = document.getElementById(p + 'AccountEmail');
  const phoneEl = document.getElementById(p + 'AccountPhone');
  const emailBadge = document.getElementById(p + 'EmailBadge');
  const phoneBadge = document.getElementById(p + 'PhoneBadge');
  if(emailEl) emailEl.textContent = currentProfile.email || (currentUser && currentUser.email) || '—';
  if(phoneEl) phoneEl.textContent = currentProfile.phone || 'Not added';
  if(emailBadge){
    const verified = currentProfile.emailVerified === true;
    emailBadge.textContent = verified ? 'Verified' : 'Not Verified';
    emailBadge.classList.toggle('is-verified', verified);
  }
  if(phoneBadge){
    const verified = currentProfile.phoneVerified === true;
    phoneBadge.textContent = currentProfile.phone ? (verified ? 'Verified' : 'Not Verified') : 'Not Added';
    phoneBadge.classList.toggle('is-verified', verified);
  }
}

function wireAccountSettings(p){
  document.getElementById(p + 'SignOut').addEventListener('click', () => signOut(auth));

  // ---- Change email (requires reauthentication) ----
  const changeEmailBtn = document.getElementById(p + 'ChangeEmailBtn');
  const changeEmailForm = document.getElementById(p + 'ChangeEmailForm');
  changeEmailBtn.addEventListener('click', () => { changeEmailForm.hidden = !changeEmailForm.hidden; });

  document.getElementById(p + 'SubmitChangeEmailBtn').addEventListener('click', async () => {
    const statusEl = document.getElementById(p + 'SettingsStatus');
    const password = document.getElementById(p + 'ReauthPassword').value;
    const newEmail = document.getElementById(p + 'NewEmail').value.trim();
    if(!password){ statusEl.textContent = 'Enter your current password to confirm this change.'; return; }
    if(!isValidEmail(newEmail)){ statusEl.textContent = 'Enter a valid new email address.'; return; }
    const btn = document.getElementById(p + 'SubmitChangeEmailBtn');
    btn.disabled = true;
    statusEl.textContent = 'Confirming your identity…';
    try {
      const credential = EmailAuthProvider.credential(currentUser.email, password);
      await reauthenticateWithCredential(currentUser, credential);
      statusEl.textContent = 'Sending verification to the new address…';
      await verifyBeforeUpdateEmail(currentUser, newEmail);
      statusEl.textContent = 'Check ' + newEmail + ' for a verification link. Your current email stays active until you confirm it.';
      document.getElementById(p + 'ReauthPassword').value = '';
      document.getElementById(p + 'NewEmail').value = '';
      changeEmailForm.hidden = true;
    } catch (err) {
      statusEl.textContent = friendlyAuthError(err);
    } finally {
      btn.disabled = false;
    }
  });

  // ---- Add / change phone ----
  const changePhoneBtn = document.getElementById(p + 'ChangePhoneBtn');
  const changePhoneForm = document.getElementById(p + 'ChangePhoneForm');
  changePhoneBtn.addEventListener('click', () => { changePhoneForm.hidden = !changePhoneForm.hidden; });

  let settingsRecaptcha = null;
  let settingsConfirmationResult = null;

  async function linkNewPhone(phone){
    if(!settingsRecaptcha){
      settingsRecaptcha = new RecaptchaVerifier(auth, 'recaptcha-container-' + p + 'settings', { size: 'invisible' });
    }
    try {
      return await linkWithPhoneNumber(currentUser, phone, settingsRecaptcha);
    } catch (err) {
      // A phone is already linked — unlink it first, then link the new one.
      if(err.code === 'auth/provider-already-linked'){
        await unlink(currentUser, 'phone');
        return await linkWithPhoneNumber(currentUser, phone, settingsRecaptcha);
      }
      throw err;
    }
  }

  document.getElementById(p + 'SendPhoneCodeBtn').addEventListener('click', async () => {
    const statusEl = document.getElementById(p + 'SettingsStatus');
    const phone = toE164(document.getElementById(p + 'NewPhoneCountry'), document.getElementById(p + 'NewPhoneNumber'));
    if(!phone){ statusEl.textContent = 'Enter a valid phone number, including country code.'; return; }
    const btn = document.getElementById(p + 'SendPhoneCodeBtn');
    btn.disabled = true;
    statusEl.textContent = 'Sending code…';
    try {
      settingsConfirmationResult = await linkNewPhone(phone);
      document.getElementById(p + 'PhoneCodeStep').hidden = false;
      statusEl.textContent = 'Code sent to ' + phone + '.';
    } catch (err) {
      statusEl.textContent = friendlyAuthError(err);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById(p + 'ConfirmPhoneCodeBtn').addEventListener('click', async () => {
    const statusEl = document.getElementById(p + 'SettingsStatus');
    const code = document.getElementById(p + 'PhoneCode').value.trim();
    const phone = toE164(document.getElementById(p + 'NewPhoneCountry'), document.getElementById(p + 'NewPhoneNumber'));
    if(!settingsConfirmationResult || !code){ statusEl.textContent = 'Enter the 6-digit code.'; return; }
    statusEl.textContent = 'Verifying…';
    try {
      await settingsConfirmationResult.confirm(code);
      if(!DEMO_MODE) await updateDoc(doc(db, 'users', currentUser.uid), { phone, phoneVerified: true });
      currentProfile.phone = phone;
      currentProfile.phoneVerified = true;
      statusEl.textContent = 'Phone verified and updated.';
      updateAccountSettingsDisplay(p);
      updateVerifyBanner();
      changePhoneForm.hidden = true;
      document.getElementById(p + 'PhoneCodeStep').hidden = true;
      document.getElementById(p + 'PhoneCode').value = '';
    } catch (err) {
      statusEl.textContent = friendlyAuthError(err);
    }
  });
}
wireAccountSettings('member');
wireAccountSettings('owner');

/* ---------------------------------------------------------------
   Booking: availability + Firestore-backed scheduling
   --------------------------------------------------------------- */
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function sessionTypeName(id){
  return (SESSION_TYPES[id] && SESSION_TYPES[id].name) || id;
}
// Admin views always show the ministry's own time zone explicitly (not
// just whatever zone the admin's own browser happens to be in), plus the
// booker's selected zone when it's on record and different.
function ownerBookingTimeLine(b){
  let line = formatLocalDateTime(b.date, b.time, BUSINESS_TZ) + ' (Ministry time)';
  if(b.clientTimeZone && b.clientTimeZone !== BUSINESS_TZ){
    line += ' · ' + formatLocalDateTime(b.date, b.time, b.clientTimeZone) + ' (' + tzAbbrFor(b.clientTimeZone) + ', booker’s time zone)';
  }
  return line;
}
function tzAbbrFor(tz){
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(new Date()).find(p => p.type === 'timeZoneName');
    return part ? part.value : '';
  } catch (err) { return ''; }
}
function businessTzAbbr(){ return tzAbbrFor(BUSINESS_TZ); }

// A short, common-case list (like the country-code list above) rather
// than every IANA zone — "Other" lets someone type any valid IANA name
// directly so nobody is locked out.
const COMMON_TIMEZONES = [
  { tz: 'America/New_York', label: 'Eastern Time (US & Canada)' },
  { tz: 'America/Chicago', label: 'Central Time (US & Canada)' },
  { tz: 'America/Denver', label: 'Mountain Time (US & Canada)' },
  { tz: 'America/Phoenix', label: 'Arizona (no DST)' },
  { tz: 'America/Los_Angeles', label: 'Pacific Time (US & Canada)' },
  { tz: 'America/Anchorage', label: 'Alaska Time' },
  { tz: 'Pacific/Honolulu', label: 'Hawaii Time' },
  { tz: 'America/Puerto_Rico', label: 'Atlantic Time (Puerto Rico)' },
  { tz: 'Europe/London', label: 'London' },
  { tz: 'Europe/Paris', label: 'Central Europe' },
  { tz: 'Africa/Lagos', label: 'West Africa (Lagos)' },
  { tz: 'Africa/Nairobi', label: 'East Africa (Nairobi)' },
  { tz: 'Africa/Johannesburg', label: 'South Africa' },
  { tz: 'Asia/Kolkata', label: 'India' },
  { tz: 'Asia/Dubai', label: 'Gulf (Dubai)' },
  { tz: 'Australia/Sydney', label: 'Sydney' },
];
function availabilitySummaryText(){
  if(AVAILABILITY_RULES.length === 0) return 'Please contact us to schedule a session.';
  const byWindow = {};
  AVAILABILITY_RULES.forEach(r => {
    const key = r.startTime + '-' + r.endTime;
    (byWindow[key] = byWindow[key] || []).push(DAY_NAMES[r.dayOfWeek]);
  });
  // Spell out "Eastern Time" rather than showing EST/EDT — the ministry's
  // timezone doesn't change, but which abbreviation is correct does (twice
  // a year), so the plain name reads right on every visit.
  const parts = Object.keys(byWindow).map(key => {
    const [start, end] = key.split('-');
    return byWindow[key].join(' and ') + ', ' + minutesToLabel(hhmmToMinutes(start)) + '–' + minutesToLabel(hhmmToMinutes(end)) + ' Eastern Time';
  });
  return 'Sessions are currently available ' + parts.join('; ') + '. Requests are sent for confirmation.';
}

const bookingDialog = document.getElementById('bookingDialog');
const closeBooking = document.getElementById('closeBooking');
const bookingForm = document.getElementById('bookingForm');
const bookingStatus = document.getElementById('bookingStatus');
const bookingSubmitBtn = document.getElementById('bookingSubmitBtn');
const bookingDateInput = document.getElementById('bookingDate');
const bookingTimeSelect = document.getElementById('bookingTime');
const bookingOptionsEl = document.getElementById('bookingOptions');
const bookingIntroEl = document.getElementById('bookingIntro');
const bookingTimeZoneSelect = document.getElementById('bookingTimeZone');

bookingDateInput.min = ministryToday();

/* Calendly-style month calendar. The native date input remains the
   form's source of truth, but is visually replaced by this calendar so
   all existing availability, hold, validation, and submission logic is
   preserved. */
let bookingCalendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
function calendarDateString(year, month, day){
  return year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
function calendarDatePotentiallyOpen(dateStr){
  if(dateStr < bookingDateInput.min) return false;
  if(SCHEDULING_SETTINGS.maxAdvanceDays){
    const max = new Date(Date.now() + SCHEDULING_SETTINGS.maxAdvanceDays * 86400000).toISOString().slice(0, 10);
    if(dateStr > max) return false;
  }
  if((DEMO_MODE && DEMO_BLOCKED_DATES.includes(dateStr)) || dateInAnyBlockoutRange(dateStr)) return false;
  const selected = document.querySelector('input[name="sessionType"]:checked');
  const service = selected ? selected.value : null;
  const hasHours = id => { const r = resolveAvailabilityWindows(dateStr, id); return !r.closed && r.windows.length > 0; };
  if(service) return hasHours(service);
  // No session type picked yet: open if any type's schedule has hours.
  const typeIds = Object.keys(SESSION_TYPES);
  return typeIds.length ? typeIds.some(hasHours) : hasHours(null);
}
function renderBookingCalendar(){
  const grid = document.getElementById('bookingCalendarGrid');
  const title = document.getElementById('bookingCalendarTitle');
  const prev = document.getElementById('bookingCalendarPrev');
  if(!grid || !title) return;
  const year = bookingCalendarMonth.getFullYear(), month = bookingCalendarMonth.getMonth();
  title.textContent = new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric'}).format(bookingCalendarMonth);
  const todayMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  if(prev) prev.disabled = bookingCalendarMonth <= todayMonth;
  const firstDow = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  let html = '';
  for(let i=0;i<firstDow;i++) html += '<span class="booking-calendar-blank"></span>';
  for(let day=1;day<=days;day++){
    const dateStr = calendarDateString(year, month, day);
    const open = calendarDatePotentiallyOpen(dateStr);
    const selected = bookingDateInput.value === dateStr;
    const today = bookingDateInput.min === dateStr;
    html += '<button type="button" class="booking-calendar-day' + (selected ? ' active' : '') + (today ? ' today' : '') + '" data-calendar-date="' + dateStr + '"' + (open ? '' : ' disabled') + ' aria-label="' + dateStr + '">' + day + '</button>';
  }
  grid.innerHTML = html;
}
document.getElementById('bookingCalendarPrev').addEventListener('click', () => {
  bookingCalendarMonth = new Date(bookingCalendarMonth.getFullYear(), bookingCalendarMonth.getMonth() - 1, 1);
  renderBookingCalendar();
});
document.getElementById('bookingCalendarNext').addEventListener('click', () => {
  bookingCalendarMonth = new Date(bookingCalendarMonth.getFullYear(), bookingCalendarMonth.getMonth() + 1, 1);
  renderBookingCalendar();
});
document.getElementById('bookingCalendarGrid').addEventListener('click', async event => {
  const day = event.target.closest('[data-calendar-date]');
  if(!day || day.disabled) return;
  bookingDateInput.value = day.dataset.calendarDate;
  renderBookingCalendar();
  document.getElementById('bookingStepDateNext').disabled = true;
  document.getElementById('bookingTimeButtons').innerHTML = '<p class="admin-hint">Loading available times…</p>';
  await loadTimeSlots();
  // On stacked/narrow layouts the generated times sit below the calendar.
  // Bring them into view so the visitor never mistakes a successful date
  // selection for a dead Continue button.
  if(window.matchMedia('(max-width: 760px)').matches){
    document.getElementById('bookingTimesHeading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // Focus follows the content: after picking a date, the natural next
  // stop is a time — this also means a screen reader user or keyboard
  // user doesn't have to hunt for the newly-appeared time buttons (and
  // moving focus onto an off-screen button already scrolls it into view
  // natively, on any screen size, not just the narrow one handled above).
  const firstTimeBtn = document.querySelector('#bookingTimeButtons .booking-time-btn');
  if(firstTimeBtn) firstTimeBtn.focus();
});

if(bookingTimeZoneSelect){
  bookingTimeZoneSelect.innerHTML = COMMON_TIMEZONES.map(z =>
    '<option value="' + z.tz + '">' + escapeHtml(z.label) + ' (' + tzAbbrFor(z.tz) + ')</option>'
  ).join('') + '<option value="__other__">Other — type your time zone</option>';
}
function setDetectedTimeZoneDefault(){
  if(!bookingTimeZoneSelect) return;
  let detected = 'America/New_York';
  try { detected = Intl.DateTimeFormat().resolvedOptions().timeZone || detected; } catch (err) { /* keep default */ }
  const match = COMMON_TIMEZONES.find(z => z.tz === detected);
  bookingTimeZoneSelect.value = match ? detected : '__other__';
  if(!match){
    const opt = bookingTimeZoneSelect.querySelector('option[value="__other__"]');
    if(opt) opt.textContent = detected + ' (detected)';
    bookingTimeZoneSelect.dataset.otherTz = detected;
  }
}
function selectedBookingTimeZone(){
  if(!bookingTimeZoneSelect) return undefined;
  if(bookingTimeZoneSelect.value === '__other__') return bookingTimeZoneSelect.dataset.otherTz || undefined;
  return bookingTimeZoneSelect.value;
}
// The old copy always said "Eastern Time" even after a visitor picked a
// different zone for the buttons themselves — directly contradicting
// what was on screen. This keeps the sentence honest about which zone
// the times are actually shown in, and only mentions Eastern separately
// when it's not already the same zone (see rendered ministry-time note
// on each button in populateTimeSelect below).
function updateBookingTimeZoneNote(){
  const note = document.getElementById('bookingTimeZoneNote');
  if(!note || !bookingTimeZoneSelect) return;
  const tz = selectedBookingTimeZone();
  const selectedOpt = bookingTimeZoneSelect.options[bookingTimeZoneSelect.selectedIndex];
  const zoneName = (selectedOpt ? selectedOpt.textContent : '') || tz || 'your time zone';
  note.textContent = (tz && tz === BUSINESS_TZ)
    ? 'Times are shown in your selected time zone: ' + zoneName + '.'
    : 'Times are shown in your selected time zone: ' + zoneName + '. Ministry hours are Eastern Time (' + businessTzAbbr() + ') — shown next to each time below.';
}
if(bookingTimeZoneSelect){
  bookingTimeZoneSelect.addEventListener('change', () => {
    if(bookingTimeZoneSelect.value === '__other__' && !bookingTimeZoneSelect.dataset.otherTz){
      const typed = window.prompt('Type your time zone (example: Europe/Berlin):', 'America/New_York');
      if(typed){
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: typed }); // throws if invalid
          bookingTimeZoneSelect.dataset.otherTz = typed;
          const opt = bookingTimeZoneSelect.querySelector('option[value="__other__"]');
          if(opt) opt.textContent = typed;
        } catch (err) {
          bookingStatus.textContent = "That doesn't look like a valid time zone — try a format like Europe/Berlin.";
        }
      }
    }
    updateBookingTimeZoneNote();
    loadTimeSlots();
  });
}

function renderBookingOptions(){
  if(!bookingOptionsEl) return;
  const types = Object.keys(SESSION_TYPES)
    .map(id => ({ id, ...SESSION_TYPES[id] }))
    .filter(t => t.active !== false && (t.id === '15-minute' || t.id === '30-minute'))
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  bookingOptionsEl.innerHTML = types.map((t, i) => (
    '<label class="booking-option">' +
      '<input type="radio" name="sessionType" value="' + escapeHtml(t.id) + '"' + (i === 0 ? ' checked' : '') + ' />' +
      '<span class="booking-option-body">' +
        '<strong>' + escapeHtml(t.name) + '</strong>' +
        (t.durationMinutes ? '<span class="booking-option-duration">' + t.durationMinutes + ' minutes</span>' : '') +
        '<small>' + escapeHtml(t.description || '') + '</small>' +
        '<span class="booking-option-foot">' +
          '<span class="booking-option-price">' + (t.price ? '$' + Number(t.price).toFixed(2) : 'Free') + '</span>' +
          '<span class="booking-option-select">Select</span>' +
        '</span>' +
      '</span>' +
    '</label>'
  )).join('');
  bookingOptionsEl.querySelectorAll('input[name="sessionType"]').forEach(radio => {
    radio.addEventListener('change', loadTimeSlots);
  });
}
renderBookingOptions();
if(bookingIntroEl) bookingIntroEl.textContent = availabilitySummaryText();

// A one-off override for a date replaces its normal weekly windows
// entirely; otherwise the weekday's AVAILABILITY_RULES apply. Pulled out
// of computeOpenSlots so createHold()/createBooking() can resolve the
// same window (for its capacity/duration/buffers) when writing a public
// `slots` doc, without duplicating the override-vs-rule logic.
// Windows for one SCHEDULE on a date. `src` lets the owner calendar ask
// the same question of the unsaved draft ({ rules, overrides }); the
// booking flow always uses the live data. `sessionTypeId` (optional)
// still honours older windows limited to specific session types.
function resolveScheduleWindows(dateStr, scheduleId, sessionTypeId, src){
  const rules = src ? src.rules : AVAILABILITY_RULES;
  const overrides = src ? src.overrides : AVAILABILITY_OVERRIDES;
  const typeOk = w => !w.sessionTypeIds || w.sessionTypeIds.length === 0 || !sessionTypeId || w.sessionTypeIds.includes(sessionTypeId);
  const override = overrides[overrideKey(dateStr, scheduleId)];
  if(override){
    if(override.closed) return { windows: [], closed: true, override };
    return { closed: false, override, windows: (override.windows || []).filter(typeOk) };
  }
  const weekday = new Date(dateStr + 'T12:00:00').getDay();
  return { closed: false, windows: rules.filter(r => r.dayOfWeek === weekday && scheduleIdOf(r) === scheduleId && typeOk(r)) };
}
// A session type follows the schedule it's assigned to.
function resolveAvailabilityWindows(dateStr, sessionTypeId){
  return resolveScheduleWindows(dateStr, sessionTypeId ? scheduleIdForType(sessionTypeId) : DEFAULT_SCHEDULE_ID, sessionTypeId);
}
// What a NEW `slots` doc should contain for a given date/time/session —
// used at hold- and booking-creation time (before any doc exists yet),
// mirroring the capacity/duration/buffer math computeOpenSlots() used to
// decide this time button should even be shown.
function slotMetaForBooking(dateStr, hhmm, sessionTypeId){
  const { windows } = resolveAvailabilityWindows(dateStr, sessionTypeId);
  const startMin = hhmmToMinutes(hhmm);
  const win = windows.find(w => startMin >= hhmmToMinutes(w.startTime) && startMin < hhmmToMinutes(w.endTime));
  const type = SESSION_TYPES[sessionTypeId] || {};
  return {
    capacity: (win && win.capacity) || SCHEDULING_SETTINGS.defaultCapacityPerSlot || 1,
    durationMinutes: type.durationMinutes || 30,
    bufferBeforeMin: type.bufferBeforeMin || 0,
    bufferAfterMin: type.bufferAfterMin || 0
  };
}

// Returns one entry per currently-occupied time on that date. In
// production this reads the PUBLIC `slots` collection — not `bookings`,
// which firestore.rules correctly restricts to the admin and the
// booker themself, so a guest visitor's browser can never query it
// directly. A slot doc already carries no personal data (see
// createBooking()) and is the aggregate for its exact time (its `count`
// field), so unlike the old per-booking list this needs no separate
// grouping step — computeOpenSlots() below sums `count` across entries
// sharing a time only because demo mode still hands back one raw entry
// per booking.
async function bookedIntervalsForDate(dateStr){
  function toInterval(time, durationMinutes, bufferBeforeMin, bufferAfterMin, count){
    const start = hhmmToMinutes(time);
    const dur = durationMinutes || 30;
    return { time, start, end: start + dur, bufferBefore: bufferBeforeMin || 0, bufferAfter: bufferAfterMin || 0, count: count || 1 };
  }
  if(DEMO_MODE){
    return DEMO_BOOKINGS.filter(b => b.date === dateStr && b.status !== 'declined' && b.status !== 'cancelled').map(b => {
      const type = SESSION_TYPES[b.sessionType] || {};
      return toInterval(b.time, type.durationMinutes, type.bufferBeforeMin, type.bufferAfterMin, 1);
    });
  }
  const snap = await getDocs(query(collection(db, 'slots'), where('date', '==', dateStr)));
  const intervals = [];
  snap.forEach(docSnap => {
    const s = docSnap.data();
    intervals.push(toInterval(s.time, s.durationMinutes, s.bufferBeforeMin, s.bufferAfterMin, s.count));
  });
  return intervals;
}

// Active (non-expired) temporary holds for a date — see "Temporary slot
// holds" below. A hold occupies its exact slot the same way a booking
// occupies it for capacity purposes, but carries no buffer of its own.
async function activeHoldsForDate(dateStr){
  const now = Date.now();
  if(DEMO_MODE){
    return DEMO_HOLDS.filter(h => h.date === dateStr && h.expiresAt > now);
  }
  try {
    const snap = await getDocs(query(collection(db, 'bookingHolds'), where('date', '==', dateStr)));
    const holds = [];
    snap.forEach(d => { const h = d.data(); if((h.expiresAt || 0) > now) holds.push({ id: d.id, ...h }); });
    return holds;
  } catch (err) { return []; }
}

function dateInAnyBlockoutRange(dateStr){
  return BLOCKOUT_RANGES.some(r => dateStr >= r.startDate && dateStr <= r.endDate);
}

// dayOfWeek/startTime/endTime come straight out of Firestore (an admin
// could in principle hand-edit a doc into something malformed) — a bad
// window is dropped rather than allowed to throw or silently generate
// nonsense start times, so the worst case is "fewer windows than
// expected" (still a real, visible state below) instead of a blank
// panel or an uncaught exception.
function isValidAvailabilityWindow(w){
  const hhmmPattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  return !!w && hhmmPattern.test(w.startTime || '') && hhmmPattern.test(w.endTime || '') &&
    hhmmToMinutes(w.startTime) < hhmmToMinutes(w.endTime);
}

async function computeOpenSlots(dateStr, duration, sessionTypeId){
  if(!dateStr) return { ok: false, reason: 'Choose a date first', kind: 'no-date' };
  if(!sessionTypeId || !SESSION_TYPES[sessionTypeId] || !(Number(duration) > 0)){
    return { ok: false, reason: 'We could not load availability. Please refresh or try again.', kind: 'invalid-config' };
  }
  if(SCHEDULING_SETTINGS.bookingPaused) return { ok: false, reason: 'Booking is temporarily paused — please check back soon', kind: 'paused' };
  // Times that have already passed on the ministry's clock are never
  // offered (before this, earlier times on today's date still showed).
  const ministryNow = ministryNowParts();
  if(dateStr < ministryNow.date) return { ok: false, reason: 'That date has already passed — please choose another', kind: 'no-availability' };
  if(SCHEDULING_SETTINGS.minNoticeHours){
    const earliestDateStr = new Date(Date.now() + SCHEDULING_SETTINGS.minNoticeHours * 3600000).toISOString().slice(0, 10);
    if(dateStr < earliestDateStr) return { ok: false, reason: 'That date is too soon — please choose a later date', kind: 'no-availability' };
  }
  if(SCHEDULING_SETTINGS.maxAdvanceDays){
    const maxDateStr = new Date(Date.now() + SCHEDULING_SETTINGS.maxAdvanceDays * 86400000).toISOString().slice(0, 10);
    if(dateStr > maxDateStr) return { ok: false, reason: 'That date is too far out — please choose a closer date', kind: 'no-availability' };
  }
  // Single-date blocks (existing mechanism) and multi-day blockout ranges
  // (vacations/holidays) both rule a date out entirely.
  if(DEMO_MODE){
    if(DEMO_BLOCKED_DATES.includes(dateStr)) return { ok: false, reason: 'Not available on that date — please choose another', kind: 'no-availability' };
  } else {
    try {
      const blockSnap = await getDoc(doc(db, 'blockouts', dateStr));
      if(blockSnap.exists()) return { ok: false, reason: 'Not available on that date — please choose another', kind: 'no-availability' };
    } catch (err) {
      console.error('[booking] could not read blockouts/' + dateStr, err);
      return { ok: false, reason: 'We could not load availability. Please refresh or try again.', kind: err.code === 'permission-denied' ? 'permission-denied' : 'network' };
    }
  }
  if(dateInAnyBlockoutRange(dateStr)) return { ok: false, reason: 'Not available on that date — please choose another', kind: 'no-availability' };

  // The Ministry owner hasn't configured any weekly hours yet (and there's
  // no one-off override either) — this is the real, honest "nothing to
  // show" state, not an error, and never falls back to sample times.
  const typeScheduleId = scheduleIdForType(sessionTypeId);
  if(!AVAILABILITY_RULES.some(r => scheduleIdOf(r) === typeScheduleId) && !AVAILABILITY_OVERRIDES[overrideKey(dateStr, typeScheduleId)]){
    return { ok: false, reason: 'No booking times are currently available. Please check back soon.', kind: 'no-availability' };
  }
  // A one-off override for this exact date replaces the normal weekly
  // windows entirely (extra hours, reduced hours, or fully closed).
  const resolved = resolveAvailabilityWindows(dateStr, sessionTypeId);
  if(resolved.closed) return { ok: false, reason: 'Not available on that date — please choose another', kind: 'no-availability' };
  const windows = resolved.windows.filter(isValidAvailabilityWindow);
  if(windows.length === 0) return { ok: false, reason: 'No sessions available on that day — please try another date', kind: 'no-availability' };

  let booked, holds;
  try {
    [booked, holds] = await Promise.all([bookedIntervalsForDate(dateStr), activeHoldsForDate(dateStr)]);
  } catch (err) {
    console.error('[booking] could not load occupied slots/holds for ' + dateStr, err);
    return { ok: false, reason: 'We could not load availability. Please refresh or try again.', kind: err.code === 'permission-denied' ? 'permission-denied' : 'network' };
  }
  const totalBooked = booked.reduce((sum, b) => sum + (b.count || 1), 0);
  if(SCHEDULING_SETTINGS.maxBookingsPerDay && totalBooked >= SCHEDULING_SETTINGS.maxBookingsPerDay){
    return { ok: false, reason: 'No open times on that date — the daily appointment limit has been reached', kind: 'no-availability' };
  }
  const heldTimes = new Set(holds.map(h => h.time));
  const countsByTime = {};
  booked.forEach(b => { countsByTime[b.time] = (countsByTime[b.time] || 0) + (b.count || 1); });

  const openStarts = new Set();
  windows.forEach(win => {
    const capacity = win.capacity || SCHEDULING_SETTINGS.defaultCapacityPerSlot || 1;
    const winStart = hhmmToMinutes(win.startTime);
    const winEnd = hhmmToMinutes(win.endTime);
    for(let start = winStart; start + duration <= winEnd; start += duration){
      const end = start + duration;
      const hhmm = minutesToHHMM(start);
      if(dateStr === ministryNow.date && start <= ministryNow.minutes) continue;
      if(heldTimes.has(hhmm)) continue;
      const atCapacity = (countsByTime[hhmm] || 0) >= capacity;
      if(atCapacity) continue;
      const bufferConflict = booked.some(b => {
        if(b.time === hhmm) return false; // same-slot sharing is governed by capacity, not buffer
        const bStart = b.start - b.bufferBefore;
        const bEnd = b.end + b.bufferAfter;
        return start < bEnd && end > bStart;
      });
      if(bufferConflict) continue;
      openStarts.add(start);
    }
  });
  if(openStarts.size === 0) return { ok: false, reason: 'No available times for this date. Please choose another date.', kind: 'no-availability' };
  return { ok: true, openStarts: Array.from(openStarts).sort((a, b) => a - b) };
}

async function populateTimeSelect(selectEl, dateStr, duration, sessionTypeId, tz){
  selectEl.innerHTML = '';
  selectEl.disabled = true;
  if(!dateStr){
    selectEl.appendChild(new Option('Choose a date first', ''));
    return;
  }
  selectEl.appendChild(new Option('Loading available times…', ''));
  const result = await computeOpenSlots(dateStr, duration, sessionTypeId);
  selectEl.innerHTML = '';
  if(!result.ok){
    selectEl.appendChild(new Option(result.reason, ''));
    return;
  }
  selectEl.appendChild(new Option('Choose a time', ''));
  // Bug fixed here: this used to label the ET clock value with the
  // VISITOR's zone abbreviation (e.g. "2:00 PM PST" when 2:00 PM was
  // actually the Eastern wall-clock time) — contradictory information.
  // The ministry-time parenthetical is now always tagged with its own
  // correct abbreviation, and only shown at all when it actually differs
  // from what's already on screen.
  result.openStarts.forEach(start => {
    const hhmm = minutesToHHMM(start);
    const localLabel = formatLocalTime(dateStr, hhmm, tz);
    const text = (tz && tz !== BUSINESS_TZ)
      ? localLabel + ' (' + minutesToLabel(start) + ' ' + businessTzAbbr() + ' ministry time)'
      : localLabel;
    selectEl.appendChild(new Option(text, hhmm));
  });
  selectEl.disabled = false;
}

async function loadTimeSlots(){
  try {
    await releaseCurrentHold();
    const dateStr = bookingDateInput.value;
    const checkedInput = document.querySelector('input[name="sessionType"]:checked');
    if(!checkedInput) return;
    const service = checkedInput.value;
    await populateTimeSelect(bookingTimeSelect, dateStr, SESSION_TYPES[service] && SESSION_TYPES[service].durationMinutes, service, selectedBookingTimeZone());
    renderBookingTimeButtons();
  } catch (err) {
    // Never fail silently: the real cause goes to the console (no
    // personal data ever touches this path, so it's safe to log in
    // full), while the visitor only ever sees the one safe, generic
    // message — this is one of the required non-blank states, not a
    // fallback that only sometimes shows.
    console.error('[booking] loadTimeSlots failed', err);
    bookingTimeSelect.innerHTML = '<option value="">We could not load availability. Please refresh or try again.</option>';
    bookingTimeSelect.disabled = true;
    renderBookingTimeButtons();
    bookingStatus.textContent = 'We could not load availability. Please refresh or try again.';
  }
}

/* ---------------------------------------------------------------
   One-on-One booking wizard — Select Session → Choose Date → Choose
   Time → Details & Payment → Confirmation. One <form> the whole way
   through (so the existing submit handler/validation below is
   untouched); this layer only shows/hides panels and keeps the left
   summary panel in sync with what's been chosen so far.
   --------------------------------------------------------------- */
const BOOKING_WIZARD_STEPS = ['session', 'date', 'details', 'confirm'];
let bookingWizardStep = 'session';
function showBookingWizardStep(name){
  bookingWizardStep = name;
  document.querySelectorAll('.booking-step[data-booking-step]').forEach(el => { el.hidden = el.dataset.bookingStep !== name; });
  const idx = BOOKING_WIZARD_STEPS.indexOf(name);
  document.querySelectorAll('#bookingStepStrip .oneonone-step').forEach(el => {
    const stepIdx = BOOKING_WIZARD_STEPS.indexOf(el.dataset.stepIndicator);
    el.classList.toggle('active', stepIdx === idx);
    el.classList.toggle('completed', stepIdx < idx);
  });
}
function selectedSessionType(){
  const checked = document.querySelector('input[name="sessionType"]:checked');
  return checked ? SESSION_TYPES[checked.value] : null;
}
function updateBookingSummaryPanel(){
  const art = document.getElementById('bookingSummaryArt');
  const meta = document.getElementById('bookingSummaryMeta');
  const desc = document.getElementById('bookingSummaryDesc');
  const title = document.getElementById('bookingTitle');
  const t = selectedSessionType();
  if(!t){ return; }
  title.textContent = t.name;
  desc.textContent = t.description || '';
  art.className = 'checkout-summary' + (t.imageUrl ? '' : ' ' + teachingArtClass(t.name));
  art.style.backgroundImage = t.imageUrl ? "url('" + t.imageUrl.replace(/'/g, '%27') + "')" : '';
  const parts = [t.durationMinutes + ' Minutes', t.price ? '$' + Number(t.price).toFixed(0) : 'Free'];
  if(bookingDateInput.value) parts.push(formatTeachingDate ? formatTeachingDate(bookingDateInput.value) : bookingDateInput.value);
  if(bookingTimeSelect.value) parts.push(formatLocalTime(bookingDateInput.value, bookingTimeSelect.value, selectedBookingTimeZone()));
  meta.innerHTML = parts.map(p => '<span>' + escapeHtml(p) + '</span>').join('');
  updateBookingModalSummary();
}
// Booking dialog summary column — a read-only mirror of the current
// selection (session, duration, date, time, price). It never writes to
// the form; it re-reads it whenever the session, date, time or time zone
// changes (wired just below).
function updateBookingModalSummary(){
  const box = document.getElementById('bookingModalSummary');
  if(!box) return;
  const set = (key, text) => { const el = box.querySelector('[data-bm-summary="' + key + '"]'); if(el) el.textContent = text; };
  const t = selectedSessionType();
  const dateStr = bookingDateInput.value;
  const time = bookingTimeSelect.value;
  set('session', t ? t.name : '—');
  set('duration', t && t.durationMinutes ? t.durationMinutes + ' minutes' : '—');
  set('price', t ? (t.price ? '$' + Number(t.price).toFixed(2) : 'Free') : '—');
  set('date', dateStr
    ? new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(dateStr + 'T12:00:00'))
    : 'Not selected');
  set('time', dateStr && time ? formatLocalTime(dateStr, time, selectedBookingTimeZone()) : 'Not selected');
  box.dataset.hasDate = dateStr ? 'true' : 'false';
  box.dataset.hasTime = dateStr && time ? 'true' : 'false';
  // Keep the heading in step with the chosen session even before the
  // visitor moves past step 1 (updateBookingSummaryPanel sets it later too).
  const title = document.getElementById('bookingTitle');
  const desc = document.getElementById('bookingSummaryDesc');
  if(t && title) title.textContent = t.name;
  if(t && desc) desc.textContent = t.description || '';
}
bookingOptionsEl?.addEventListener('change', updateBookingModalSummary);
bookingTimeSelect.addEventListener('change', updateBookingModalSummary);
bookingTimeZoneSelect?.addEventListener('change', updateBookingModalSummary);
{
  const timesWrap = document.getElementById('bookingTimeButtons');
  if(timesWrap) new MutationObserver(updateBookingModalSummary).observe(timesWrap, { childList: true });
  updateBookingModalSummary();
}
// The time buttons are a real ARIA radio group (role="radiogroup" is on
// the wrapper in the markup) rather than plain buttons with a CSS
// .active class standing in for selection state — aria-checked carries
// the actual selected state to screen readers, and roving tabindex (only
// the checked/first button is in the Tab order; arrow keys move both
// focus and selection the way a native radio group would) means a
// visitor tabs to the group once instead of through every time in it.
function renderBookingTimeButtons(){
  const wrap = document.getElementById('bookingTimeButtons');
  if(!wrap) return;
  const heading = document.getElementById('bookingTimesHeading');
  const hint = document.getElementById('bookingSelectTimeHint');
  const dateStr = bookingDateInput.value;
  if(heading){
    if(dateStr){
      const formatted = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(dateStr + 'T12:00:00'));
      heading.textContent = 'Available Times for ' + formatted;
    } else {
      heading.textContent = 'Available Times';
    }
  }
  const opts = Array.from(bookingTimeSelect.options).filter(o => o.value);
  if(bookingTimeSelect.disabled || opts.length === 0){
    const msg = bookingTimeSelect.options[0] ? bookingTimeSelect.options[0].text : 'Choose a date first';
    wrap.innerHTML = '<p class="admin-hint">' + escapeHtml(msg) + '</p>';
    document.getElementById('bookingStepDateNext').disabled = true;
    if(hint) hint.hidden = true;
    return;
  }
  const tz = selectedBookingTimeZone();
  const showMinistryTime = !!tz && tz !== BUSINESS_TZ;
  wrap.innerHTML = opts.map((o, i) => {
    const hhmm = o.value;
    const checked = hhmm === bookingTimeSelect.value;
    const localLabel = formatLocalTime(dateStr, hhmm, tz);
    const etLine = showMinistryTime
      ? '<small class="booking-time-btn-et">' + escapeHtml(minutesToLabel(hhmmToMinutes(hhmm)) + ' ' + businessTzAbbr() + ' ministry time') + '</small>'
      : '';
    const roving = checked || (!bookingTimeSelect.value && i === 0) ? '0' : '-1';
    return '<button type="button" class="booking-time-btn" role="radio" aria-checked="' + checked +
      '" tabindex="' + roving + '" data-time="' + escapeHtml(hhmm) + '">' + escapeHtml(localLabel) + etLine + '</button>';
  }).join('');
  document.querySelectorAll('#bookingTimeButtons .booking-time-btn.active').forEach(b => b.classList.remove('active'));
  const activeBtn = wrap.querySelector('[aria-checked="true"]');
  if(activeBtn) activeBtn.classList.add('active');
  document.getElementById('bookingStepDateNext').disabled = true;
  if(hint) hint.hidden = false;
}
function selectBookingTimeButton(btn){
  if(!btn) return;
  document.querySelectorAll('#bookingTimeButtons .booking-time-btn').forEach(b => {
    const isBtn = b === btn;
    b.classList.toggle('active', isBtn);
    b.setAttribute('aria-checked', String(isBtn));
    b.tabIndex = isBtn ? 0 : -1;
  });
  bookingTimeSelect.value = btn.dataset.time;
  bookingTimeSelect.dispatchEvent(new Event('change'));
}
document.getElementById('bookingTimeButtons').addEventListener('click', event => {
  const btn = event.target.closest('.booking-time-btn');
  if(!btn) return;
  selectBookingTimeButton(btn);
});
// Left/Up and Right/Down move through the group the way a native radio
// group does (and pick the newly-focused time immediately, same as a
// real radio input); Home/End jump to the first/last available time.
document.getElementById('bookingTimeButtons').addEventListener('keydown', event => {
  if(!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(document.querySelectorAll('#bookingTimeButtons .booking-time-btn'));
  if(!buttons.length) return;
  const currentIndex = buttons.indexOf(document.activeElement);
  if(currentIndex === -1) return;
  let nextIndex = currentIndex;
  if(event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % buttons.length;
  else if(event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
  else if(event.key === 'Home') nextIndex = 0;
  else if(event.key === 'End') nextIndex = buttons.length - 1;
  event.preventDefault();
  selectBookingTimeButton(buttons[nextIndex]);
  buttons[nextIndex].focus();
});
// An account is required to book (ministry policy) — a signed-out
// visitor can still open the dialog and browse session types, but is
// stopped right here, before ever reaching date/time selection or
// creating a hold, and prompted to sign in or create an account. This
// mirrors requireAccountForTeachingRegister()/resumePendingTeachingRegistration()
// below, the same established pattern already used for class
// registration. Only the selected SERVICE is preserved across the
// interruption (not a date/time — none has been picked yet at this
// point), and everything downstream (recheck availability, create the
// hold) just happens naturally by continuing through the normal wizard
// once they're back.
let pendingBookingService = null;
function requireAccountForBooking(){
  pendingBookingService = document.querySelector('input[name="sessionType"]:checked')?.value || null;
  bookingDialog.close();
  showAuthPanel('signin');
  showPortalView('prospect');
  const title = memberPortalDialog.querySelector('#memberPortalTitle');
  if(title) title.textContent = 'Sign in to continue booking your session.';
  memberPortalDialog.showModal();
}
function resumePendingBooking(){
  if(!pendingBookingService) return;
  const service = pendingBookingService;
  pendingBookingService = null;
  memberPortalDialog.close();
  openBooking(service);
  bookingStatus.textContent = '';
  updateBookingSummaryPanel();
  showBookingWizardStep('date');
  renderBookingCalendar();
  loadTimeSlots();
}
document.getElementById('bookingStepSessionNext').addEventListener('click', () => {
  if(!document.querySelector('input[name="sessionType"]:checked')){ bookingStatus.textContent = 'Choose a session to continue.'; return; }
  if(!currentUser){ requireAccountForBooking(); return; }
  bookingStatus.textContent = '';
  updateBookingSummaryPanel();
  showBookingWizardStep('date');
  renderBookingCalendar();
  loadTimeSlots();
});
document.getElementById('bookingStepDateNext').addEventListener('click', () => {
  if(!bookingTimeSelect.value){
    bookingStatus.textContent = 'Choose an available time to continue.';
    return;
  }
  bookingStatus.textContent = '';
  updateBookingSummaryPanel();
  showBookingWizardStep('details');
  renderBookingOrderSummary();
});
bookingDateInput.addEventListener('input', () => {
  document.getElementById('bookingStepDateNext').disabled = true;
  loadTimeSlots();
});
document.querySelectorAll('[data-booking-back]').forEach(btn => {
  btn.addEventListener('click', () => showBookingWizardStep(btn.dataset.bookingBack));
});
function renderBookingOrderSummary(){
  const wrap = document.getElementById('bookingOrderSummary');
  if(!wrap) return;
  const t = selectedSessionType();
  if(!t) return;
  const price = Number(t.price) || 0;
  const pricing = siteManagement ? siteManagement.pricing('oneonone', price) : { total: price };
  const discountRow = siteManagement ? siteManagement.discountSummaryHtml('oneonone', price) : '';
  wrap.innerHTML =
    '<div class="checkout-order-row"><span>' + escapeHtml(t.name) + '</span><span>' + (price ? '$' + price.toFixed(2) : 'Free') + '</span></div>' +
    '<div class="checkout-order-row"><span>' + escapeHtml(formatLocalDateTime(bookingDateInput.value, bookingTimeSelect.value, selectedBookingTimeZone())) + '</span><span></span></div>' +
    discountRow +
    '<div class="checkout-order-total"><span>Total</span><span>' + (pricing.total ? '$' + pricing.total.toFixed(2) : 'Free') + '</span></div>';
}
function openPolicyView(key){
  const p = policyRecord(key);
  if(!p) return;
  document.getElementById('policyViewTitle').textContent = p.title || POLICY_DEFAULT_TITLES[key] || key;
  document.getElementById('policyViewText').textContent = p.text || '';
  document.getElementById('policyViewUpdated').textContent = p.lastUpdated ? 'Last updated ' + policyLastUpdatedDisplay(p.lastUpdated) : '';
  document.getElementById('policyViewDialog').showModal();
}
document.getElementById('bookingViewTerms').addEventListener('click', () => openPolicyView('terms'));
document.getElementById('bookingViewNoRefund').addEventListener('click', () => openPolicyView('noRefund'));
document.getElementById('teachingRegisterViewNoRefund').addEventListener('click', () => openPolicyView('noRefund'));
document.getElementById('closePolicyView').addEventListener('click', () => document.getElementById('policyViewDialog').close());
document.getElementById('bookingConfirmCloseBtn').addEventListener('click', () => {
  bookingDialog.close();
  if(siteManagement) siteManagement.resetCheckout('oneonone');
});
document.getElementById('bookingCopyIdBtn').addEventListener('click', event => {
  copyConfirmationId(document.getElementById('bookingConfirmId').textContent, event.currentTarget);
});
document.getElementById('bookingAddCalendarBtn').addEventListener('click', () => {
  const b = DEMO_BOOKINGS.find(x => x.id === bookingForm.dataset.lastBookingId);
  if(!b) return;
  downloadIcsEvent({ title: sessionTypeName(b.sessionType), description: 'The Unveiled Assembly — ' + sessionTypeName(b.sessionType), location: 'Live on Zoom', dateStr: b.date, hhmm: b.time, durationMinutes: SESSION_TYPES[b.sessionType]?.durationMinutes || 30 });
});
document.getElementById('bookingViewSessionsBtn').addEventListener('click', () => {
  bookingDialog.close();
  // Reaching this confirmation step at all already required signing in
  // or registering — requireAccountForBooking() gates every path into
  // Details/Payment before this point (the session-step Continue button
  // on every other page, and the inline "Continue To Confirm" button on
  // the One-on-One page). So currentUser is always set here; there's no
  // signed-out case left to handle.
  openPortal();
  showMemberTab('sessions');
});

function openBooking(service){
  // The One-on-One page keeps session/date/time inline on the page
  // itself (see renderOneOnOnePage()) rather than behind this dialog —
  // every "Book A Session" trigger on that page (nav, hero, closing,
  // a specific session card) is redirected there instead of opening a
  // dialog whose Session/Date steps have nothing left in them on that
  // page. Every other page's booking dialog is completely unaffected.
  if(document.body.dataset.page === 'one-on-one') return openOneOnOneInline(service);
  bookingForm.reset();
  if(siteManagement) siteManagement.resetCheckout('oneonone');
  bookingStatus.textContent = '';
  document.getElementById('bookingStepDateNext').disabled = true;
  if(service){
    const serviceChoice = document.querySelector('input[name="sessionType"][value="' + service + '"]');
    if(serviceChoice) serviceChoice.checked = true;
  }
  if(currentUser && currentProfile){
    document.getElementById('bookingName').value = currentProfile.name || '';
    document.getElementById('bookingEmail').value = currentProfile.email || '';
  }
  setDetectedTimeZoneDefault();
  updateBookingTimeZoneNote();
  bookingCalendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  renderBookingCalendar();
  updateBookingSummaryPanel();
  bookingDialog.showModal();
  // A signed-in visitor who tapped a specific session card already told
  // us which session they want — re-showing the "confirm your session"
  // step would just be a redundant extra click, so jump straight to
  // date/time. Nobody without an account gets this shortcut: the
  // Continue button on the session step is still what calls
  // requireAccountForBooking(), same auth gate as before, untouched.
  if(service && currentUser){
    showBookingWizardStep('date');
    loadTimeSlots();
    return;
  }
  showBookingWizardStep('session');
}
window.openBooking = openBooking; // pages can trigger booking directly, e.g. Prayer CTAs
window.openPolicyView = openPolicyView; // give.html's own inline module can't see app.js's module scope otherwise

document.addEventListener('click', event => {
  const trigger = event.target.closest('.book-session');
  if(trigger) openBooking(trigger.dataset.service);
});
closeBooking.addEventListener('click', () => bookingDialog.close());
bookingDialog.addEventListener('click', event => {
  if(event.target === bookingDialog) bookingDialog.close();
});
// Fires on the X button, backdrop click, and Esc — one place to always
// release whatever slot hold this visitor was sitting on.
bookingDialog.addEventListener('close', () => { releaseCurrentHold(); });
bookingDateInput.addEventListener('change', loadTimeSlots);

/* ---------------------------------------------------------------
   Temporary slot holds — while someone has an open time selected in
   the booking dialog, nobody else can take it. Released automatically
   when they pick a different time/date, close the dialog, finish
   booking, or after HOLD_DURATION_MS with no action. This is real
   (Firestore-backed) on the production domain and demo-only (in
   memory) everywhere else, same split as the rest of the system.
   --------------------------------------------------------------- */
const HOLD_DURATION_MS = 10 * 60 * 1000;
let currentHoldDate = null;
let currentHoldTime = null;
let holdCountdownTimer = null;
const bookingHoldNotice = document.getElementById('bookingHoldNotice');

function holdIdFor(dateStr, time){ return dateStr + '_' + time + '_hold'; }

async function createHold(dateStr, time, sessionTypeId){
  const expiresAt = Date.now() + HOLD_DURATION_MS;
  const holdId = holdIdFor(dateStr, time);
  if(DEMO_MODE){
    const existing = DEMO_HOLDS.find(h => h.id === holdId && h.expiresAt > Date.now());
    if(existing) throw new Error('slot-taken');
    DEMO_HOLDS = DEMO_HOLDS.filter(h => h.id !== holdId);
    DEMO_HOLDS.push({ id: holdId, date: dateStr, time, sessionTypeId, expiresAt });
    return { expiresAt };
  }
  const { capacity } = slotMetaForBooking(dateStr, time, sessionTypeId);
  const holdRef = doc(db, 'bookingHolds', holdId);
  const slotRef = doc(db, 'slots', dateStr + '_' + time);
  await runTransaction(db, async (tx) => {
    const holdSnap = await tx.get(holdRef);
    if(holdSnap.exists() && (holdSnap.data().expiresAt || 0) > Date.now()) throw new Error('slot-taken');
    const slotSnap = await tx.get(slotRef);
    const currentCount = slotSnap.exists() ? (slotSnap.data().count || 0) : 0;
    if(currentCount >= capacity) throw new Error('slot-taken');
    tx.set(holdRef, { date: dateStr, time, sessionTypeId, expiresAt, createdAt: serverTimestamp() });
  });
  return { expiresAt };
}

// Deleting a hold early (picking a different time, closing the dialog)
// is now only actually honored by firestore.rules once the hold has
// genuinely expired server-side, or by an admin — see the rule comment
// for why an anonymous hold can't otherwise tell "its own creator
// releasing it early" apart from "a stranger sniping someone else's
// still-active hold". A permission-denied here just means the hold will
// sit until its own countdown ends, which is already handled safely
// (activeHoldsForDate ignores anything past expiresAt) — never surfaced
// to the visitor, since there's nothing actionable for them to do.
async function releaseHold(dateStr, time){
  const holdId = holdIdFor(dateStr, time);
  if(DEMO_MODE){
    DEMO_HOLDS = DEMO_HOLDS.filter(h => h.id !== holdId);
    return;
  }
  try { await deleteDoc(doc(db, 'bookingHolds', holdId)); } catch (err) { /* ok if already gone, or not yet expired — see comment above */ }
}

// Shared release path for freeing one occupant's worth of a `slots` doc
// (self-cancel, admin cancel/decline, and the "old time" half of a
// reschedule) — decrements `count` and only deletes the doc once it
// would hit 0, so a shared (capacity > 1) slot isn't wiped out from under
// its other occupants by one cancellation.
async function releaseSlotOccupancy(slotId){
  if(!slotId || DEMO_MODE) return;
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'slots', slotId);
      const snap = await tx.get(ref);
      if(!snap.exists()) return;
      const count = snap.data().count || 1;
      if(count <= 1) tx.delete(ref);
      else tx.update(ref, { count: count - 1, updatedAt: serverTimestamp() });
    });
  } catch (err) {
    // A non-admin can't decrement a shared (capacity > 1) slot per
    // firestore.rules — see that rule's comment. The booking itself is
    // still correctly cancelled either way; this only means an admin may
    // need to free the seat manually for that rare case.
    console.error('[booking] could not release slot ' + slotId, err);
  }
}

function clearHoldCountdown(){
  if(holdCountdownTimer){ clearInterval(holdCountdownTimer); holdCountdownTimer = null; }
  if(bookingHoldNotice) bookingHoldNotice.textContent = '';
}

function startHoldCountdown(expiresAt){
  clearHoldCountdown();
  if(!bookingHoldNotice) return;
  const tick = () => {
    const secondsLeft = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    if(secondsLeft <= 0){
      clearHoldCountdown();
      currentHoldDate = null; currentHoldTime = null;
      bookingStatus.textContent = 'Your hold on that time expired — please choose a time again.';
      loadTimeSlots();
      return;
    }
    const m = Math.floor(secondsLeft / 60), s = secondsLeft % 60;
    bookingHoldNotice.textContent = "We're holding this time for you — " + m + ':' + String(s).padStart(2, '0') + ' remaining.';
  };
  tick();
  holdCountdownTimer = setInterval(tick, 1000);
}

async function releaseCurrentHold(){
  clearHoldCountdown();
  if(currentHoldDate && currentHoldTime){
    const d = currentHoldDate, t = currentHoldTime;
    currentHoldDate = null; currentHoldTime = null;
    try { await releaseHold(d, t); } catch (err) { /* ignore */ }
  }
}

bookingTimeSelect.addEventListener('change', async () => {
  await releaseCurrentHold();
  const dateStr = bookingDateInput.value;
  const time = bookingTimeSelect.value;
  if(!dateStr || !time) return;
  const checkedInput = document.querySelector('input[name="sessionType"]:checked');
  const sessionTypeId = checkedInput ? checkedInput.value : null;
  try {
    const hold = await createHold(dateStr, time, sessionTypeId);
    currentHoldDate = dateStr; currentHoldTime = time;
    startHoldCountdown(hold.expiresAt);
    const nextBtn = document.getElementById('bookingStepDateNext');
    if(nextBtn) nextBtn.disabled = false;
    const hint = document.getElementById('bookingSelectTimeHint');
    if(hint) hint.hidden = true;
  } catch (err) {
    if(err.message === 'slot-taken'){
      bookingStatus.textContent = 'That time was just taken by someone else — please choose another.';
    } else {
      console.error('[booking] createHold failed', err);
      bookingStatus.textContent = err.code === 'permission-denied'
        ? 'We could not hold that time. Please refresh the page and try again.'
        : 'We could not hold that time — check your connection and try again.';
    }
    loadTimeSlots();
  }
});

async function createBooking({ name, email, phone, reason, sessionType, date, time, status, uid, clientTimeZone, smsConsent, discount }){
  const slotId = date + '_' + time;
  const startAtUTC = etWallTimeToDate(date, hhmmToMinutes(time));
  const confirmationId = generateConfirmationId('1ON1');
  // ownerSim.isActive() here matters specifically for the admin's own
  // "manually book someone" Quick Action — without it, using that control
  // while Demo Mode is on would fall through to the real Firestore
  // transaction below and write an actual booking to production.
  if(DEMO_MODE || ownerSim.isActive()){
    if(DEMO_MODE && !ownerSim.isActive()) refreshDemoBookingsFromStorage();
    if(DEMO_BOOKINGS.some(b => b.slotId === slotId && b.status !== 'declined' && b.status !== 'cancelled')){
      throw new Error('slot-taken');
    }
    const bookedAt = new Date().toISOString();
    const notificationLog = buildInitialNotificationLog(smsConsent);
    const record = { id: 'demo-' + (++DEMO_BOOKING_SEQ), slotId, date, time, sessionType, name, email, phone: phone || null, reason: reason || null, uid: uid || null, status, startAtUTC, clientTimeZone, confirmationId, smsConsent: !!smsConsent, notificationLog, bookedAt, amountPaid: 0, transactionId: null, notes: '', ...(discount || {}) };
    if(status === 'confirmed') markBookingPaid(record);
    DEMO_BOOKINGS.push(record);
    DEMO_HOLDS = DEMO_HOLDS.filter(h => h.id !== holdIdFor(date, time));
    if(DEMO_MODE && !ownerSim.isActive()) saveBookingsPreviewToStorage();
    pushMemberNotification(uid, 'registration-confirmed', 'Session Confirmed', sessionTypeName(sessionType) + ' — ' + confirmationId);
    const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(bookedAt));
    DEMO_NOTIFICATIONS.unshift({
      id: 'n' + (++DEMO_NOTIF_SEQ), read: false, title: 'New One-on-One Booking',
      detail: name + ' — ' + sessionTypeName(sessionType) + ', ' + formatLocalDateTime(date, time, clientTimeZone) +
        '. Booked at ' + timeLabel + ' ET. Confirmation: ' + confirmationId
    });
    renderOwnerNotifications();
    return record;
  }
  const bookingRef = doc(collection(db, 'bookings'));
  const meta = slotMetaForBooking(date, time, sessionType);
  await runTransaction(db, async (tx) => {
    const slotRef = doc(db, 'slots', slotId);
    const slotSnap = await tx.get(slotRef);
    const currentCount = slotSnap.exists() ? (slotSnap.data().count || 0) : 0;
    if(currentCount >= meta.capacity) throw new Error('slot-taken');
    // This doc is the ONLY thing a guest visitor's browser can read to
    // compute public availability (see bookedIntervalsForDate) — no
    // name/email/phone/reason ever goes into it, only what's needed to
    // block/derive open times for everyone else.
    tx.set(slotRef, {
      date, time, sessionType, uid: uid || null,
      durationMinutes: meta.durationMinutes, bufferBeforeMin: meta.bufferBeforeMin, bufferAfterMin: meta.bufferAfterMin,
      capacity: meta.capacity, count: currentCount + 1, updatedAt: serverTimestamp()
    });
    tx.set(bookingRef, { slotId, date, time, sessionType, name, email, phone: phone || null, reason: reason || null, uid: uid || null, status, startAtUTC, clientTimeZone: clientTimeZone || null, confirmationId, smsConsent: !!smsConsent, ...(discount || {}), createdAt: serverTimestamp() });
  });
  try { await deleteDoc(doc(db, 'bookingHolds', holdIdFor(date, time))); } catch (err) { /* ok if already gone, or not yet expired — see releaseHold comment */ }
  return { id: bookingRef.id, slotId, date, time, sessionType, name, email, phone, reason, uid, status, confirmationId, smsConsent: !!smsConsent };
}

const BOOKING_COOLDOWN_MS = 60000;
function throttledRecently(storageKey){
  try {
    const last = Number(localStorage.getItem(storageKey) || 0);
    return Date.now() - last < BOOKING_COOLDOWN_MS;
  } catch (err) { return false; }
}
function markThrottled(storageKey){
  try { localStorage.setItem(storageKey, String(Date.now())); } catch (err) { /* ignore */ }
}

// Shown only when a discount claim loses a race after the customer
// already saw a discounted total — never silently books/registers them
// at the new, higher price. Resolves true ("Continue") or false ("Go
// Back"); the caller must not create anything until it resolves true.
// `prefix` is 'booking' or 'teachingRegister', matching the matching
// *PriceChangeConfirm/*PriceChangeMessage/*PriceChangeContinueBtn/
// *PriceChangeBackBtn elements in each dialog.
// `reason` is the failed claim's reason: 'limit' (usage limit reached)
// or 'unavailable' (deleted, paused or expired since it was applied).
function discountLostPhrase(reason){
  return reason === 'unavailable' ? 'is no longer available' : 'just reached its usage limit';
}
function discountLostNote(reason){
  return reason === 'unavailable' ? 'discount code is no longer available' : 'discount code reached its usage limit';
}
function waitForPriceChangeConfirm(prefix, oldTotal, newTotal, reason = 'limit'){
  return new Promise(resolve => {
    const block = document.getElementById(prefix + 'PriceChangeConfirm');
    const message = document.getElementById(prefix + 'PriceChangeMessage');
    const continueBtn = document.getElementById(prefix + 'PriceChangeContinueBtn');
    const backBtn = document.getElementById(prefix + 'PriceChangeBackBtn');
    if(!block || !message || !continueBtn || !backBtn){ resolve(true); return; }
    message.textContent = 'This discount code ' + discountLostPhrase(reason) + '. Your total has changed from ' +
      previewPriceLabel(oldTotal) + ' to ' + previewPriceLabel(newTotal) + '.';
    continueBtn.textContent = 'Continue at ' + previewPriceLabel(newTotal);
    block.hidden = false;
    function onContinue(){ cleanup(); resolve(true); }
    function onBack(){ cleanup(); resolve(false); }
    function cleanup(){
      block.hidden = true;
      continueBtn.removeEventListener('click', onContinue);
      backBtn.removeEventListener('click', onBack);
    }
    continueBtn.addEventListener('click', onContinue);
    backBtn.addEventListener('click', onBack);
  });
}
function previewPriceLabel(amount){ return amount > 0 ? '$' + Number(amount).toFixed(2) : 'Free'; }

bookingForm.addEventListener('submit', async event => {
  event.preventDefault();
  const honeypot = document.getElementById('bookingWebsite').value;
  if(honeypot){
    bookingStatus.textContent = 'Request received.';
    bookingForm.reset();
    return;
  }
  if(throttledRecently('lastBookingSubmit')){
    bookingStatus.textContent = 'Please wait a moment before submitting another request.';
    return;
  }
  const service = document.querySelector('input[name="sessionType"]:checked').value;
  const dateStr = bookingDateInput.value;
  const time = bookingTimeSelect.value;
  const name = document.getElementById('bookingName').value.trim();
  const email = document.getElementById('bookingEmail').value.trim();
  const phone = toE164(document.getElementById('bookingPhoneCountry'), document.getElementById('bookingPhoneNumber'));
  const reason = document.getElementById('bookingReason').value.trim();
  if(!dateStr || !time){
    bookingStatus.textContent = 'Choose a date and an available time.';
    return;
  }
  if(!phone){
    bookingStatus.textContent = 'Enter a valid phone number, including country code.';
    return;
  }
  if(!document.getElementById('bookingAgreeTerms').checked || !document.getElementById('bookingAgreeNoRefund').checked){
    bookingStatus.textContent = 'Please agree to the Terms and Conditions and the No Refund Policy to continue.';
    return;
  }
  // Belt-and-suspenders: requireAccountForBooking() already stops a
  // signed-out visitor long before this step (see the session-step
  // Continue handler), and firestore.rules independently rejects a
  // non-admin create with no uid — but this makes sure the dialog
  // never even tries, with a clear path back into the auth flow
  // instead of a confusing rejected-write failure.
  if(!currentUser){
    requireAccountForBooking();
    return;
  }
  bookingSubmitBtn.disabled = true;
  bookingStatus.textContent = 'Requesting your session…';
  const clientTimeZone = selectedBookingTimeZone();
  const smsConsent = document.getElementById('bookingAgreeSms').checked;
  const bookingPrice = Number(SESSION_TYPES[service] && SESSION_TYPES[service].price) || 0;
  // A limited-use code must be claimed BEFORE the booking is created at
  // its discounted price, not after — claim-then-book (rather than the
  // reverse) is what makes maxUses race-safe: whichever of two
  // simultaneous customers wins the atomic claim is the only one whose
  // booking is ever created at the discounted price. The other finds
  // out immediately — and because the price just changed from what
  // they saw a moment ago, they are asked to explicitly accept the new
  // total before anything is booked, never booked at the higher price
  // automatically. This matters even more once a real payment processor
  // is connected: a customer must never be charged more than the total
  // they last agreed to.
  let discountClaim = siteManagement ? await siteManagement.claimDiscount('oneonone', currentUser.uid) : null;
  let discountLimitReached = false;
  let discountLostReason = 'limit';
  if(discountClaim && !discountClaim.ok){
    discountLostReason = discountClaim.reason === 'unavailable' ? 'unavailable' : 'limit';
    const oldTotal = siteManagement.pricing('oneonone', bookingPrice).total;
    siteManagement.resetCheckout('oneonone');
    renderBookingOrderSummary();
    discountClaim = null;
    discountLimitReached = true;
    bookingStatus.textContent = '';
    bookingSubmitBtn.disabled = false;
    const proceed = await waitForPriceChangeConfirm('booking', oldTotal, bookingPrice, discountLostReason);
    if(!proceed){
      bookingStatus.textContent = 'Booking not submitted — the ' + discountLostNote(discountLostReason) + '.';
      return;
    }
    bookingSubmitBtn.disabled = true;
    bookingStatus.textContent = 'Requesting your session…';
  }
  const discount = siteManagement ? siteManagement.discountRecord('oneonone', bookingPrice) : { subtotal: bookingPrice, discountCode: null, discountAmount: 0, totalAfterDiscount: bookingPrice };
  try {
    const record = await createBooking({
      name, email, phone, reason, sessionType: service, date: dateStr, time,
      status: 'pending', uid: currentUser.uid, clientTimeZone, smsConsent, discount
    });
    markThrottled('lastBookingSubmit');
    // Awaited: the payment server only honors a discount whose claim is
    // already confirmed against this booking.
    if(siteManagement && discountClaim) await siteManagement.confirmDiscountClaim(discountClaim.claimId, { collection: 'bookings', id: record.id, uid: currentUser.uid });
    if(LIVE_PAYMENTS && !ownerSim.isActive() && discount.totalAfterDiscount > 0){
      bookingStatus.textContent = 'Opening secure checkout…';
      try {
        if(await redirectToStripeCheckout({ kind: 'booking', id: record.id }) === 'redirecting') return;
      } catch (checkoutErr) {
        bookingDialog.close();
        showCheckoutNotice({
          title: 'Your Time Is Held',
          message: checkoutErr.message + ' Your time stays held for a short while — try payment again below.',
          resume: { kind: 'booking', id: record.id }
        });
        return;
      }
    }
    document.getElementById('bookingConfirmTitle').textContent = sessionTypeName(service);
    document.getElementById('bookingConfirmName').textContent = name;
    document.getElementById('bookingConfirmWhen').textContent = formatLocalDateTime(dateStr, time, clientTimeZone);
    document.getElementById('bookingConfirmEmail').textContent = email;
    document.getElementById('bookingConfirmPayment').textContent = previewPaymentStatusLabel(discount.totalAfterDiscount) +
      (discountLimitReached ? ' (' + discountLostNote(discountLostReason) + ' — full price applied)' : '');
    document.getElementById('bookingConfirmId').textContent = record.confirmationId;
    bookingForm.dataset.lastBookingId = record.id;
    bookingStatus.textContent = '';
    showBookingWizardStep('confirm');
    bookingForm.reset();
    loadTimeSlots();
    if(currentUser){
      // Optimistic append in production: createBooking()'s returned
      // record has no server-resolved createdAt yet, so the reschedule
      // window (see memberSessionRowHtml) needs a local timestamp — this
      // is genuinely "now," so it's accurate, not a guess. A later
      // loadMemberOwnBookings() call (next sign-in, or any future
      // refresh) replaces it with the real server-confirmed record.
      if(!DEMO_MODE) MEMBER_OWN_BOOKINGS.push({ ...record, createdAt: new Date() });
      renderMemberSessionsList();
      renderMemberDashboardPanels();
    }
  } catch (err) {
    // The booking never happened, so a claimed discount use must be
    // given back rather than left counted against maxUses for nothing.
    if(siteManagement && discountClaim) siteManagement.releaseDiscountClaim(discountClaim.claimId);
    console.error('[booking] createBooking failed', err.code || err.message || err);
    if(err.message === 'slot-taken'){
      bookingStatus.textContent = 'That time was just taken by someone else — pick another.';
      showBookingWizardStep('date');
      loadTimeSlots();
    } else if(err.code === 'permission-denied'){
      bookingStatus.textContent = 'We could not submit your request. Please refresh the page and try again.';
    } else {
      bookingStatus.textContent = 'Could not submit your request — check your connection and try again.';
    }
  } finally {
    bookingSubmitBtn.disabled = false;
  }
});

/* ---------------------------------------------------------------
   Admin: manually add + auto-confirm an appointment
   --------------------------------------------------------------- */
const adminBookForm = document.getElementById('adminBookForm');
const adminBookDateInput = document.getElementById('adminBookDate');
const adminBookTimeSelect = document.getElementById('adminBookTime');
const adminBookTypeSelect = document.getElementById('adminBookType');
const adminBookSubmitBtn = document.getElementById('adminBookSubmitBtn');
const adminBookStatus = document.getElementById('adminBookStatus');
adminBookDateInput.min = new Date().toISOString().slice(0, 10);

function populateAdminBookTypeSelect(){
  const current = adminBookTypeSelect.value;
  const ids = Object.keys(SESSION_TYPES).filter(id => SESSION_TYPES[id].active !== false)
    .sort((a, b) => (SESSION_TYPES[a].order || 0) - (SESSION_TYPES[b].order || 0));
  adminBookTypeSelect.innerHTML = ids.map(id => '<option value="' + escapeHtml(id) + '">' + escapeHtml(SESSION_TYPES[id].name) + '</option>').join('');
  if(ids.includes(current)) adminBookTypeSelect.value = current;
}

async function loadAdminTimeSlots(){
  const service = adminBookTypeSelect.value;
  await populateTimeSelect(adminBookTimeSelect, adminBookDateInput.value, SESSION_TYPES[service] && SESSION_TYPES[service].durationMinutes, service);
}
adminBookDateInput.addEventListener('change', loadAdminTimeSlots);
adminBookTypeSelect.addEventListener('change', loadAdminTimeSlots);

adminBookForm.addEventListener('submit', async event => {
  event.preventDefault();
  const name = document.getElementById('adminBookName').value.trim();
  const email = document.getElementById('adminBookEmail').value.trim();
  const service = adminBookTypeSelect.value;
  const dateStr = adminBookDateInput.value;
  const time = adminBookTimeSelect.value;
  if(!dateStr || !time){
    adminBookStatus.textContent = 'Choose a date and an available time.';
    return;
  }
  adminBookSubmitBtn.disabled = true;
  adminBookStatus.textContent = 'Adding appointment…';
  try {
    await createBooking({ name, email, sessionType: service, date: dateStr, time, status: 'confirmed' });
    adminBookStatus.textContent = 'Added and confirmed.';
    adminBookForm.reset();
    adminBookTimeSelect.innerHTML = '';
    adminBookTimeSelect.appendChild(new Option('Choose a date first', ''));
    adminBookTimeSelect.disabled = true;
    loadOwnerConfirmed();
    renderBookingsOverviewStats();
    renderBookingsToday();
  } catch (err) {
    adminBookStatus.textContent = err.message === 'slot-taken'
      ? 'That time is already booked — pick another.'
      : 'Could not add that appointment. Please try again.';
  } finally {
    adminBookSubmitBtn.disabled = false;
  }
});

/* ---------------------------------------------------------------
   Admin: scheduling settings (timezone, pause, session types,
   weekly availability windows, Night Of Prayer). Staged editing:
   every control across the Availability/Session Types/Blocked Dates
   tabs reads from and writes to SCHED_DRAFT, a working copy cloned
   from the live state. Nothing reaches Firestore (or localStorage in
   DEMO_MODE) until "Save Changes" in the shared #schedSaveBar is
   clicked, which diffs SCHED_DRAFT against the live state and
   commits only what changed; "Discard Changes" re-clones the draft
   from live instead. This is deliberate — these screens previously
   committed every click immediately (a stray "Deactivate"/"Delete"
   was irreversible), which is exactly the complaint this fixes.
   --------------------------------------------------------------- */
const schedTimezoneSelect = document.getElementById('schedTimezone');
const schedBookingPausedInput = document.getElementById('schedBookingPaused');
const schedMaxPerDayInput = document.getElementById('schedMaxPerDay');
const schedMinNoticeInput = document.getElementById('schedMinNotice');
const schedMaxAdvanceInput = document.getElementById('schedMaxAdvance');
const schedTypesList = document.getElementById('schedTypesList');
const schedTypeForm = document.getElementById('schedTypeForm');
const schedTypeStatus = document.getElementById('schedTypeStatus');
const schedRulesList = document.getElementById('schedRulesList');
const schedRuleForm = document.getElementById('schedRuleForm');
const schedRuleStatus = document.getElementById('schedRuleStatus');
const schedRangesList = document.getElementById('schedRangesList');
const schedRangeForm = document.getElementById('schedRangeForm');
const schedRangeStatus = document.getElementById('schedRangeStatus');
const schedOverridesList = document.getElementById('schedOverridesList');
const schedOverrideForm = document.getElementById('schedOverrideForm');
const schedOverrideStatus = document.getElementById('schedOverrideStatus');
const schedSaveBar = document.getElementById('schedSaveBar');
const schedSaveBarStatus = document.getElementById('schedSaveBarStatus');
const schedDiscardBtn = document.getElementById('schedDiscardBtn');
const schedSaveAllBtn = document.getElementById('schedSaveAllBtn');
// A short "saved where" note so it's always clear whether an edit is
// real (production) or sample-only (every other host).
const SCHED_SAVE_NOTE = DEMO_MODE ? 'Saved to this preview only — sample data, not connected to the live scheduling system.' : 'Saved.';

function schedCloneLiveState(){
  return {
    settings: JSON.parse(JSON.stringify(SCHEDULING_SETTINGS)),
    types: JSON.parse(JSON.stringify(SESSION_TYPES)),
    rules: JSON.parse(JSON.stringify(AVAILABILITY_RULES)),
    ranges: JSON.parse(JSON.stringify(BLOCKOUT_RANGES)),
    overrides: JSON.parse(JSON.stringify(AVAILABILITY_OVERRIDES)),
    // Single-date blocks are staged with everything else and only take
    // effect on Save (the owner's decision, 2026-11-17).
    blocks: (DEMO_MODE ? DEMO_BLOCKED_DATES : BLOCKED_DATES_LIVE).filter(d => d >= ministryToday()).sort(),
    nightOfPrayer: JSON.parse(JSON.stringify(NIGHT_OF_PRAYER))
  };
}
function schedMarkDirty(){
  schedDirty = true;
  if(schedSaveBar) schedSaveBar.classList.add('is-dirty');
  if(schedSaveBarStatus) schedSaveBarStatus.textContent = 'You have unsaved changes.';
}
function schedMarkClean(){
  schedDirty = false;
  if(schedSaveBar) schedSaveBar.classList.remove('is-dirty');
  if(schedSaveBarStatus) schedSaveBarStatus.textContent = 'No changes to save.';
}
function schedRenderAllFromDraft(){
  renderSchedSettingsForm();
  renderNightOfPrayerAdminForm();
  renderSchedTypesList();
  renderSchedRulesList();
  renderSchedRangesList();
  renderSchedOverridesList();
  renderBlockedDatesList();
}

function renderSchedSettingsForm(){
  if(!schedTimezoneSelect) return;
  const s = SCHED_DRAFT.settings;
  schedTimezoneSelect.value = s.ministryTimeZone || 'America/New_York';
  schedBookingPausedInput.checked = !!s.bookingPaused;
  schedMaxPerDayInput.value = s.maxBookingsPerDay || '';
  schedMinNoticeInput.value = s.minNoticeHours || '';
  schedMaxAdvanceInput.value = s.maxAdvanceDays || '';
}

/* ---------------------------------------------------------------
   Night of Prayer — a single admin-configured Firestore doc
   (nightOfPrayer/config). No date set is the correct default state,
   not an error: the public homepage card (renderNightOfPrayerCard(),
   wired into the page-load sequence further down) shows a neutral
   "announced soon" message instead of ever inventing a date. Fixed
   fields (format/capacity/price/registration) aren't admin-editable
   yet — matches the decided configuration exactly, nothing more.
   --------------------------------------------------------------- */
let NIGHT_OF_PRAYER = { date: '', time: '' };
// schedCloneLiveState() reads NIGHT_OF_PRAYER, so the draft can only be
// built once that's declared — hence this sits here, not up with the
// other scheduling draft helpers above.
let SCHED_DRAFT = schedCloneLiveState();
let schedDirty = false;
let schedDraftSeq = 1; // disambiguates temp ids for not-yet-saved rules/ranges
async function loadNightOfPrayerConfig(){
  if(DEMO_MODE) return;
  try {
    const snap = await getDoc(doc(db, 'nightOfPrayer', 'config'));
    NIGHT_OF_PRAYER = snap.exists() ? { date: '', time: '', ...snap.data() } : { date: '', time: '' };
  } catch (err) {
    console.error('[nightOfPrayer] could not load config', err);
  }
}
function renderNightOfPrayerAdminForm(){
  const dateInput = document.getElementById('nightOfPrayerDate');
  const timeInput = document.getElementById('nightOfPrayerTime');
  if(!dateInput || !timeInput) return;
  dateInput.value = SCHED_DRAFT.nightOfPrayer.date || '';
  timeInput.value = SCHED_DRAFT.nightOfPrayer.time || '';
}
function renderNightOfPrayerCard(){
  const card = document.getElementById('nightOfPrayerCard');
  if(!card) return;
  if(!NIGHT_OF_PRAYER.date){
    card.innerHTML = '<div class="event-feature-label">Night Of Prayer</div>' +
      '<h3 class="serif-heading">The next Night of Prayer will be announced soon.</h3>' +
      '<p>A night to seek Him together through worship, prayer, and expectation.</p>';
    return;
  }
  const formatted = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    .format(new Date(NIGHT_OF_PRAYER.date + 'T12:00:00'));
  const timeLabel = NIGHT_OF_PRAYER.time ? minutesToLabel(hhmmToMinutes(NIGHT_OF_PRAYER.time)) + ' ET' : '';
  card.innerHTML = '<div class="event-feature-label">Upcoming</div>' +
    '<h3 class="serif-heading">Night of Prayer</h3>' +
    '<div class="event-feature-meta"><span>' + escapeHtml(formatted) + '</span>' +
    (timeLabel ? '<span>' + escapeHtml(timeLabel) + '</span>' : '') +
    '<span>Zoom</span><span>Free · No Registration Required</span></div>' +
    '<p>A night to seek Him together through worship, prayer, and expectation.</p>';
}

// How many of this portal's existing weekly windows (SCHED_DRAFT.rules,
// not the live AVAILABILITY_RULES — stays consistent with this draft so
// an unsaved rule edit shows up here immediately too) this Event Type
// currently has access to. A window with an empty/missing sessionTypeIds
// applies to every type; a non-empty one restricts it to those ids —
// same scoping rule enforced in resolveAvailabilityWindows() for real
// bookings. Surfacing this per-card is the main point of Event Types:
// the scoping already existed, it just had no visible summary before.
function sessionTypeAvailabilitySummary(typeId){
  const scheduleId = scheduleIdOf(SCHED_DRAFT.types[typeId]);
  const schedule = availabilitySchedules(SCHED_DRAFT.settings).find(x => x.id === scheduleId);
  const name = schedule ? schedule.name : 'Main availability';
  const windows = SCHED_DRAFT.rules.filter(r => scheduleIdOf(r) === scheduleId && (!r.sessionTypeIds || r.sessionTypeIds.length === 0 || r.sessionTypeIds.includes(typeId)));
  if(windows.length === 0) return 'Schedule: ' + name + ' · no weekly windows yet';
  const days = Array.from(new Set(windows.slice().sort((x, y) => x.dayOfWeek - y.dayOfWeek).map(r => DAY_NAMES[r.dayOfWeek].slice(0, 3))));
  return 'Schedule: ' + name + ' · ' + days.join(', ') + ' · ' + windows.length + (windows.length === 1 ? ' weekly window' : ' weekly windows');
}
function renderSchedTypesList(){
  if(!schedTypesList) return;
  const ids = Object.keys(SCHED_DRAFT.types);
  if(ids.length === 0){
    schedTypesList.innerHTML = '<p style="color:#8a8a8a;font-size:12px">No Event Types yet — add one above.</p>';
    return;
  }
  const formatLabel = f => f === 'phone' ? 'Phone' : f === 'in-person' ? 'In Person' : 'Zoom';
  schedTypesList.innerHTML = ids.map(id => {
    const t = SCHED_DRAFT.types[id];
    const buffer = (t.bufferBeforeMin || t.bufferAfterMin) ? ' · buffer ' + (t.bufferBeforeMin || 0) + '/' + (t.bufferAfterMin || 0) + ' min' : '';
    const capacity = t.capacity ? ' · capacity ' + t.capacity : '';
    const thumb = t.imageUrl
      ? '<div class="sched-type-card-thumb" style="background-image:url(\'' + t.imageUrl.replace(/'/g, '%27') + '\')"></div>'
      : '<div class="sched-type-card-thumb ' + teachingArtClass(t.name) + '"></div>';
    return '<article class="sched-type-card" data-type-id="' + escapeHtml(id) + '">' +
      thumb +
      '<div class="sched-type-card-body">' +
      '<div class="sched-type-card-title-row"><strong>' + escapeHtml(t.name) + '</strong>' +
      (t.active === false ? '<span class="admin-status-pill cancelled">Inactive</span>' : '<span class="admin-status-pill published">Active</span>') + '</div>' +
      '<div class="sched-type-card-meta">' + t.durationMinutes + ' min · ' + formatLabel(t.format) +
      (t.price ? ' · $' + Number(t.price).toFixed(2) : ' · No Charge') + buffer + capacity + '</div>' +
      '<div class="sched-type-card-availability">' + escapeHtml(sessionTypeAvailabilitySummary(id)) + '</div>' +
      '</div>' +
      '<div class="sched-type-card-actions">' +
      '<button class="admin-btn-ghost sched-type-edit" type="button">Edit</button>' +
      '<button class="admin-btn-ghost sched-type-copy-link" type="button">Copy Link</button>' +
      '<button class="admin-btn-ghost sched-type-toggle" type="button">' +
        (t.active === false ? 'Activate' : 'Deactivate') + '</button>' +
      '<button class="admin-btn-ghost sched-type-delete" type="button">Delete</button>' +
      '</div></article>';
  }).join('');
}

function sessionTypesAllowedLabel(ids){
  if(!ids || ids.length === 0) return 'All session types';
  return ids.map(sessionTypeName).join(', ');
}
function renderSessionTypeCheckboxes(containerId, checkedIds){
  const el = document.getElementById(containerId);
  if(!el) return;
  const checked = checkedIds && checkedIds.length ? checkedIds : Object.keys(SCHED_DRAFT.types);
  el.innerHTML = Object.keys(SCHED_DRAFT.types).map(id =>
    '<label class="sched-session-type-option">' +
    '<input type="checkbox" value="' + escapeHtml(id) + '"' + (checked.includes(id) ? ' checked' : '') + ' />' +
    '<span>' + escapeHtml(SCHED_DRAFT.types[id].name) + '</span>' +
    '</label>'
  ).join('');
}
function checkedSessionTypeIds(containerId){
  const el = document.getElementById(containerId);
  if(!el) return [];
  const all = Object.keys(SCHED_DRAFT.types);
  const checked = Array.from(el.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
  return checked.length === all.length ? [] : checked;
}
function renderSchedRulesList(){
  if(!schedRulesList) return;
  renderSessionTypeCheckboxes('schedRuleTypesCheckboxes');
  if(SCHED_DRAFT.rules.length === 0){
    schedRulesList.innerHTML = '<p style="color:#8a8a8a;font-size:12px">No availability windows yet — booking is effectively closed until you add one.</p>';
    return;
  }
  schedRulesList.innerHTML = SCHED_DRAFT.rules.map(r => {
    return '<div class="portal-row" data-rule-id="' + escapeHtml(r.id || '') + '" style="padding:8px 0">' +
      '<div><strong>' + DAY_NAMES[r.dayOfWeek] + '</strong><small>' + minutesToLabel(hhmmToMinutes(r.startTime)) + '–' + minutesToLabel(hhmmToMinutes(r.endTime)) +
      ' · capacity ' + (r.capacity || 1) + ' · ' + escapeHtml(sessionTypesAllowedLabel(r.sessionTypeIds)) +
      (r.notes ? ' · ' + escapeHtml(r.notes) : '') + '</small></div>' +
      '<button class="portal-secondary sched-rule-delete" type="button" style="min-height:28px;padding:0 10px;font-size:9px">Remove</button>' +
      '</div>';
  }).join('');
}

function renderSchedRangesList(){
  if(!schedRangesList) return;
  if(SCHED_DRAFT.ranges.length === 0){
    schedRangesList.innerHTML = '<p style="color:#8a8a8a;font-size:12px">No blocked date ranges.</p>';
    return;
  }
  schedRangesList.innerHTML = SCHED_DRAFT.ranges.map(r =>
    '<div class="portal-row" data-range-id="' + escapeHtml(r.id || '') + '" style="padding:8px 0">' +
    '<div><strong>' + escapeHtml(r.startDate) + ' – ' + escapeHtml(r.endDate) + '</strong>' +
    (r.reason ? '<small>' + escapeHtml(r.reason) + '</small>' : '') + '</div>' +
    '<button class="portal-secondary sched-range-delete" type="button" style="min-height:28px;padding:0 10px;font-size:9px">Remove</button></div>'
  ).join('');
}

function renderSchedOverridesList(){
  if(!schedOverridesList) return;
  renderSessionTypeCheckboxes('schedOverrideTypesCheckboxes');
  const dates = Object.keys(SCHED_DRAFT.overrides).sort();
  if(dates.length === 0){
    schedOverridesList.innerHTML = '<p style="color:#8a8a8a;font-size:12px">No special-date overrides.</p>';
    return;
  }
  schedOverridesList.innerHTML = dates.map(d => {
    const o = SCHED_DRAFT.overrides[d];
    const desc = o.closed ? 'Fully closed' : (o.windows || []).map(w => minutesToLabel(hhmmToMinutes(w.startTime)) + '–' + minutesToLabel(hhmmToMinutes(w.endTime)) +
      ' (' + sessionTypesAllowedLabel(w.sessionTypeIds) + ')').join(', ');
    const parsed = parseOverrideKey(d);
    const sched = availabilitySchedules(SCHED_DRAFT.settings).find(x => x.id === parsed.scheduleId);
    const label = parsed.date + (parsed.scheduleId !== DEFAULT_SCHEDULE_ID || availabilitySchedules(SCHED_DRAFT.settings).length > 1 ? ' · ' + (sched ? sched.name : 'Removed schedule') : '');
    return '<div class="portal-row" data-override-date="' + escapeHtml(d) + '" style="padding:8px 0">' +
      '<div><strong>' + escapeHtml(label) + '</strong><small>' + escapeHtml(desc) + (o.notes ? ' · ' + escapeHtml(o.notes) : '') + '</small></div>' +
      '<button class="portal-secondary sched-override-delete" type="button" style="min-height:28px;padding:0 10px;font-size:9px">Remove</button></div>';
  }).join('');
}

if(schedTimezoneSelect){
  // Settings fields apply straight to the draft as they change — no
  // separate per-field save step, since the shared Save Changes bar
  // is what actually commits them.
  [[schedTimezoneSelect, 'ministryTimeZone', v => v],
   [schedMaxPerDayInput, 'maxBookingsPerDay', v => v ? Number(v) : null],
   [schedMinNoticeInput, 'minNoticeHours', v => v ? Number(v) : null],
   [schedMaxAdvanceInput, 'maxAdvanceDays', v => v ? Number(v) : null]
  ].forEach(([el, key, coerce]) => {
    el.addEventListener('change', () => { SCHED_DRAFT.settings[key] = coerce(el.value); schedMarkDirty(); });
  });
  schedBookingPausedInput.addEventListener('change', () => {
    SCHED_DRAFT.settings.bookingPaused = schedBookingPausedInput.checked;
    schedMarkDirty();
  });

  document.getElementById('nightOfPrayerDate').addEventListener('change', e => {
    SCHED_DRAFT.nightOfPrayer.date = e.target.value; schedMarkDirty();
  });
  document.getElementById('nightOfPrayerTime').addEventListener('change', e => {
    SCHED_DRAFT.nightOfPrayer.time = e.target.value; schedMarkDirty();
  });
  document.getElementById('nightOfPrayerClearBtn')?.addEventListener('click', () => {
    SCHED_DRAFT.nightOfPrayer = { date: '', time: '' };
    renderNightOfPrayerAdminForm();
    document.getElementById('nightOfPrayerStatus').textContent = 'Cleared in this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  // Calendly-style click-a-card-to-edit, replacing the old always-open
  // shared form (editing used to mean manually retyping an existing ID
  // into a blank form — easy to fat-finger into creating a duplicate).
  const schedTypeEditorWrap = document.getElementById('schedTypeEditorWrap');
  const schedTypeIdInput = document.getElementById('schedTypeId');
  function openSchedTypeEditor(id){
    const heading = document.getElementById('schedTypeEditorHeading');
    const t = id ? SCHED_DRAFT.types[id] : null;
    schedTypeForm.reset();
    const scheduleSelectEl = document.getElementById('schedTypeSchedule');
    scheduleSelectEl.innerHTML = availabilitySchedules(SCHED_DRAFT.settings).map(x => '<option value="' + escapeHtml(x.id) + '">' + escapeHtml(x.name) + '</option>').join('');
    scheduleSelectEl.value = scheduleIdOf(t);
    schedTypeIdInput.value = id || '';
    schedTypeIdInput.readOnly = Boolean(id);
    schedTypeIdInput.title = id ? 'The ID can\'t change once a type exists — delete and re-add it instead.' : '';
    if(t){
      heading.textContent = 'Edit "' + t.name + '"';
      document.getElementById('schedTypeName').value = t.name || '';
      document.getElementById('schedTypeDuration').value = t.durationMinutes || '';
      document.getElementById('schedTypePrice').value = t.price ?? '';
      document.getElementById('schedTypeFormat').value = t.format || 'zoom';
      document.getElementById('schedTypeCapacity').value = t.capacity ?? '';
      document.getElementById('schedTypeBufferBefore').value = t.bufferBeforeMin || '';
      document.getElementById('schedTypeBufferAfter').value = t.bufferAfterMin || '';
      document.getElementById('schedTypeDescription').value = t.description || '';
      document.getElementById('schedTypeImage').value = t.imageUrl || '';
      document.getElementById('schedTypeAvailabilityHint').textContent = sessionTypeAvailabilitySummary(id) + ' — set the hours themselves on the Availability tab.';
    } else {
      heading.textContent = 'New Event Type';
      document.getElementById('schedTypeAvailabilityHint').textContent = 'Pick the availability schedule this session type follows. Its hours are set on the Availability tab.';
    }
    adminImagePreviewRefreshers.forEach(fn => fn());
    schedTypeStatus.textContent = '';
    schedTypeEditorWrap.hidden = false;
    schedTypeEditorWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function closeSchedTypeEditor(){
    schedTypeEditorWrap.hidden = true;
    schedTypeForm.reset();
    schedTypeIdInput.readOnly = false;
  }
  document.getElementById('schedTypeNewBtn').addEventListener('click', () => openSchedTypeEditor(null));
  document.getElementById('schedTypeCancelBtn').addEventListener('click', closeSchedTypeEditor);

  schedTypeForm.addEventListener('submit', event => {
    event.preventDefault();
    const id = document.getElementById('schedTypeId').value.trim();
    const name = document.getElementById('schedTypeName').value.trim();
    const duration = Number(document.getElementById('schedTypeDuration').value);
    const priceRaw = document.getElementById('schedTypePrice').value;
    const bufferBeforeMin = Number(document.getElementById('schedTypeBufferBefore').value || 0);
    const bufferAfterMin = Number(document.getElementById('schedTypeBufferAfter').value || 0);
    const description = document.getElementById('schedTypeDescription').value.trim();
    const format = document.getElementById('schedTypeFormat').value || 'zoom';
    const capacityRaw = document.getElementById('schedTypeCapacity').value;
    const imageUrl = document.getElementById('schedTypeImage').value.trim();
    if(!id || !name || !duration){ schedTypeStatus.textContent = 'ID, name, and minutes are required.'; return; }
    const existing = SCHED_DRAFT.types[id] || {};
    SCHED_DRAFT.types[id] = {
      name, durationMinutes: duration,
      price: priceRaw ? Number(priceRaw) : null,
      bufferBeforeMin, bufferAfterMin, format,
      capacity: capacityRaw ? Number(capacityRaw) : null,
      imageUrl,
      scheduleId: document.getElementById('schedTypeSchedule').value || DEFAULT_SCHEDULE_ID,
      description, active: existing.active !== false,
      order: existing.order || (Object.keys(SCHED_DRAFT.types).length + 1)
    };
    renderSchedTypesList();
    closeSchedTypeEditor();
    schedTypeStatus.textContent = 'Saved to this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  schedTypesList.addEventListener('click', event => {
    const editBtn = event.target.closest('.sched-type-edit');
    const toggleBtn = event.target.closest('.sched-type-toggle');
    const deleteBtn = event.target.closest('.sched-type-delete');
    const copyBtn = event.target.closest('.sched-type-copy-link');
    if(editBtn){
      const row = event.target.closest('[data-type-id]');
      openSchedTypeEditor(row.dataset.typeId);
      return;
    }
    if(!toggleBtn && !deleteBtn && !copyBtn) return;
    const row = event.target.closest('[data-type-id]');
    const id = row.dataset.typeId;
    if(copyBtn){
      const link = new URL(BASE + 'one-on-one.html?service=' + encodeURIComponent(id), window.location.href).href;
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(link).then(() => { schedTypeStatus.textContent = 'Link copied for "' + SCHED_DRAFT.types[id].name + '".'; })
          .catch(() => { schedTypeStatus.textContent = 'The link is: ' + link; });
      } else {
        schedTypeStatus.textContent = 'The link is: ' + link;
      }
      return;
    }
    if(toggleBtn) SCHED_DRAFT.types[id].active = SCHED_DRAFT.types[id].active === false;
    else delete SCHED_DRAFT.types[id];
    renderSchedTypesList();
    schedTypeStatus.textContent = 'Changed in this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  schedRuleForm.addEventListener('submit', event => {
    event.preventDefault();
    const dayOfWeek = Number(document.getElementById('schedRuleDay').value);
    const startTime = document.getElementById('schedRuleStart').value;
    const endTime = document.getElementById('schedRuleEnd').value;
    const capacity = Math.max(1, Number(document.getElementById('schedRuleCapacity').value || 1));
    const notes = document.getElementById('schedRuleNotes').value.trim();
    if(!startTime || !endTime || endTime <= startTime){ schedRuleStatus.textContent = 'Choose a valid start and end time.'; return; }
    const sessionTypeIds = checkedSessionTypeIds('schedRuleTypesCheckboxes');
    SCHED_DRAFT.rules.push({ id: 'draft-rule-' + (schedDraftSeq++), dayOfWeek, startTime, endTime, sessionTypeIds, capacity, notes });
    renderSchedRulesList();
    if(bookingIntroEl) bookingIntroEl.textContent = availabilitySummaryText();
    schedRuleForm.reset();
    renderSessionTypeCheckboxes('schedRuleTypesCheckboxes');
    schedRuleStatus.textContent = 'Added to this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  schedRulesList.addEventListener('click', event => {
    const deleteBtn = event.target.closest('.sched-rule-delete');
    if(!deleteBtn) return;
    const row = event.target.closest('[data-rule-id]');
    const idx = SCHED_DRAFT.rules.findIndex(r => r.id === row.dataset.ruleId);
    if(idx !== -1) SCHED_DRAFT.rules.splice(idx, 1);
    renderSchedRulesList();
    if(bookingIntroEl) bookingIntroEl.textContent = availabilitySummaryText();
    schedMarkDirty();
  });

  schedRangeForm.addEventListener('submit', event => {
    event.preventDefault();
    const startDate = document.getElementById('schedRangeStart').value;
    const endDate = document.getElementById('schedRangeEnd').value;
    const reason = document.getElementById('schedRangeReason').value.trim();
    if(!startDate || !endDate || endDate < startDate){ schedRangeStatus.textContent = 'Choose a valid date range.'; return; }
    SCHED_DRAFT.ranges.push({ id: 'draft-range-' + (schedDraftSeq++), startDate, endDate, reason });
    renderSchedRangesList();
    schedRangeForm.reset();
    schedRangeStatus.textContent = 'Added to this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  schedRangesList.addEventListener('click', event => {
    const deleteBtn = event.target.closest('.sched-range-delete');
    if(!deleteBtn) return;
    const row = event.target.closest('[data-range-id]');
    const idx = SCHED_DRAFT.ranges.findIndex(r => r.id === row.dataset.rangeId);
    if(idx !== -1) SCHED_DRAFT.ranges.splice(idx, 1);
    renderSchedRangesList();
    schedMarkDirty();
  });

  schedOverrideForm.addEventListener('submit', event => {
    event.preventDefault();
    const date = document.getElementById('schedOverrideDate').value;
    const start = document.getElementById('schedOverrideStart').value;
    const end = document.getElementById('schedOverrideEnd').value;
    const closed = document.getElementById('schedOverrideClosed').checked;
    const notes = document.getElementById('schedOverrideNotes').value.trim();
    if(!date){ schedOverrideStatus.textContent = 'Choose a date.'; return; }
    let data;
    if(closed){
      data = { closed: true, windows: [], notes };
    } else {
      if(!start || !end || end <= start){ schedOverrideStatus.textContent = 'Set a valid start and end time, or check "Fully closed".'; return; }
      const sessionTypeIds = checkedSessionTypeIds('schedOverrideTypesCheckboxes');
      data = { closed: false, windows: [{ startTime: start, endTime: end, capacity: 1, sessionTypeIds }], notes };
    }
    SCHED_DRAFT.overrides[date] = data;
    renderSchedOverridesList();
    schedOverrideForm.reset();
    schedOverrideStatus.textContent = 'Added to this draft — click Save Changes above to publish.';
    schedMarkDirty();
  });

  schedOverridesList.addEventListener('click', event => {
    const deleteBtn = event.target.closest('.sched-override-delete');
    if(!deleteBtn) return;
    const row = event.target.closest('[data-override-date]');
    delete SCHED_DRAFT.overrides[row.dataset.overrideDate];
    renderSchedOverridesList();
    schedMarkDirty();
  });

  schedSaveAllBtn?.addEventListener('click', async () => {
    schedSaveAllBtn.disabled = true;
    schedDiscardBtn.disabled = true;
    schedSaveBarStatus.textContent = 'Saving…';
    try {
      if(DEMO_MODE){
        SCHEDULING_SETTINGS = SCHED_DRAFT.settings;
        SESSION_TYPES = SCHED_DRAFT.types;
        AVAILABILITY_RULES = SCHED_DRAFT.rules;
        BLOCKOUT_RANGES = SCHED_DRAFT.ranges;
        AVAILABILITY_OVERRIDES = SCHED_DRAFT.overrides;
        NIGHT_OF_PRAYER = SCHED_DRAFT.nightOfPrayer;
        DEMO_BLOCKED_DATES = SCHED_DRAFT.blocks.slice();
        BLOCKED_DATES_LIVE = SCHED_DRAFT.blocks.slice();
        saveBookingsPreviewToStorage();
      } else {
        const writes = [];
        if(JSON.stringify(SCHED_DRAFT.settings) !== JSON.stringify(SCHEDULING_SETTINGS)){
          writes.push(setDoc(doc(db, 'schedulingSettings', 'global'), SCHED_DRAFT.settings));
        }
        if(JSON.stringify(SCHED_DRAFT.nightOfPrayer) !== JSON.stringify(NIGHT_OF_PRAYER)){
          writes.push(setDoc(doc(db, 'nightOfPrayer', 'config'), SCHED_DRAFT.nightOfPrayer));
        }
        Object.keys(SCHED_DRAFT.types).forEach(id => {
          if(JSON.stringify(SCHED_DRAFT.types[id]) !== JSON.stringify(SESSION_TYPES[id])){
            writes.push(setDoc(doc(db, 'sessionTypes', id), SCHED_DRAFT.types[id]));
          }
        });
        Object.keys(SESSION_TYPES).forEach(id => {
          if(!(id in SCHED_DRAFT.types)) writes.push(deleteDoc(doc(db, 'sessionTypes', id)));
        });
        const draftRuleIds = new Set(SCHED_DRAFT.rules.map(r => r.id));
        SCHED_DRAFT.rules.forEach(r => {
          if(r.id.startsWith('draft-rule-')){
            const { id, ...data } = r;
            writes.push(setDoc(doc(collection(db, 'availabilityRules')), data));
          }
        });
        AVAILABILITY_RULES.forEach(r => { if(!draftRuleIds.has(r.id)) writes.push(deleteDoc(doc(db, 'availabilityRules', r.id))); });
        const draftRangeIds = new Set(SCHED_DRAFT.ranges.map(r => r.id));
        SCHED_DRAFT.ranges.forEach(r => {
          if(r.id.startsWith('draft-range-')){
            const { id, ...data } = r;
            writes.push(setDoc(doc(collection(db, 'blockoutRanges')), data));
          }
        });
        BLOCKOUT_RANGES.forEach(r => { if(!draftRangeIds.has(r.id)) writes.push(deleteDoc(doc(db, 'blockoutRanges', r.id))); });
        Object.keys(SCHED_DRAFT.overrides).forEach(date => {
          if(JSON.stringify(SCHED_DRAFT.overrides[date]) !== JSON.stringify(AVAILABILITY_OVERRIDES[date])){
            writes.push(setDoc(doc(db, 'availabilityOverrides', date), SCHED_DRAFT.overrides[date]));
          }
        });
        Object.keys(AVAILABILITY_OVERRIDES).forEach(date => {
          if(!(date in SCHED_DRAFT.overrides)) writes.push(deleteDoc(doc(db, 'availabilityOverrides', date)));
        });
        // Single-date blocks: same `blockouts/{date}` docs as always, now
        // written on Save. Only upcoming dates are ever in either list, so
        // past blocks are left alone; bookings are never touched.
        const liveBlocks = new Set(BLOCKED_DATES_LIVE);
        const draftBlocks = new Set(SCHED_DRAFT.blocks);
        SCHED_DRAFT.blocks.forEach(d => { if(!liveBlocks.has(d)) writes.push(setDoc(doc(db, 'blockouts', d), { date: d, createdAt: serverTimestamp() })); });
        BLOCKED_DATES_LIVE.forEach(d => { if(!draftBlocks.has(d)) writes.push(deleteDoc(doc(db, 'blockouts', d))); });
        await Promise.all(writes);
        await loadSchedulingConfig();
        await loadNightOfPrayerConfig();
        await loadBlockedDates({ keepDraft: true });
      }
      if(bookingIntroEl) bookingIntroEl.textContent = availabilitySummaryText();
      renderNightOfPrayerCard();
      renderBookingOptions();
      populateAdminBookTypeSelect();
      renderBookingsOverviewStats();
      SCHED_DRAFT = schedCloneLiveState();
      schedRenderAllFromDraft();
      schedMarkClean();
      schedSaveBarStatus.textContent = SCHED_SAVE_NOTE;
    } catch (err) {
      schedSaveBarStatus.textContent = 'Could not save — please try again.';
    } finally {
      schedSaveAllBtn.disabled = false;
      schedDiscardBtn.disabled = false;
    }
  });

  schedDiscardBtn?.addEventListener('click', () => {
    SCHED_DRAFT = schedCloneLiveState();
    schedRenderAllFromDraft();
    schedTypeStatus.textContent = '';
    schedRuleStatus.textContent = '';
    schedRangeStatus.textContent = '';
    schedOverrideStatus.textContent = '';
    document.getElementById('nightOfPrayerStatus').textContent = '';
    schedMarkClean();
  });
}

/* ---------------------------------------------------------------
   Member dashboard: real bookings
   --------------------------------------------------------------- */
// The dashboard used to carry a full "all bookings" list of its own
// (with its own cancel/reschedule handler) alongside the focused
// "Next One-on-One" card — now that My Sessions is the one place a
// member manages every session (see memberSessionRowHtml's own
// cancel/reschedule handler below), that duplicate list is gone and
// this is the one shared helper both call.
async function cancelOwnBooking(bookingId, slotId){
  if(DEMO_MODE){
    const b = DEMO_BOOKINGS.find(x => x.id === bookingId);
    if(b) b.status = 'cancelled';
    return;
  }
  await updateDoc(doc(db, 'bookings', bookingId), { status: 'cancelled' });
  await releaseSlotOccupancy(slotId);
  // Keep the in-memory copy in sync with what was just written — without
  // this, renderMemberSessionsList() (called right after) would still
  // show the pre-cancel status until the next full loadMemberOwnBookings().
  const cached = MEMBER_OWN_BOOKINGS.find(x => x.id === bookingId);
  if(cached) cached.status = 'cancelled';
}

/* =================================================================
   Member Portal — learning, schedule, receipts, submissions,
   notifications, account, the Classroom page, and the dashboard's
   Next Class card. Production classroom access is read from the
   admin-controlled classEnrollments collection; demo mode uses the
   matching confirmed sample-registration state.
   ================================================================= */
function showMemberTab(name){
  document.querySelectorAll('#memberTabs .member-nav-link').forEach(b => b.classList.toggle('active', b.dataset.memberTab === name));
  document.querySelectorAll('[data-member-panel]').forEach(p => { p.hidden = p.dataset.memberPanel !== name; });
  const mobileSelect = document.getElementById('memberMobileNavSelect');
  if(mobileSelect) mobileSelect.value = name;
  if(name === 'classes') renderMemberClassesList();
  if(name === 'sessions') renderMemberSessionsList();
  if(name === 'resources') renderMemberResourcesList();
  if(name === 'receipts') renderMemberPurchases();
  if(name === 'submissions') renderMemberSubmissions();
  if(name === 'notifications') renderMemberNotifications();
  if(name === 'account'){
    document.getElementById('memberAccountPreviewLocked').hidden = !ownerPreviewActive;
    document.getElementById('memberAccountRealForm').hidden = ownerPreviewActive;
    if(!ownerPreviewActive) renderMemberProfileCard();
  }
}
document.getElementById('memberTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-member-tab]');
  if(btn) showMemberTab(btn.dataset.memberTab);
});
document.getElementById('memberMobileNavSelect').addEventListener('change', event => {
  showMemberTab(event.target.value);
});
document.addEventListener('click', event => {
  const link = event.target.closest('[data-member-tab-link]');
  if(link) showMemberTab(link.dataset.memberTabLink);
});

function myTeachingRegistrations(){
  if(!currentUser) return [];
  const uid = effectiveMemberUid(), email = effectiveMemberEmail();
  const source = (DEMO_MODE || ownerPreviewActive)
    ? DEMO_TEACHING_REGISTRATIONS
    : MEMBER_OWN_TEACHING_REGISTRATIONS;
  return source.filter(r => r.uid === uid ||
    (!r.uid && email && r.email && r.email.toLowerCase() === email.toLowerCase()));
}
function myBookings(){
  if(!currentUser) return [];
  // Owner Member View preview always simulates against DEMO_BOOKINGS
  // (it has no real production counterpart to preview against here),
  // same as every other DEMO_MODE consumer of this data.
  if(DEMO_MODE || ownerPreviewActive){
    const uid = effectiveMemberUid(), email = effectiveMemberEmail();
    return DEMO_BOOKINGS.filter(b => b.uid === uid ||
      (!b.uid && email && b.email && b.email.toLowerCase() === email.toLowerCase()));
  }
  return MEMBER_OWN_BOOKINGS;
}
function isUpcomingTeaching(t){
  if(!t) return true;
  const today = new Date().toISOString().slice(0, 10);
  return t.date >= today;
}
function renderMemberNextClassCard(){
  const card = document.getElementById('memberNextClassCard');
  if(!card) return;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = myTeachingRegistrations()
    .filter(r => r.status !== 'cancelled' && r.teachingDate >= today)
    .sort((a, b) => (a.teachingDate + (TEACHINGS[a.teachingId]?.startTime || '')).localeCompare(b.teachingDate + (TEACHINGS[b.teachingId]?.startTime || '')))[0];
  if(!upcoming){
    card.innerHTML = '<span class="portal-label">Coming Up</span><p style="color:#d7d7d7">You\'re not registered for an upcoming class yet.</p>' +
      '<div class="portal-inline-actions"><a class="portal-primary" href="teachings.html">Browse Teachings</a></div>';
    return;
  }
  const t = TEACHINGS[upcoming.teachingId] || {};
  const art = teachingCardArt(t);
  const formatLabel = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
  const accessReady = registrationGrantsClassroomAccess(upcoming);
  const statusLabel = upcoming.status === 'confirmed' ? 'Confirmed'
    : upcoming.status === 'complimentary' ? 'Complimentary'
    : upcoming.status === 'pending_payment' ? 'Payment Pending'
    : upcoming.status === 'pending_approval' ? 'Approval Pending'
    : upcoming.status || 'Pending';
  card.innerHTML =
    '<div class="member-panel-head"><span class="member-panel-label">Coming Up</span><span class="member-booked-pill">' + (accessReady ? 'Access Ready' : 'Pending') + '</span></div>' +
    '<div class="member-feature-body">' +
      '<div class="member-feature-art"' + (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + '><span>Online Class</span></div>' +
      '<div class="member-feature-copy">' +
        '<h4>' + escapeHtml(t.title || upcoming.teachingTitle) + '</h4>' +
        (t.subtitle ? '<p class="member-feature-subtitle">' + escapeHtml(t.subtitle) + '</p>' : '') +
        '<ul class="member-feature-meta"><li>▣ ' + escapeHtml(formatTeachingDate(upcoming.teachingDate)) + '</li><li>◷ ' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) + '</li><li>▣ ' + escapeHtml(formatLabel) + '</li><li>● ' + escapeHtml(statusLabel) + '</li><li>▤ Confirmation ID: ' + escapeHtml(upcoming.confirmationId || '—') + '</li></ul>' +
      '</div>' +
    '</div>' +
    '<div class="member-feature-actions">' +
      (accessReady
        ? '<button class="portal-primary" type="button" data-member-view-classroom="' + escapeHtml(upcoming.teachingId) + '">▶ &nbsp; Open Classroom</button>'
        : '<button class="portal-primary" type="button" data-member-tab-link="receipts">Review Registration</button>') +
      '<button class="portal-secondary" type="button" data-member-view-confirmation-class="' + escapeHtml(upcoming.id) + '">▱ &nbsp; View Confirmation</button>' +
    '</div>';
}
function renderMemberNextSessionCard(){
  const card = document.getElementById('memberNextSessionCard');
  if(!card) return;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = myBookings().filter(b => b.status !== 'cancelled' && b.status !== 'declined' && b.date >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
  if(!upcoming){
    card.innerHTML = '<span class="portal-label">Next One-on-One</span><p style="color:#d7d7d7">No upcoming session booked.</p>' +
      '<div class="portal-inline-actions"><button class="portal-primary" type="button" id="memberNextSessionBookBtn">Book A Session</button></div>';
    return;
  }
  card.innerHTML =
    '<div class="member-panel-head"><span class="member-panel-label">Upcoming One-on-One</span><button class="member-view-all" type="button" data-member-tab-link="sessions">View All&nbsp; →</button></div>' +
    '<div class="member-session-body"><div class="member-session-art"></div><div>' +
    '<h4>' + escapeHtml(sessionTypeName(upcoming.sessionType)) + '</h4><p>One-on-One Session</p>' +
    '<ul class="member-feature-meta"><li>▣ ' + escapeHtml(formatLocalDateTime(upcoming.date, upcoming.time, upcoming.clientTimeZone)) + '</li><li>▣ Online (Google Meet)</li><li>● Confirmed</li></ul></div></div>' +
    '<div class="portal-inline-actions">' +
    '<button class="portal-secondary" type="button" data-member-add-calendar-booking="' + escapeHtml(upcoming.id) + '">Add To Calendar</button>' +
    '</div>';
}
document.addEventListener('click', event => {
  if(event.target.closest('#memberNextSessionBookBtn')) document.getElementById('memberBookNew')?.click();
});
// The Digital Ticket mirrors whichever registration Next Class shows —
// same confirmation ID, same record, just a second, ticket-shaped view
// of it (per the requirement it never generates a separate ID). The QR
// block is a static, clearly-labeled Preview Mode placeholder — the
// confirmation ID stays the real, working lookup method.
function renderMemberDigitalTicket(){
  const card = document.getElementById('memberDigitalTicket');
  if(!card) return;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = myTeachingRegistrations()
    .filter(r => registrationGrantsClassroomAccess(r) && r.teachingDate >= today)
    .sort((a, b) => (a.teachingDate + (TEACHINGS[a.teachingId] ? TEACHINGS[a.teachingId].startTime : '')).localeCompare(b.teachingDate + (TEACHINGS[b.teachingId] ? TEACHINGS[b.teachingId].startTime : '')))[0];
  if(!upcoming){
    card.innerHTML = '<span class="member-panel-label">Digital Ticket</span><p class="member-empty-note">Your ticket will appear after registration is confirmed.</p>';
    return;
  }
  const confirmation = upcoming.confirmationId || 'TUA-MEMBER';
  card.innerHTML =
    '<div class="member-panel-head"><span class="member-panel-label">Digital Ticket</span><button class="member-view-all" type="button" data-member-view-confirmation-class="' + escapeHtml(upcoming.id) + '">View&nbsp; ⛶</button></div>' +
    '<div class="member-ticket-inner"><span class="member-ticket-ministry">The Unveiled Assembly</span><p class="member-ticket-class">Class Confirmation</p>' +
    ticketQrSvg(confirmation) + '<strong class="member-ticket-code">' + escapeHtml(confirmation) + '</strong></div>' +
    '<p class="member-ticket-instruction">Present this code for check-in<br>on class day.</p>';
}
function ticketQrSvg(value){
  const size = 21, cells = [];
  let seed = 0;
  for(let i = 0; i < value.length; i++) seed = ((seed * 31) + value.charCodeAt(i)) >>> 0;
  const finder = (x, y, ox, oy) => x >= ox && x < ox + 7 && y >= oy && y < oy + 7 && (x === ox || x === ox + 6 || y === oy || y === oy + 6 || (x >= ox + 2 && x <= ox + 4 && y >= oy + 2 && y <= oy + 4));
  for(let y = 0; y < size; y++) for(let x = 0; x < size; x++){
    const reserved = (x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12);
    const on = reserved ? (finder(x,y,0,0) || finder(x,y,14,0) || finder(x,y,0,14)) : (((x * 17 + y * 29 + seed + ((x*y) << 1)) % 7) < 3);
    if(on) cells.push('<rect x="' + x + '" y="' + y + '" width="1" height="1"/>');
  }
  return '<svg class="member-ticket-qr" viewBox="0 0 21 21" role="img" aria-label="Ticket QR code"><rect width="21" height="21" fill="#fff"/><g fill="#050505">' + cells.join('') + '</g></svg>';
}
function renderMemberProfileSummary(){
  const card = document.getElementById('memberProfileSummaryCard');
  if(!card) return;
  const name = effectiveMemberName() || 'Member';
  card.innerHTML =
    '<span class="member-panel-label">Member</span>' +
    '<div class="member-profile-summary-row">' +
    '<div class="member-avatar-circle">' + escapeHtml((name[0] || 'M').toUpperCase()) + '</div>' +
    '<div><strong>' + escapeHtml(name) + '</strong><span>Member Account</span></div>' +
    '</div>';
}
function memberBookedClassCompactRowHtml(r){
  const t = TEACHINGS[r.teachingId] || {};
  const art = teachingCardArt(t);
  const formatLabel = t.format === 'zoom' ? 'Online (Zoom)' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
  const accessReady = registrationGrantsClassroomAccess(r);
  const statusClass = accessReady ? 'confirmed' : r.status === 'cancelled' ? 'cancelled' : 'pending';
  const statusLabel = accessReady ? 'Confirmed' : r.status === 'cancelled' ? 'Cancelled' : 'Pending';
  return '<div class="member-compact-row">' +
    '<div class="member-compact-thumb' + (art ? '' : ' member-compact-thumb-empty') + '"' + (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + '></div>' +
    '<div class="member-compact-info">' +
    '<strong>' + escapeHtml(t.title || r.teachingTitle) + '</strong>' +
    '<span>' + escapeHtml(formatTeachingDate(r.teachingDate)) + ' · ' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) + '</span>' +
    '<span>' + escapeHtml(formatLabel) + '</span>' +
    '</div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + statusLabel + '</span>' +
    '<div class="member-compact-actions">' +
    (accessReady ? '<button class="text-link on-light" type="button" data-member-view-classroom="' + escapeHtml(r.teachingId) + '">Open Classroom →</button>' : '') +
    '<button class="text-link on-light" type="button" data-member-view-confirmation-class="' + escapeHtml(r.id) + '">View Confirmation →</button>' +
    '</div></div>';
}
// "Other" booked classes deliberately excludes whichever one Next
// Class is already showing, per the requirement — no duplication.
function renderMemberBookedClassesCompact(){
  const wrap = document.getElementById('memberBookedClassesCompact');
  if(!wrap) return;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = myTeachingRegistrations().filter(r => r.status !== 'cancelled' && r.teachingDate >= today)
    .sort((a, b) => (a.teachingDate + (TEACHINGS[a.teachingId] ? TEACHINGS[a.teachingId].startTime : '')).localeCompare(b.teachingDate + (TEACHINGS[b.teachingId] ? TEACHINGS[b.teachingId].startTime : '')));
  const rest = upcoming.slice(1);
  wrap.innerHTML = rest.length === 0
    ? '<p class="member-empty-note">No other booked classes right now.</p>'
    : rest.map(memberBookedClassCompactRowHtml).join('');
}
function memberResourceItemRowHtml(item, t){
  const released = isResourceReleased(item, t);
  const releaseLabel = resourceReleaseLabel(item, t);
  const kindLabel = item.kind === 'resource' ? 'Resource' : item.kind === 'study-guide' ? 'Study Guide' : item.kind === 'lesson-summary' ? 'Lesson Summary' : 'Class Notes';
  return '<div class="member-resource-row">' +
    '<div><strong>' + escapeHtml(item.title) + '</strong><span>' + kindLabel + '</span></div>' +
    (released
      ? (item.kind === 'resource'
        ? '<a class="text-link on-light" href="' + escapeHtml(item.url || '#') + '" target="_blank" rel="noopener noreferrer">Open →</a>'
        : '<button class="text-link on-light" type="button" data-member-open-note-classroom="' + escapeHtml(t ? t.id : '') + '">Open In Classroom →</button>')
      : '<span class="member-locked-tag">🔒 ' + escapeHtml(releaseLabel || 'Locked') + '</span>') +
    '</div>';
}
function memberResourceGroups(){
  const regs = myTeachingRegistrations().filter(registrationGrantsClassroomAccess);
  const seen = new Set();
  const groups = [];
  regs.forEach(r => {
    if(seen.has(r.teachingId)) return;
    seen.add(r.teachingId);
    const t = TEACHINGS[r.teachingId];
    const items = (CLASSROOM_CONTENT[r.teachingId] || []).filter(c => c.kind === 'resource' || c.kind === 'study-guide' || c.kind === 'note' || c.kind === 'lesson-summary');
    if(items.length) groups.push({ t, items });
  });
  return groups;
}
function renderMemberResourcesSummary(){
  const wrap = document.getElementById('memberResourcesSummary');
  if(!wrap) return;
  const flat = [];
  memberResourceGroups().forEach(g => g.items.forEach(item => flat.push({ item, t: g.t })));
  const top = flat.slice(0, 4);
  wrap.innerHTML = top.length === 0
    ? '<p class="member-empty-note">NO RESOURCES AVAILABLE YET<br><span>Resources connected to your classes will appear here.</span></p>'
    : top.map(x => memberResourceItemRowHtml(x.item, x.t)).join('');
}
function renderMemberResourcesList(){
  const wrap = document.getElementById('memberResourcesList');
  if(!wrap) return;
  const groups = memberResourceGroups();
  wrap.innerHTML = groups.length === 0
    ? '<p class="member-empty-note">NO RESOURCES AVAILABLE YET<br><span>Resources connected to your classes will appear here.</span></p>'
    : groups.map(g => '<div class="member-resource-group">' +
        '<div class="member-resource-group-title">' + escapeHtml(g.t ? g.t.title : 'Class') + '</div>' +
        g.items.map(item => memberResourceItemRowHtml(item, g.t)).join('') +
      '</div>').join('');
}
document.addEventListener('click', event => {
  const btn = event.target.closest('[data-member-open-note-classroom]');
  if(btn && btn.dataset.memberOpenNoteClassroom){
    openClassroom(btn.dataset.memberOpenNoteClassroom);
    setTimeout(() => { document.querySelector('[data-classroom-tab="notes"]')?.click(); }, 50);
  }
});
function renderMemberRecentUpdates(){
  const wrap = document.getElementById('memberRecentUpdates');
  if(!wrap || !currentUser) return;
  const recent = memberNotificationsForCurrent().slice(0, 5);
  wrap.innerHTML = recent.length === 0
    ? '<p style="color:#656565">Nothing new yet.</p>'
    : recent.map(n => '<div class="portal-row"><div><strong>' + escapeHtml(n.title) + '</strong><small>' + escapeHtml(n.detail) + '</small></div></div>').join('');
}
function renderMemberWaitlistOfferCard(){
  const card = document.getElementById('memberWaitlistOfferCard');
  if(!card) return;
  const offer = myWaitlistEntries().find(w => liveWaitlistStatus(w) === 'offer-sent');
  if(!offer){ card.hidden = true; return; }
  card.hidden = false;
  const t = TEACHINGS[offer.teachingId];
  const msLeft = Math.max(0, new Date(offer.offerExpiresAt).getTime() - Date.now());
  const h = Math.floor(msLeft / 3600000), m = Math.floor((msLeft % 3600000) / 60000), s = Math.floor((msLeft % 60000) / 1000);
  const countdown = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  card.innerHTML =
    '<span class="portal-label">A Seat Is Available</span>' +
    '<h4 class="serif-heading" style="margin-bottom:10px">' + escapeHtml(t ? t.title : 'Class') + '</h4>' +
    '<p style="color:#d7d7d7;margin-bottom:6px">Your reserved registration opportunity expires in:</p>' +
    '<p style="font-family:var(--font-mono);font-size:26px;margin:0 0 16px" id="memberWaitlistCountdown">' + countdown + '</p>' +
    '<div class="portal-inline-actions"><button class="portal-primary" type="button" data-waitlist-claim-teaching="' + escapeHtml(offer.teachingId) + '"' +
    (ownerPreviewActive ? ' disabled data-member-preview-lock' : '') + '>Register Now</button></div>';
}
let memberWaitlistCountdownTimer = null;
document.addEventListener('click', event => {
  const claimBtn = event.target.closest('[data-waitlist-claim-teaching]');
  if(claimBtn && !ownerPreviewActive) openTeachingRegister(claimBtn.dataset.waitlistClaimTeaching);
});
function renderMemberLearningPaths(){
  const wrap = document.getElementById('memberLearningPaths');
  if(!wrap || !currentUser) return;
  const uid = effectiveMemberUid(), email = effectiveMemberEmail();
  const myPaths = LEARNING_PATHS.filter(p => p.classIds.some(id => memberRegistrationsFor(id, uid, email).length > 0));
  if(myPaths.length === 0){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = '<span class="member-panel-label" style="display:block;margin-bottom:10px">Your Learning Paths</span>' +
    myPaths.map(p => {
      const { completed, total } = learningPathProgress(p, uid, email);
      return '<article class="portal-panel member-record-card" style="margin-bottom:14px">' +
        '<div class="member-record-head"><div><strong>' + escapeHtml(p.title) + '</strong>' +
        (p.description ? '<p style="margin:4px 0 0;color:var(--owner-text-muted,var(--stone));font-size:12.5px">' + escapeHtml(p.description) + '</p>' : '') + '</div>' +
        '<span class="admin-status-pill draft">' + completed + ' of ' + total + ' Classes Completed</span></div>' +
        '</article>';
    }).join('');
}
function openConfirmationRecap(kind, id){
  let title, when, status, confId;
  if(kind === 'class'){
    const r = DEMO_TEACHING_REGISTRATIONS.find(x => x.id === id);
    if(!r) return;
    const t = TEACHINGS[r.teachingId] || {};
    title = t.title || r.teachingTitle;
    when = formatTeachingDate(r.teachingDate) + ' · ' + formatTeachingTime(t.startTime, t.timeZone);
    status = r.status === 'confirmed' ? 'Registered' : r.status === 'cancelled' ? 'Cancelled' : 'Pending';
    confId = r.confirmationId;
  } else {
    const b = DEMO_BOOKINGS.find(x => x.id === id);
    if(!b) return;
    title = sessionTypeName(b.sessionType);
    when = formatLocalDateTime(b.date, b.time, b.clientTimeZone);
    status = b.status === 'confirmed' ? 'Confirmed' : b.status === 'cancelled' ? 'Cancelled' : b.status === 'declined' ? 'Declined' : 'Pending';
    confId = b.confirmationId;
  }
  document.getElementById('confirmationRecapTitle').textContent = title;
  document.getElementById('confirmationRecapWhen').textContent = when;
  document.getElementById('confirmationRecapStatus').textContent = status;
  document.getElementById('confirmationRecapId').textContent = confId || '—';
  document.getElementById('confirmationRecapDialog').showModal();
}
document.getElementById('closeConfirmationRecap').addEventListener('click', () => document.getElementById('confirmationRecapDialog').close());
document.getElementById('confirmationRecapDialog').addEventListener('click', event => {
  if(event.target.id === 'confirmationRecapDialog') document.getElementById('confirmationRecapDialog').close();
});
document.getElementById('confirmationRecapCopyBtn').addEventListener('click', event => {
  copyConfirmationId(document.getElementById('confirmationRecapId').textContent, event.currentTarget);
});
document.addEventListener('click', event => {
  const classConfBtn = event.target.closest('[data-member-view-confirmation-class]');
  if(classConfBtn){ event.stopPropagation(); openConfirmationRecap('class', classConfBtn.dataset.memberViewConfirmationClass); return; }
  const sessionConfBtn = event.target.closest('[data-member-view-confirmation-session]');
  if(sessionConfBtn){ event.stopPropagation(); openConfirmationRecap('session', sessionConfBtn.dataset.memberViewConfirmationSession); }
});
function memberClassRowHtml(r){
  const t = TEACHINGS[r.teachingId] || {};
  const art = teachingCardArt(t);
  const formatLabel = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
  const accessReady = registrationGrantsClassroomAccess(r);
  const statusClass = accessReady ? 'confirmed' : r.status === 'cancelled' ? 'cancelled' : 'pending';
  const statusLabel = accessReady ? (r.status === 'complimentary' ? 'Complimentary' : 'Confirmed') : r.status === 'cancelled' ? 'Cancelled' : 'Pending';
  return '<article class="portal-panel member-record-card">' +
    '<div class="member-record-art"' + (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + '></div><div class="member-record-content">' +
    '<div class="member-record-head">' +
    '<div><strong>' + escapeHtml(t.title || r.teachingTitle) + '</strong>' + (t.subtitle ? '<span class="member-record-sub">' + escapeHtml(t.subtitle) + '</span>' : '') + '</div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + statusLabel + '</span>' +
    '</div>' +
    '<p class="member-record-meta">' + escapeHtml(formatTeachingDate(r.teachingDate)) + ' · ' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) + ' · ' + escapeHtml(formatLabel) + '</p>' +
    '<p class="member-record-conf">Confirmation <strong>' + escapeHtml(r.confirmationId || '—') + '</strong></p>' +
    '<div class="member-record-actions">' +
    (accessReady ? '<button class="portal-secondary" type="button" data-member-view-classroom="' + escapeHtml(r.teachingId) + '" style="min-height:32px;padding:0 12px;font-size:9px">Open Classroom</button>' : '<button class="portal-secondary" type="button" data-member-tab-link="receipts" style="min-height:32px;padding:0 12px;font-size:9px">Review Status</button>') +
    '<button class="portal-secondary" type="button" data-member-view-confirmation-class="' + escapeHtml(r.id) + '" style="min-height:32px;padding:0 12px;font-size:9px">View Confirmation</button>' +
    '</div></div>' +
    '</article>';
}
function renderMemberClassesList(){
  const wrap = document.getElementById('memberClassesList');
  if(!wrap) return;
  const activeTab = document.querySelector('#memberClassesSubTabs .admin-tab.active');
  const mode = activeTab ? activeTab.dataset.memberClassesTab : 'upcoming';
  const today = new Date().toISOString().slice(0, 10);
  const rows = myTeachingRegistrations().filter(r => mode === 'upcoming' ? r.teachingDate >= today : r.teachingDate < today)
    .sort((a, b) => mode === 'upcoming' ? a.teachingDate.localeCompare(b.teachingDate) : b.teachingDate.localeCompare(a.teachingDate));
  wrap.innerHTML = rows.length === 0
    ? '<p style="color:var(--stone)">No ' + mode + ' classes yet.</p>'
    : rows.map(memberClassRowHtml).join('');
}
document.getElementById('memberClassesSubTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-member-classes-tab]');
  if(!btn) return;
  document.querySelectorAll('#memberClassesSubTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  renderMemberClassesList();
});
// Self-service reschedule (instant cancel + reopen the booking wizard,
// no owner involvement) is only offered for a short grace period right
// after booking — not any time before the session itself. Past that
// window, rescheduling requires the ministry to actually have
// availability, so it's a request the owner reviews, not a guarantee.
const RESCHEDULE_SELF_SERVICE_WINDOW_MS = 15 * 60 * 1000;
function bookingCreatedAtMillis(b){
  const ts = b.createdAt || b.bookedAt;
  if(!ts) return null;
  if(typeof ts === 'string') return new Date(ts).getTime();
  if(ts instanceof Date) return ts.getTime();
  if(typeof ts.toMillis === 'function') return ts.toMillis();
  return null;
}
function memberSessionRowHtml(b, today){
  const statusClass = b.status === 'confirmed' ? 'confirmed' : b.status === 'cancelled' ? 'cancelled' : b.status === 'declined' ? 'cancelled' : 'pending';
  const statusLabel = b.status === 'confirmed' ? 'Confirmed' : b.status === 'cancelled' ? 'Cancelled' : b.status === 'declined' ? 'Declined' : 'Pending';
  const canManage = !ownerPreviewActive && (b.status === 'pending' || b.status === 'confirmed') && b.date >= today;
  const createdAtMs = bookingCreatedAtMillis(b);
  // No createdAt at all (only possible on old/seed data) is treated as
  // outside the window — safer default than accidentally granting a
  // one-click reschedule with no real basis for the 2-hour check.
  const withinRescheduleWindow = createdAtMs !== null && (Date.now() - createdAtMs) <= RESCHEDULE_SELF_SERVICE_WINDOW_MS;
  let rescheduleActionHtml = '';
  let rescheduleNoteHtml = '';
  if(canManage){
    if(withinRescheduleWindow){
      rescheduleActionHtml = '<button class="portal-secondary member-reschedule-booking" type="button" style="min-height:32px;padding:0 12px;font-size:9px">Reschedule</button>';
    } else {
      const subject = 'Reschedule Request — ' + (b.confirmationId || b.id);
      const body = 'Hi, I would like to request a reschedule for my ' + sessionTypeName(b.sessionType) +
        ' currently booked for ' + formatLocalDateTime(b.date, b.time, b.clientTimeZone) +
        ' (Confirmation ' + (b.confirmationId || b.id) + '). Please let me know if a new time is available.';
      const mailtoHref = 'mailto:' + ADMIN_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
      rescheduleActionHtml = '<a class="portal-secondary" href="' + mailtoHref + '" style="min-height:32px;padding:0 12px;font-size:9px;display:inline-flex;align-items:center;text-decoration:none">Request Reschedule</a>';
      rescheduleNoteHtml = '<p class="member-record-meta" style="opacity:.75;margin-top:6px">Self-service rescheduling has closed for this session. Requesting a reschedule sends us an email — it isn\'t guaranteed and depends on availability.</p>';
    }
  }
  return '<article class="portal-panel member-record-card" data-booking-id="' + escapeHtml(b.id) + '" data-slot-id="' + escapeHtml(b.slotId || '') + '" data-session-type="' + escapeHtml(b.sessionType) + '">' +
    '<div class="member-record-art member-record-session-art"></div><div class="member-record-content">' +
    '<div class="member-record-head">' +
    '<div><strong>' + escapeHtml(sessionTypeName(b.sessionType)) + '</strong></div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + statusLabel + '</span>' +
    '</div>' +
    '<p class="member-record-meta">' + escapeHtml(formatLocalDateTime(b.date, b.time, b.clientTimeZone)) + '</p>' +
    '<p class="member-record-conf">Confirmation <strong>' + escapeHtml(b.confirmationId || '—') + '</strong></p>' +
    rescheduleNoteHtml +
    '<div class="portal-inline-actions" style="margin-top:10px">' +
    '<button class="portal-secondary" type="button" data-member-add-calendar-booking="' + escapeHtml(b.id) + '" style="min-height:32px;padding:0 12px;font-size:9px">Add To Calendar</button>' +
    '<button class="portal-secondary" type="button" data-member-view-confirmation-session="' + escapeHtml(b.id) + '" style="min-height:32px;padding:0 12px;font-size:9px">View Confirmation</button>' +
    (canManage ? rescheduleActionHtml +
      '<button class="portal-secondary member-cancel-booking" type="button" style="min-height:32px;padding:0 12px;font-size:9px">Cancel</button>' : '') +
    '</div></div></article>';
}
function renderMemberSessionsList(){
  const wrap = document.getElementById('memberSessionsList');
  if(!wrap) return;
  const activeTab = document.querySelector('#memberSessionsSubTabs .admin-tab.active');
  const mode = activeTab ? activeTab.dataset.memberSessionsTab : 'upcoming';
  const today = new Date().toISOString().slice(0, 10);
  const rows = myBookings().filter(b => {
    if(mode === 'cancelled') return b.status === 'cancelled' || b.status === 'declined';
    if(b.status === 'cancelled' || b.status === 'declined') return false;
    return mode === 'upcoming' ? b.date >= today : b.date < today;
  }).sort((a, b) => mode === 'past' ? (b.date + b.time).localeCompare(a.date + a.time) : (a.date + a.time).localeCompare(b.date + b.time));
  wrap.innerHTML = rows.length === 0
    ? '<p style="color:var(--stone)">No ' + mode + ' sessions.</p>'
    : rows.map(b => memberSessionRowHtml(b, today)).join('');
}
// .member-reschedule-booking only renders inside the 2-hour self-
// service window (see memberSessionRowHtml) — reschedule there means
// cancel the current time, then reopen the booking wizard to pick a
// new one, same real mechanism the old dashboard-only booking list
// used (cancelOwnBooking + openBooking). Past that window the button
// is a plain mailto: link instead (rendered directly in
// memberSessionRowHtml, not a button at all), so it never reaches this
// handler — no auto-cancel happens just from asking to reschedule.
// Disabled entirely during Owner Member View preview (ownerPreviewActive
// gates canManage above).
document.getElementById('memberSessionsList').addEventListener('click', async event => {
  const cancelBtn = event.target.closest('.member-cancel-booking');
  const reschedBtn = event.target.closest('.member-reschedule-booking');
  if(!cancelBtn && !reschedBtn) return;
  const row = event.target.closest('[data-booking-id]');
  const bookingId = row.dataset.bookingId;
  const slotId = row.dataset.slotId;
  const sessionType = row.dataset.sessionType;
  event.target.disabled = true;
  try {
    await cancelOwnBooking(bookingId, slotId);
    renderMemberSessionsList();
    if(reschedBtn){
      memberPortalDialog.close();
      openBooking(sessionType);
      bookingStatus.textContent = 'Your old time was cancelled — pick a new one below.';
    } else {
      portalMemberStatus.textContent = 'Booking cancelled.';
    }
  } catch (err) {
    portalMemberStatus.textContent = 'Could not update that booking.';
    event.target.disabled = false;
  }
});
document.getElementById('memberSessionsSubTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-member-sessions-tab]');
  if(!btn) return;
  document.querySelectorAll('#memberSessionsSubTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  renderMemberSessionsList();
});
function verifiedPaymentRecord(record){
  const amount = Number(record && record.amountPaid);
  return !!record && amount > 0 && (
    record.paymentStatus === 'paid' ||
    !!record.transactionId ||
    !!record.paymentIntentId ||
    !!record.chargeId
  );
}
function memberPurchaseRowHtml(item){
  const record = item.record;
  const refunded = record.paymentStatus === 'refunded';
  const paid = !refunded && verifiedPaymentRecord(record);
  const complimentary = record.status === 'complimentary' || record.paymentStatus === 'not_required';
  const amount = Number(record.amountPaid) || 0;
  const state = refunded ? 'Refunded' : paid ? 'Paid' : complimentary ? 'No payment required' : record.status === 'cancelled' ? 'Cancelled' : 'Pending';
  const stateClass = paid || complimentary ? 'confirmed' : refunded || record.status === 'cancelled' ? 'cancelled' : 'pending';
  const reference = record.transactionId || record.paymentIntentId || record.confirmationId || record.id || '—';
  return '<article class="member-transaction-row">' +
    '<div><span class="member-transaction-kind">' + escapeHtml(item.kind) + '</span><strong>' + escapeHtml(item.title) + '</strong><small>' + escapeHtml(item.dateLabel || 'Date not set') + '</small></div>' +
    '<div class="member-transaction-status"><span class="admin-status-pill ' + stateClass + '">' + escapeHtml(state) + '</span><small>' + (paid ? '$' + amount.toFixed(2) : complimentary ? '$0.00' : 'No paid receipt yet') + '</small></div>' +
    '<div class="member-transaction-ref"><span>Reference</span><strong>' + escapeHtml(reference) + '</strong></div>' +
    '</article>';
}
function renderMemberPurchases(){
  const wrap = document.getElementById('memberPurchasesList');
  if(!wrap || !currentUser) return;
  const purchases = [];
  myTeachingRegistrations().forEach(r => purchases.push({
    kind: 'Teaching',
    title: (TEACHINGS[r.teachingId] || {}).title || r.teachingTitle || 'Teaching registration',
    dateLabel: formatTeachingDate(r.teachingDate || ''),
    record: r,
    time: memberRecordTime(r.registeredAt)
  }));
  myBookings().forEach(b => purchases.push({
    kind: 'One-on-One',
    title: sessionTypeName(b.sessionType),
    dateLabel: formatLocalDateTime(b.date, b.time, b.clientTimeZone),
    record: b,
    time: memberRecordTime(b.createdAt || b.bookedAt)
  }));
  if(digitalLibrary) purchases.push(...digitalLibrary.shopOrderPurchases());
  purchases.sort((a, b) => b.time - a.time);
  wrap.innerHTML = purchases.length
    ? purchases.map(memberPurchaseRowHtml).join('')
    : '<div class="member-empty-state"><strong>No purchases or confirmations yet.</strong><span>Class registrations, one-on-one bookings, and Shop orders will appear here.</span></div>';
  const count = document.getElementById('memberPurchasesCount');
  if(count) count.textContent = String(purchases.length).padStart(2, '0');
  if(digitalLibrary) digitalLibrary.renderMember();
}

function memberSubmissionsForCurrent(){
  if(!(DEMO_MODE || ownerPreviewActive)) return MEMBER_OWN_SUBMISSIONS;
  const uid = effectiveMemberUid(), email = effectiveMemberEmail();
  const belongs = item => (uid && item.uid === uid) || (!item.uid && email && item.email && item.email.toLowerCase() === email.toLowerCase());
  return {
    prayer: PRAYER_REQUESTS.filter(belongs),
    testimonies: TESTIMONIALS.filter(belongs)
  };
}
function memberSubmissionRowHtml(item, kind){
  const status = item.status || (kind === 'Prayer Request' ? 'new' : 'pending');
  const statusClass = ['published','approved','answered'].includes(status) ? 'confirmed' : status === 'declined' || status === 'archived' ? 'cancelled' : 'pending';
  const privacy = kind === 'Prayer Request' ? 'Private' : item.visibility === 'public' ? 'Public if approved' : item.visibility === 'anonymous' ? 'Anonymous if approved' : 'Private';
  const preview = (item.title ? item.title + ' — ' : '') + (item.message || '');
  return '<article class="member-submission-row">' +
    '<div><span class="member-transaction-kind">' + escapeHtml(kind) + '</span><strong>' + escapeHtml(preview.slice(0, 150) || kind) + (preview.length > 150 ? '…' : '') + '</strong><small>' + escapeHtml(shortDate(item.createdAt)) + ' · ' + escapeHtml(privacy) + '</small></div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + escapeHtml(status.replace(/[-_]/g, ' ')) + '</span>' +
    '</article>';
}
function renderMemberSubmissions(){
  const wrap = document.getElementById('memberSubmissionsList');
  if(!wrap || !currentUser) return;
  const mine = memberSubmissionsForCurrent();
  const rows = [
    ...mine.prayer.map(item => ({ item, kind: 'Prayer Request' })),
    ...mine.testimonies.map(item => ({ item, kind: 'Testimony' }))
  ].sort((a, b) => memberRecordTime(b.item.createdAt) - memberRecordTime(a.item.createdAt));
  wrap.innerHTML = rows.length
    ? rows.map(row => memberSubmissionRowHtml(row.item, row.kind)).join('')
    : '<div class="member-empty-state"><strong>No submissions yet.</strong><span>Your signed-in prayer requests and testimonies will appear here with their privacy and review status.</span></div>';
  const count = document.getElementById('memberSubmissionsCount');
  if(count) count.textContent = String(rows.length).padStart(2, '0');
}

let memberNotificationFilter = 'all';
function memberNotificationCategory(n){
  const type = String(n.type || '').toLowerCase();
  if(type.includes('registration') || type.includes('class') || type.includes('resource') || type.includes('announcement')) return 'classes';
  if(type.includes('session') || type.includes('booking') || type.includes('reminder')) return 'appointments';
  return 'account';
}
function memberNotificationsForCurrent(){
  const source = (DEMO_MODE || ownerPreviewActive) ? MEMBER_NOTIFICATIONS : MEMBER_OWN_NOTIFICATIONS;
  return source.filter(n => n.uid === effectiveMemberUid());
}

function memberNotificationRowHtml(n){
  return '<div class="portal-row" data-mn-id="' + escapeHtml(n.id) + '" style="opacity:' + (n.read ? '.6' : '1') + '">' +
    '<div><strong>' + escapeHtml(n.title) + '</strong><small>' + escapeHtml(n.detail) + '</small></div>' +
    '<span class="portal-access">' + escapeHtml(shortDate(n.createdAt)) + '</span>' +
    '</div>';
}
function renderMemberNotifications(){
  const wrap = document.getElementById('memberNotificationsList');
  const countEl = document.getElementById('memberNotifCount');
  if(!currentUser) return;
  const mine = memberNotificationsForCurrent();
  const unread = mine.filter(n => !n.read).length;
  if(countEl){ countEl.hidden = unread === 0; countEl.textContent = String(unread); }
  const heroCount = document.getElementById('memberNotificationHeroCount');
  if(heroCount) heroCount.textContent = String(unread).padStart(2, '0');
  document.querySelectorAll('[data-member-notification-filter]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.memberNotificationFilter === memberNotificationFilter);
  });
  if(!wrap) return;
  const visible = memberNotificationFilter === 'all'
    ? mine
    : mine.filter(n => memberNotificationCategory(n) === memberNotificationFilter);
  wrap.innerHTML = visible.length === 0
    ? '<div class="member-empty-state"><strong>No notifications here.</strong><span>New class, appointment, and account updates will appear as they are created.</span></div>'
    : visible.map(memberNotificationRowHtml).join('');
}
document.getElementById('memberNotificationsList').addEventListener('click', async event => {
  const row = event.target.closest('[data-mn-id]');
  if(!row) return;
  const source = (DEMO_MODE || ownerPreviewActive) ? MEMBER_NOTIFICATIONS : MEMBER_OWN_NOTIFICATIONS;
  const n = source.find(x => x.id === row.dataset.mnId);
  if(!n) return;
  if(n.deepLink) showMemberTab(n.deepLink);
  if(n.read || ownerPreviewActive) return;
  try {
    if(!DEMO_MODE) await updateDoc(doc(db, 'memberNotifications', n.id), { read: true });
    n.read = true;
    if(DEMO_MODE) saveMemberNotifications();
    renderMemberNotifications();
    renderMemberRecentUpdates();
  } catch (err) {
    console.error('[member] could not mark notification read', err);
  }
});
document.getElementById('memberNotificationFilters')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-member-notification-filter]');
  if(!btn) return;
  memberNotificationFilter = btn.dataset.memberNotificationFilter;
  renderMemberNotifications();
});
document.getElementById('memberNotificationsMarkAll')?.addEventListener('click', async () => {
  if(ownerPreviewActive) return;
  const unread = memberNotificationsForCurrent().filter(n => !n.read);
  try {
    if(!DEMO_MODE) await Promise.all(unread.map(n => updateDoc(doc(db, 'memberNotifications', n.id), { read: true })));
    unread.forEach(n => { n.read = true; });
    if(DEMO_MODE) saveMemberNotifications();
    renderMemberNotifications();
    renderMemberRecentUpdates();
  } catch (err) {
    console.error('[member] could not mark all notifications read', err);
  }
});
// Questions live only inside the Classroom now
// Questions live only inside the Classroom now (My Classes → open a
// class → Questions) — the standalone cross-class "My Questions" view
// this used to render was removed from the top-level nav per the
// approved redesign; classroomQuestionRowHtml/renderClassroomQuestions
// inside the Classroom dialog are unaffected and still fully work.
function renderMemberHero(){
  const name = effectiveMemberName();
  const firstName = (name || '').split(' ')[0] || 'Member';
  const heroName = document.getElementById('memberHeroName');
  if(heroName) heroName.textContent = firstName;
  const avatar = document.getElementById('memberTopnavAvatar');
  if(avatar) avatar.textContent = (firstName[0] || 'M').toUpperCase();
}
function renderMemberDashboardPanels(){
  if(!currentUser) return;
  renderMemberHero();
  renderMemberNextClassCard();
  renderMemberDigitalTicket();
  renderMemberNextSessionCard();
  renderMemberProfileSummary();
  renderMemberBookedClassesCompact();
  renderMemberLearningPaths();
  renderMemberRecentUpdates();
  renderMemberResourcesSummary();
  renderMemberWaitlistOfferCard();
  renderMemberPurchases();
  renderMemberSubmissions();
  renderMemberNotifications();
  if(memberWaitlistCountdownTimer) clearInterval(memberWaitlistCountdownTimer);
  memberWaitlistCountdownTimer = setInterval(renderMemberWaitlistOfferCard, 1000);
}
document.addEventListener('click', event => {
  const viewBtn = event.target.closest('[data-member-view-classroom]');
  if(viewBtn){ openClassroom(viewBtn.dataset.memberViewClassroom); return; }
  const calBtnT = event.target.closest('[data-member-add-calendar-teaching]');
  if(calBtnT){
    const t = TEACHINGS[calBtnT.dataset.memberAddCalendarTeaching];
    if(t) downloadIcsEvent({ title: t.title, description: 'The Unveiled Assembly — ' + (t.subtitle || t.title), location: t.format === 'zoom' ? 'Live on Zoom' : (t.location || 'The Unveiled Assembly'), dateStr: t.date, hhmm: t.startTime, durationMinutes: 60 });
    return;
  }
  const calBtnB = event.target.closest('[data-member-add-calendar-booking]');
  if(calBtnB){
    const b = myBookings().find(x => x.id === calBtnB.dataset.memberAddCalendarBooking);
    if(b) downloadIcsEvent({ title: sessionTypeName(b.sessionType), description: 'The Unveiled Assembly — ' + sessionTypeName(b.sessionType), location: 'Live on Zoom', dateStr: b.date, hhmm: b.time, durationMinutes: SESSION_TYPES[b.sessionType]?.durationMinutes || 30 });
    return;
  }
});

/* ---------------------------------------------------------------
   Classroom page — Overview / Notes / Resources / Messages.
   Access is checked fresh every time from the member's own
   registrations (classroomAccessAllowed), never cached, so someone
   who registers for a second class immediately sees it and someone
   whose registration is cancelled loses access on the next check.
   --------------------------------------------------------------- */
let classroomTeachingId = null;
// Kept genuinely absent from the DOM (not just visually hidden) until
// released — resourceReleaseLabel/isResourceReleased are the single
// source of truth, shared with the click-time check nowhere needed
// here because an unreleased item never gets its real URL rendered
// into a clickable anchor in the first place.
function classroomContentRowHtml(item, kind, teaching, isDraftPreview){
  const released = isResourceReleased(item, teaching);
  const releaseLabel = resourceReleaseLabel(item, teaching);
  const draftBadge = isDraftPreview ? '<span class="classroom-draft-badge">DRAFT — PREVIEW ONLY</span>' : '';
  if(kind === 'resource'){
    return '<article class="portal-panel classroom-content-card">' + draftBadge +
      '<span class="portal-label">Resource · ' + escapeHtml(shortDate(item.publishedAt)) + '</span>' +
      '<h4 class="serif-heading" style="margin-bottom:10px">' + escapeHtml(item.title) + '</h4>' +
      (released
        ? '<a class="text-link on-light" href="' + escapeHtml(item.url || '#') + '" target="_blank" rel="noopener noreferrer">Download / Open →</a>'
        : '<p class="classroom-locked-note">🔒 ' + escapeHtml(releaseLabel || 'Not yet available') + '</p>') +
      '</article>';
  }
  return '<article class="portal-panel classroom-content-card">' + draftBadge +
    '<span class="portal-label">Note · ' + escapeHtml(shortDate(item.publishedAt)) + '</span>' +
    '<h4 class="serif-heading" style="margin-bottom:8px">' + escapeHtml(item.title) + '</h4>' +
    (released
      ? '<p style="color:#656565;white-space:pre-line">' + escapeHtml(item.body || '') + '</p>'
      : '<p class="classroom-locked-note">🔒 ' + escapeHtml(releaseLabel || 'Not yet available') + '</p>') +
    '</article>';
}
function classroomPrepChecklistHtml(teachingId, t){
  const items = (t.prepChecklist && t.prepChecklist.length) ? t.prepChecklist :
    ['Download Study Guide', 'Test Zoom Link', 'Prepare Bible + Notebook', 'Submit A Question', 'Confirm Attendance'];
  const uid = effectiveMemberUid() || 'guest';
  const state = MEMBER_PREP_STATE[prepStateKey(uid, teachingId)] || {};
  const lock = ownerPreviewActive ? ' disabled data-member-preview-lock' : '';
  return items.map((label, idx) =>
    '<label class="classroom-checklist-item"><input type="checkbox" data-prep-item-index="' + idx + '"' + (state[idx] ? ' checked' : '') + lock + ' /><span>' + escapeHtml(label) + '</span></label>'
  ).join('');
}
function classroomQuestionRowHtml(q){
  const statusClass = q.status === 'answered' || q.status === 'addressed-in-class' ? 'confirmed' : q.status === 'archived' ? 'cancelled' : 'pending';
  const statusLabel = q.status === 'answered' ? 'Answered' : q.status === 'addressed-in-class' ? 'Addressed In Class' : q.status === 'archived' ? 'Archived' : 'Pending';
  return '<article class="portal-panel classroom-content-card">' +
    '<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">' +
    '<span class="portal-label" style="margin-bottom:0">' + (q.timing === 'after' ? 'Asked After Class' : 'Asked Before Class') + ' · ' + escapeHtml(shortDate(q.submittedAt)) + '</span>' +
    '<span class="admin-status-pill ' + statusClass + '">' + statusLabel + '</span></div>' +
    (q.topic ? '<p style="color:var(--stone);font-style:italic;margin:8px 0 4px">' + escapeHtml(q.topic) + '</p>' : '') +
    '<p style="margin:8px 0 0">' + escapeHtml(q.question) + '</p>' +
    (q.answer ? '<div class="classroom-question-answer"><span class="portal-label">Answer</span><p>' + escapeHtml(q.answer) + '</p></div>' : '') +
    '</article>';
}
function renderClassroomQuestions(teachingId){
  const wrap = document.getElementById('classroomQuestionsList');
  if(!wrap) return;
  const uid = effectiveMemberUid();
  const email = effectiveMemberEmail();
  const mine = CLASS_QUESTIONS.filter(q => q.teachingId === teachingId && q.status !== 'archived' &&
    ((uid && q.uid === uid) || (!q.uid && email && q.email && q.email.toLowerCase() === email.toLowerCase())))
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
  wrap.innerHTML = mine.length === 0 ? '<p style="color:#656565">You haven\'t asked a question for this class yet.</p>' : mine.map(classroomQuestionRowHtml).join('');
}
function classroomAnnouncementRowHtml(a, isDraftPreview){
  return '<article class="portal-panel classroom-content-card">' +
    (isDraftPreview ? '<span class="classroom-draft-badge">DRAFT — PREVIEW ONLY</span>' : '') +
    (a.pinned ? '<span class="classroom-pin-badge">📌 Pinned</span>' : '') +
    '<span class="portal-label">' + escapeHtml(shortDate(a.publishAt || a.createdAt)) + '</span>' +
    '<h4 class="serif-heading" style="margin-bottom:8px">' + escapeHtml(a.title) + '</h4>' +
    '<p style="color:#656565;white-space:pre-line">' + escapeHtml(a.body || '') + '</p>' +
    '</article>';
}
function classroomPublishedAnnouncements(teachingId){
  const now = Date.now();
  return CLASS_ANNOUNCEMENTS.filter(a => a.teachingId === teachingId && a.status === 'published' && (!a.publishAt || new Date(a.publishAt).getTime() <= now))
    .sort((a, b) => (b.pinned - a.pinned) || (new Date(b.publishAt || b.createdAt) - new Date(a.publishAt || a.createdAt)));
}
function renderClassroomAnnouncements(teachingId){
  const wrap = document.getElementById('classroomAnnouncementsList');
  const pinWrap = document.getElementById('classroomPinnedAnnouncement');
  const items = classroomPublishedAnnouncements(teachingId);
  // A draft announcement being previewed via "Preview In Member View"
  // (Teaching Edit → Announcements) shows here, prepended and badged,
  // without ever having been written to CLASS_ANNOUNCEMENTS.
  const overlayItem = (ownerPreviewActive && ownerPreviewDraftOverlay &&
    ownerPreviewDraftOverlay.teachingId === teachingId && ownerPreviewDraftOverlay.listKind === 'announcement') ? ownerPreviewDraftOverlay.item : null;
  const allItems = overlayItem ? [overlayItem, ...items] : items;
  if(wrap) wrap.innerHTML = allItems.length === 0 ? '<p style="color:#656565">No announcements yet.</p>' : allItems.map(a => classroomAnnouncementRowHtml(a, a === overlayItem)).join('');
  if(pinWrap){
    const pinned = (overlayItem && overlayItem.pinned) ? overlayItem : items.find(a => a.pinned);
    pinWrap.hidden = !pinned;
    if(pinned) pinWrap.innerHTML = classroomAnnouncementRowHtml(pinned, pinned === overlayItem);
  }
}
async function renderClassroomZoomInfo(teachingId, t){
  const zoomLabel = document.getElementById('classroomZoomLabel');
  const zoomWrap = document.getElementById('classroomZoomInfo');
  if(t.format !== 'zoom' && t.format !== 'hybrid'){ zoomLabel.hidden = true; zoomWrap.hidden = true; return; }
  const zoom = await fetchTeachingZoomInfo(teachingId);
  if(!zoom || !zoom.zoomUrl){ zoomLabel.hidden = true; zoomWrap.hidden = true; return; }
  zoomLabel.hidden = false; zoomWrap.hidden = false;
  zoomWrap.innerHTML = '<div class="portal-row"><div><strong>Zoom Link</strong><small>' +
    (zoom.meetingId ? 'Meeting ID ' + escapeHtml(zoom.meetingId) : '') + (zoom.passcode ? ' · Passcode ' + escapeHtml(zoom.passcode) : '') + '</small></div>' +
    '<a class="portal-secondary" style="text-decoration:none;display:inline-flex;align-items:center;justify-content:center" href="' + escapeHtml(zoom.zoomUrl) + '" target="_blank" rel="noopener noreferrer">Open Zoom →</a></div>';
}
function openClassroom(teachingId){
  const t = TEACHINGS[teachingId];
  if(!t) return;
  const email = effectiveMemberEmail();
  // Real access check, not a visual-only gate: no registration for this
  // exact class → refuse before any class content (including Zoom
  // info) is ever written into the DOM. Owner Member View preview is
  // the one deliberate bypass — the whole point is letting the Owner
  // see a classroom's structure/content on behalf of a member who
  // isn't (or isn't yet) actually enrolled, so a real member's access
  // is never affected by this.
  if(!ownerPreviewActive && !classroomAccessAllowed(teachingId, currentUser ? currentUser.uid : null, email)){
    if(document.getElementById('portalMemberStatus')) document.getElementById('portalMemberStatus').textContent = "Your classroom access is not active yet. Check Purchases & Receipts for the current registration status.";
    return;
  }
  classroomTeachingId = teachingId;
  const formatLabel = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
  document.getElementById('classroomTitle').textContent = t.title || 'Classroom';
  document.getElementById('classroomSubtitle').textContent = t.subtitle || '';
  document.getElementById('classroomMetaRow').innerHTML =
    '<span>' + escapeHtml(formatTeachingDate(t.date || '')) + '</span><span>' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) + '</span><span>' + escapeHtml(formatLabel) + '</span>';
  document.getElementById('classroomAbout').textContent = t.fullDescription || t.shortDescription || 'No description yet.';
  const content = CLASSROOM_CONTENT[teachingId] || [];
  const scripture = content.find(c => c.kind === 'scripture');
  const scriptureLabel = document.getElementById('classroomScriptureLabel');
  const scriptureEl = document.getElementById('classroomScripture');
  if(scripture){
    scriptureLabel.hidden = false; scriptureEl.hidden = false;
    scriptureEl.innerHTML = '“' + escapeHtml(scripture.body) + '”<cite>' + escapeHtml(scripture.ref || '') + '</cite>';
  } else { scriptureLabel.hidden = true; scriptureEl.hidden = true; }
  renderClassroomZoomInfo(teachingId, t);
  const notes = content.filter(c => c.kind === 'note' || c.kind === 'study-guide' || c.kind === 'lesson-summary');
  const resources = content.filter(c => c.kind === 'resource' || c.kind === 'file' || c.kind === 'scripture-list');
  // A draft note/resource being previewed via "Preview In Member View"
  // (Teaching Edit → Classroom Content) shows here, prepended and
  // badged, without ever having been written to CLASSROOM_CONTENT.
  const contentOverlay = (ownerPreviewActive && ownerPreviewDraftOverlay &&
    ownerPreviewDraftOverlay.teachingId === teachingId && ownerPreviewDraftOverlay.listKind === 'content') ? ownerPreviewDraftOverlay.item : null;
  const overlayIsResource = contentOverlay && contentOverlay.kind === 'resource';
  const notesHtml = (contentOverlay && !overlayIsResource ? classroomContentRowHtml(contentOverlay, 'note', t, true) : '') +
    notes.map(n => classroomContentRowHtml(n, 'note', t)).join('');
  const resourcesHtml = (contentOverlay && overlayIsResource ? classroomContentRowHtml(contentOverlay, 'resource', t, true) : '') +
    resources.map(r => classroomContentRowHtml(r, 'resource', t)).join('');
  document.getElementById('classroomLessonSummary').innerHTML = notesHtml || '<p style="color:#656565">No lesson summary published yet.</p>';
  document.getElementById('classroomNotesList').innerHTML = notesHtml || '<p style="color:#656565">No notes published yet — check back after class.</p>';
  document.getElementById('classroomResourcesList').innerHTML = resourcesHtml || '<p style="color:#656565">No resources published yet.</p>';
  document.getElementById('classroomPrepChecklist').innerHTML = classroomPrepChecklistHtml(teachingId, t);
  const reg = memberRegistrationsFor(teachingId, effectiveMemberUid(), email)[0];
  const confirmStatusEl = document.getElementById('classroomAttendanceConfirmStatus');
  confirmStatusEl.textContent = reg && reg.attendanceConfirm === 'plan-to-attend' ? "You're marked as planning to attend."
    : reg && reg.attendanceConfirm === 'cannot-attend' ? "You let us know you can't make it." : '';
  document.querySelectorAll('[data-attendance-confirm]').forEach(b => { b.disabled = ownerPreviewActive; });
  document.getElementById('classroomQuestionForm').querySelectorAll('input, textarea, select, button[type="submit"]').forEach(el => { el.disabled = ownerPreviewActive; });
  document.getElementById('classroomPreviewNote').hidden = !ownerPreviewActive;
  renderClassroomQuestions(teachingId);
  renderClassroomAnnouncements(teachingId);
  document.querySelectorAll('#classroomTabs .admin-tab').forEach(b => b.classList.toggle('active', b.dataset.classroomTab === 'overview'));
  document.querySelectorAll('[data-classroom-panel]').forEach(p => { p.hidden = p.dataset.classroomPanel !== 'overview'; });
  document.getElementById('classroomDialog').showModal();
}
document.getElementById('classroomTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-classroom-tab]');
  if(!btn) return;
  document.querySelectorAll('#classroomTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-classroom-panel]').forEach(p => { p.hidden = p.dataset.classroomPanel !== btn.dataset.classroomTab; });
});
document.getElementById('closeClassroom').addEventListener('click', () => document.getElementById('classroomDialog').close());
document.getElementById('classroomDialog').addEventListener('click', event => {
  if(event.target.id === 'classroomDialog') document.getElementById('classroomDialog').close();
});
// Covers every close path (button, backdrop, Esc) in one place, so a
// draft preview never leaks into a later, real classroom view.
document.getElementById('classroomDialog').addEventListener('close', () => { ownerPreviewDraftOverlay = null; });
document.getElementById('classroomPrepChecklist').addEventListener('change', event => {
  const input = event.target.closest('[data-prep-item-index]');
  if(!input || !classroomTeachingId || ownerPreviewActive) return;
  const uid = effectiveMemberUid() || 'guest';
  const key = prepStateKey(uid, classroomTeachingId);
  if(!MEMBER_PREP_STATE[key]) MEMBER_PREP_STATE[key] = {};
  MEMBER_PREP_STATE[key][input.dataset.prepItemIndex] = input.checked;
  saveMemberPrepState();
});
document.querySelector('[data-classroom-panel="preparation"]').addEventListener('click', event => {
  const btn = event.target.closest('[data-attendance-confirm]');
  if(!btn || !classroomTeachingId || ownerPreviewActive) return;
  const email = effectiveMemberEmail();
  const reg = memberRegistrationsFor(classroomTeachingId, effectiveMemberUid(), email)[0];
  if(!reg) return;
  reg.attendanceConfirm = btn.dataset.attendanceConfirm;
  saveTeachingRegistrationsToStorage();
  document.getElementById('classroomAttendanceConfirmStatus').textContent = btn.dataset.attendanceConfirm === 'plan-to-attend'
    ? "Thanks — you're marked as planning to attend." : "Got it — thanks for letting us know. Your registration is unaffected.";
});
document.getElementById('classroomQuestionForm').addEventListener('submit', event => {
  event.preventDefault();
  if(!classroomTeachingId || !currentUser || ownerPreviewActive) return;
  const question = document.getElementById('classroomQuestionText').value.trim();
  if(!question) return;
  const t = TEACHINGS[classroomTeachingId];
  const q = {
    id: 'q-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    teachingId: classroomTeachingId, uid: currentUser.uid,
    name: (currentProfile && currentProfile.name) || '', email: (currentProfile && currentProfile.email) || '',
    question, topic: document.getElementById('classroomQuestionTopic').value.trim(),
    timing: document.getElementById('classroomQuestionTiming').value,
    submittedAt: new Date().toISOString(), status: 'pending', answer: '', answeredAt: null
  };
  CLASS_QUESTIONS.unshift(q);
  saveClassQuestions();
  DEMO_NOTIFICATIONS.unshift({ id: 'n' + (++DEMO_NOTIF_SEQ), read: false, title: 'New Class Question',
    detail: (q.name || 'A member') + ' asked a question about ' + (t ? t.title : 'a class') + '.' });
  renderOwnerNotifications();
  document.getElementById('classroomQuestionForm').reset();
  document.getElementById('classroomQuestionStatus').textContent = 'Question submitted — the ministry team will answer here in your classroom.';
  renderClassroomQuestions(classroomTeachingId);
});

/* ---------------------------------------------------------------
   Admin Notification Center — visual demonstration only, on every
   host including production. Sample entries only; real email/SMS
   alerts are a later, separately-approved phase (SMS specifically
   needs a real provider like Twilio — Firebase Phone Auth is only
   ever for sign-in verification, never general notifications).
   --------------------------------------------------------------- */
const DEMO_NOTIFICATIONS = [
  { id: 'n1', title: 'New booking request', detail: 'Jordan Lee requested a 30-Minute One-on-One.', read: false },
  { id: 'n2', title: 'Payment received (sample)', detail: "Sample payment confirmation for Amara Okafor's session.", read: false },
  { id: 'n3', title: 'New Class Registration', detail: 'Kayla R. — Discernment, ' + formatTeachingDate(DEMO_TEACHINGS['demo-discernment'].date) + ' · ' + formatTeachingTime(DEMO_TEACHINGS['demo-discernment'].startTime, DEMO_TEACHINGS['demo-discernment'].timeZone) + '. Registered at 8:43 PM ET.', read: true },
];
let DEMO_NOTIF_SEQ = 3;
function simNotifOpener(targetKind, targetId){
  if(targetKind === 'booking') openBookingDetail(targetId);
  else if(targetKind === 'prayer') { showOwnerSection('prayer-requests'); openPrayerDetailWindow(targetId); }
  else if(targetKind === 'testimony') { showOwnerSection('testimonials'); openTestimonyDetailWindow(targetId); }
  else if(targetKind === 'registration') { showOwnerSection('registrations'); openClassRegDetail(targetId); }
}
function renderOwnerNotifications(){
  const container = document.getElementById('ownerNotificationsList');
  if(!container) return;
  const badge = document.getElementById('ownerNotifUnreadBadge');
  const centerBadge = document.getElementById('notifCenterBadge');
  if(ownerSim.isActive()){
    const items = ownerSim.visibleNotifications().slice().reverse();
    const unread = items.filter(n => !n.read).length;
    if(badge){ badge.hidden = unread === 0; badge.textContent = unread; }
    if(centerBadge) centerBadge.textContent = 'Simulated — Demo Mode Active';
    container.innerHTML = items.length === 0
      ? '<p class="admin-hint">No activity yet — advance the simulation clock to see it arrive.</p>'
      : items.map(n => {
        const time = ownerSimClockOffsetLabel(n.atMs);
        return '<div class="portal-row" data-sim-notif-id="' + n.id + '" style="opacity:' + (n.read ? '.55' : '1') + ';cursor:pointer">' +
          '<div><strong>' + escapeHtml(n.title) + '</strong><small>' + escapeHtml(n.detail) + ' — ' + escapeHtml(time) + '</small></div>' +
          '<button class="portal-secondary owner-sim-notif-toggle" type="button" data-sim-notif-id="' + n.id + '" style="min-height:28px;padding:0 10px;font-size:9px;flex-shrink:0;white-space:nowrap">' +
          (n.read ? 'Mark Unread' : 'Mark Read') + '</button></div>';
      }).join('');
    return;
  }
  if(badge) badge.hidden = true;
  if(centerBadge) centerBadge.textContent = 'Visual Demonstration — Not Yet Connected';
  container.innerHTML = DEMO_NOTIFICATIONS.map(n =>
    '<div class="portal-row" data-notif-id="' + n.id + '" style="opacity:' + (n.read ? '.55' : '1') + '">' +
    '<div><strong>' + escapeHtml(n.title) + '</strong><small>' + escapeHtml(n.detail) + '</small></div>' +
    '<button class="portal-secondary owner-notif-toggle" type="button" style="min-height:28px;padding:0 10px;font-size:9px;flex-shrink:0;white-space:nowrap">' +
    (n.read ? 'Mark Unread' : 'Mark Read') + '</button></div>'
  ).join('');
}
function ownerSimClockOffsetLabel(atMs){
  const hour = Math.floor(atMs / 3600000) + 6;
  const min = Math.floor((atMs % 3600000) / 60000);
  const h12 = ((hour + 11) % 12) + 1;
  return h12 + ':' + String(min).padStart(2, '0') + ' ' + (hour >= 12 ? 'PM' : 'AM');
}
document.addEventListener('click', event => {
  const simToggle = event.target.closest('.owner-sim-notif-toggle');
  if(simToggle){
    const id = simToggle.dataset.simNotifId;
    const current = ownerSim.visibleNotifications().find(n => n.id === id);
    ownerSim.markNotificationRead(id, current ? !current.read : true);
    return;
  }
  const simRow = event.target.closest('[data-sim-notif-id]');
  if(simRow && !event.target.closest('.owner-sim-notif-toggle')){
    const n = ownerSim.visibleNotifications().find(x => x.id === simRow.dataset.simNotifId);
    if(n){
      if(!n.read) ownerSim.markNotificationRead(n.id, true);
      simNotifOpener(n.targetKind, n.targetId);
    }
    return;
  }
  const btn = event.target.closest('.owner-notif-toggle');
  if(!btn) return;
  const row = event.target.closest('[data-notif-id]');
  const n = DEMO_NOTIFICATIONS.find(x => x.id === row.dataset.notifId);
  if(n) n.read = !n.read;
  renderOwnerNotifications();
});

// Member Notification History — every outbound (simulated) notification
// to a member in one place: registration/booking confirmations, 24-hour
// reminders (recomputed live, same as everywhere else), resends, and
// every in-portal MEMBER_NOTIFICATIONS entry (new notes, announcements,
// answered questions, waitlist offers…). Separate from the Owner
// Alerts feed above, which is the owner's own to-do-style inbox.
function ownerNotifHistoryRows(){
  const rows = [];
  DEMO_TEACHING_REGISTRATIONS.forEach(r => {
    const target = TEACHINGS[r.teachingId] ? etWallTimeToDate(r.teachingDate, hhmmToMinutes(TEACHINGS[r.teachingId].startTime)) : null;
    (r.notificationLog || []).forEach(log => rows.push({
      recipient: (r.firstName + ' ' + r.lastName).trim() || r.email,
      notification: NOTIF_TYPE_LABELS[log.type] || log.type, channel: log.channel, at: log.at,
      status: log.type === 'reminder-24h' ? reminderStatusForTarget(target) : log.status
    }));
  });
  DEMO_BOOKINGS.forEach(b => {
    const target = b.date && b.time ? etWallTimeToDate(b.date, hhmmToMinutes(b.time)) : null;
    (b.notificationLog || []).forEach(log => rows.push({
      recipient: b.name || b.email, notification: NOTIF_TYPE_LABELS[log.type] || log.type, channel: log.channel, at: log.at,
      status: log.type === 'reminder-24h' ? reminderStatusForTarget(target) : log.status
    }));
  });
  const profiles = resolveAllMemberProfiles();
  MEMBER_NOTIFICATIONS.forEach(n => {
    const profile = profiles.find(m => m.uid === n.uid);
    rows.push({ recipient: profile ? (profile.name || profile.email) : 'Member', notification: n.title, channel: 'portal', at: n.createdAt, status: 'sent' });
  });
  return rows.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
}
function ownerNotifHistoryRowHtml(row){
  const statusClass = row.status === 'sent' ? 'confirmed' : row.status === 'passed' ? 'not-marked' : row.status === 'failed' ? 'cancelled' : 'pending';
  return '<div class="portal-row"><div><strong>' + escapeHtml(row.recipient) + ' — ' + escapeHtml(row.notification) + '</strong>' +
    '<small>' + escapeHtml((row.channel || '').toUpperCase()) + (row.at ? ' · ' + escapeHtml(formatRegisteredAt(row.at)) : ' · Scheduled') + '</small></div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + escapeHtml(row.status) + '</span></div>';
}
function renderOwnerNotifHistory(){
  const wrap = document.getElementById('ownerNotifHistoryList');
  if(!wrap) return;
  const rows = ownerNotifHistoryRows().slice(0, 150);
  wrap.innerHTML = rows.length === 0 ? '<p style="color:#656565">No notification activity yet.</p>' : rows.map(ownerNotifHistoryRowHtml).join('');
}
document.getElementById('ownerNotifCenterTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-notif-center-tab]');
  if(!btn) return;
  document.querySelectorAll('#ownerNotifCenterTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-notif-center-panel]').forEach(p => { p.hidden = p.dataset.notifCenterPanel !== btn.dataset.notifCenterTab; });
  if(btn.dataset.notifCenterTab === 'history') renderOwnerNotifHistory();
});

/* ---------------------------------------------------------------
   Ministry (admin) view: pending bookings, roster, blockouts
   --------------------------------------------------------------- */
/* ---------------------------------------------------------------
   Owner dashboard — main navigation. Existing panels (Bookings,
   Teaching Manager, Member Accounts, Account Settings) are untouched
   — they're just tagged with data-owner-section and shown/hidden by
   the sidebar below, so nothing about how they work changed, only
   where they live.
   --------------------------------------------------------------- */
const OWNER_SECTION_DESCRIPTIONS = {
  dashboard: 'What needs you today, what is coming up, and what happened recently.',
  teachings: 'Plan, schedule, and publish classes — topics, lessons, seats, and waitlists.',
  paths: 'Group classes into guided learning paths.',
  events: 'Gatherings and outreach — publish events, announcements, and access links.',
  website: 'Edit the words and images on each page, and choose which pages are visible.',
  store: 'Products, orders, customers, discounts, reports, and store settings.',
  payments: 'Every payment collected through the website, in one place.',
  reports: 'Monthly and quarterly ministry reports, custom date ranges, and encrypted backups.',
  bookings: 'One-on-one requests, your calendar, availability, and blocked dates.',
  registrations: 'Who registered for each class, payments, and attendance.',
  people: 'Everyone who has created an account, and where members are located.',
  media: 'Every image uploaded to the website.',
  communication: 'Booking reminders, member notifications, and their history.',
  settings: 'Your profile, sign-in email, phone, and password.',
  policies: 'The terms visitors agree to on ministry forms and at checkout.',
  'prayer-requests': 'Prayer submissions, private handling, and follow-up.',
  testimonials: 'Review, publish, or keep private the testimonies people share.',
  'class-reviews': 'Class feedback — approve, publish, or keep private.'
};
// The nav button's own label text is the one place a department's
// display name already lives (no second list to keep in sync) — it's
// a bare text node between the icon and the optional unread-count
// badge, e.g. <svg/>"Prayer Requests"<span class="owner-nav-count">.
function ownerNavLabel(btn){
  const labelEl = btn.querySelector('.owner-nav-label');
  if(labelEl) return labelEl.textContent.trim();
  for(const node of btn.childNodes){
    if(node.nodeType === 3 && node.textContent.trim()) return node.textContent.trim();
  }
  return '';
}
// Navigation restructuring (7-department sidebar) — which existing flat
// nav items (unchanged ids, unchanged render functions) now live nested
// under which expandable parent. Departments not listed here (Dashboard,
// People, Finances, Communications) are single-destination top-level
// buttons with nothing to expand.
// Redesign (2026-11-17): seven sections — Overview and Bookings are
// single destinations, the other five expand. Built from the same map
// the alert counts use (owner-portal-alerts.js), so badges and
// navigation can never disagree about where a section lives.
const OWNER_SIDEBAR_DEPTS = Object.fromEntries(OWNER_NAV_GROUPS.filter(g => g.nav.length > 1).map(g => [g.key, { label: g.label, members: g.nav }]));
function ownerSidebarDeptFor(name){
  for(const key of Object.keys(OWNER_SIDEBAR_DEPTS)){
    if(OWNER_SIDEBAR_DEPTS[key].members.includes(name)) return key;
  }
  return null;
}
function showOwnerSection(name){
  document.querySelectorAll('#ownerSidebar .owner-sidebar-item').forEach(b => b.classList.toggle('active', b.dataset.ownerNav === name));
  document.querySelectorAll('[data-owner-section]').forEach(p => { p.hidden = p.dataset.ownerSection !== name; });
  const desc = document.getElementById('ownerSectionDescription');
  if(desc) desc.textContent = OWNER_SECTION_DESCRIPTIONS[name] || '';
  const dept = ownerSidebarDeptFor(name);
  if(dept) setOwnerSidebarDeptOpen(dept, true);
  const navBtn = document.querySelector('#ownerSidebar .owner-sidebar-item[data-owner-nav="' + name + '"]');
  const label = navBtn ? ownerNavLabel(navBtn) : '';
  const title = document.getElementById('ownerPageTitle');
  if(title) title.textContent = label || 'Owner Portal';
  const crumb = document.getElementById('ownerBreadcrumb');
  if(crumb){
    const deptLabel = dept ? OWNER_SIDEBAR_DEPTS[dept].label : '';
    crumb.innerHTML = (name === 'dashboard' || !label) ? ''
      : '<span>Owner Portal</span><span class="owner-breadcrumb-sep">/</span>' +
        (deptLabel ? '<span>' + escapeHtml(deptLabel) + '</span><span class="owner-breadcrumb-sep">/</span>' : '') +
        '<span class="owner-breadcrumb-current">' + escapeHtml(label) + '</span>';
  }
  if(typeof renderOwnerSectionAlerts === 'function') renderOwnerSectionAlerts();
  closeOwnerSidebarDrawer();
}

/* ---------------------------------------------------------------
   Owner Portal — global search. Client-side only (searches the same
   in-memory arrays every panel already renders from), grouped by
   record type, and deliberately shows only a title/type per result —
   never private content (a prayer request's message, for example) —
   clicking opens the real, authorized detail view for that record.
   --------------------------------------------------------------- */
// A static directory of named settings/controls, searched alongside
// live records below — lets an admin type "discount" or "refund policy"
// and jump straight there instead of hunting through every department's
// tabs to find the one field they want.
const OWNER_SETTINGS_CATALOG = [
  { title: 'Home Page', keywords: 'home homepage hero website edit', action: () => { showOwnerSection('website'); siteManagement.openWebsitePageEditor('Home Page'); } },
  { title: 'One-on-One Page', keywords: 'one on one booking page website edit', action: () => { showOwnerSection('website'); siteManagement.openWebsitePageEditor('One-on-One Page'); } },
  { title: 'Events Page', keywords: 'events page gathering website edit', action: () => { showOwnerSection('website'); siteManagement.openWebsitePageEditor('Events Page'); } },
  { title: 'Beliefs Page', keywords: 'beliefs doctrine statement website edit', action: () => { showOwnerSection('website'); siteManagement.openWebsitePageEditor('Beliefs'); } },
  { title: 'Give Page', keywords: 'give giving donate donation page website edit', action: () => { showOwnerSection('website'); siteManagement.openWebsitePageEditor('Give'); } },
  { title: 'Website Pages & Visibility', keywords: 'pages visibility publish hide show website', action: () => showOwnerSection('website') },
  { title: 'Prayer Request Terms', keywords: 'prayer policy terms form', action: () => showOwnerSection('policies') },
  { title: 'Testimony Submission Terms', keywords: 'testimony testimonial policy terms form', action: () => showOwnerSection('policies') },
  { title: 'Class Review Terms', keywords: 'class review policy terms form', action: () => showOwnerSection('policies') },
  { title: 'Booking / No-Refund Policy', keywords: 'refund cancellation policy booking checkout', action: () => showOwnerSection('policies') },
  { title: 'Media Library', keywords: 'media images photos upload', action: () => showOwnerSection('media') },
  { title: 'Account Profile', keywords: 'profile name photo account', action: () => showOwnerSection('settings') },
  { title: 'Account Settings (Email & Password)', keywords: 'password email account security login', action: () => showOwnerSection('settings') },
  { title: 'Discount Codes', keywords: 'discount code coupon promo payments', action: () => { showOwnerSection('payments'); renderFinances(); } },
  { title: 'Reports & Backups', keywords: 'reports report monthly quarterly rollup custom date range pdf backup backups encrypted export finances income summary', action: () => { showOwnerSection('reports'); if(ownerReports) void ownerReports.render(); } },
  { title: 'Resources Shop', keywords: 'shop store product collection price publish inventory orders customers refund discount code pdf download access reports pause', action: () => showOwnerSection('store') },
  { title: 'Event Types', keywords: 'session types event types one on one pricing bookings', action: () => { showOwnerSection('bookings'); showBookingsTab('types'); } },
  { title: 'Blocked Dates', keywords: 'blocked dates vacation unavailable bookings', action: () => { showOwnerSection('bookings'); showBookingsTab('blocked'); } },
  { title: 'Availability', keywords: 'availability hours schedule windows bookings', action: () => { showOwnerSection('bookings'); showBookingsTab('availability'); } },
  { title: 'Booking Notifications', keywords: 'notifications reminders booking confirmation email', action: () => { showOwnerSection('bookings'); showBookingsTab('notifications'); } }
];
function ownerGlobalSearchResults(q){
  q = q.trim().toLowerCase();
  if(!q) return [];
  const results = [];
  OWNER_SETTINGS_CATALOG.filter(s => (s.title + ' ' + s.keywords).toLowerCase().includes(q))
    .forEach(s => results.push({ type: 'Setting', title: s.title, action: s.action }));
  // Correction from the earlier pass: on closer check, Class/Prayer
  // Request/Testimonial/Class Review search below were already reading
  // TEACHINGS/PRAYER_REQUESTS/TESTIMONIALS/CLASS_REVIEWS — the real,
  // unprefixed module-level vars that loadTeachingPageConfig()/
  // loadMinistryInboxData() already populate with production data on
  // every page load / dashboard entry. Only Member (fixed previously)
  // and these next two — which really were hardcoded to the DEMO_*
  // arrays specifically — were actually broken in production. Both now
  // search OWNER_ALL_REGISTRATIONS_CACHE/OWNER_ALL_BOOKINGS_CACHE
  // (populated once at dashboard load by loadOwnerSearchCaches(), same
  // reasoning as PRODUCTION_MEMBERS_CACHE above it: a live Firestore
  // fetch on every keystroke isn't reasonable, so this searches a
  // snapshot from when the dashboard loaded, not truly live data).
  (DEMO_MODE ? resolveAllMemberProfiles() : PRODUCTION_MEMBERS_CACHE).filter(m => (m.name + ' ' + m.email + ' ' + (m.phone || '')).toLowerCase().includes(q)).slice(0, 6)
    .forEach(m => results.push({ type: 'Member', title: m.name || m.email, action: () => { showOwnerSection('people'); openPersonProfile(m.key); } }));
  (DEMO_MODE ? DEMO_TEACHING_REGISTRATIONS : OWNER_ALL_REGISTRATIONS_CACHE).filter(r => (r.confirmationId || '').toLowerCase().includes(q)).slice(0, 6)
    .forEach(r => results.push({ type: 'Class Registration', title: r.confirmationId + ' — ' + ((r.firstName + ' ' + r.lastName).trim() || r.email),
      action: () => { showOwnerSection('registrations'); showClassRegTab('registrations'); openClassRegDetail(r.id); } }));
  (DEMO_MODE ? DEMO_BOOKINGS : OWNER_ALL_BOOKINGS_CACHE).filter(b => (b.confirmationId || '').toLowerCase().includes(q)).slice(0, 6)
    .forEach(b => results.push({ type: 'One-on-One Booking', title: b.confirmationId + ' — ' + (b.name || b.email),
      action: () => { showOwnerSection('bookings'); showBookingsTab('lookup'); openBookingDetail(b.id); } }));
  Object.values(TEACHINGS).filter(t => (t.title || '').toLowerCase().includes(q)).slice(0, 6)
    .forEach(t => results.push({ type: 'Class', title: t.title, action: () => { showOwnerSection('teachings'); openTeachingEditor(t.id); } }));
  PRAYER_REQUESTS.filter(p => (getNameLabel(p, '') + ' ' + (p.email || '')).toLowerCase().includes(q)).slice(0, 4)
    .forEach(p => results.push({ type: 'Prayer Request', title: getNameLabel(p, 'Anonymous'), action: () => { showOwnerSection('prayer-requests'); openPrayerDetailWindow(p.id); } }));
  TESTIMONIALS.filter(t => (getNameLabel(t, '') + ' ' + (t.email || '')).toLowerCase().includes(q)).slice(0, 4)
    .forEach(t => results.push({ type: 'Testimonial', title: getNameLabel(t, 'Anonymous'), action: () => { showOwnerSection('testimonials'); openTestimonyDetailWindow(t.id); } }));
  CLASS_REVIEWS.filter(r => ((r.className || '') + ' ' + getNameLabel(r, '')).toLowerCase().includes(q)).slice(0, 4)
    .forEach(r => results.push({ type: 'Class Review', title: r.className || 'Class Review', action: () => { showOwnerSection('class-reviews'); openReviewDetailWindow(r.id); } }));
  return results.slice(0, 24);
}
let ownerGlobalSearchCache = [];
function renderOwnerGlobalSearch(){
  const input = document.getElementById('ownerGlobalSearch');
  const wrap = document.getElementById('ownerGlobalSearchResults');
  const q = input.value.trim();
  if(!q){ wrap.hidden = true; wrap.innerHTML = ''; return; }
  ownerGlobalSearchCache = ownerGlobalSearchResults(q);
  wrap.hidden = false;
  wrap.innerHTML = ownerGlobalSearchCache.length === 0
    ? '<p class="admin-hint" style="padding:12px 16px">No matches.</p>'
    : ownerGlobalSearchCache.map((r, idx) => '<div class="owner-global-search-row" data-search-idx="' + idx + '"><span class="owner-global-search-type">' + escapeHtml(r.type) + '</span><strong>' + escapeHtml(r.title) + '</strong></div>').join('');
}
document.getElementById('ownerGlobalSearch').addEventListener('input', renderOwnerGlobalSearch);
document.getElementById('ownerGlobalSearchResults').addEventListener('click', event => {
  const row = event.target.closest('[data-search-idx]');
  if(!row) return;
  const r = ownerGlobalSearchCache[Number(row.dataset.searchIdx)];
  if(r && r.action) r.action();
  document.getElementById('ownerGlobalSearch').value = '';
  document.getElementById('ownerGlobalSearchResults').hidden = true;
});
document.addEventListener('click', event => {
  if(!event.target.closest('.owner-global-search')) document.getElementById('ownerGlobalSearchResults').hidden = true;
});
function openOwnerSidebarDrawer(){
  document.getElementById('ownerSidebar').classList.add('open');
  document.getElementById('ownerSidebarBackdrop').classList.add('open');
}
function closeOwnerSidebarDrawer(){
  document.getElementById('ownerSidebar').classList.remove('open');
  document.getElementById('ownerSidebarBackdrop').classList.remove('open');
}
document.getElementById('ownerSidebar').addEventListener('click', event => {
  const btn = event.target.closest('.owner-sidebar-item');
  if(!btn) return;
  // Settings shortcuts open the existing Store Settings tab (payment
  // mode, purchase pause, audit trail) instead of duplicating it.
  if(btn.dataset.ownerShortcut){
    showOwnerSection('store');
    if(shopSystem) void shopSystem.loadAdmin().then(() => shopSystem.showStoreTab('settings')).catch(() => {});
    if(btn.dataset.ownerShortcut === 'audit') setTimeout(() => { const a = document.querySelector('#ownerShopSettings .rs-audit, #ownerShopSettings [data-rs-audit]'); if(a) a.scrollIntoView({ block: 'start' }); }, 400);
    return;
  }
  showOwnerSection(btn.dataset.ownerNav);
  if(btn.dataset.ownerNav === 'paths') renderOwnerLearningPaths();
  if(btn.dataset.ownerNav === 'store' && shopSystem) void shopSystem.loadAdmin().catch(() => {});
  if(btn.dataset.ownerNav === 'reports' && ownerReports) void ownerReports.render();
  if(btn.dataset.ownerNav === 'dashboard') renderOwnerDashboardStats();
  if(btn.dataset.ownerNav === 'payments') renderFinances();
});
document.getElementById('ownerSidebarToggle').addEventListener('click', openOwnerSidebarDrawer);
document.getElementById('ownerSidebarBackdrop').addEventListener('click', closeOwnerSidebarDrawer);

// Desktop sidebar collapse — independent of the mobile drawer above
// (that's a slide-in/out overlay; this is a persistent icon-only rail).
const OWNER_SIDEBAR_COLLAPSED_KEY = 'ua_owner_sidebar_collapsed_v1';
function setOwnerSidebarCollapsed(collapsed){
  document.getElementById('ownerSidebar').classList.toggle('collapsed', collapsed);
  const btn = document.getElementById('ownerSidebarCollapseBtn');
  if(btn){ btn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar'; btn.querySelector('span').textContent = collapsed ? 'Expand' : 'Collapse'; }
  try { localStorage.setItem(OWNER_SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch (err) { /* ignore */ }
}
document.getElementById('ownerSidebarCollapseBtn').addEventListener('click', () => {
  setOwnerSidebarCollapsed(!document.getElementById('ownerSidebar').classList.contains('collapsed'));
});
try { if(localStorage.getItem(OWNER_SIDEBAR_COLLAPSED_KEY) === '1') setOwnerSidebarCollapsed(true); } catch (err) { /* ignore */ }

// Department disclosure (Ministry Operations / Website & Settings) — same
// localStorage-persisted pattern as the collapse rail above. showOwnerSection()
// auto-opens whichever department contains the section being navigated to,
// so an item is never hidden behind a collapsed parent on direct navigation.
const OWNER_SIDEBAR_DEPTS_OPEN_KEY = 'ua_owner_sidebar_depts_open_v1';
function setOwnerSidebarDeptOpen(dept, open){
  const toggle = document.querySelector('[data-dept-toggle="' + dept + '"]');
  const items = document.querySelector('[data-dept-items="' + dept + '"]');
  if(!toggle || !items) return;
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  items.hidden = !open;
  try {
    const raw = JSON.parse(localStorage.getItem(OWNER_SIDEBAR_DEPTS_OPEN_KEY) || '{}');
    raw[dept] = open;
    localStorage.setItem(OWNER_SIDEBAR_DEPTS_OPEN_KEY, JSON.stringify(raw));
  } catch (err) { /* ignore */ }
}
document.querySelectorAll('.owner-sidebar-dept-toggle').forEach(btn => {
  btn.addEventListener('click', () => setOwnerSidebarDeptOpen(btn.dataset.deptToggle, btn.getAttribute('aria-expanded') !== 'true'));
});
try {
  const raw = JSON.parse(localStorage.getItem(OWNER_SIDEBAR_DEPTS_OPEN_KEY) || '{}');
  Object.keys(OWNER_SIDEBAR_DEPTS).forEach(dept => { if(raw[dept]) setOwnerSidebarDeptOpen(dept, true); });
} catch (err) { /* ignore */ }

showOwnerSection('dashboard');

function updateOwnerSidebarProfile(){
  if(!currentProfile) return;
  const name = currentProfile.name || currentProfile.email || 'Signed in';
  document.getElementById('ownerSidebarName').textContent = name;
  const avatar = document.getElementById('ownerSidebarAvatar');
  const photo = currentOwnerProfilePhoto();
  if(photo){
    avatar.style.backgroundImage = "url('" + photo.replace(/'/g, '%27') + "')";
    avatar.textContent = '';
  } else {
    avatar.style.backgroundImage = '';
    avatar.textContent = name.trim().charAt(0).toUpperCase() || '?';
  }
  renderOwnerHeader();
}

/* ---------------------------------------------------------------
   Owner profile photo. In preview mode this lives in localStorage
   only (per the "preview should feel real" requirement); on the real
   site it's a `photoURL` field on the owner's own `users/{uid}` doc —
   the same plain-string-field pattern already used for every other
   uploaded image in this app, so no Firebase Storage is needed here
   either.
   --------------------------------------------------------------- */
function getOwnerProfilePhoto(){
  if(DEMO_MODE){
    try { return localStorage.getItem(PREVIEW_STORAGE_KEYS.profilePhoto) || ''; } catch (err) { return ''; }
  }
  return (currentProfile && currentProfile.photoURL) || '';
}
async function setOwnerProfilePhoto(dataUrl){
  if(DEMO_MODE){
    try {
      if(dataUrl) localStorage.setItem(PREVIEW_STORAGE_KEYS.profilePhoto, dataUrl);
      else localStorage.removeItem(PREVIEW_STORAGE_KEYS.profilePhoto);
    } catch (err) {
      throw new Error("This browser's preview storage is full — try a smaller image.");
    }
  } else if(currentUser) {
    await updateDoc(doc(db, 'users', currentUser.uid), { photoURL: dataUrl || null });
  }
  if(currentProfile) currentProfile.photoURL = dataUrl || '';
}
// Staged (not-yet-saved) photo change: undefined = no pending edit, use
// whatever is actually saved; '' = pending removal; a data URL = a
// pending new photo. Nothing here touches storage — only Save Changes
// does, via ownerProfilePhotoPending below. Both the main preview and
// the sidebar avatar read the pending value when one exists, so they
// keep mirroring each other live while the change is still unsaved.
let ownerProfilePhotoPending;
function currentOwnerProfilePhoto(){
  return ownerProfilePhotoPending !== undefined ? ownerProfilePhotoPending : getOwnerProfilePhoto();
}
function renderOwnerProfilePhotoPreview(){
  const el = document.getElementById('ownerProfilePhotoPreview');
  if(!el) return;
  const photo = currentOwnerProfilePhoto();
  const name = (currentProfile && (currentProfile.name || currentProfile.email)) || '';
  if(photo){ el.style.backgroundImage = "url('" + photo.replace(/'/g, '%27') + "')"; el.textContent = ''; }
  else { el.style.backgroundImage = ''; el.textContent = name.trim().charAt(0).toUpperCase() || '?'; }
}
const ownerProfilePhotoFile = document.getElementById('ownerProfilePhotoFile');
if(ownerProfilePhotoFile){
  ownerProfilePhotoFile.addEventListener('change', async () => {
    const file = ownerProfilePhotoFile.files[0];
    ownerProfilePhotoFile.value = '';
    if(!file) return;
    if(!file.type || !file.type.startsWith('image/')){ alert('Please choose an image file.'); return; }
    try {
      const dataUrl = await resizeImageToDataUrl(file, 400, 0.82);
      ownerProfilePhotoPending = dataUrl;
      renderOwnerProfilePhotoPreview();
      updateOwnerSidebarProfile();
      const status = document.getElementById('ownerProfileStatus');
      if(status) status.textContent = 'Photo ready — select Save Changes to apply it.';
    } catch (err) {
      console.error('profile photo upload failed', err);
      alert(err && err.message ? err.message : 'Could not use that image — try a different file.');
    }
  });
}
document.getElementById('ownerProfilePhotoRemove').addEventListener('click', () => {
  ownerProfilePhotoPending = '';
  renderOwnerProfilePhotoPreview();
  updateOwnerSidebarProfile();
  const status = document.getElementById('ownerProfileStatus');
  if(status) status.textContent = 'Photo removal ready — select Save Changes to apply it.';
});

/* ---------------------------------------------------------------
   Account Profile — first/last name and a read-only summary of
   email/phone/role (those are changed from Account Settings below,
   which already has the verification flow for each).
   --------------------------------------------------------------- */
function renderOwnerAccountProfile(){
  if(!currentProfile) return;
  // Discard any unsaved photo edit from a previous visit — this panel
  // always opens showing what's actually saved, never a stale draft.
  ownerProfilePhotoPending = undefined;
  const parts = (currentProfile.name || '').split(' ');
  document.getElementById('ownerProfileFirstName').value = currentProfile.firstName || parts[0] || '';
  document.getElementById('ownerProfileLastName').value = currentProfile.lastName || parts.slice(1).join(' ') || '';
  document.getElementById('ownerProfileEmailDisplay').value = currentProfile.email || '';
  document.getElementById('ownerProfilePhoneDisplay').value = currentProfile.phone || 'Not added';
  document.getElementById('ownerProfileRoleDisplay').value = 'Owner';
  renderOwnerProfilePhotoPreview();
}
document.getElementById('ownerProfileSaveBtn').addEventListener('click', async () => {
  const status = document.getElementById('ownerProfileStatus');
  const firstName = document.getElementById('ownerProfileFirstName').value.trim();
  const lastName = document.getElementById('ownerProfileLastName').value.trim();
  if(!firstName || !lastName){ status.textContent = 'Enter your first and last name.'; return; }
  const fullName = firstName + ' ' + lastName;
  status.textContent = 'Saving…';
  try {
    if(DEMO_MODE){
      if(currentUser) currentUser.displayName = fullName;
    } else {
      await updateProfile(currentUser, { displayName: fullName });
      await updateDoc(doc(db, 'users', currentUser.uid), { firstName, lastName, name: fullName });
    }
    if(currentProfile){ currentProfile.name = fullName; currentProfile.firstName = firstName; currentProfile.lastName = lastName; }
    if(ownerProfilePhotoPending !== undefined){
      await setOwnerProfilePhoto(ownerProfilePhotoPending);
      ownerProfilePhotoPending = undefined;
    }
    renderOwnerProfilePhotoPreview();
    updateOwnerSidebarProfile();
    status.textContent = 'Saved.';
  } catch (err) {
    console.error('save owner profile failed', err);
    status.textContent = 'Could not save changes — try again.';
  }
});

/* ---------------------------------------------------------------
   Member Profile — photo, name, nickname, and birthday. Same pattern
   as the Owner's own profile card just above: photo is a resized data
   URL stored directly on `users/{uid}` (no Firebase Storage needed —
   see the comment at resizeImageToDataUrl), DEMO_MODE keeps the photo
   in its own localStorage key so it survives this session's reloads
   without touching real Firestore. Nickname/birthday are plain new
   fields on the same doc — birthday is captured now specifically so a
   future "free one-on-one for your birthday" outreach has real data to
   work from; that automation itself is NOT built here, only the field.
   A member's photo is also what the Owner sees when they open that
   member's profile from People — see personProfileDialog.
   --------------------------------------------------------------- */
function getMemberProfilePhoto(){
  if(DEMO_MODE){
    try { return localStorage.getItem(PREVIEW_STORAGE_KEYS.memberProfilePhoto) || ''; } catch (err) { return ''; }
  }
  return (currentProfile && currentProfile.photoURL) || '';
}
async function setMemberProfilePhoto(dataUrl){
  if(DEMO_MODE){
    try {
      if(dataUrl) localStorage.setItem(PREVIEW_STORAGE_KEYS.memberProfilePhoto, dataUrl);
      else localStorage.removeItem(PREVIEW_STORAGE_KEYS.memberProfilePhoto);
    } catch (err) {
      throw new Error("This browser's preview storage is full — try a smaller image.");
    }
  } else if(currentUser) {
    await updateDoc(doc(db, 'users', currentUser.uid), { photoURL: dataUrl || null });
  }
  if(currentProfile) currentProfile.photoURL = dataUrl || '';
}
// Staged (not-yet-saved) photo change — same pattern as the Owner's
// own profile photo (see ownerProfilePhotoPending): nothing here
// touches storage until Save Profile is clicked.
let memberProfilePhotoPending;
function currentMemberProfilePhoto(){
  return memberProfilePhotoPending !== undefined ? memberProfilePhotoPending : getMemberProfilePhoto();
}
function renderMemberProfilePhotoPreview(){
  const el = document.getElementById('memberProfilePhotoPreview');
  if(!el) return;
  const photo = currentMemberProfilePhoto();
  const name = (currentProfile && (currentProfile.nickname || currentProfile.name || currentProfile.email)) || '';
  if(photo){ el.style.backgroundImage = "url('" + photo.replace(/'/g, "%27") + "')"; el.textContent = ''; }
  else { el.style.backgroundImage = ''; el.textContent = name.trim().charAt(0).toUpperCase() || '?'; }
}
const memberProfilePhotoFile = document.getElementById('memberProfilePhotoFile');
if(memberProfilePhotoFile){
  memberProfilePhotoFile.addEventListener('change', async () => {
    const file = memberProfilePhotoFile.files[0];
    memberProfilePhotoFile.value = '';
    if(!file) return;
    if(!file.type || !file.type.startsWith('image/')){ alert('Please choose an image file.'); return; }
    try {
      const dataUrl = await resizeImageToDataUrl(file, 400, 0.82);
      memberProfilePhotoPending = dataUrl;
      renderMemberProfilePhotoPreview();
      const status = document.getElementById('memberProfileStatus');
      if(status) status.textContent = 'Photo ready — select Save Profile to apply it.';
    } catch (err) {
      console.error('member profile photo upload failed', err);
      alert(err && err.message ? err.message : 'Could not use that image — try a different file.');
    }
  });
}
document.getElementById('memberProfilePhotoRemove')?.addEventListener('click', () => {
  memberProfilePhotoPending = '';
  renderMemberProfilePhotoPreview();
  const status = document.getElementById('memberProfileStatus');
  if(status) status.textContent = 'Photo removal ready — select Save Profile to apply it.';
});
function renderMemberProfileCard(){
  if(!currentProfile) return;
  // Discard any unsaved photo edit from a previous visit — always show
  // what's actually saved, never a stale draft.
  memberProfilePhotoPending = undefined;
  const parts = (currentProfile.name || '').split(' ');
  document.getElementById('memberProfileFirstName').value = currentProfile.firstName || parts[0] || '';
  document.getElementById('memberProfileLastName').value = currentProfile.lastName || parts.slice(1).join(' ') || '';
  document.getElementById('memberProfileNickname').value = currentProfile.nickname || '';
  document.getElementById('memberProfileBirthday').value = currentProfile.birthday || '';
  document.getElementById('memberProfileState').value = currentProfile.state || '';
  document.getElementById('memberProfileCity').value = currentProfile.city || '';
  renderMemberProfilePhotoPreview();
}
document.getElementById('memberProfileSaveBtn')?.addEventListener('click', async () => {
  const status = document.getElementById('memberProfileStatus');
  const firstName = document.getElementById('memberProfileFirstName').value.trim();
  const lastName = document.getElementById('memberProfileLastName').value.trim();
  const nickname = document.getElementById('memberProfileNickname').value.trim();
  const birthday = document.getElementById('memberProfileBirthday').value;
  const state = document.getElementById('memberProfileState').value;
  const city = document.getElementById('memberProfileCity').value.trim();
  if(!firstName || !lastName){ status.textContent = 'Enter your first and last name.'; return; }
  const fullName = firstName + ' ' + lastName;
  status.textContent = 'Saving…';
  try {
    if(DEMO_MODE){
      if(currentUser) currentUser.displayName = fullName;
    } else {
      await updateProfile(currentUser, { displayName: fullName });
      await updateDoc(doc(db, 'users', currentUser.uid), { firstName, lastName, name: fullName, nickname: nickname || null, birthday: birthday || null, state: state || null, city: city || null });
    }
    if(currentProfile){
      currentProfile.name = fullName; currentProfile.firstName = firstName; currentProfile.lastName = lastName;
      currentProfile.nickname = nickname; currentProfile.birthday = birthday;
      currentProfile.state = state; currentProfile.city = city;
    }
    if(memberProfilePhotoPending !== undefined){
      await setMemberProfilePhoto(memberProfilePhotoPending);
      memberProfilePhotoPending = undefined;
    }
    renderMemberProfilePhotoPreview();
    document.getElementById('memberWelcomeName').textContent = fullName ? fullName.split(' ')[0] : '';
    status.textContent = 'Saved.';
  } catch (err) {
    console.error('save member profile failed', err);
    status.textContent = 'Could not save changes — try again.';
  }
});

/* ---------------------------------------------------------------
   Media Library — independently uploaded images, separate from the
   images already attached to a specific teaching. Reusable later for
   a Featured Teaching Image, Class Card Image, or Scripture Image via
   "Use For Teaching". Preview mode keeps this in localStorage; the
   real site keeps it in a small `mediaLibrary` Firestore collection,
   storing images the same resized-base64 way as everywhere else in
   this app (no Firebase Storage required).
   --------------------------------------------------------------- */
async function addMediaLibraryItem(dataUrl, label){
  const id = 'media-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const item = { id, url: dataUrl, label: label || 'Uploaded Image', createdAtMs: Date.now() };
  MEDIA_LIBRARY.unshift(item);
  if(DEMO_MODE) savePreviewToStorage();
  else await setDoc(doc(db, 'mediaLibrary', id), { url: dataUrl, label: item.label, createdAtMs: item.createdAtMs, createdAt: serverTimestamp() });
  return item;
}
async function updateMediaLibraryItem(id, fields){
  const item = MEDIA_LIBRARY.find(m => m.id === id);
  if(!item) return;
  Object.assign(item, fields);
  if(DEMO_MODE) savePreviewToStorage();
  else await updateDoc(doc(db, 'mediaLibrary', id), fields);
}
async function deleteMediaLibraryItem(id){
  MEDIA_LIBRARY = MEDIA_LIBRARY.filter(m => m.id !== id);
  if(DEMO_MODE) savePreviewToStorage();
  else await deleteDoc(doc(db, 'mediaLibrary', id));
}
const MEDIA_ARTWORK_SLOTS = [
  { field: 'hero', label: 'Featured Teaching Image' },
  { field: 'card', label: 'Class Card Image' },
  { field: 'heroMobile', label: 'Mobile Image' }
];
function renderOwnerMediaGallery(){
  const wrap = document.getElementById('ownerMediaGallery');
  if(!wrap) return;
  const usedItems = [];
  Object.values(TEACHINGS).forEach(t => {
    const art = t.artwork || {};
    if(art.hero) usedItems.push({ url: art.hero, label: (t.title || 'Untitled') + ' — Featured Teaching Image' });
    if(art.card) usedItems.push({ url: art.card, label: (t.title || 'Untitled') + ' — Class Card Image' });
    if(art.heroMobile) usedItems.push({ url: art.heroMobile, label: (t.title || 'Untitled') + ' — Mobile Image' });
  });
  if(TEACHING_PAGE_SETTINGS.scriptureImage) usedItems.push({ url: TEACHING_PAGE_SETTINGS.scriptureImage, label: 'Scripture Section' });

  const libraryHtml = MEDIA_LIBRARY.map(item =>
    '<div class="admin-media-item">' +
      '<div class="admin-media-thumb" style="background-image:url(\'' + item.url.replace(/'/g, '%27') + '\')"></div>' +
      '<span>' + escapeHtml(item.label || 'Uploaded Image') + '</span>' +
      '<div class="admin-media-item-actions">' +
        '<button type="button" class="admin-btn-ghost" data-media-action="use" data-media-id="' + item.id + '">Use For Teaching</button>' +
        '<button type="button" class="admin-btn-ghost" data-media-action="view" data-media-id="' + item.id + '">View</button>' +
        '<label class="admin-btn-ghost" style="cursor:pointer">Replace<input type="file" accept="image/*" hidden data-media-replace="' + item.id + '" /></label>' +
        '<button type="button" class="admin-btn-ghost" data-media-action="delete" data-media-id="' + item.id + '">Delete</button>' +
      '</div>' +
    '</div>'
  ).join('');
  const usedHtml = usedItems.map(i =>
    '<div class="admin-media-item">' +
      '<div class="admin-media-thumb" style="background-image:url(\'' + i.url.replace(/'/g, '%27') + '\')"></div>' +
      '<span>' + escapeHtml(i.label) + '</span>' +
      '<div class="admin-media-item-actions"><span class="admin-microlabel">Already In Use</span></div>' +
    '</div>'
  ).join('');
  wrap.innerHTML = (libraryHtml + usedHtml) ||
    '<p class="admin-hint">No images yet — click "Upload New Image" above, or add one from Teachings → open a class → Images.</p>';
}
const ownerMediaUploadFile = document.getElementById('ownerMediaUploadFile');
if(ownerMediaUploadFile){
  ownerMediaUploadFile.addEventListener('change', async () => {
    const file = ownerMediaUploadFile.files[0];
    ownerMediaUploadFile.value = '';
    if(!file) return;
    if(!file.type || !file.type.startsWith('image/')){ alert('Please choose an image file.'); return; }
    try {
      const dataUrl = await resizeImageToDataUrl(file, 1600, 0.75);
      await addMediaLibraryItem(dataUrl, file.name ? file.name.replace(/\.[^.]+$/, '') : 'Uploaded Image');
      renderOwnerMediaGallery();
    } catch (err) {
      console.error('media upload failed', err);
      alert(err && err.message ? err.message : 'Could not use that image — try a different file.');
    }
  });
}
let pendingMediaUseId = null;
document.getElementById('ownerMediaGallery').addEventListener('click', async event => {
  const useBtn = event.target.closest('[data-media-action="use"]');
  const viewBtn = event.target.closest('[data-media-action="view"]');
  const deleteBtn = event.target.closest('[data-media-action="delete"]');
  if(useBtn){
    pendingMediaUseId = useBtn.dataset.mediaId;
    openMediaUseDialog();
    return;
  }
  if(viewBtn){
    const item = MEDIA_LIBRARY.find(m => m.id === viewBtn.dataset.mediaId);
    if(item) window.open(item.url, '_blank');
    return;
  }
  if(deleteBtn){
    if(!confirm('Delete this image from your Media Library? This cannot be undone.')) return;
    await deleteMediaLibraryItem(deleteBtn.dataset.mediaId);
    renderOwnerMediaGallery();
  }
});
document.getElementById('ownerMediaGallery').addEventListener('change', async event => {
  const input = event.target.closest('[data-media-replace]');
  if(!input) return;
  const file = input.files[0];
  const id = input.dataset.mediaReplace;
  input.value = '';
  if(!file) return;
  if(!file.type || !file.type.startsWith('image/')){ alert('Please choose an image file.'); return; }
  try {
    const dataUrl = await resizeImageToDataUrl(file, 1600, 0.75);
    await updateMediaLibraryItem(id, { url: dataUrl });
    renderOwnerMediaGallery();
  } catch (err) {
    console.error('media replace failed', err);
    alert('Could not use that image — try a different file.');
  }
});
function openMediaUseDialog(){
  const teachingSelect = document.getElementById('mediaUseTeachingSelect');
  const slotSelect = document.getElementById('mediaUseSlotSelect');
  teachingSelect.innerHTML = Object.values(TEACHINGS)
    .map(t => '<option value="' + t.id + '">' + escapeHtml(t.title || 'Untitled') + '</option>').join('');
  slotSelect.innerHTML = MEDIA_ARTWORK_SLOTS
    .map(s => '<option value="' + s.field + '">' + escapeHtml(s.label) + '</option>').join('');
  document.getElementById('mediaUseStatus').textContent = '';
  document.getElementById('mediaUseDialog').showModal();
}
document.getElementById('mediaUseCancelBtn').addEventListener('click', () => document.getElementById('mediaUseDialog').close());
document.getElementById('mediaUseApplyBtn').addEventListener('click', async () => {
  const item = MEDIA_LIBRARY.find(m => m.id === pendingMediaUseId);
  const teachingId = document.getElementById('mediaUseTeachingSelect').value;
  const slotField = document.getElementById('mediaUseSlotSelect').value;
  const status = document.getElementById('mediaUseStatus');
  if(!item || !teachingId || !slotField) return;
  status.textContent = 'Applying…';
  try {
    const t = TEACHINGS[teachingId];
    if(!t) throw new Error('not-found');
    t.artwork = t.artwork || {};
    t.artwork[slotField] = item.url;
    if(DEMO_MODE) savePreviewToStorage();
    else await updateDoc(doc(db, 'teachings', teachingId), { ['artwork.' + slotField]: item.url });
    renderTeachingManager();
    renderOwnerMediaGallery();
    status.textContent = 'Done.';
    setTimeout(() => document.getElementById('mediaUseDialog').close(), 500);
  } catch (err) {
    console.error('use for teaching failed', err);
    status.textContent = 'Could not apply that image — try again.';
  }
});


/* ---------------------------------------------------------------
   Owner Portal Demo Mode bar — the toggle, the "you're viewing
   simulated data" banner, and the Simulation Controls panel. Lives
   above every Owner Portal screen so it's visible no matter which
   section is open. See owner-simulation.js for the actual data layer.
   --------------------------------------------------------------- */
function renderOwnerSimBar(){
  const wrap = document.getElementById('ownerSimBar');
  if(!wrap) return;
  const active = ownerSim.isActive();
  const scenarios = ownerSim.SCENARIOS;
  const pct = Math.round((ownerSim.clockMs / ownerSim.dayMs) * 100);
  wrap.innerHTML =
    '<div class="owner-sim-toggle-row">' +
      '<div><strong>Demo Mode</strong>' +
      (active ? '' : '<span class="admin-hint" style="margin-left:8px">Preview simulated bookings, payments, and prayer requests without touching real data.</span>') +
      '</div>' +
      '<label class="page-visibility-toggle" title="' + (active ? 'Return to your real data' : 'Switch to simulated demo data') + '">' +
      '<input type="checkbox" id="ownerSimToggle"' + (active ? ' checked' : '') + ' />' +
      '<span class="page-visibility-track"><span class="page-visibility-thumb"></span></span></label>' +
    '</div>' +
    (active ? (
      '<div class="owner-sim-banner">You are viewing simulated demo data — nothing here is real. Switch back to Live Data above at any time.</div>' +
      '<div class="owner-sim-controls">' +
        '<div class="owner-sim-controls-row">' +
          '<select id="ownerSimScenario">' + Object.keys(scenarios).map(key =>
            '<option value="' + key + '"' + (key === ownerSim.scenarioKey ? ' selected' : '') + '>' + escapeHtml(scenarios[key].label) + '</option>'
          ).join('') + '</select>' +
          '<span class="owner-sim-clock">' + escapeHtml(ownerSim.clockLabel()) + '</span>' +
          '<span class="owner-sim-progress"><span style="width:' + pct + '%"></span></span>' +
        '</div>' +
        '<div class="owner-sim-controls-row">' +
          '<button type="button" class="admin-btn-ghost" id="ownerSimStartPause">' + (ownerSim.running ? 'Pause' : 'Start') + '</button>' +
          '<button type="button" class="admin-btn-ghost" id="ownerSimAdvanceHour">Advance 1 Hour</button>' +
          '<button type="button" class="admin-btn-ghost" id="ownerSimAdvanceDay">Advance 1 Day</button>' +
          '<select id="ownerSimSpeed">' +
            '<option value="1">1x Speed</option><option value="2">2x Speed</option><option value="4">4x Speed</option>' +
          '</select>' +
          '<button type="button" class="admin-btn-ghost" id="ownerSimReset">Reset Simulation</button>' +
        '</div>' +
      '</div>'
    ) : '');
}
document.getElementById('ownerSimBar').addEventListener('change', event => {
  if(event.target.id === 'ownerSimToggle') ownerSim.setActive(event.target.checked);
  if(event.target.id === 'ownerSimScenario') ownerSim.setScenario(event.target.value);
  if(event.target.id === 'ownerSimSpeed') ownerSim.setSpeed(Number(event.target.value));
});
document.getElementById('ownerSimBar').addEventListener('click', event => {
  if(event.target.id === 'ownerSimStartPause') (ownerSim.running ? ownerSim.pause() : ownerSim.start());
  if(event.target.id === 'ownerSimAdvanceHour') ownerSim.advanceHour();
  if(event.target.id === 'ownerSimAdvanceDay') ownerSim.advanceDay();
  if(event.target.id === 'ownerSimReset') ownerSim.reset();
});

/* ---------------------------------------------------------------
   Owner Portal — Overview + action-required alerts (redesign,
   2026-11-17). Every alert is computed by buildOwnerAlerts()
   (owner-portal-alerts.js) from the records' CURRENT state, so:
   - opening or viewing an item never clears it;
   - it clears only when the record really changes (confirmed,
     answered, approved, PDF attached…);
   - counts are the same after a refresh or a new sign-in, because
     they are recomputed from the database, never from browser storage.
   In production the inbox and booking queues are watched live
   (onSnapshot), so a change made anywhere updates the badges here.
   --------------------------------------------------------------- */
// `var` on purpose: showOwnerSection() runs once at start-up, above
// this point in the file, and must see "not ready yet" rather than a
// temporal-dead-zone error.
var OWNER_ALERT_STATE = { ready: false, items: [], shop: [], shopSummary: null, failedReports: [], pendingBookings: null, pendingRegistrations: null, paymentReviews: { bookings: [], teachingRegistrations: [] }, errors: {} };
var OWNER_ALERT_UNSUBS = [];
function ownerUsesSeedData(){ return DEMO_MODE || ownerSim.isActive(); }
function ownerTodayKey(){ return new Date().toISOString().slice(0, 10); }
function ownerBookingsSource(){ return ownerUsesSeedData() ? DEMO_BOOKINGS : OWNER_ALL_BOOKINGS_CACHE; }
function ownerRegistrationsSource(){ return ownerUsesSeedData() ? DEMO_TEACHING_REGISTRATIONS : OWNER_ALL_REGISTRATIONS_CACHE; }
function ownerPendingBookings(){
  if(!ownerUsesSeedData() && OWNER_ALERT_STATE.pendingBookings) return OWNER_ALERT_STATE.pendingBookings;
  return ownerBookingsSource().filter(b => b.status === 'pending');
}
function gatherOwnerAlertSources(){
  const classes = Object.values(TEACHINGS)
    .filter(t => t.unlimitedCapacity === false && !t.archived && t.status !== 'cancelled' && t.status !== 'completed' && t.status !== 'draft')
    .map(t => ({ id: t.id, title: t.title, seatsRemaining: classSeatsRemaining(t), waitlistWaiting: waitlistFor(t.id).some(w => liveWaitlistStatus(w) === 'waiting') }));
  return {
    bookings: ownerPendingBookings().map(b => ({ ...b, sessionLabel: sessionTypeName(b.sessionType), dateLabel: b.date ? formatTeachingDateShort(b.date) : '', time: b.time ? formatTeachingTime(b.time) : '' })),
    prayers: PRAYER_REQUESTS, testimonials: TESTIMONIALS, reviews: CLASS_REVIEWS,
    registrations: (!ownerUsesSeedData() && OWNER_ALERT_STATE.pendingRegistrations) || ownerRegistrationsSource(), classes,
    shop: OWNER_ALERT_STATE.shop,
    paymentReviews: ownerUsesSeedData() ? [] : [...OWNER_ALERT_STATE.paymentReviews.bookings, ...OWNER_ALERT_STATE.paymentReviews.teachingRegistrations],
    failedReports: OWNER_ALERT_STATE.failedReports,
    loadErrors: Object.entries(OWNER_ALERT_STATE.errors).map(([source, label]) => ({ source, label }))
  };
}
function ownerAlertWhen(ms){
  if(!ms) return '';
  const d = new Date(ms);
  const days = Math.floor((Date.now() - ms) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if(days < 1 && d.toDateString() === new Date().toDateString()) return 'Today, ' + time;
  if(days < 2) return 'Yesterday, ' + time;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
const OWNER_TONE_LABEL = { action: 'Action required', progress: 'In progress', done: 'Completed', info: 'Scheduled' };
function ownerAlertItemHtml(item, idx){
  const group = groupForNav(item.nav);
  const navBtn = document.querySelector('#ownerSidebar [data-owner-nav="' + item.nav + '"]');
  const section = navBtn ? ownerNavLabel(navBtn) : (group ? group.label : '');
  const when = ownerAlertWhen(item.at);
  return '<article class="owner-alert-item is-' + item.level + '" data-owner-alert="' + escapeHtml(item.key) + '">' +
    '<div><strong>' + escapeHtml(item.title) + '</strong>' +
    (item.detail ? '<p class="owner-alert-detail">' + escapeHtml(item.detail) + '</p>' : '') +
    '<div class="owner-alert-meta"><span class="owner-tone owner-tone-' + item.level + '">' + escapeHtml(item.status) + '</span>' +
    '<span>' + escapeHtml(section) + '</span>' + (when ? '<span>' + escapeHtml(when) + '</span>' : '') + '</div></div>' +
    '<button type="button" class="admin-btn-ghost" data-owner-alert-go="' + idx + '">' + escapeHtml(item.actionLabel) + '</button></article>';
}
function refreshOwnerAlerts(){
  // Inbox renderers call this during page start-up too, before the
  // owner has signed in and before class/waitlist data exists.
  if(!OWNER_ALERT_STATE || !OWNER_ALERT_STATE.ready) return null;
  OWNER_ALERT_STATE.items = buildOwnerAlerts(gatherOwnerAlertSources(), ownerTodayKey());
  const counts = alertCounts(OWNER_ALERT_STATE.items);
  // Every section gets a badge slot, so any alert type (now or later)
  // is always counted somewhere visible in the sidebar.
  document.querySelectorAll('#ownerSidebar .owner-sidebar-item[data-owner-nav]').forEach(btn => {
    if(btn.querySelector('[data-alert-nav]')) return;
    const span = document.createElement('span');
    span.className = 'owner-alert-count'; span.dataset.alertNav = btn.dataset.ownerNav; span.hidden = true;
    btn.appendChild(span);
  });
  document.querySelectorAll('#ownerSidebar [data-alert-nav]').forEach(el => {
    const n = counts.byNav[el.dataset.alertNav] || 0;
    el.hidden = n === 0; el.textContent = String(n);
    el.setAttribute('aria-label', n + ' need' + (n === 1 ? 's' : '') + ' your attention');
  });
  document.querySelectorAll('#ownerSidebar [data-alert-group]').forEach(el => {
    const n = counts.byGroup[el.dataset.alertGroup] || 0;
    el.hidden = n === 0; el.textContent = String(n);
    el.setAttribute('aria-label', n + ' need' + (n === 1 ? 's' : '') + ' your attention');
  });
  const bell = document.getElementById('ownerAlertBell');
  const bellCount = document.getElementById('ownerBellCount');
  if(bell && bellCount){
    bellCount.hidden = counts.total === 0;
    bellCount.textContent = String(counts.total);
    bell.classList.toggle('has-alerts', counts.total > 0);
    bell.setAttribute('aria-label', counts.total === 0 ? 'Needs your attention: nothing right now' : 'Needs your attention: ' + counts.total + ' item' + (counts.total === 1 ? '' : 's'));
  }
  renderOwnerActionRequired();
  renderOwnerSummaryCards();
  renderOwnerSectionAlerts();
  return counts;
}
// Shop alerts come from shop-admin.js (the same rules its own Overview
// tab uses); it calls this back whenever its records reload.
async function refreshOwnerShopAlerts(){
  if(!shopAdmin || !shopAdmin.alerts) return;
  try {
    OWNER_ALERT_STATE.shop = await shopAdmin.alerts();
    OWNER_ALERT_STATE.shopSummary = shopAdmin.summary ? shopAdmin.summary() : null;
    delete OWNER_ALERT_STATE.errors.shop;
  } catch (err) {
    console.error('[owner-alerts] shop alerts failed', err);
    OWNER_ALERT_STATE.errors.shop = 'Resources Shop records';
  }
  refreshOwnerAlerts();
}
async function refreshOwnerReportAlerts(){
  if(!ownerReports || !ownerReports.failedReports) return;
  try {
    OWNER_ALERT_STATE.failedReports = await ownerReports.failedReports();
    delete OWNER_ALERT_STATE.errors.reports;
  } catch (err) {
    OWNER_ALERT_STATE.errors.reports = 'ministry reports';
  }
  refreshOwnerAlerts();
}
function upsertById(list, id, data){
  const idx = list.findIndex(x => x.id === id);
  if(data === null){ if(idx >= 0) list.splice(idx, 1); return; }
  if(idx >= 0) list[idx] = { id, ...data }; else list.unshift({ id, ...data });
}
function stopOwnerAlertListeners(){
  while(OWNER_ALERT_UNSUBS.length){ try { OWNER_ALERT_UNSUBS.pop()(); } catch (err) { /* already closed */ } }
  OWNER_ALERT_STATE.pendingBookings = null;
  OWNER_ALERT_STATE.pendingRegistrations = null;
  OWNER_ALERT_STATE.ready = false;
}
// Live watches on the queues that drive red alerts. A record leaving a
// watched query (e.g. a prayer marked completed on another device) is
// re-read once so the inbox list here shows its new status too.
function startOwnerAlertListeners(){
  if(DEMO_MODE || OWNER_ALERT_UNSUBS.length) return;
  const watch = (key, label, q, onChange) => {
    let first = true;
    OWNER_ALERT_UNSUBS.push(onSnapshot(q, snap => {
      delete OWNER_ALERT_STATE.errors[key];
      onChange(snap, first);
      first = false;
      refreshOwnerAlerts();
    }, err => {
      console.error('[owner-alerts] ' + key + ' watch failed', err);
      OWNER_ALERT_STATE.errors[key] = label;
      refreshOwnerAlerts();
    }));
  };
  // getList() is read on every change, never captured once: the inbox
  // arrays are replaced on each reload and swapped while Demo Mode
  // (simulation) is on — real updates must not leak into sample data.
  const inbox = (getList, colName) => (snap, first) => {
    if(ownerSim.isActive()) return;
    snap.docChanges().forEach(change => {
      if(change.type === 'removed'){
        getDoc(doc(db, colName, change.doc.id))
          .then(fresh => { if(ownerSim.isActive()) return; upsertById(getList(), change.doc.id, fresh.exists() ? fresh.data() : null); renderMinistryInboxViews(); })
          .catch(() => {});
      } else upsertById(getList(), change.doc.id, change.doc.data());
    });
    if(!first) renderMinistryInboxViews();
  };
  watch('bookings', 'booking requests', query(collection(db, 'bookings'), where('status', '==', 'pending')), (snap, first) => {
    OWNER_ALERT_STATE.pendingBookings = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if(!ownerSim.isActive()) snap.docChanges().forEach(change => {
      if(change.type !== 'removed') upsertById(OWNER_ALL_BOOKINGS_CACHE, change.doc.id, change.doc.data());
    });
    if(!first) void loadOwnerBookings();
  });
  // Payments the server flagged for the owner (charged twice, paid after
  // cancelling, chargebacks) on bookings and class registrations.
  ['bookings', 'teachingRegistrations'].forEach(colName => {
    watch('payment-review-' + colName, 'payments to review', query(collection(db, colName), where('paymentNeedsReview', '==', true)), snap => {
      OWNER_ALERT_STATE.paymentReviews[colName] = snap.docs.map(d => {
        const r = d.data();
        return { ...r, id: d.id, collection: colName, sessionLabel: r.sessionType ? sessionTypeName(r.sessionType) : '' };
      });
    });
  });
  // Registration payments are confirmed by the Stripe webhook on the
  // server, so this watch is what turns an amber "waiting on payment"
  // item off without a page reload.
  watch('registrations', 'class registrations', query(collection(db, 'teachingRegistrations'), where('status', '==', 'pending_payment')), snap => {
    OWNER_ALERT_STATE.pendingRegistrations = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if(ownerSim.isActive()) return;
    snap.docChanges().forEach(change => {
      if(change.type !== 'removed'){ upsertById(OWNER_ALL_REGISTRATIONS_CACHE, change.doc.id, change.doc.data()); return; }
      getDoc(doc(db, 'teachingRegistrations', change.doc.id))
        .then(fresh => { if(!ownerSim.isActive()) upsertById(OWNER_ALL_REGISTRATIONS_CACHE, change.doc.id, fresh.exists() ? fresh.data() : null); })
        .catch(() => {});
    });
  });
  watch('prayers', 'prayer requests', query(collection(db, 'prayerRequests'), where('status', 'in', ['new', 'in-progress'])), inbox(() => PRAYER_REQUESTS, 'prayerRequests'));
  watch('testimonials', 'testimonies', query(collection(db, 'testimonials'), where('status', '==', 'pending')), inbox(() => TESTIMONIALS, 'testimonials'));
  watch('reviews', 'class reviews', query(collection(db, 'classReviews'), where('status', '==', 'pending')), inbox(() => CLASS_REVIEWS, 'classReviews'));
}
async function runOwnerAlertTarget(item){
  const t = item.target || {};
  if(t.kind === 'booking'){
    showOwnerSection('bookings');
    showBookingsTab('appointments');
    const pendingFilter = document.querySelector('[data-appt-filter="pending"]');
    if(pendingFilter) pendingFilter.click();
    if(ownerUsesSeedData()) openBookingDetail(t.id);
  } else if(t.kind === 'prayer'){ showOwnerSection('prayer-requests'); openPrayerDetailWindow(t.id); }
  else if(t.kind === 'testimony'){ showOwnerSection('testimonials'); openTestimonyDetailWindow(t.id); }
  else if(t.kind === 'review'){ showOwnerSection('class-reviews'); openReviewDetailWindow(t.id); }
  else if(t.kind === 'registration'){ showOwnerSection('registrations'); showClassRegTab('registrations'); openClassRegDetail(t.id); }
  else if(t.kind === 'waitlist'){ showOwnerSection('teachings'); await openTeachingEditor(t.id); showTeachingEditTab('waitlist'); }
  else if(t.kind === 'class'){ showOwnerSection('teachings'); await openTeachingEditor(t.id); }
  else if(t.kind === 'shop'){
    showOwnerSection('store');
    if(shopSystem) await shopSystem.loadAdmin().catch(() => {});
    if(shopAdmin && shopAdmin.goTo) shopAdmin.goTo(t.alert);
  } else if(t.kind === 'reports'){ showOwnerSection('reports'); if(ownerReports) void ownerReports.render(); }
  else if(t.kind === 'reload'){ window.location.reload(); }
  else if(t.kind === 'payment-review'){
    // The fix itself (a refund, a reply to the bank) happens in Stripe;
    // this records that the owner has dealt with it.
    if(ownerUsesSeedData() || !['bookings', 'teachingRegistrations'].includes(t.collection)) return;
    if(!window.confirm('Mark this payment as reviewed? Do this after you have handled it in Stripe (refund, or a reply to the bank).')) return;
    try {
      await updateDoc(doc(db, t.collection, t.id), { paymentNeedsReview: false, paymentReviewedAt: serverTimestamp(), paymentReviewedBy: currentUser ? currentUser.uid : null });
    } catch (err) {
      console.error('[owner-alerts] could not mark payment reviewed', err);
      window.alert('That could not be saved. Please try again.');
    }
  }
}
function ownerAlertClickHandler(event){
  const btn = event.target.closest('[data-owner-alert-go]');
  if(!btn) return;
  const item = OWNER_ALERT_STATE.items.find(i => i.key === btn.closest('[data-owner-alert]').dataset.ownerAlert);
  if(item) void runOwnerAlertTarget(item);
}

// C. Needs Your Attention — red first, then amber; gray "for your
// information" items are tucked behind a disclosure so they never
// crowd the things that need action.
function renderOwnerActionRequired(){
  const wrap = document.getElementById('ownerActionRequired');
  if(!wrap) return;
  const items = OWNER_ALERT_STATE.items;
  const active = items.filter(i => i.level !== 'info');
  const info = items.filter(i => i.level === 'info');
  const red = items.filter(i => i.level === 'action').length;
  const countEl = document.getElementById('ownerActionRequiredCount');
  if(countEl){
    countEl.textContent = red ? red + ' need' + (red === 1 ? 's' : '') + ' action' : (active.length ? active.length + ' in progress' : 'All caught up');
    countEl.classList.toggle('has-alerts', red > 0);
  }
  const list = arr => '<div class="owner-alert-list">' + arr.map(i => ownerAlertItemHtml(i, items.indexOf(i))).join('') + '</div>';
  wrap.innerHTML = (active.length ? list(active) : '<p class="owner-empty">Nothing needs your attention right now.</p>') +
    (info.length ? '<details class="owner-alert-more"><summary>For your information (' + info.length + ')</summary>' + list(info) + '</details>' : '');
}
// Page-level alerts for whichever section is open (structure step 2).
function renderOwnerSectionAlerts(){
  const wrap = document.getElementById('ownerSectionAlerts');
  if(!wrap || !OWNER_ALERT_STATE) return;
  const current = (document.querySelector('#ownerSidebar .owner-sidebar-item.active') || {}).dataset?.ownerNav;
  // Overview and the Resources Shop already list these in their own
  // panels, so the page-level strip would only repeat them there.
  const items = current && current !== 'dashboard' && current !== 'store' ? OWNER_ALERT_STATE.items.filter(i => i.nav === current && i.level !== 'info') : [];
  wrap.hidden = items.length === 0;
  wrap.innerHTML = items.slice(0, 3).map(i => ownerAlertItemHtml(i, OWNER_ALERT_STATE.items.indexOf(i))).join('') +
    (items.length > 3 ? '<button type="button" class="owner-link-btn owner-section-alerts-more" data-owner-nav-go="dashboard">See all ' + items.length + ' in Overview</button>' : '');
}
// B. Summary cards — counts from the same records the sections use.
function renderOwnerSummaryCards(){
  const wrap = document.getElementById('ownerSummaryCards');
  if(!wrap) return;
  const today = ownerTodayKey();
  const bookings = ownerBookingsSource();
  const upcoming = bookings.filter(b => b.status === 'confirmed' && b.date >= today);
  const todayCount = upcoming.filter(b => b.date === today).length;
  const pending = ownerPendingBookings().length;
  const classes = teachingsForTab('upcoming');
  const classesToday = classes.filter(t => t.date === today).length;
  const drafts = Object.values(TEACHINGS).filter(t => t.status === 'draft').length;
  const counts = alertCounts(OWNER_ALERT_STATE.items);
  const shop = OWNER_ALERT_STATE.shopSummary;
  const card = (key, label, value, sub, tone) => '<button type="button" class="owner-summary-card' + (tone ? ' is-' + tone : '') + '" data-owner-summary="' + key + '">' +
    '<span class="owner-summary-label">' + label + '</span><span class="owner-summary-value">' + value + '</span><span class="owner-summary-sub">' + sub + '</span></button>';
  wrap.innerHTML =
    card('bookings', 'Upcoming Bookings', upcoming.length,
      todayCount + ' today' + (pending ? ' · <strong>' + pending + ' awaiting confirmation</strong>' : ' · none awaiting confirmation'), pending ? 'action' : '') +
    card('classes', 'Active Classes', classes.length, classesToday + ' today · ' + drafts + ' in drafts', '') +
    card('attention', 'Needs Your Attention', counts.total,
      counts.total ? (counts.progress ? counts.progress + ' more in progress' : 'Open the list below') : (counts.progress ? counts.progress + ' in progress' : 'All caught up'), counts.total ? 'action' : 'done') +
    card('orders', 'Resource Orders', shop ? shop.paid30 : '—',
      shop ? ('Paid in the last 30 days' + (shop.mode === 'test' ? ' (test records)' : '')) : 'Loading store records…', shop && shop.attention ? 'action' : '');
}
// D. Upcoming Schedule — real confirmed bookings, published classes
// and the next gathering, in date order. Gray: scheduled, not urgent.
let ownerUpcomingActivityCache = [];
function renderOwnerUpcomingActivity(){
  const wrap = document.getElementById('ownerUpcomingActivity');
  if(!wrap) return;
  const today = ownerTodayKey();
  const items = [];
  ownerBookingsSource().filter(b => b.status === 'confirmed' && b.date >= today).forEach(b =>
    items.push({ date: b.date, time: b.time || '', type: 'One-on-One', label: (b.name || 'Guest') + ' — ' + sessionTypeName(b.sessionType),
      action: () => { showOwnerSection('bookings'); showBookingsTab('calendar'); } }));
  teachingsForTab('upcoming').forEach(t =>
    items.push({ date: t.date || '', time: t.startTime || '', type: 'Class', label: t.title || '(untitled)',
      action: () => { showOwnerSection('teachings'); openTeachingEditor(t.id); } }));
  const nextEvent = eventsSystem ? eventsSystem.publicEvent() : null;
  if(nextEvent && nextEvent.date && nextEvent.date >= today){
    items.push({ date: nextEvent.date, time: nextEvent.time || '', type: 'Gathering', label: nextEvent.title || 'Gathering',
      action: () => { showOwnerSection('events'); } });
  }
  items.sort((a, b) => (a.date + 'T' + (a.time || '00:00')).localeCompare(b.date + 'T' + (b.time || '00:00')));
  ownerUpcomingActivityCache = items.slice(0, 6);
  wrap.innerHTML = ownerUpcomingActivityCache.length === 0
    ? '<p class="owner-empty is-neutral">Nothing scheduled yet.</p>'
    : '<div class="owner-schedule-list">' + ownerUpcomingActivityCache.map((item, idx) => {
      const d = item.date ? new Date(item.date + 'T12:00:00') : null;
      return '<button type="button" class="owner-schedule-row" data-upcoming-idx="' + idx + '">' +
        '<span class="owner-schedule-date">' + (d ? escapeHtml(d.toLocaleDateString(undefined, { month: 'short' })) + '<b>' + d.getDate() + '</b>' : 'TBA') + '</span>' +
        '<span class="owner-schedule-main"><strong>' + escapeHtml(item.label) + '</strong><span>' +
        escapeHtml(item.date ? formatTeachingDateShort(item.date) : 'Date to be announced') + (item.time ? ' · ' + escapeHtml(formatTeachingTime(item.time)) : '') + '</span></span>' +
        '<span class="owner-tone owner-tone-info">' + escapeHtml(item.type) + '</span></button>';
    }).join('') + '</div>';
}
// F. Recent Activity — newest real records across the ministry. Shows
// who and what only, never private message content.
let ownerRecentActivityCache = [];
function renderOwnerRecentActivity(){
  const wrap = document.getElementById('ownerRecentActivity');
  if(!wrap) return;
  const rows = [];
  ownerBookingsSource().forEach(b => rows.push({ at: toMs(b.createdAt), kind: 'booking', status: b.status,
    label: 'Booking ' + (b.status === 'pending' ? 'request' : (b.status || 'request')) + ' — ' + (b.name || 'Guest'),
    sub: sessionTypeName(b.sessionType) + (b.date ? ' · ' + formatTeachingDateShort(b.date) : ''), action: () => { showOwnerSection('bookings'); showBookingsTab('appointments'); } }));
  ownerRegistrationsSource().forEach(r => rows.push({ at: toMs(r.registeredAt), kind: 'registration', status: r.status,
    label: 'Class registration — ' + (((r.firstName || '') + ' ' + (r.lastName || '')).trim() || r.email || 'Guest'), sub: r.teachingTitle || 'Class',
    action: () => { showOwnerSection('registrations'); showClassRegTab('registrations'); openClassRegDetail(r.id); } }));
  PRAYER_REQUESTS.forEach(p => rows.push({ at: toMs(p.createdAt), kind: 'prayer', status: p.status,
    label: 'Prayer request — ' + getNameLabel(p, 'Anonymous'), sub: (p.status || 'new').replace('-', ' '), action: () => { showOwnerSection('prayer-requests'); openPrayerDetailWindow(p.id); } }));
  TESTIMONIALS.forEach(t => rows.push({ at: toMs(t.createdAt), kind: 'testimony', status: t.status,
    label: 'Testimony — ' + getNameLabel(t, 'Anonymous'), sub: (t.status || 'pending'), action: () => { showOwnerSection('testimonials'); openTestimonyDetailWindow(t.id); } }));
  ((shopAdmin && shopAdmin.recentOrders) ? shopAdmin.recentOrders(8) : []).forEach(o => rows.push({ at: o.at, kind: 'order', status: o.status,
    label: 'Resource order — ' + o.who, sub: o.summary, action: () => { showOwnerSection('store'); if(shopSystem) shopSystem.showStoreTab('orders'); } }));
  ownerRecentActivityCache = rows.filter(r => r.at).sort((a, b) => b.at - a.at).slice(0, 8);
  wrap.innerHTML = ownerRecentActivityCache.length === 0
    ? '<p class="owner-empty is-neutral">No activity recorded yet.</p>'
    : '<div class="owner-recent-list">' + ownerRecentActivityCache.map((r, idx) => {
      const tone = recordTone(r.kind, r.status);
      return '<button type="button" class="owner-recent-row" data-recent-idx="' + idx + '">' +
        '<span class="owner-recent-main"><strong>' + escapeHtml(r.label) + '</strong><span>' + escapeHtml(r.sub || '') + ' · ' + escapeHtml(ownerAlertWhen(r.at)) + '</span></span>' +
        '<span class="owner-tone owner-tone-' + tone + '">' + escapeHtml(OWNER_TONE_LABEL[tone]) + '</span></button>';
    }).join('') + '</div>';
}
function renderOwnerHeader(){
  const welcome = document.getElementById('ownerDashboardWelcome');
  const firstName = currentProfile ? (currentProfile.name || '').split(' ')[0] : '';
  if(welcome) welcome.textContent = 'Welcome back' + (firstName ? ', ' + firstName : '') + '.';
  const dateEl = document.getElementById('ownerTodayDate');
  if(dateEl) dateEl.textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const name = currentProfile ? (currentProfile.name || currentProfile.email || 'Owner') : 'Owner';
  const nameEl = document.getElementById('ownerHeaderName');
  if(nameEl) nameEl.textContent = name;
  const avatar = document.getElementById('ownerHeaderAvatar');
  if(avatar){
    const photo = typeof currentOwnerProfilePhoto === 'function' ? currentOwnerProfilePhoto() : '';
    avatar.style.backgroundImage = photo ? "url('" + photo.replace(/'/g, '%27') + "')" : '';
    avatar.textContent = photo ? '' : (name.trim()[0] || '?').toUpperCase();
  }
}
async function renderOwnerDashboardStats(){
  renderOwnerHeader();
  refreshOwnerAlerts();
  renderOwnerUpcomingActivity();
  renderOwnerRecentActivity();
}
// Kept under its old name — owner-simulation.js and the sim-mode switch
// call it to repaint the Overview after swapping data sets.
function renderOwnerTodayView(){ renderOwnerDashboardStats(); }

document.getElementById('ownerActionRequired').addEventListener('click', ownerAlertClickHandler);
document.getElementById('ownerSectionAlerts').addEventListener('click', event => {
  if(event.target.closest('[data-owner-nav-go]')){ showOwnerSection('dashboard'); renderOwnerDashboardStats(); return; }
  ownerAlertClickHandler(event);
});
document.getElementById('ownerUpcomingActivity').addEventListener('click', event => {
  const row = event.target.closest('[data-upcoming-idx]');
  const item = row && ownerUpcomingActivityCache[Number(row.dataset.upcomingIdx)];
  if(item && item.action) item.action();
});
document.getElementById('ownerRecentActivity').addEventListener('click', event => {
  const row = event.target.closest('[data-recent-idx]');
  const item = row && ownerRecentActivityCache[Number(row.dataset.recentIdx)];
  if(item && item.action) item.action();
});
document.getElementById('ownerOpenCalendar').addEventListener('click', () => { showOwnerSection('bookings'); showBookingsTab('calendar'); });
document.getElementById('ownerSummaryCards').addEventListener('click', event => {
  const cardBtn = event.target.closest('[data-owner-summary]');
  if(!cardBtn) return;
  const key = cardBtn.dataset.ownerSummary;
  if(key === 'bookings'){ showOwnerSection('bookings'); showBookingsTab('appointments'); }
  else if(key === 'classes'){ showOwnerSection('teachings'); }
  else if(key === 'attention'){ const h = document.getElementById('ownerAttentionHeading'); if(h){ h.scrollIntoView({ block: 'start', behavior: 'smooth' }); h.focus({ preventScroll: true }); } }
  else if(key === 'orders'){ showOwnerSection('store'); if(shopSystem){ void shopSystem.loadAdmin().catch(() => {}); shopSystem.showStoreTab('orders'); } }
});
document.getElementById('ownerAlertBell').addEventListener('click', () => {
  showOwnerSection('dashboard');
  renderOwnerDashboardStats();
  const h = document.getElementById('ownerAttentionHeading');
  if(h){ h.scrollIntoView({ block: 'start', behavior: 'smooth' }); h.focus({ preventScroll: true }); }
});
function setOwnerAccountMenu(open){
  const btn = document.getElementById('ownerAccountMenuBtn');
  const menu = document.getElementById('ownerAccountMenu');
  if(!btn || !menu) return;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  menu.hidden = !open;
  if(open){ const first = menu.querySelector('button'); if(first) first.focus(); }
}
document.getElementById('ownerAccountMenuBtn').addEventListener('click', () => setOwnerAccountMenu(document.getElementById('ownerAccountMenu').hidden));
document.getElementById('ownerAccountMenu').addEventListener('click', event => {
  const go = event.target.closest('[data-owner-account-go]');
  if(go){ setOwnerAccountMenu(false); showOwnerSection(go.dataset.ownerAccountGo); }
});
document.addEventListener('click', event => {
  if(!event.target.closest('.owner-account')) { const m = document.getElementById('ownerAccountMenu'); if(m && !m.hidden) setOwnerAccountMenu(false); }
});
document.addEventListener('keydown', event => {
  if(event.key !== 'Escape') return;
  const m = document.getElementById('ownerAccountMenu');
  if(m && !m.hidden){ event.preventDefault(); setOwnerAccountMenu(false); document.getElementById('ownerAccountMenuBtn').focus(); }
});
// Store/booking changes made elsewhere in this tab can't fire a
// Firestore watch for the Shop (it isn't watched), so re-read it when
// the owner comes back to the tab.
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState === 'visible' && currentProfile && currentProfile.role === 'admin' && !document.querySelector('[data-portal-view="owner"]')?.hidden){
    if(shopAdmin && shopAdmin.reload) void shopAdmin.reload().catch(() => {});
  }
});
document.getElementById('ownerQuickActions').addEventListener('click', event => {
  const btn = event.target.closest('[data-quick-action]');
  if(!btn) return;
  const action = btn.dataset.quickAction;
  if(action === 'new-teaching'){ showOwnerSection('teachings'); openTeachingEditor(null); }
  else if(action === 'bookings'){ showOwnerSection('bookings'); }
  else if(action === 'prayer'){ showOwnerSection('prayer-requests'); }
  else if(action === 'resources'){ showOwnerSection('store'); if(shopSystem) void shopSystem.loadAdmin().catch(() => {}); }
  else if(action === 'website'){ showOwnerSection('website'); }
});

function renderOwnerWebsitePages(){
  if(siteManagement){ siteManagement.renderOwnerWebsitePages(); return; }
  const wrap = document.getElementById('ownerWebsitePagesList');
  if(!wrap) return;
  wrap.innerHTML = '<p class="admin-hint">Loading page controls…</p>';
}

// No real payment processor is connected anywhere in this project yet,
// so there's no unified transaction ledger — but One-on-One and Teaching
// payment status already exist as real fields on booking/registration
// records (see bookingsPaymentsFilteredList/classRegPaymentsFilteredList),
// so Finances reuses that real data for those two tabs + a combined
// Overview + Refunds, instead of showing invented numbers. Shop Orders
// and Donations stay honestly empty — those features don't exist yet.
document.getElementById('ownerPaymentsTabs').addEventListener('click', event => {
  const btn = event.target.closest('.admin-tab');
  if(!btn) return;
  document.querySelectorAll('#ownerPaymentsTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-payments-panel]').forEach(p => { p.hidden = p.dataset.paymentsPanel !== btn.dataset.paymentsTab; });
  if(btn.dataset.paymentsTab === 'shop') renderFinancesStripeCollection('shopOrders');
  if(btn.dataset.paymentsTab === 'donation') renderFinancesStripeCollection('donations');
});
// Shop orders and card donations exist only on the real domain — the
// createCheckoutSession/stripeWebhook Cloud Functions write them. Read
// fresh each time the tab opens, since the webhook can land any moment.
const STRIPE_FINANCE_VIEWS = {
  shopOrders: { stats: 'financesShopStats', list: 'financesShopList', noun: 'order', empty: 'No Shop orders yet. Orders paid through Stripe checkout appear here automatically.' },
  donations: { stats: 'financesDonationStats', list: 'financesDonationList', noun: 'gift', empty: 'No card gifts yet. Gifts given by card on the Give page appear here automatically. Cash App gifts are only visible in Cash App.' }
};
function stripeRecordStatusLabel(r){
  if(r.paymentStatus === 'refunded') return ['Refunded', 'refunded'];
  if(r.paymentStatus === 'partially_refunded') return ['Partly Refunded', 'refunded'];
  if(r.paymentStatus === 'paid') return ['Paid', 'paid'];
  if(r.status === 'expired') return ['Not Completed', 'cancelled'];
  return ['Awaiting Payment', 'pending'];
}
function stripeFinanceRowHtml(collectionName, r){
  const [label, pill] = stripeRecordStatusLabel(r);
  const cents = collectionName === 'donations' ? r.amountCents : r.totalCents;
  const amount = r.amountPaid ? Number(r.amountPaid) : (Number(cents) || 0) / 100;
  const who = r.customerName || r.donorName || r.email || 'Guest';
  const detail = collectionName === 'shopOrders'
    ? (r.items || []).map(i => (i.quantity > 1 ? i.quantity + ' × ' : '') + i.title + (i.option ? ' (' + i.option + ')' : '')).join(', ')
    : 'One-time gift';
  const when = memberRecordTime(r.paidAt || r.createdAt);
  const shipTo = r.shipping && r.shipping.address
    ? '<small>Ship to: ' + escapeHtml([r.shipping.name, r.shipping.address.line1, r.shipping.address.line2, r.shipping.address.city, r.shipping.address.state, r.shipping.address.postal_code].filter(Boolean).join(', ')) + '</small>'
    : '';
  return '<div class="admin-teaching-row">' +
    '<div class="admin-teaching-title-row"><strong>$' + amount.toFixed(2) + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(pill) + '">' + escapeHtml(label) + '</span></div>' +
    '<small>' + escapeHtml(who) + (when ? ' · ' + escapeHtml(new Date(when).toLocaleString()) : '') + '</small>' +
    '<small>' + escapeHtml(detail) + '</small>' + shipTo +
    (r.paymentIntentId ? '<small>Stripe reference: ' + escapeHtml(r.paymentIntentId) + '</small>' : '') +
    '</div>';
}
async function renderFinancesStripeCollection(collectionName){
  const view = STRIPE_FINANCE_VIEWS[collectionName];
  const statsWrap = document.getElementById(view.stats);
  const listWrap = document.getElementById(view.list);
  if(!listWrap) return;
  if(DEMO_MODE || (ownerSim && ownerSim.isActive())){
    if(statsWrap) statsWrap.innerHTML = '';
    listWrap.innerHTML = '<div class="admin-payments-empty"><strong>Live Site Only</strong><p>Real ' + view.noun + 's are paid through Stripe on the ministry\'s own domain, so the preview build has none to show.</p></div>';
    return;
  }
  listWrap.innerHTML = '<p class="admin-hint">Loading…</p>';
  try {
    const snap = await getDocs(collection(db, collectionName));
    const all = [];
    snap.forEach(d => all.push({ id: d.id, ...d.data() }));
    const rows = all.filter(r => !isStripeTestRecord(r));
    const testCount = all.length - rows.length;
    rows.sort((a, b) => memberRecordTime(b.paidAt || b.createdAt) - memberRecordTime(a.paidAt || a.createdAt));
    const paid = rows.filter(r => r.paymentStatus === 'paid');
    const revenue = paid.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
    if(statsWrap) statsWrap.innerHTML =
      '<div class="admin-stat-tile"><span>Paid</span><strong>' + paid.length + '</strong></div>' +
      '<div class="admin-stat-tile"><span>Refunded</span><strong>' + rows.filter(r => /refunded/.test(r.paymentStatus || '')).length + '</strong></div>' +
      '<div class="admin-stat-tile"><span>Total</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
    // Abandoned checkouts are noise for the owner; only show records a
    // customer actually paid (or that were later refunded).
    const shown = rows.filter(r => r.paymentStatus && r.paymentStatus !== 'pending' && r.paymentStatus !== 'unpaid');
    listWrap.innerHTML = (shown.length ? shown.map(r => stripeFinanceRowHtml(collectionName, r)).join('') : '<p class="admin-hint">' + escapeHtml(view.empty) + '</p>') +
      (testCount ? '<p class="admin-hint">' + testCount + ' Stripe test-mode ' + view.noun + (testCount === 1 ? '' : 's') + ' from the private sandbox ' + (testCount === 1 ? 'is' : 'are') + ' not shown or counted.</p>' : '');
  } catch (err) {
    console.error('[finances] could not load ' + collectionName, err);
    listWrap.innerHTML = '<p class="admin-hint">Could not load ' + view.noun + 's. Refresh and try again.</p>';
  }
}
function renderFinancesOverview(){
  const wrap = document.getElementById('financesOverviewStats');
  if(!wrap) return;
  const oneOnOne = bookingsPaymentsFilteredList();
  const teaching = classRegPaymentsFilteredList();
  const paidOneOnOne = oneOnOne.filter(b => bookingPaymentStatus(b) === 'paid');
  const paidTeaching = teaching.filter(r => classRegPaymentStatus(r) === 'paid');
  const pendingCount = oneOnOne.filter(b => bookingPaymentStatus(b) === 'unpaid').length + teaching.filter(r => classRegPaymentStatus(r) === 'unpaid').length;
  const refundedCount = oneOnOne.filter(b => bookingPaymentStatus(b) === 'refunded').length + teaching.filter(r => classRegPaymentStatus(r) === 'refunded').length;
  const revenue = paidOneOnOne.reduce((sum, b) => sum + (Number(b.amountPaid) || 0), 0) + paidTeaching.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  wrap.innerHTML =
    '<div class="admin-stat-tile"><span>Total Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Paid</span><strong>' + (paidOneOnOne.length + paidTeaching.length) + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Pending</span><strong>' + pendingCount + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Refunded</span><strong>' + refundedCount + '</strong></div>';
}
function renderFinancesOneOnOne(){
  const statsWrap = document.getElementById('financesOneOnOneStats');
  const listWrap = document.getElementById('financesOneOnOneList');
  if(!listWrap) return;
  const rows = bookingsPaymentsFilteredList();
  const paid = rows.filter(b => bookingPaymentStatus(b) === 'paid');
  const refunded = rows.filter(b => bookingPaymentStatus(b) === 'refunded');
  const revenue = paid.reduce((sum, b) => sum + (Number(b.amountPaid) || 0), 0);
  if(statsWrap) statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Paid</span><strong>' + paid.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Refunded</span><strong>' + refunded.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  listWrap.innerHTML = rows.length === 0 ? '<p class="admin-hint">No one-on-one payment activity yet.</p>' : rows.map(bookingsPaymentRowHtml).join('');
}
function renderFinancesTeaching(){
  const statsWrap = document.getElementById('financesTeachingStats');
  const listWrap = document.getElementById('financesTeachingList');
  if(!listWrap) return;
  const rows = classRegPaymentsFilteredList();
  const paid = rows.filter(r => classRegPaymentStatus(r) === 'paid');
  const refunded = rows.filter(r => classRegPaymentStatus(r) === 'refunded');
  const revenue = paid.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  if(statsWrap) statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Paid</span><strong>' + paid.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Refunded</span><strong>' + refunded.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  listWrap.innerHTML = rows.length === 0 ? '<p class="admin-hint">No class payment activity yet.</p>' : rows.map(classRegPaymentRowHtml).join('');
}
function renderFinancesRefunds(){
  const statsWrap = document.getElementById('financesRefundsStats');
  const listWrap = document.getElementById('financesRefundsList');
  if(!listWrap) return;
  const oneOnOne = bookingsPaymentsFilteredList().filter(b => bookingPaymentStatus(b) === 'refunded');
  const teaching = classRegPaymentsFilteredList().filter(r => classRegPaymentStatus(r) === 'refunded');
  if(statsWrap) statsWrap.innerHTML = '<div class="admin-stat-tile"><span>Total Refunded</span><strong>' + (oneOnOne.length + teaching.length) + '</strong></div>';
  const rowsHtml = oneOnOne.map(bookingsPaymentRowHtml).concat(teaching.map(classRegPaymentRowHtml));
  listWrap.innerHTML = rowsHtml.length === 0 ? '<p class="admin-hint">No refunds yet.</p>' : rowsHtml.join('');
}
function renderFinances(){
  renderFinancesOverview();
  renderFinancesOneOnOne();
  renderFinancesTeaching();
  renderFinancesRefunds();
}
document.getElementById('financesOneOnOneList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-booking-view]');
  if(row) openBookingDetail(row.dataset.bookingView);
});
document.getElementById('financesTeachingList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});
document.getElementById('financesRefundsList')?.addEventListener('click', event => {
  const bookingRow = event.target.closest('[data-booking-view]');
  if(bookingRow){ openBookingDetail(bookingRow.dataset.bookingView); return; }
  const classRow = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(classRow) openClassRegDetail(classRow.dataset.classregView || classRow.dataset.classregRow);
});

async function loadOwnerData(){
  if(!currentProfile || currentProfile.role !== 'admin') return;
  OWNER_ALERT_STATE.ready = true;
  updateOwnerSidebarProfile();
  if(!DEMO_MODE){ try { await loadSchedulingConfig(); } catch (err) { /* keep whatever is already loaded */ } }
  if(!DEMO_MODE){ try { await loadTeachingPageConfig(); } catch (err) { /* keep whatever is already loaded */ } }
  if(!DEMO_MODE){ try { await loadMediaLibrary(); } catch (err) { /* keep whatever is already loaded */ } }
  if(!DEMO_MODE){ try { await loadMinistryInboxData(); } catch (err) { /* keep whatever is already loaded */ } }
  if(!DEMO_MODE){ try { await loadNightOfPrayerConfig(); } catch (err) { /* keep whatever is already loaded */ } }
  if(!DEMO_MODE){ try { await loadOwnerSearchCaches(); } catch (err) { /* keep whatever is already loaded */ } }
  if(eventsSystem){ try { await eventsSystem.loadAdmin(); } catch (err) { /* keep the public event state */ } }
  if(shopSystem){ try { await shopSystem.loadAdmin(); } catch (err) { /* keep the Store panel available with its safe empty state */ } }
  startOwnerAlertListeners();
  void refreshOwnerShopAlerts();
  void refreshOwnerReportAlerts();
  renderOwnerProfilePhotoPreview();
  renderOwnerAccountProfile();
  // Re-sync the scheduling draft with whatever just loaded from
  // Firestore — but never while the admin has unsaved edits sitting
  // in it (this runs again every time they revisit the Owner tab).
  if(!schedDirty){ SCHED_DRAFT = schedCloneLiveState(); }
  renderSchedSettingsForm();
  renderNightOfPrayerAdminForm();
  renderSchedTypesList();
  renderSchedRulesList();
  renderSchedRangesList();
  renderSchedOverridesList();
  populateAdminBookTypeSelect();
  renderOwnerSimBar();
  renderOwnerNotifications();
  renderTeachingManager();
  if(eventsSystem) eventsSystem.renderAdmin();
  if(shopSystem) shopSystem.renderAdmin();
  renderOwnerWebsitePages();
  if(siteManagement) siteManagement.renderOwnerDiscountCodes();
  renderOwnerMediaGallery();
  renderBookingsPanels();
  renderClassRegistrationsPanel();
  renderMinistryInboxViews();
  renderNightOfPrayerAdminForm();
  await Promise.all([loadOwnerBookings(), loadOwnerConfirmed(), loadOwnerMembers(), loadBlockedDates(), renderOwnerDashboardStats()]);
}

async function rescheduleBooking(bookingId, oldSlotId, newDate, newTime, sessionType, uid){
  const newSlotId = newDate + '_' + newTime;
  if(newSlotId === oldSlotId) return;
  const startAtUTC = etWallTimeToDate(newDate, hhmmToMinutes(newTime));
  if(DEMO_MODE || ownerSim.isActive()){
    if(DEMO_BOOKINGS.some(b => b.slotId === newSlotId && b.id !== bookingId && b.status !== 'declined' && b.status !== 'cancelled')){
      throw new Error('slot-taken');
    }
    const b = DEMO_BOOKINGS.find(x => x.id === bookingId);
    if(b){ b.date = newDate; b.time = newTime; b.slotId = newSlotId; b.startAtUTC = startAtUTC; b.rescheduled = true; }
    if(DEMO_MODE && !ownerSim.isActive()) saveBookingsPreviewToStorage();
    return;
  }
  const meta = slotMetaForBooking(newDate, newTime, sessionType);
  await runTransaction(db, async (tx) => {
    // All reads before any writes — Firestore transactions require it.
    const newSlotRef = doc(db, 'slots', newSlotId);
    const newSlotSnap = await tx.get(newSlotRef);
    const newCount = newSlotSnap.exists() ? (newSlotSnap.data().count || 0) : 0;
    if(newCount >= meta.capacity) throw new Error('slot-taken');
    let oldSlotRef = null, oldSlotSnap = null;
    if(oldSlotId){
      oldSlotRef = doc(db, 'slots', oldSlotId);
      oldSlotSnap = await tx.get(oldSlotRef);
    }
    tx.set(newSlotRef, {
      date: newDate, time: newTime, sessionType, uid: uid || null,
      durationMinutes: meta.durationMinutes, bufferBeforeMin: meta.bufferBeforeMin, bufferAfterMin: meta.bufferAfterMin,
      capacity: meta.capacity, count: newCount + 1, updatedAt: serverTimestamp()
    });
    if(oldSlotSnap && oldSlotSnap.exists()){
      const oldCount = oldSlotSnap.data().count || 1;
      if(oldCount <= 1) tx.delete(oldSlotRef);
      else tx.update(oldSlotRef, { count: oldCount - 1, updatedAt: serverTimestamp() });
    }
    tx.update(doc(db, 'bookings', bookingId), { date: newDate, time: newTime, slotId: newSlotId, startAtUTC, rescheduled: true });
  });
}

function ownerConfirmedRowHtml(b){
  const label = sessionTypeName(b.sessionType);
  const format = (SESSION_TYPES[b.sessionType] && SESSION_TYPES[b.sessionType].format) || 'zoom';
  const formatLabel = format === 'phone' ? 'Phone' : format === 'in-person' ? 'In Person' : 'Zoom';
  return '<div class="portal-request" data-booking-id="' + b.id + '" data-slot-id="' + escapeHtml(b.slotId || '') +
    '" data-uid="' + escapeHtml(b.uid || '') + '" data-session-type="' + escapeHtml(b.sessionType) + '">' +
    '<div style="flex:1;min-width:0">' +
    '<div style="display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap">' +
    '<div><strong>' + escapeHtml(b.name) + '</strong> <span class="admin-status-pill published">Confirmed</span>' +
    (b.rescheduled ? ' <span class="admin-status-pill draft">Rescheduled</span>' : '') +
    '<p>' + escapeHtml(label) + ' · ' + formatLabel + ' · ' + escapeHtml(ownerBookingTimeLine(b)) +
    ' · ' + escapeHtml(b.email) + (b.phone ? ' · ' + escapeHtml(b.phone) : '') + (b.reason ? '<br>“' + escapeHtml(b.reason) + '”' : '') + '</p></div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;flex:0 0 auto">' +
    '<button class="admin-btn-ghost owner-reschedule-toggle" type="button">Reschedule</button>' +
    '<button class="admin-btn-ghost owner-cancel-confirmed" type="button">Cancel</button>' +
    '<button class="admin-btn-ghost" type="button" disabled title="Coming Later">Message Client</button>' +
    '</div></div>' +
    '<div class="owner-reschedule-panel" hidden style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px dashed #c7c7c7">' +
    '<div class="form-field" style="flex:1;min-width:140px"><label>New date</label><input type="date" class="owner-resched-date" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf" /></div>' +
    '<div class="form-field" style="flex:1;min-width:160px"><label>New time</label><select class="owner-resched-time" disabled style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf"><option value="">Choose a date first</option></select></div>' +
    '<button class="admin-btn-ghost owner-resched-save" type="button">Save</button>' +
    '</div></div></div>';
}

async function loadOwnerConfirmed(){
  const container = document.getElementById('ownerConfirmedList');
  if(!container) return;
  container.innerHTML = '<p style="color:#656565">Loading appointments…</p>';
  const today = new Date().toISOString().slice(0, 10);
  if(DEMO_MODE){
    const items = DEMO_BOOKINGS.filter(b => b.status === 'confirmed' && b.date >= today)
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    container.innerHTML = items.length === 0
      ? '<p style="color:#656565">No upcoming confirmed appointments.</p>'
      : items.map(ownerConfirmedRowHtml).join('');
    return;
  }
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', 'confirmed')));
    const items = [];
    snap.forEach(docSnap => {
      const b = docSnap.data();
      if(b.date >= today) items.push({ id: docSnap.id, ...b });
    });
    if(items.length === 0){
      container.innerHTML = '<p style="color:#656565">No upcoming confirmed appointments.</p>';
      return;
    }
    items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    container.innerHTML = items.map(ownerConfirmedRowHtml).join('');
  } catch (err) {
    container.innerHTML = '<p style="color:#656565">Could not load appointments.</p>';
  }
}

document.getElementById('ownerConfirmedList').addEventListener('change', async event => {
  if(!event.target.classList.contains('owner-resched-date')) return;
  const row = event.target.closest('[data-booking-id]');
  const timeSelect = row.querySelector('.owner-resched-time');
  const sType = row.dataset.sessionType;
  await populateTimeSelect(timeSelect, event.target.value, SESSION_TYPES[sType] && SESSION_TYPES[sType].durationMinutes, sType);
});

document.getElementById('ownerConfirmedList').addEventListener('click', async event => {
  const toggleBtn = event.target.closest('.owner-reschedule-toggle');
  const saveBtn = event.target.closest('.owner-resched-save');
  const cancelBtn = event.target.closest('.owner-cancel-confirmed');
  if(!toggleBtn && !saveBtn && !cancelBtn) return;
  const row = event.target.closest('[data-booking-id]');
  if(toggleBtn){
    row.querySelector('.owner-reschedule-panel').hidden = !row.querySelector('.owner-reschedule-panel').hidden;
    return;
  }
  if(cancelBtn){
    if(!confirm('Cancel this confirmed appointment? The client will need a new booking if they want to reschedule.')) return;
    cancelBtn.disabled = true;
    try {
      if(ownerSim.isActive()){
        const b = DEMO_BOOKINGS.find(x => x.id === row.dataset.bookingId);
        if(b) b.status = 'cancelled';
      } else if(DEMO_MODE){
        const b = DEMO_BOOKINGS.find(x => x.id === row.dataset.bookingId);
        if(b) b.status = 'cancelled';
        saveBookingsPreviewToStorage();
      } else {
        await updateDoc(doc(db, 'bookings', row.dataset.bookingId), { status: 'cancelled' });
        // This used to skip releasing the slot entirely — a confirmed
        // appointment cancelled here would permanently block that time
        // for everyone, forever, since availability now reads `slots`
        // (see PROJECT-CONTEXT.md Phase 1 log) instead of re-deriving it
        // from live `bookings` status on every check.
        await releaseSlotOccupancy(row.dataset.slotId);
        logAdminAction('booking-cancel-confirmed', { bookingId: row.dataset.bookingId });
      }
      portalOwnerStatus.textContent = 'Appointment cancelled.';
      loadOwnerConfirmed();
      loadOwnerCancelled();
      renderBookingsOverviewStats();
      renderBookingsToday();
    } catch (err) {
      console.error('[booking] admin cancel-confirmed failed', err);
      portalOwnerStatus.textContent = 'Could not cancel that appointment.';
      cancelBtn.disabled = false;
    }
    return;
  }
  const dateVal = row.querySelector('.owner-resched-date').value;
  const timeVal = row.querySelector('.owner-resched-time').value;
  if(!dateVal || !timeVal){ portalOwnerStatus.textContent = 'Choose a new date and time first.'; return; }
  saveBtn.disabled = true;
  try {
    await rescheduleBooking(
      row.dataset.bookingId, row.dataset.slotId, dateVal, timeVal,
      row.dataset.sessionType, row.dataset.uid || null
    );
    portalOwnerStatus.textContent = 'Appointment rescheduled.';
    loadOwnerConfirmed();
    renderBookingsOverviewStats();
    renderBookingsToday();
  } catch (err) {
    portalOwnerStatus.textContent = err.message === 'slot-taken' ? 'That new time is already booked.' : 'Could not reschedule.';
    saveBtn.disabled = false;
  }
});

function ownerPendingRowHtml(b){
  const label = sessionTypeName(b.sessionType);
  const format = (SESSION_TYPES[b.sessionType] && SESSION_TYPES[b.sessionType].format) || 'zoom';
  const formatLabel = format === 'phone' ? 'Phone' : format === 'in-person' ? 'In Person' : 'Zoom';
  return '<div class="portal-request" data-booking-id="' + b.id + '" data-slot-id="' + escapeHtml(b.slotId || '') + '">' +
    '<div><strong>' + escapeHtml(b.name) + '</strong> <span class="admin-status-pill action">Awaiting Confirmation</span>' +
    '<p>' + escapeHtml(label) + ' · ' + formatLabel + ' · ' + escapeHtml(ownerBookingTimeLine(b)) +
    ' · ' + escapeHtml(b.email) + (b.phone ? ' · ' + escapeHtml(b.phone) : '') + (b.reason ? '<br>“' + escapeHtml(b.reason) + '”' : '') + '</p></div>' +
    '<div class="portal-inline-actions">' +
    '<button class="admin-btn-ghost owner-confirm-booking" type="button">Confirm</button>' +
    '<button class="admin-btn-ghost owner-decline-booking" type="button">Cancel</button>' +
    '<button class="admin-btn-ghost" type="button" disabled title="Coming Later">Message Client</button>' +
    '</div></div>';
}

async function loadOwnerBookings(){
  const container = document.getElementById('ownerBookingsList');
  container.innerHTML = '<p style="color:#d7d7d7">Loading booking requests…</p>';
  if(DEMO_MODE){
    const items = DEMO_BOOKINGS.filter(b => b.status === 'pending').sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    container.innerHTML = items.length === 0
      ? '<p style="color:#d7d7d7">No pending booking requests.</p>'
      : items.map(ownerPendingRowHtml).join('');
    return;
  }
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', 'pending')));
    if(snap.empty){
      container.innerHTML = '<p style="color:#d7d7d7">No pending booking requests.</p>';
      return;
    }
    const items = [];
    snap.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
    items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    container.innerHTML = items.map(ownerPendingRowHtml).join('');
  } catch (err) {
    container.innerHTML = '<p style="color:#d7d7d7">Could not load booking requests.</p>';
  }
}

document.getElementById('ownerBookingsList').addEventListener('click', async event => {
  const confirmBtn = event.target.closest('.owner-confirm-booking');
  const declineBtn = event.target.closest('.owner-decline-booking');
  if(!confirmBtn && !declineBtn) return;
  const row = event.target.closest('[data-booking-id]');
  const bookingId = row.dataset.bookingId;
  const slotId = row.dataset.slotId;
  event.target.disabled = true;
  try {
    if(DEMO_MODE || ownerSim.isActive()){
      const b = DEMO_BOOKINGS.find(x => x.id === bookingId);
      if(confirmBtn){
        if(b){ b.status = 'confirmed'; markBookingPaid(b); }
        portalOwnerStatus.textContent = 'Booking confirmed.';
        loadOwnerConfirmed();
      } else {
        if(b) b.status = 'declined';
        portalOwnerStatus.textContent = 'Booking declined and the time was freed up.';
        loadOwnerCancelled();
      }
      if(DEMO_MODE && !ownerSim.isActive()) saveBookingsPreviewToStorage();
      loadOwnerBookings();
      renderBookingsOverviewStats();
      renderBookingsToday();
      refreshOwnerAlerts();
      return;
    }
    if(confirmBtn){
      await updateDoc(doc(db, 'bookings', bookingId), { status: 'confirmed' });
      logAdminAction('booking-confirm', { bookingId });
      portalOwnerStatus.textContent = 'Booking confirmed.';
      loadOwnerConfirmed();
    } else {
      await updateDoc(doc(db, 'bookings', bookingId), { status: 'declined' });
      await releaseSlotOccupancy(slotId);
      logAdminAction('booking-decline', { bookingId });
      portalOwnerStatus.textContent = 'Booking declined and the time was freed up.';
      loadOwnerCancelled();
    }
    loadOwnerBookings();
    renderBookingsOverviewStats();
    renderBookingsToday();
  } catch (err) {
    console.error('[booking] confirm/decline failed', err);
    portalOwnerStatus.textContent = 'Could not update that booking.';
    event.target.disabled = false;
  }
});

function ownerCompletedRowHtml(b){
  const label = sessionTypeName(b.sessionType);
  return '<div class="portal-request" data-booking-id="' + b.id + '">' +
    '<div><strong>' + escapeHtml(b.name) + '</strong><p>' + escapeHtml(label) + ' · ' + escapeHtml(ownerBookingTimeLine(b)) +
    ' · ' + escapeHtml(b.email) + (b.phone ? ' · ' + escapeHtml(b.phone) : '') + '</p></div>' +
    '<span class="admin-status-pill completed">Completed</span></div>';
}
async function loadOwnerCompleted(){
  const container = document.getElementById('ownerCompletedList');
  if(!container) return;
  container.innerHTML = '<p class="admin-hint">Loading…</p>';
  const today = new Date().toISOString().slice(0, 10);
  if(DEMO_MODE){
    const items = DEMO_BOOKINGS.filter(b => b.status === 'confirmed' && b.date < today)
      .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    container.innerHTML = items.length === 0 ? '<p class="admin-hint">No completed appointments yet.</p>' : items.map(ownerCompletedRowHtml).join('');
    return;
  }
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', 'confirmed')));
    const items = [];
    snap.forEach(docSnap => { const b = docSnap.data(); if(b.date < today) items.push({ id: docSnap.id, ...b }); });
    items.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    container.innerHTML = items.length === 0 ? '<p class="admin-hint">No completed appointments yet.</p>' : items.map(ownerCompletedRowHtml).join('');
  } catch (err) {
    container.innerHTML = '<p class="admin-hint">Could not load completed appointments.</p>';
  }
}

function ownerCancelledRowHtml(b){
  const label = sessionTypeName(b.sessionType);
  const pillLabel = b.status === 'cancelled' ? 'Cancelled' : 'Declined';
  return '<div class="portal-request" data-booking-id="' + b.id + '">' +
    '<div><strong>' + escapeHtml(b.name) + '</strong><p>' + escapeHtml(label) + ' · ' + escapeHtml(ownerBookingTimeLine(b)) +
    ' · ' + escapeHtml(b.email) + '</p></div>' +
    '<span class="admin-status-pill cancelled">' + pillLabel + '</span></div>';
}
async function loadOwnerCancelled(){
  const container = document.getElementById('ownerCancelledList');
  if(!container) return;
  container.innerHTML = '<p class="admin-hint">Loading…</p>';
  if(DEMO_MODE){
    const items = DEMO_BOOKINGS.filter(b => b.status === 'declined' || b.status === 'cancelled')
      .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    container.innerHTML = items.length === 0 ? '<p class="admin-hint">Nothing cancelled or declined.</p>' : items.map(ownerCancelledRowHtml).join('');
    return;
  }
  try {
    const items = [];
    for (const status of ['declined', 'cancelled']) {
      const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', status)));
      snap.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
    }
    items.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    container.innerHTML = items.length === 0 ? '<p class="admin-hint">Nothing cancelled or declined.</p>' : items.map(ownerCancelledRowHtml).join('');
  } catch (err) {
    container.innerHTML = '<p class="admin-hint">Could not load cancelled appointments.</p>';
  }
}

/* ---------------------------------------------------------------
   Bookings Overview — sub-nav, stat tiles, Today's Schedule, and
   Quick Actions. Reuses the same DEMO_BOOKINGS/`bookings` collection
   and SESSION_TYPES/AVAILABILITY_RULES already loaded above — this is
   a read-only summary layer, not a second data source.
   --------------------------------------------------------------- */
async function ownerAllConfirmedBookings(){
  if(DEMO_MODE) return DEMO_BOOKINGS.filter(b => b.status === 'confirmed');
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', 'confirmed')));
    const items = [];
    snap.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
    return items;
  } catch (err) { return []; }
}
async function ownerPendingCount(){
  if(DEMO_MODE) return DEMO_BOOKINGS.filter(b => b.status === 'pending').length;
  try {
    const snap = await getDocs(query(collection(db, 'bookings'), where('status', '==', 'pending')));
    return snap.size;
  } catch (err) { return 0; }
}
async function renderBookingsOverviewStats(){
  const wrap = document.getElementById('bookingsOverviewStats');
  if(!wrap) return;
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const weekAhead = new Date(today.getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const [confirmed, pendingCount] = await Promise.all([ownerAllConfirmedBookings(), ownerPendingCount()]);
  const upcomingWeek = confirmed.filter(b => b.date >= todayStr && b.date <= weekAhead).length;
  wrap.innerHTML =
    '<div class="admin-stat-tile"><span>Upcoming This Week</span><strong>' + upcomingWeek + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Pending Requests</span><strong>' + pendingCount + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Available Slots</span><strong>' + AVAILABILITY_RULES.length + '</strong><em>Weekly windows open</em></div>' +
    '<div class="admin-stat-tile"><span>Booked Sessions</span><strong>' + confirmed.length + '</strong><em>All confirmed, all-time</em></div>';
}
async function renderBookingsToday(){
  const wrap = document.getElementById('bookingsTodayList');
  const previewWrap = document.getElementById('bookingsUpcomingPreview');
  if(!wrap && !previewWrap) return;
  const todayStr = new Date().toISOString().slice(0, 10);
  const confirmed = (await ownerAllConfirmedBookings()).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  if(wrap){
    const todayItems = confirmed.filter(b => b.date === todayStr);
    wrap.innerHTML = todayItems.length === 0
      ? '<p class="admin-hint">Nothing on the calendar for today.</p>'
      : todayItems.map(b => '<div class="admin-teaching-row"><div class="admin-teaching-info"><strong>' + escapeHtml(b.name) +
          '</strong><div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(formatLocalDateTime(b.date, b.time, BUSINESS_TZ)) +
          '</div></div><span class="admin-status-pill published">Confirmed</span></div>').join('');
  }
  if(previewWrap){
    const upcoming = confirmed.filter(b => b.date >= todayStr).slice(0, 5);
    previewWrap.innerHTML = upcoming.length === 0
      ? '<p class="admin-hint">No upcoming confirmed appointments.</p>'
      : upcoming.map(b => '<div class="admin-teaching-row"><div class="admin-teaching-info"><strong>' + escapeHtml(b.name) +
          '</strong><div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(formatLocalDateTime(b.date, b.time, BUSINESS_TZ)) +
          '</div></div><span class="admin-status-pill published">Confirmed</span></div>').join('');
  }
}
document.getElementById('bookingsQuickActions').addEventListener('click', event => {
  const btn = event.target.closest('[data-bookings-quick-action]');
  if(!btn) return;
  const status = document.getElementById('bookingsQuickActionStatus');
  const action = btn.dataset.bookingsQuickAction;
  if(action === 'copy-link'){
    const link = new URL(BASE + 'one-on-one.html', window.location.href).href;
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(link).then(() => { status.textContent = 'Booking link copied — this opens the One-on-One Sessions page.'; })
        .catch(() => { status.textContent = 'Could not copy — the link is: ' + link; });
    } else {
      status.textContent = 'The link is: ' + link;
    }
    return;
  }
  if(action === 'preview-page'){
    window.open(new URL(BASE + 'one-on-one.html', window.location.href).href, '_blank');
    return;
  }
  if(action === 'new-appointment'){
    showBookingsTab('appointments');
    setTimeout(() => { const el = document.getElementById('adminBookName'); if(el) el.focus(); }, 50);
    return;
  }
  if(action === 'reminder'){
    status.textContent = 'Sending reminders isn\'t connected yet — this is coming later.';
    return;
  }
  const tabMap = { availability: 'availability', calendar: 'calendar', blocked: 'blocked', types: 'types', notifications: 'notifications' };
  if(tabMap[action]) showBookingsTab(tabMap[action]);
});

function showBookingsTab(name){
  document.querySelectorAll('#bookingsSubNav .admin-tab').forEach(b => b.classList.toggle('active', b.dataset.bookingsTab === name));
  document.querySelectorAll('[data-bookings-panel]').forEach(p => { p.hidden = p.dataset.bookingsPanel !== name; });
  if(schedSaveBar) schedSaveBar.hidden = !['availability', 'types', 'blocked'].includes(name);
  if(name === 'overview'){ renderBookingsOverviewStats(); renderBookingsToday(); renderBookingsCalendarPreview(); renderBookingsInsights(); }
  if(name === 'calendar') renderBookingsCalendar();
  if(name === 'payments') renderBookingsPayments();
  if(name === 'clients') renderBookingsClients();
  if(name === 'reports') renderBookingsReports();
  if(name === 'policies') renderBookingPolicies();
  if(name === 'lookup') renderBookingsLookup();
}
function bookingsLookupRowHtml(b){
  const statusLabel = b.status === 'confirmed' ? 'Confirmed' : b.status === 'declined' ? 'Declined' : b.status === 'cancelled' ? 'Cancelled' : 'Pending';
  return '<div class="admin-teaching-row" data-booking-view="' + escapeHtml(b.id) + '" style="cursor:pointer"><div class="admin-teaching-info">' +
    '<div class="admin-teaching-title-row"><strong>' + escapeHtml(b.name || 'Guest') + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(b.status === 'confirmed' ? 'confirmed' : b.status === 'cancelled' || b.status === 'declined' ? 'cancelled' : 'pending') + '">' + statusLabel + '</span></div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(formatTeachingDate(b.date)) +
    ' · <span style="font-family:var(--font-mono)">' + escapeHtml(b.confirmationId || '—') + '</span></div>' +
    '<p style="margin:8px 0 0;color:var(--owner-text-muted)">' + escapeHtml(b.email || '') + (b.phone ? ' · ' + escapeHtml(b.phone) : '') + '</p>' +
    '</div></div>';
}
function renderBookingsLookup(){
  const wrap = document.getElementById('bookingsLookupResults');
  if(!wrap) return;
  const q = (document.getElementById('bookingsLookupSearch')?.value || '').trim().toLowerCase();
  if(!q){ wrap.innerHTML = '<p class="admin-hint">Type a name, email, phone, or confirmation ID above to search.</p>'; return; }
  const rows = DEMO_BOOKINGS.filter(b => ((b.name || '') + ' ' + (b.email || '') + ' ' + (b.phone || '') + ' ' + (b.confirmationId || '')).toLowerCase().includes(q))
    .sort((a, b) => new Date(b.bookedAt || 0) - new Date(a.bookedAt || 0));
  wrap.innerHTML = rows.length === 0 ? '<p class="admin-hint">No bookings match that search.</p>' : rows.map(bookingsLookupRowHtml).join('');
}
document.getElementById('bookingsLookupSearch').addEventListener('input', renderBookingsLookup);
document.getElementById('bookingsLookupResults').addEventListener('click', event => {
  const row = event.target.closest('[data-booking-view]');
  if(row) openBookingDetail(row.dataset.bookingView);
});
document.getElementById('bookingsSubNav').addEventListener('click', event => {
  const btn = event.target.closest('.admin-tab');
  if(btn) showBookingsTab(btn.dataset.bookingsTab);
});
/* ---- Payments tab ---- */
function bookingsPaymentRowHtml(b){
  const paymentStatus = bookingPaymentStatus(b);
  const label = paymentStatus === 'paid' ? 'Paid' : paymentStatus === 'refunded' ? 'Refunded' : 'Unpaid';
  return '<div class="admin-teaching-row" data-booking-view="' + escapeHtml(b.id) + '" style="cursor:pointer">' +
    '<div class="admin-teaching-info">' +
    '<div class="admin-teaching-title-row"><strong>$' + (Number(b.amountPaid) || 0).toFixed(2) + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(paymentStatus) + '">' + escapeHtml(label) + '</span></div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(b.name || 'Guest') +
    ' · <span style="font-family:var(--font-mono)">' + escapeHtml(b.confirmationId || '—') + '</span>' +
    (b.transactionId ? ' · <span style="font-family:var(--font-mono)">' + escapeHtml(b.transactionId) + '</span>' : '') + '</div>' +
    '</div></div>';
}
function bookingsPaymentsFilteredList(){
  // Real production bookings live in OWNER_ALL_BOOKINGS_CACHE, not the
  // DEMO_BOOKINGS seed array — same reasoning as renderOwnerTodayView().
  const useSeedArrays = DEMO_MODE || ownerSim.isActive();
  const source = useSeedArrays ? DEMO_BOOKINGS : OWNER_ALL_BOOKINGS_CACHE;
  return source.filter(b => (Number(b.amountPaid) > 0 || b.status === 'pending') && !isStripeTestRecord(b))
    .sort((a, b) => new Date(b.bookedAt || 0) - new Date(a.bookedAt || 0));
}
function renderBookingsPayments(){
  const statsWrap = document.getElementById('bookingsPaymentsStats');
  const listWrap = document.getElementById('bookingsPaymentsList');
  if(!listWrap) return;
  const rows = bookingsPaymentsFilteredList();
  const paid = rows.filter(b => bookingPaymentStatus(b) === 'paid');
  const refunded = rows.filter(b => bookingPaymentStatus(b) === 'refunded');
  const revenue = paid.reduce((sum, b) => sum + (Number(b.amountPaid) || 0), 0);
  if(statsWrap) statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Paid</span><strong>' + paid.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Refunded</span><strong>' + refunded.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  listWrap.innerHTML = rows.length === 0 ? '<p class="admin-hint">No payment activity yet.</p>' : rows.map(bookingsPaymentRowHtml).join('');
}
document.getElementById('bookingsPaymentsList').addEventListener('click', event => {
  const row = event.target.closest('[data-booking-view]');
  if(row) openBookingDetail(row.dataset.bookingView);
});

function applyAppointmentsFilter(filter){
  const sections = { pending: 'pending', upcoming: 'upcoming', completed: 'completed', cancelled: 'cancelled' };
  document.querySelectorAll('[data-appt-section]').forEach(el => {
    const key = el.dataset.apptSection;
    el.hidden = filter !== 'all' && sections[filter] !== key;
  });
}
document.getElementById('bookingsApptFilterTabs').addEventListener('click', event => {
  const btn = event.target.closest('.admin-tab');
  if(!btn) return;
  document.querySelectorAll('#bookingsApptFilterTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  applyAppointmentsFilter(btn.dataset.apptFilter);
});

let bookingsCalendarActiveView = 'week';
async function renderBookingsCalendar(){
  const wrap = document.getElementById('bookingsCalendarView');
  if(!wrap) return;
  const confirmed = await ownerAllConfirmedBookings();
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  let items;
  if(bookingsCalendarActiveView === 'day'){
    items = confirmed.filter(b => b.date === todayStr);
  } else if(bookingsCalendarActiveView === 'week'){
    const dow = today.getDay();
    const start = new Date(today.getTime() - dow * 86400000).toISOString().slice(0, 10);
    const end = new Date(today.getTime() + (6 - dow) * 86400000).toISOString().slice(0, 10);
    items = confirmed.filter(b => b.date >= start && b.date <= end);
  } else {
    const monthKey = todayStr.slice(0, 7);
    items = confirmed.filter(b => b.date.slice(0, 7) === monthKey);
  }
  items = items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  if(items.length === 0){ wrap.innerHTML = '<p class="admin-hint">Nothing confirmed in this view.</p>'; return; }
  const byDate = {};
  items.forEach(b => { (byDate[b.date] = byDate[b.date] || []).push(b); });
  wrap.innerHTML = Object.keys(byDate).sort().map(date => {
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(date + 'T12:00:00'));
    const rows = byDate[date].map(b =>
      '<div class="admin-teaching-row admin-cal-row-confirmed"><div class="admin-teaching-info"><strong>' + escapeHtml(b.name) +
      (b.rescheduled ? ' <span class="admin-status-pill draft">Rescheduled</span>' : '') + '</strong>' +
      '<div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(formatLocalDateTime(b.date, b.time, BUSINESS_TZ)) + '</div></div>' +
      '<span class="admin-status-pill published">Confirmed</span></div>'
    ).join('');
    return '<div style="margin-bottom:14px"><div class="admin-microlabel" style="margin-bottom:6px">' + weekday.toUpperCase() + '</div>' + rows + '</div>';
  }).join('');
}
document.getElementById('bookingsCalendarViewTabs').addEventListener('click', event => {
  const btn = event.target.closest('.admin-tab');
  if(!btn) return;
  document.querySelectorAll('#bookingsCalendarViewTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  bookingsCalendarActiveView = btn.dataset.calView;
  renderBookingsCalendar();
});
async function renderBookingsCalendarPreview(){
  const wrap = document.getElementById('bookingsCalendarPreview');
  if(!wrap) return;
  const confirmed = await ownerAllConfirmedBookings();
  const today = new Date();
  const dow = today.getDay();
  const start = new Date(today.getTime() - dow * 86400000).toISOString().slice(0, 10);
  const end = new Date(today.getTime() + (6 - dow) * 86400000).toISOString().slice(0, 10);
  const items = confirmed.filter(b => b.date >= start && b.date <= end).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 4);
  wrap.innerHTML = items.length === 0
    ? '<p class="admin-hint">No confirmed appointments this week.</p>'
    : items.map(b => '<div class="admin-teaching-row admin-cal-row-confirmed"><div class="admin-teaching-info"><strong>' + escapeHtml(b.name) +
        '</strong><div class="admin-teaching-meta">' + escapeHtml(sessionTypeName(b.sessionType)) + ' · ' + escapeHtml(formatLocalDateTime(b.date, b.time, BUSINESS_TZ)) +
        '</div></div><span class="admin-status-pill published">Confirmed</span></div>').join('');
}
async function renderBookingsInsights(){
  const wrap = document.getElementById('bookingsInsights');
  if(!wrap) return;
  const all = await ownerAllBookingsEverything();
  if(all.length === 0){ wrap.innerHTML = '<p class="admin-hint">Not enough booking activity yet for insights.</p>'; return; }
  const counts = {};
  all.forEach(b => { counts[b.sessionType] = (counts[b.sessionType] || 0) + 1; });
  const topId = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const confirmedCount = all.filter(b => b.status === 'confirmed').length;
  const completionRate = all.length ? Math.round((confirmedCount / all.length) * 100) : 0;
  wrap.innerHTML =
    '<p class="admin-hint" style="margin-bottom:8px">Most requested: <strong style="color:var(--owner-text)">' + escapeHtml(sessionTypeName(topId)) + '</strong></p>' +
    '<p class="admin-hint">' + completionRate + '% of requests have been confirmed (' + confirmedCount + ' of ' + all.length + ').</p>';
}

function renderBookingPolicies(){
  renderPolicyCardInto('bookingsPolicyTermsEmbed', 'terms');
  renderPolicyCardInto('bookingsPolicyNoRefundEmbed', 'noRefund');
}

function renderBookingsNotifications(){
  const n = SCHEDULING_SETTINGS.notifications || {};
  document.getElementById('bookingsNotifyConfirmation').checked = n.confirmation !== false;
  document.getElementById('bookingsNotifyReminder24').checked = n.reminder24 !== false;
  document.getElementById('bookingsNotifyReminder1').checked = n.reminder1 !== false;
  document.getElementById('bookingsNotifyCancellation').checked = n.cancellation !== false;
  document.getElementById('bookingsNotifyReschedule').checked = n.reschedule !== false;
}
document.getElementById('bookingsNotifySaveBtn').addEventListener('click', async () => {
  const status = document.getElementById('bookingsNotifyStatus');
  const notifications = {
    confirmation: document.getElementById('bookingsNotifyConfirmation').checked,
    reminder24: document.getElementById('bookingsNotifyReminder24').checked,
    reminder1: document.getElementById('bookingsNotifyReminder1').checked,
    cancellation: document.getElementById('bookingsNotifyCancellation').checked,
    reschedule: document.getElementById('bookingsNotifyReschedule').checked
  };
  const updated = { ...SCHEDULING_SETTINGS, notifications };
  status.textContent = 'Saving…';
  if(DEMO_MODE){
    SCHEDULING_SETTINGS = updated;
    saveBookingsPreviewToStorage();
  } else {
    try { await setDoc(doc(db, 'schedulingSettings', 'global'), updated); await loadSchedulingConfig(); }
    catch (err) { status.textContent = 'Could not save.'; return; }
  }
  status.textContent = SCHED_SAVE_NOTE;
});

async function ownerAllBookingsEverything(){
  if(DEMO_MODE) return DEMO_BOOKINGS;
  try {
    const snap = await getDocs(collection(db, 'bookings'));
    const items = [];
    snap.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
    return items;
  } catch (err) { return []; }
}
// Mirrors ownerAllBookingsEverything() for the other collection global
// search needs — no existing equivalent for teachingRegistrations.
async function ownerAllRegistrationsEverything(){
  if(DEMO_MODE) return DEMO_TEACHING_REGISTRATIONS;
  try {
    const snap = await getDocs(collection(db, 'teachingRegistrations'));
    const items = [];
    snap.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
    return items;
  } catch (err) { return []; }
}
// Global search (ownerGlobalSearchResults) runs synchronously on every
// keystroke, so it can't await a fresh Firestore fetch each time —
// these two caches are populated once, when the owner's dashboard
// loads (see loadOwnerData()), and searched client-side from there,
// same approach as PRODUCTION_MEMBERS_CACHE. Same caveat as that one:
// only reflects bookings/registrations that existed as of that load,
// not ones created later in the same session.
let OWNER_ALL_BOOKINGS_CACHE = [];
let OWNER_ALL_REGISTRATIONS_CACHE = [];
async function loadOwnerSearchCaches(){
  if(DEMO_MODE) return;
  const [bookings, regs] = await Promise.all([ownerAllBookingsEverything(), ownerAllRegistrationsEverything()]);
  OWNER_ALL_BOOKINGS_CACHE = bookings;
  OWNER_ALL_REGISTRATIONS_CACHE = regs;
}
async function renderBookingsClients(){
  const wrap = document.getElementById('bookingsClientsList');
  if(!wrap) return;
  const all = await ownerAllBookingsEverything();
  const byEmail = {};
  all.forEach(b => {
    if(!b.email) return;
    const key = b.email.toLowerCase();
    if(!byEmail[key]) byEmail[key] = { name: b.name, email: b.email, phone: b.phone, count: 0, lastDate: '' };
    byEmail[key].count += 1;
    if(b.date > byEmail[key].lastDate) byEmail[key].lastDate = b.date;
  });
  const clients = Object.values(byEmail).sort((a, b) => b.count - a.count);
  wrap.innerHTML = clients.length === 0 ? '<p class="admin-hint">No one has booked a session yet.</p>' : clients.map(c =>
    '<div class="admin-teaching-row"><div class="admin-teaching-info"><strong>' + escapeHtml(c.name || 'Unnamed') + '</strong>' +
    '<div class="admin-teaching-meta">' + escapeHtml(c.email) + (c.phone ? ' · ' + escapeHtml(c.phone) : '') + ' · Most recent: ' + escapeHtml(c.lastDate ? formatTeachingDate(c.lastDate) : '—') + '</div></div>' +
    '<span class="admin-status-pill published">' + c.count + (c.count === 1 ? ' Session' : ' Sessions') + '</span></div>'
  ).join('');
}
async function renderBookingsReports(){
  const statsWrap = document.getElementById('bookingsReportsStats');
  const typesWrap = document.getElementById('bookingsReportsTypes');
  if(!statsWrap) return;
  const all = await ownerAllBookingsEverything();
  const total = all.length;
  const confirmed = all.filter(b => b.status === 'confirmed').length;
  const pending = all.filter(b => b.status === 'pending').length;
  const cancelled = all.filter(b => b.status === 'declined' || b.status === 'cancelled').length;
  statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Total Bookings</span><strong>' + total + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Confirmed</span><strong>' + confirmed + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Pending</span><strong>' + pending + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Cancelled / Declined</span><strong>' + cancelled + '</strong></div>';
  const counts = {};
  all.forEach(b => { counts[b.sessionType] = (counts[b.sessionType] || 0) + 1; });
  const rows = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  typesWrap.innerHTML = rows.length === 0 ? '<p class="admin-hint">No bookings yet.</p>' : rows.map(id =>
    '<div class="admin-teaching-row"><div class="admin-teaching-info"><strong>' + escapeHtml(sessionTypeName(id)) + '</strong></div>' +
    '<span class="admin-status-pill published">' + counts[id] + (counts[id] === 1 ? ' Booking' : ' Bookings') + '</span></div>'
  ).join('');
}

function renderBookingsPanels(){
  if(!document.getElementById('bookingsSubNav')) return;
  renderBookingsOverviewStats();
  renderBookingsToday();
  renderBookingsCalendarPreview();
  renderBookingsInsights();
  loadOwnerCompleted();
  loadOwnerCancelled();
  renderBookingsNotifications();
  applyAppointmentsFilter('all');
}

/* ---------------------------------------------------------------
   Admin: block out a date
   --------------------------------------------------------------- */
const blockDateForm = document.getElementById('blockDateForm');
const blockDateInput = document.getElementById('blockDateInput');
const blockDateStatus = document.getElementById('blockDateStatus');
const blockDateSubmitBtn = document.getElementById('blockDateSubmitBtn');
blockDateInput.min = ministryToday();

function blockedDateRowHtml(d){
  const unsaved = !BLOCKED_DATES_LIVE.includes(d);
  return '<div class="portal-row" data-blocked-date="' + escapeHtml(d) + '"><div><strong>' + escapeHtml(d) + '</strong>' +
    (unsaved ? '<small class="sched-unsaved-tag">Not saved yet</small>' : '') + '</div>' +
    '<button class="portal-secondary owner-unblock-date" type="button" style="min-height:32px;padding:0 10px;font-size:9px">Unblock</button></div>';
}
// The list shows the DRAFT (what will be true after Save), so a staged
// block or unblock is visible right away and clearly marked.
function renderBlockedDatesList(){
  const container = document.getElementById('blockedDatesList');
  if(!container) return;
  const today = ministryToday();
  const dates = SCHED_DRAFT.blocks.filter(d => d >= today).sort();
  const removed = BLOCKED_DATES_LIVE.filter(d => d >= today && !SCHED_DRAFT.blocks.includes(d));
  container.innerHTML = (dates.length === 0 ? '<p style="color:#656565">No upcoming dates are blocked.</p>' : dates.map(blockedDateRowHtml).join('')) +
    (removed.length ? '<p class="admin-hint" style="margin-top:8px">Will be unblocked when you save: ' + removed.map(escapeHtml).join(', ') + '</p>' : '');
}
async function loadBlockedDates(opts){
  const container = document.getElementById('blockedDatesList');
  if(!container) return;
  const today = ministryToday();
  if(DEMO_MODE){
    BLOCKED_DATES_LIVE = DEMO_BLOCKED_DATES.filter(d => d >= today).sort();
  } else {
    try {
      const snap = await getDocs(collection(db, 'blockouts'));
      const dates = [];
      snap.forEach(docSnap => { if(docSnap.id >= today) dates.push(docSnap.id); });
      BLOCKED_DATES_LIVE = dates.sort();
    } catch (err) {
      container.innerHTML = '<p style="color:#656565">Could not load blocked dates.</p>';
      return;
    }
  }
  // Never overwrite blocks the owner has staged but not saved.
  if(!schedDirty || (opts && opts.keepDraft === false)) SCHED_DRAFT.blocks = BLOCKED_DATES_LIVE.slice();
  renderBlockedDatesList();
}

blockDateForm.addEventListener('submit', event => {
  event.preventDefault();
  const dateStr = blockDateInput.value;
  if(!dateStr) return;
  if(dateStr < ministryToday()){ blockDateStatus.textContent = 'That date has already passed.'; return; }
  if(!SCHED_DRAFT.blocks.includes(dateStr)) SCHED_DRAFT.blocks.push(dateStr);
  SCHED_DRAFT.blocks.sort();
  blockDateForm.reset();
  renderBlockedDatesList();
  schedMarkDirty();
  blockDateStatus.textContent = 'Blocked in this draft — click Save Changes to apply it. Existing appointments are never changed.';
});

document.getElementById('blockedDatesList').addEventListener('click', event => {
  const btn = event.target.closest('.owner-unblock-date');
  if(!btn) return;
  const row = event.target.closest('[data-blocked-date]');
  const idx = SCHED_DRAFT.blocks.indexOf(row.dataset.blockedDate);
  if(idx !== -1) SCHED_DRAFT.blocks.splice(idx, 1);
  renderBlockedDatesList();
  schedMarkDirty();
  blockDateStatus.textContent = 'Unblocked in this draft — click Save Changes to apply it.';
});

/* ---------------------------------------------------------------
   Bookings → Availability workspace (Calendly-style layout, 2026-11-17)
   A presentation layer over the EXISTING scheduling draft. Every change
   still goes through the original handlers so validation, staging and
   saving are unchanged:
     • weekly hours  → #schedRuleForm submit / .sched-rule-delete
     • special hours → #schedOverrideForm submit / .sched-override-delete
     • block a date  → #blockDateForm submit / .owner-unblock-date
       (staged like everything else; applied on Save)
     • date ranges   → .sched-range-delete
     • save/discard  → #schedSaveAllBtn / #schedDiscardBtn
   Time slots come from computeOpenSlots() — the same function the
   public booking page uses — so they reflect real bookings, holds,
   buffers, capacity, daily limits and the ministry clock for SAVED
   settings. Schedules (when) are separate from session types (what);
   see availabilitySchedules().
   --------------------------------------------------------------- */
(function initAvailabilityWorkspace(){
  const panel = document.querySelector('[data-bookings-panel="availability"]');
  const weekEl = document.getElementById('avlWeek');
  if(!panel || !weekEl || !schedRuleForm) return;
  const $ = id => document.getElementById(id);
  const scheduleSelect = $('avlScheduleSelect');
  const calEl = $('avlCalendar');
  const ruleDay = $('schedRuleDay'), ruleStart = $('schedRuleStart'), ruleEnd = $('schedRuleEnd');
  const ruleCap = $('schedRuleCapacity'), ruleNotes = $('schedRuleNotes');
  const ruleSubmit = $('avlRuleSubmit'), ruleCancel = $('avlRuleCancel'), ruleTitle = $('avlRuleEditorTitle');
  const ovrEditor = $('avlOverrideEditor');
  const ovrDate = $('schedOverrideDate'), ovrStart = $('schedOverrideStart'), ovrEnd = $('schedOverrideEnd');
  const ovrClosed = $('schedOverrideClosed'), ovrNotes = $('schedOverrideNotes');
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const timeLabel = hhmm => minutesToLabel(hhmmToMinutes(hhmm));
  const rangeLabel = w => timeLabel(w.startTime) + ' – ' + timeLabel(w.endTime);
  const longDate = ds => new Date(ds + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const schedules = () => availabilitySchedules(SCHED_DRAFT.settings);
  const scheduleName = id => (schedules().find(x => x.id === id) || { name: 'Main availability' }).name;
  let viewSchedule = DEFAULT_SCHEDULE_ID;
  const today0 = ministryToday();
  let monthStart = new Date(Number(today0.slice(0, 4)), Number(today0.slice(5, 7)) - 1, 1);
  let selected = '';
  let focusDate = '';
  let editingRuleId = null;
  let slotType = '';
  let slotSeq = 0;
  let nameMode = '';

  function dayState(ds){
    if(SCHED_DRAFT.blocks.includes(ds)) return { kind: 'blocked-single', saved: BLOCKED_DATES_LIVE.includes(ds) };
    const range = SCHED_DRAFT.ranges.find(r => ds >= r.startDate && ds <= r.endDate);
    if(range) return { kind: 'blocked-range', range };
    const res = resolveScheduleWindows(ds, viewSchedule, null, SCHED_DRAFT);
    if(res.override) return res.closed ? { kind: 'closed', override: res.override } : { kind: 'special', override: res.override, windows: res.windows };
    return { kind: 'weekly', windows: res.windows };
  }
  function appointmentsOn(ds){
    try { return ownerBookingsSource().filter(b => b.date === ds && (b.status === 'confirmed' || b.status === 'pending')).length; }
    catch (err) { return 0; }
  }

  /* 1 — schedules (when you're available) */
  function renderScheduleSelect(){
    const list = schedules();
    if(!list.some(x => x.id === viewSchedule)) viewSchedule = DEFAULT_SCHEDULE_ID;
    scheduleSelect.innerHTML = list.map(x => {
      const n = Object.keys(SCHED_DRAFT.types).filter(id => scheduleIdOf(SCHED_DRAFT.types[id]) === x.id).length;
      return '<option value="' + escapeHtml(x.id) + '">' + escapeHtml(x.name) + ' — ' + n + ' session type' + (n === 1 ? '' : 's') + '</option>';
    }).join('');
    scheduleSelect.value = viewSchedule;
    $('avlScheduleDelete').disabled = viewSchedule === DEFAULT_SCHEDULE_ID;
    $('avlScheduleDelete').title = viewSchedule === DEFAULT_SCHEDULE_ID ? 'The main schedule can’t be deleted.' : '';
  }
  function ensureScheduleList(){
    if(!Array.isArray(SCHED_DRAFT.settings.schedules) || !SCHED_DRAFT.settings.schedules.some(x => x.id === DEFAULT_SCHEDULE_ID)){
      SCHED_DRAFT.settings.schedules = availabilitySchedules(SCHED_DRAFT.settings).map(x => ({ id: x.id, name: x.name }));
    }
    return SCHED_DRAFT.settings.schedules;
  }
  function openNameRow(mode){
    nameMode = mode;
    $('avlScheduleNameRow').hidden = false;
    $('avlScheduleNameLabel').textContent = mode === 'new' ? 'New schedule name' : 'Rename “' + scheduleName(viewSchedule) + '”';
    $('avlScheduleNameSave').textContent = mode === 'new' ? 'Add Schedule' : 'Save Name';
    $('avlScheduleName').value = mode === 'new' ? '' : scheduleName(viewSchedule);
    $('avlScheduleName').focus();
  }
  function closeNameRow(){ nameMode = ''; $('avlScheduleNameRow').hidden = true; }
  $('avlScheduleNew').addEventListener('click', () => openNameRow('new'));
  $('avlScheduleRename').addEventListener('click', () => openNameRow('rename'));
  $('avlScheduleNameCancel').addEventListener('click', closeNameRow);
  $('avlScheduleName').addEventListener('keydown', e => { if(e.key === 'Enter'){ e.preventDefault(); $('avlScheduleNameSave').click(); } if(e.key === 'Escape') closeNameRow(); });
  $('avlScheduleNameSave').addEventListener('click', () => {
    const name = $('avlScheduleName').value.trim();
    const msg = $('avlScheduleMsg');
    if(!name){ msg.textContent = 'Give the schedule a name.'; return; }
    if(schedules().some(x => x.name.toLowerCase() === name.toLowerCase() && !(nameMode === 'rename' && x.id === viewSchedule))){ msg.textContent = 'You already have a schedule with that name.'; return; }
    const list = ensureScheduleList();
    if(nameMode === 'new'){
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'schedule';
      let id = base, n = 2;
      while(list.some(x => x.id === id) || id === DEFAULT_SCHEDULE_ID) id = base + '-' + (n++);
      list.push({ id, name });
      viewSchedule = id;
      msg.textContent = '“' + name + '” added to this draft. Add its hours, choose the session types that use it, then Save Schedule.';
    } else {
      const item = list.find(x => x.id === viewSchedule);
      if(item) item.name = name;
      msg.textContent = 'Renamed in this draft — click Save Schedule to apply it.';
    }
    closeNameRow();
    schedMarkDirty();
    renderSchedTypesList();
    renderSchedOverridesList();
    refresh();
  });
  $('avlScheduleDelete').addEventListener('click', () => {
    const msg = $('avlScheduleMsg');
    if(viewSchedule === DEFAULT_SCHEDULE_ID) return;
    const users = Object.keys(SCHED_DRAFT.types).filter(id => scheduleIdOf(SCHED_DRAFT.types[id]) === viewSchedule);
    if(users.length){
      msg.textContent = 'Move ' + users.map(id => '“' + (SCHED_DRAFT.types[id].name || id) + '”').join(', ') + ' to another schedule first (step 5 or the Event Types tab).';
      return;
    }
    const gone = viewSchedule, goneName = scheduleName(gone);
    SCHED_DRAFT.settings.schedules = ensureScheduleList().filter(x => x.id !== gone);
    SCHED_DRAFT.rules = SCHED_DRAFT.rules.filter(r => scheduleIdOf(r) !== gone);
    Object.keys(SCHED_DRAFT.overrides).forEach(k => { if(parseOverrideKey(k).scheduleId === gone) delete SCHED_DRAFT.overrides[k]; });
    viewSchedule = DEFAULT_SCHEDULE_ID;
    schedMarkDirty();
    renderSchedRulesList();
    renderSchedOverridesList();
    msg.textContent = '“' + goneName + '” and its hours were removed from this draft — click Save Schedule to apply it.';
    refresh();
  });
  scheduleSelect.addEventListener('change', () => {
    viewSchedule = scheduleSelect.value;
    $('avlScheduleMsg').textContent = '';
    resetRuleEditor();
    ovrEditor.hidden = true;
    refresh();
  });

  /* 2 — weekly hours of the selected schedule */
  function renderWeek(){
    weekEl.innerHTML = DAY_NAMES.map((name, day) => {
      const mine = SCHED_DRAFT.rules.filter(r => r.dayOfWeek === day && scheduleIdOf(r) === viewSchedule)
        .sort((a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime));
      const chips = mine.map(r => {
        const meta = [];
        if((r.capacity || 1) > 1) meta.push('up to ' + r.capacity + ' per time');
        if(r.sessionTypeIds && r.sessionTypeIds.length) meta.push('only ' + sessionTypesAllowedLabel(r.sessionTypeIds));
        if(r.notes) meta.push(r.notes);
        return '<span class="avl-window">' +
          '<button type="button" class="avl-window-edit" data-avl-edit="' + escapeHtml(r.id) + '" aria-label="Edit ' + escapeHtml(name + ' ' + rangeLabel(r)) + '">' +
          escapeHtml(rangeLabel(r)) + (meta.length ? '<small>' + escapeHtml(meta.join(' · ')) + '</small>' : '') + '</button>' +
          '<button type="button" class="avl-window-remove" data-avl-remove="' + escapeHtml(r.id) + '" aria-label="Remove ' + escapeHtml(name + ' ' + rangeLabel(r)) + '">×</button></span>';
      }).join('');
      return '<div class="avl-day" data-avl-day="' + day + '">' +
        '<div class="avl-day-name"><button type="button" class="avl-switch" role="switch" aria-checked="' + (mine.length > 0) + '" data-avl-switch="' + day + '" aria-label="' + name + ' available"></button>' + name + '</div>' +
        '<div class="avl-windows">' + (chips || '<span class="avl-closed">Unavailable</span>') + '</div>' +
        '<button type="button" class="avl-add" data-avl-add="' + day + '" aria-label="Add hours on ' + name + '">+</button></div>';
    }).join('');
  }
  function openRuleEditor(day, rule){
    editingRuleId = rule ? rule.id : null;
    ruleDay.value = String(rule ? rule.dayOfWeek : day);
    ruleStart.value = rule ? rule.startTime : '';
    ruleEnd.value = rule ? rule.endTime : '';
    ruleCap.value = rule ? (rule.capacity || 1) : 1;
    ruleNotes.value = rule ? (rule.notes || '') : '';
    renderSessionTypeCheckboxes('schedRuleTypesCheckboxes', rule ? rule.sessionTypeIds : null);
    ruleTitle.textContent = rule ? 'Edit ' + DAY_NAMES[rule.dayOfWeek] + ' ' + rangeLabel(rule) : 'Add hours for ' + DAY_NAMES[day];
    ruleSubmit.textContent = rule ? 'Update Hours' : 'Add Hours';
    ruleCancel.hidden = !rule;
    $('avlRuleEditor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    ruleStart.focus({ preventScroll: true });
  }
  function resetRuleEditor(){
    editingRuleId = null;
    ruleTitle.textContent = 'Add hours';
    ruleSubmit.textContent = 'Add Hours';
    ruleCancel.hidden = true;
  }
  function removeRule(id){
    const btn = document.querySelector('#schedRulesList [data-rule-id="' + CSS.escape(id) + '"] .sched-rule-delete');
    if(btn) btn.click();
  }
  function switchDayOff(day){
    SCHED_DRAFT.rules = SCHED_DRAFT.rules.filter(r => !(r.dayOfWeek === day && scheduleIdOf(r) === viewSchedule));
    renderSchedRulesList();
    schedMarkDirty();
    $('schedRuleStatus').textContent = DAY_NAMES[day] + ' turned off in this draft — click Save Schedule to apply it.';
  }
  weekEl.addEventListener('click', e => {
    const sw = e.target.closest('[data-avl-switch]');
    const add = e.target.closest('[data-avl-add]');
    const edit = e.target.closest('[data-avl-edit]');
    const rm = e.target.closest('[data-avl-remove]');
    if(sw){
      const day = Number(sw.dataset.avlSwitch);
      if(sw.getAttribute('aria-checked') === 'true') switchDayOff(day);
      else openRuleEditor(day, null);
    } else if(add){
      openRuleEditor(Number(add.dataset.avlAdd), null);
    } else if(edit){
      const r = SCHED_DRAFT.rules.find(x => x.id === edit.dataset.avlEdit);
      if(r) openRuleEditor(r.dayOfWeek, r);
    } else if(rm){
      if(editingRuleId === rm.dataset.avlRemove) resetRuleEditor();
      removeRule(rm.dataset.avlRemove);
    }
  });
  ruleCancel.addEventListener('click', () => { schedRuleForm.reset(); renderSessionTypeCheckboxes('schedRuleTypesCheckboxes'); resetRuleEditor(); });
  // The original submit handler adds the window to the draft; these two
  // listeners (before/after it) put it on the selected schedule and, when
  // editing, retire the block it replaces.
  let rulesBeforeSubmit = 0;
  schedRuleForm.addEventListener('submit', () => { rulesBeforeSubmit = SCHED_DRAFT.rules.length; }, true);
  schedRuleForm.addEventListener('submit', () => {
    const added = SCHED_DRAFT.rules.length > rulesBeforeSubmit;
    if(!added) return;
    SCHED_DRAFT.rules[SCHED_DRAFT.rules.length - 1].scheduleId = viewSchedule;
    if(editingRuleId){
      const idx = SCHED_DRAFT.rules.findIndex(r => r.id === editingRuleId);
      if(idx !== -1) SCHED_DRAFT.rules.splice(idx, 1);
      $('schedRuleStatus').textContent = 'Hours updated in this draft — click Save Schedule to apply them.';
    } else {
      $('schedRuleStatus').textContent = 'Hours added to this draft — click Save Schedule to apply them.';
    }
    renderSchedRulesList();
    resetRuleEditor();
  });

  /* 3 — month calendar */
  function renderCalendar(){
    const y = monthStart.getFullYear(), m = monthStart.getMonth();
    $('avlMonthLabel').textContent = monthStart.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const first = new Date(y, m, 1).getDay();
    const days = new Date(y, m + 1, 0).getDate();
    const today = ministryToday();
    const monthKey = ymd(monthStart).slice(0, 7);
    if(!focusDate || focusDate.slice(0, 7) !== monthKey){
      focusDate = (selected && selected.slice(0, 7) === monthKey) ? selected : (today.slice(0, 7) === monthKey ? today : ymd(new Date(y, m, 1)));
    }
    let html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => '<div class="avl-wd" role="columnheader" aria-label="' + d + '">' + d.slice(0, 2) + '</div>').join('');
    for(let i = 0; i < first; i++) html += '<span class="avl-date is-outside" aria-hidden="true"></span>';
    for(let d = 1; d <= days; d++){
      const ds = ymd(new Date(y, m, d));
      const st = dayState(ds);
      const past = ds < today;
      const cls = ['avl-date'];
      let note;
      if(st.kind === 'blocked-single' || st.kind === 'blocked-range' || st.kind === 'closed'){ cls.push('is-blocked'); note = 'blocked' + (st.kind === 'blocked-single' && !st.saved ? ', not saved yet' : ''); }
      else if(st.kind === 'special'){ cls.push('is-special'); if(st.windows.length) cls.push('has-hours'); note = 'special hours'; }
      else if(st.windows.length){ cls.push('has-hours'); note = 'has hours'; }
      else note = 'no hours';
      if(st.kind === 'blocked-single' && !st.saved) cls.push('is-unsaved');
      if(ds === today) cls.push('is-today');
      html += '<button type="button" class="' + cls.join(' ') + '" data-avl-date="' + ds + '"' + (past ? ' disabled' : '') +
        ' aria-pressed="' + (ds === selected) + '" tabindex="' + (ds === focusDate ? '0' : '-1') + '"' +
        ' aria-label="' + escapeHtml(longDate(ds) + (ds === today ? ' (today)' : '') + ', ' + (past ? 'past' : note)) + '">' + d + '</button>';
    }
    const hadFocus = calEl.contains(document.activeElement);
    calEl.innerHTML = html;
    if(hadFocus){ const f = calEl.querySelector('[data-avl-date="' + focusDate + '"]'); if(f) f.focus(); }
    $('avlPrevMonth').disabled = monthKey <= today.slice(0, 7);
  }
  function moveFocus(ds){
    if(ds < ministryToday()) return;
    const dt = new Date(ds + 'T12:00:00');
    focusDate = ds;
    if(dt.getMonth() !== monthStart.getMonth() || dt.getFullYear() !== monthStart.getFullYear()) monthStart = new Date(dt.getFullYear(), dt.getMonth(), 1);
    renderCalendar();
    const btn = calEl.querySelector('[data-avl-date="' + ds + '"]');
    if(btn) btn.focus();
  }
  calEl.addEventListener('click', e => {
    const b = e.target.closest('[data-avl-date]');
    if(!b || b.disabled) return;
    selectDate(b.dataset.avlDate);
  });
  calEl.addEventListener('keydown', e => {
    const b = e.target.closest('[data-avl-date]');
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if(!b || !(e.key in steps)) return;
    e.preventDefault();
    const dt = new Date(b.dataset.avlDate + 'T12:00:00');
    dt.setDate(dt.getDate() + steps[e.key]);
    moveFocus(ymd(dt));
  });
  $('avlPrevMonth').addEventListener('click', () => { monthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1); focusDate = ''; renderCalendar(); });
  $('avlNextMonth').addEventListener('click', () => { monthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1); focusDate = ''; renderCalendar(); });

  /* 4 — selected date: special hours (this schedule) / block (every schedule) */
  function selectDate(ds){
    selected = ds; focusDate = ds;
    $('avlSelectedMsg').textContent = '';
    ovrEditor.hidden = true;
    renderCalendar();
    renderSelected();
    renderSlots();
  }
  function renderSelected(){
    const actions = $('avlSelectedActions');
    if(!selected){
      $('avlSelectedDate').textContent = 'Choose a date';
      $('avlSelectedStatus').textContent = 'Pick a day on the calendar above.';
      actions.innerHTML = '';
      return;
    }
    const isToday = selected === ministryToday();
    $('avlSelectedDate').textContent = longDate(selected) + (isToday ? ' (today)' : '');
    const st = dayState(selected);
    const btn = (act, label) => '<button type="button" class="admin-btn-ghost" data-avl-act="' + act + '">' + label + '</button>';
    const appts = appointmentsOn(selected);
    const apptNote = appts ? ' ' + appts + ' existing appointment' + (appts === 1 ? ' stays' : 's stay') + ' booked.' : '';
    let status = '', html = '';
    if(st.kind === 'blocked-single'){
      status = '<strong>Blocked' + (st.saved ? '' : ' (not saved yet)') + '.</strong> No new bookings on this date, on any schedule.' + escapeHtml(apptNote);
      html = btn('unblock', 'Unblock Date');
    } else if(st.kind === 'blocked-range'){
      status = '<strong>Blocked</strong> by the date range ' + escapeHtml(st.range.startDate + ' – ' + st.range.endDate) + (st.range.reason ? ' (' + escapeHtml(st.range.reason) + ')' : '') + '.';
      html = btn('remove-range', 'Remove This Range');
    } else if(st.kind === 'closed'){
      status = '<strong>Closed all day</strong> on ' + escapeHtml(scheduleName(viewSchedule)) + ' (special hours).' + (st.override.notes ? ' ' + escapeHtml(st.override.notes) : '');
      html = btn('special', 'Edit Special Hours') + btn('remove-special', 'Remove Special Hours') + btn('block', isToday ? 'Block Rest Of Today' : 'Block This Date');
    } else if(st.kind === 'special'){
      status = '<strong>Special hours:</strong> ' + escapeHtml((st.override.windows || []).map(rangeLabel).join(', ')) + (st.override.notes ? ' · ' + escapeHtml(st.override.notes) : '');
      html = btn('special', 'Edit Special Hours') + btn('remove-special', 'Remove Special Hours') + btn('block', isToday ? 'Block Rest Of Today' : 'Block This Date');
    } else {
      status = st.windows.length
        ? '<strong>Regular hours:</strong> ' + escapeHtml(st.windows.map(rangeLabel).join(', '))
        : 'No regular hours on ' + DAY_NAMES[new Date(selected + 'T12:00:00').getDay()] + 's on this schedule.';
      html = btn('special', 'Set Special Hours') + btn('block', isToday ? 'Block Rest Of Today' : 'Block This Date');
    }
    if(isToday && st.kind !== 'blocked-single') status += (/[.!]$/.test(status.replace(/<[^>]+>/g, '').trim()) ? ' ' : '. ') + 'Times earlier than now are already unavailable.';
    $('avlSelectedStatus').innerHTML = status;
    actions.innerHTML = html;
  }
  function openOverrideEditor(){
    const o = SCHED_DRAFT.overrides[overrideKey(selected, viewSchedule)];
    schedOverrideForm.reset();
    ovrDate.value = selected;
    const w = o && !o.closed && o.windows && o.windows[0];
    ovrStart.value = w ? w.startTime : '';
    ovrEnd.value = w ? w.endTime : '';
    ovrClosed.checked = !!(o && o.closed);
    ovrNotes.value = o ? (o.notes || '') : '';
    renderSessionTypeCheckboxes('schedOverrideTypesCheckboxes', w ? w.sessionTypeIds : null);
    $('schedOverrideStatus').textContent = '';
    ovrEditor.hidden = false;
    ovrStart.focus();
  }
  $('avlOverrideCancel').addEventListener('click', () => { ovrEditor.hidden = true; });
  // The original handler stores special hours under the plain date (the
  // main schedule's key). For another schedule, move them to that
  // schedule's key and put back whatever the main schedule had.
  let ovrSubmitDate = '', ovrMainBefore;
  schedOverrideForm.addEventListener('submit', () => {
    ovrSubmitDate = ovrDate.value;
    ovrMainBefore = SCHED_DRAFT.overrides[ovrSubmitDate];
  }, true);
  schedOverrideForm.addEventListener('submit', () => {
    const date = ovrSubmitDate;
    if(!date || !$('schedOverrideStatus').textContent.startsWith('Added')) return;
    if(viewSchedule !== DEFAULT_SCHEDULE_ID){
      SCHED_DRAFT.overrides[overrideKey(date, viewSchedule)] = SCHED_DRAFT.overrides[date];
      if(ovrMainBefore === undefined) delete SCHED_DRAFT.overrides[date];
      else SCHED_DRAFT.overrides[date] = ovrMainBefore;
      renderSchedOverridesList();
    }
    ovrEditor.hidden = true;
    $('schedOverrideStatus').textContent = '';
    $('avlSelectedMsg').textContent = 'Special hours saved to this draft — click Save Schedule to apply them.';
    selected = date;
    refresh();
  });
  $('avlSelectedActions').addEventListener('click', e => {
    const b = e.target.closest('[data-avl-act]');
    if(!b || !selected) return;
    const msg = $('avlSelectedMsg');
    const act = b.dataset.avlAct;
    if(act === 'special') openOverrideEditor();
    else if(act === 'remove-special'){
      const del = document.querySelector('#schedOverridesList [data-override-date="' + CSS.escape(overrideKey(selected, viewSchedule)) + '"] .sched-override-delete');
      if(del){ del.click(); msg.textContent = 'Special hours removed from this draft — click Save Schedule to apply it.'; }
    } else if(act === 'remove-range'){
      const st = dayState(selected);
      const del = st.range && document.querySelector('#schedRangesList [data-range-id="' + CSS.escape(st.range.id || '') + '"] .sched-range-delete');
      if(del){ del.click(); msg.textContent = 'Date range removed from this draft — click Save Schedule to apply it.'; }
    } else if(act === 'block'){
      const input = document.getElementById('blockDateInput');
      input.min = ministryToday();
      input.value = selected;
      document.getElementById('blockDateForm').requestSubmit();
      const appts = appointmentsOn(selected);
      msg.textContent = (selected === ministryToday() ? 'The rest of today is blocked in this draft' : 'Blocked in this draft') +
        ' — click Save Schedule to apply it.' + (appts ? ' The ' + appts + ' appointment' + (appts === 1 ? '' : 's') + ' already booked on this date will not be changed.' : ' Existing appointments are never changed.');
    } else if(act === 'unblock'){
      const del = document.querySelector('#blockedDatesList [data-blocked-date="' + selected + '"] .owner-unblock-date');
      if(del){ del.click(); msg.textContent = 'Unblocked in this draft — click Save Schedule to apply it.'; }
    }
  });

  /* 5 — which session types use this schedule */
  function renderAssign(){
    const box = $('avlAssignTypes');
    const ids = Object.keys(SCHED_DRAFT.types);
    if(!ids.length){ box.innerHTML = '<p class="avl-closed">No session types yet — add one on the Event Types tab.</p>'; return; }
    box.innerHTML = ids.map(id => {
      const t = SCHED_DRAFT.types[id];
      const on = scheduleIdOf(t) === viewSchedule;
      const elsewhere = on ? '' : ' (now on ' + scheduleName(scheduleIdOf(t)) + ')';
      return '<label class="sched-session-type-option"><input type="checkbox" data-avl-assign="' + escapeHtml(id) + '"' + (on ? ' checked' : '') + ' />' +
        '<span>' + escapeHtml((t.name || id) + (t.active === false ? ' — inactive' : '') + elsewhere) + '</span></label>';
    }).join('');
  }
  $('avlAssignTypes').addEventListener('change', e => {
    const box = e.target.closest('[data-avl-assign]');
    if(!box) return;
    const id = box.dataset.avlAssign;
    const msg = $('avlAssignMsg');
    const t = SCHED_DRAFT.types[id];
    if(box.checked){
      const from = scheduleName(scheduleIdOf(t));
      t.scheduleId = viewSchedule;
      msg.textContent = '“' + (t.name || id) + '” now follows ' + scheduleName(viewSchedule) + ' (was ' + from + ') — click Save Schedule to apply it.';
    } else if(viewSchedule === DEFAULT_SCHEDULE_ID){
      box.checked = true;
      msg.textContent = 'Every session type needs a schedule. To move “' + (t.name || id) + '”, open the schedule it should use and select it there.';
      return;
    } else {
      t.scheduleId = DEFAULT_SCHEDULE_ID;
      msg.textContent = '“' + (t.name || id) + '” moved back to ' + scheduleName(DEFAULT_SCHEDULE_ID) + ' — click Save Schedule to apply it.';
    }
    schedMarkDirty();
    renderSchedTypesList();
    refresh();
  });

  /* 6 — real open times (saved settings) for this schedule's session types */
  function renderSlotTypes(){
    const ids = Object.keys(SESSION_TYPES).filter(id => SESSION_TYPES[id].active !== false && scheduleIdForType(id) === viewSchedule);
    if(!ids.includes(slotType)) slotType = ids[0] || '';
    $('avlSlotTypes').innerHTML = ids.map(id => '<button type="button" class="avl-chip" data-avl-type="' + escapeHtml(id) + '" aria-pressed="' + (id === slotType) + '">' + escapeHtml(SESSION_TYPES[id].name || id) + '</button>').join('');
  }
  $('avlSlotTypes').addEventListener('click', e => {
    const c = e.target.closest('[data-avl-type]');
    if(!c) return;
    slotType = c.dataset.avlType;
    renderSlots();
  });
  async function renderSlots(){
    const wrap = $('avlSlots');
    const note = $('avlSlotsNote');
    renderSlotTypes();
    note.className = 'avl-note' + (schedDirty ? ' is-warn' : '');
    note.textContent = schedDirty
      ? 'Unsaved changes are not included yet — these are the times visitors can book right now. Click Save Schedule to apply your changes.'
      : 'Exactly what visitors see on the booking page — past times, existing bookings, holds, buffers and daily limits are already accounted for.';
    if(!selected){ wrap.innerHTML = '<div class="avl-slots-empty">Select a date to see its open times.</div>'; return; }
    if(!slotType){ wrap.innerHTML = '<div class="avl-slots-empty">No saved, active session type uses this schedule yet. Choose them in step 5, then Save Schedule.</div>'; return; }
    const seq = ++slotSeq;
    wrap.innerHTML = '<div class="avl-slots-empty">Loading available times…</div>';
    let result;
    try { result = await computeOpenSlots(selected, SESSION_TYPES[slotType].durationMinutes, slotType); }
    catch (err) { result = { ok: false, reason: 'We could not load availability. Please refresh or try again.' }; }
    if(seq !== slotSeq) return;
    if(!result.ok){ wrap.innerHTML = '<div class="avl-slots-empty">' + escapeHtml(result.reason) + '</div>'; return; }
    wrap.innerHTML = '<div class="avl-slot-grid">' + result.openStarts.map(m =>
      '<button type="button" class="avl-slot" aria-pressed="false" data-avl-slot="' + m + '">' + escapeHtml(minutesToLabel(m)) + '</button>').join('') + '</div>';
  }
  $('avlSlots').addEventListener('click', e => {
    const sl = e.target.closest('[data-avl-slot]');
    if(!sl) return;
    $('avlSlots').querySelectorAll('[data-avl-slot]').forEach(x => x.setAttribute('aria-pressed', String(x === sl)));
    $('avlSlotsNote').className = 'avl-note';
    $('avlSlotsNote').textContent = 'Visitors can request ' + sl.textContent + ' on ' + longDate(selected) + ' for ' + (SESSION_TYPES[slotType].name || slotType) + '.';
  });

  /* 7 — save / discard, plus a clear "Unsaved changes" signal */
  $('avlSaveBtn').addEventListener('click', () => { if(schedSaveAllBtn) schedSaveAllBtn.click(); });
  $('avlDiscardBtn').addEventListener('click', () => { if(schedDiscardBtn) schedDiscardBtn.click(); resetRuleEditor(); ovrEditor.hidden = true; $('avlSelectedMsg').textContent = ''; $('avlScheduleMsg').textContent = ''; $('avlAssignMsg').textContent = ''; });
  function renderDirty(){
    const el = $('avlDirtyNote');
    const status = schedSaveBarStatus ? schedSaveBarStatus.textContent : '';
    el.classList.toggle('is-dirty', schedDirty);
    el.textContent = schedDirty ? 'Unsaved changes — click Save Schedule to apply them' : (/no changes/i.test(status) ? 'All changes saved.' : status);
    $('avlSaveBtn').disabled = !!(schedSaveAllBtn && schedSaveAllBtn.disabled);
    $('avlDiscardBtn').hidden = !schedDirty;
    document.querySelectorAll('#bookingsSubNav [data-bookings-tab="availability"], #bookingsSubNav [data-bookings-tab="types"], #bookingsSubNav [data-bookings-tab="blocked"]').forEach(tab => {
      tab.classList.toggle('has-unsaved', schedDirty);
      if(schedDirty) tab.setAttribute('title', 'Unsaved changes'); else tab.removeAttribute('title');
    });
  }

  let pending = false;
  function refresh(){
    if(pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      renderScheduleSelect();
      renderWeek();
      renderCalendar();
      renderSelected();
      renderAssign();
      renderSlots();
      renderDirty();
    });
  }
  ['schedRulesList', 'schedOverridesList', 'schedRangesList', 'blockedDatesList', 'schedTypesList'].forEach(id => {
    const el = $(id);
    if(el) new MutationObserver(refresh).observe(el, { childList: true, subtree: true });
  });
  if(schedSaveBar) new MutationObserver(() => { renderDirty(); if(!panel.hidden) refresh(); }).observe(schedSaveBar, { attributes: true, subtree: true, childList: true, characterData: true });
  new MutationObserver(() => { if(!panel.hidden) refresh(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  refresh();
})();
// Phones: the owner tab rows scroll sideways, so keep the chosen tab in view.
document.addEventListener('click', e => {
  const tab = e.target.closest('.portal-view[data-portal-view="owner"] .admin-tab');
  if(tab && tab.parentElement && tab.parentElement.scrollWidth > tab.parentElement.clientWidth){
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
});

/* ---------------------------------------------------------------
   People — one derived profile per person instead of a bare account
   list. Identity resolves the way section 18 of the spec asks: uid
   first when one exists anywhere in their records, normalized email
   otherwise. Never merges two people just because their names match.
   --------------------------------------------------------------- */
function normalizeEmail(email){ return (email || '').trim().toLowerCase(); }
function resolveAllMemberProfiles(){
  const byKey = new Map();
  const upsert = (key, patch) => {
    if(!key) return;
    const existing = byKey.get(key) || { key, uid: null, name: '', email: '', phone: '', role: 'member', state: '', city: '', createdAt: null };
    if(patch.uid) existing.uid = patch.uid;
    if(patch.name && !existing.name) existing.name = patch.name;
    if(patch.email && !existing.email) existing.email = patch.email;
    if(patch.phone && !existing.phone) existing.phone = patch.phone;
    if(patch.role === 'admin') existing.role = 'admin';
    // Location/created date only ever come from DEMO_MEMBERS (the one
    // source that actually models a full member profile) — teaching
    // registrations/bookings/waitlist entries don't carry these, so
    // there's nothing to prefer-if-blank here the way name/email/phone
    // do above.
    if(patch.state !== undefined) existing.state = patch.state;
    if(patch.city !== undefined) existing.city = patch.city;
    if(patch.createdAt !== undefined) existing.createdAt = patch.createdAt;
    byKey.set(key, existing);
  };
  DEMO_MEMBERS.forEach(m => upsert(m.id, { uid: m.id, name: m.name, email: m.email, role: m.role, state: m.state || '', city: m.city || '', createdAt: m.createdAt || null }));
  DEMO_TEACHING_REGISTRATIONS.forEach(r => upsert(r.uid || normalizeEmail(r.email), { uid: r.uid, name: (r.firstName + ' ' + r.lastName).trim(), email: r.email, phone: r.phone }));
  DEMO_BOOKINGS.forEach(b => upsert(b.uid || normalizeEmail(b.email), { uid: b.uid, name: b.name, email: b.email, phone: b.phone }));
  CLASS_WAITLIST.forEach(w => upsert(w.uid || normalizeEmail(w.email), { uid: w.uid, name: w.name, email: w.email, phone: w.phone }));
  return Array.from(byKey.values()).filter(m => m.name || m.email).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
}
function memberRecordsForKey(key){
  const regs = DEMO_TEACHING_REGISTRATIONS.filter(r => (r.uid && r.uid === key) || (!r.uid && normalizeEmail(r.email) === key));
  const bookings = DEMO_BOOKINGS.filter(b => (b.uid && b.uid === key) || (!b.uid && normalizeEmail(b.email) === key));
  return { regs, bookings };
}
function ownerPersonRowHtml(m){
  const { regs, bookings } = memberRecordsForKey(m.key);
  const total = regs.length + bookings.length;
  return '<div class="portal-row" data-person-key="' + escapeHtml(m.key) + '" style="cursor:pointer">' +
    '<div><strong>' + escapeHtml(m.name || m.email) + '</strong><small>' + escapeHtml(m.email) + (m.phone ? ' · ' + escapeHtml(m.phone) : '') + '</small></div>' +
    '<span class="portal-access">' + (m.role === 'admin' ? 'Admin' : total + ' record' + (total === 1 ? '' : 's')) + '</span>' +
    '</div>';
}
// Real registered-member count for the People panel's "Members" stat
// tile — never hardcoded, always derived from the exact same data these
// two render functions already load, and always excluding role:'admin'
// (the owner/ministry account) so it counts ordinary members only,
// matching the "Admin"/"Member" distinction this panel already draws
// per row. Called from both the production and DEMO_MODE paths below.
function setOwnerMemberCount(count){
  const el = document.getElementById('ownerMemberCount');
  if(el) el.textContent = String(count);
}
// Real production user docs, keyed the same way openPersonProfile()
// expects (uid as `key`) — populated by loadOwnerMembers() below.
// Before this existed, the production member row had no data-person-
// key at all, so clicking a real member here did nothing: the row
// looked identical to the DEMO_MODE version but the click handler
// (which reads data-person-key) silently found nothing to open. Found
// while wiring up the new profile photo/nickname/birthday fields,
// which need this same click-through to actually reach a real member.
let PRODUCTION_MEMBERS_CACHE = [];
async function loadOwnerMembers(){
  const container = document.getElementById('ownerMembersList');
  container.innerHTML = '<p style="color:#656565">Loading member accounts…</p>';
  if(DEMO_MODE){
    renderOwnerPeopleList();
    return;
  }
  try {
    const snap = await getDocs(collection(db, 'users'));
    if(snap.empty){
      container.innerHTML = '<p style="color:#656565">No member accounts yet.</p>';
      setOwnerMemberCount(0);
      PRODUCTION_MEMBERS_CACHE = [];
      return;
    }
    const items = [];
    snap.forEach(docSnap => items.push({ key: docSnap.id, uid: docSnap.id, ...docSnap.data() }));
    items.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    PRODUCTION_MEMBERS_CACHE = items;
    container.innerHTML = items.map(u =>
      '<div class="portal-row" data-person-key="' + escapeHtml(u.key) + '" style="cursor:pointer"><div><strong>' + escapeHtml(u.name || u.email) + '</strong><small>' + escapeHtml(u.email) +
      '</small></div><span class="portal-access">' + (u.role === 'admin' ? 'Admin' : 'Member') + '</span></div>'
    ).join('');
    setOwnerMemberCount(items.filter(u => u.role !== 'admin').length);
  } catch (err) {
    container.innerHTML = '<p style="color:#656565">Could not load member accounts.</p>';
  }
}
function renderOwnerPeopleList(){
  const wrap = document.getElementById('ownerMembersList');
  if(!wrap) return;
  const q = (document.getElementById('ownerPeopleSearch')?.value || '').trim().toLowerCase();
  const all = resolveAllMemberProfiles();
  let items = all;
  if(q) items = items.filter(m => (m.name + ' ' + m.email + ' ' + (m.phone || '')).toLowerCase().includes(q));
  wrap.innerHTML = items.length === 0 ? '<p style="color:#656565">No member accounts yet.</p>' : items.map(ownerPersonRowHtml).join('');
  // The count reflects everyone, not just what the search box currently
  // filters down to — a search shouldn't make the total look smaller.
  setOwnerMemberCount(all.filter(m => m.role !== 'admin').length);
}
document.getElementById('ownerPeopleSearch')?.addEventListener('input', renderOwnerPeopleList);
document.getElementById('ownerMembersList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-person-key]');
  if(row) openPersonProfile(row.dataset.personKey);
});
document.getElementById('peopleTabs')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-people-tab]');
  if(!btn) return;
  document.querySelectorAll('#peopleTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-people-tab-panel]').forEach(p => { p.hidden = p.dataset.peopleTabPanel !== btn.dataset.peopleTab; });
  if(btn.dataset.peopleTab === 'analytics') renderLocationAnalytics();
});

/* ---------------------------------------------------------------
   Location Analytics — Owner Portal -> People -> Location Analytics.
   Reads the SAME member profile data every other People view already
   loads (PRODUCTION_MEMBERS_CACHE in production, resolveAllMemberProfiles()
   in DEMO_MODE) — no separate/duplicate query, and nothing here is
   hardcoded; every number is computed live from whatever's actually on
   each member's profile right now. Internal-only: this whole tab lives
   inside the same admin-only Owner Portal every other People data
   already does, and per-member state/city is never rendered anywhere
   a non-admin (or another member) can reach — firestore.rules'
   `users/{userId}` read rule already restricts a doc to its own owner
   or an admin, so this doesn't add a new exposure, it only adds a new
   admin-side view of data that was already admin-only-readable.
   --------------------------------------------------------------- */
let locActiveFilter = 'all';
function locAllMembers(){
  const raw = DEMO_MODE ? resolveAllMemberProfiles() : PRODUCTION_MEMBERS_CACHE;
  return raw.filter(m => m.role !== 'admin');
}
// Handles a Firestore Timestamp, a JS Date, or a plain ISO string —
// same normalization pattern used elsewhere this session (see
// bookingCreatedAtMillis) for the same underlying reason: createdAt
// arrives shaped differently depending on where it was written from.
function locCreatedAtMillis(m){
  const ts = m.createdAt;
  if(!ts) return null;
  if(typeof ts === 'string'){ const t = new Date(ts).getTime(); return isNaN(t) ? null : t; }
  if(ts instanceof Date) return ts.getTime();
  if(typeof ts.toMillis === 'function') return ts.toMillis();
  return null;
}
// A member with no createdAt at all (only possible for an account made
// before this field existed) is excluded from "This Year"/"This Month"
// — not counted in the wrong bucket, just left out of any specific
// time slice — since there's no real basis to place them in one. They
// still count fully under "All Time". This is the honest option the
// instruction asked for over a filter that quietly guesses.
function locFilterMembers(members, filter){
  if(filter === 'all') return members;
  const now = new Date();
  return members.filter(m => {
    const ms = locCreatedAtMillis(m);
    if(ms === null) return false;
    const d = new Date(ms);
    if(filter === 'year') return d.getFullYear() === now.getFullYear();
    if(filter === 'month') return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    return true;
  });
}
function computeLocationAnalytics(members){
  const withLocation = members.filter(m => m.state);
  const stateCounts = new Map();
  const cityCounts = new Map(); // normalized key -> { label, count }
  const regionCounts = new Map();
  withLocation.forEach(m => {
    stateCounts.set(m.state, (stateCounts.get(m.state) || 0) + 1);
    const region = regionForState(m.state);
    if(region) regionCounts.set(region, (regionCounts.get(region) || 0) + 1);
    if(m.city){
      const key = normalizeCityKey(m.city, m.state);
      const existing = cityCounts.get(key);
      if(existing) existing.count++;
      else cityCounts.set(key, { label: cityDisplayLabel(m.city, m.state), count: 1 });
    }
  });
  const byState = Array.from(stateCounts.entries()).map(([state, count]) => ({ state, count })).sort((a, b) => b.count - a.count);
  const byCity = Array.from(cityCounts.values()).sort((a, b) => b.count - a.count);
  const totalWithLocation = withLocation.length;
  const byRegion = LOCATION_REGIONS_ORDER.map(region => {
    const count = regionCounts.get(region) || 0;
    return { region, count, pct: totalWithLocation ? Math.round((count / totalWithLocation) * 100) : 0 };
  });
  return { totalMembers: members.length, statesRepresented: stateCounts.size, citiesRepresented: cityCounts.size, membersWithLocation: totalWithLocation, byState, byCity, byRegion };
}
// Sequential ramp, one hue (the site's existing --gold token), low to
// high — never a rainbow, per the "restrained gold accents" direction
// and standard sequential-data practice.
function locStateIntensityColor(count, maxCount){
  if(!count) return '#15130f';
  const ratio = maxCount > 0 ? count / maxCount : 0;
  const stops = ['#2a2620', '#4a3f26', '#6e5a29', '#99812c', '#c9a227'];
  const idx = Math.min(stops.length - 1, Math.round(ratio * (stops.length - 1)));
  return stops[idx];
}
function renderLocStateGrid(byState){
  const grid = document.getElementById('locStateGrid');
  if(!grid) return;
  const countByState = {};
  byState.forEach(s => { countByState[s.state] = s.count; });
  const maxCount = byState.length ? byState[0].count : 0;
  grid.style.setProperty('--loc-grid-rows', stateGridSpanRows());
  grid.style.setProperty('--loc-grid-cols', stateGridSpanCols());
  grid.innerHTML = Object.keys(STATE_GRID_POSITIONS).map(state => {
    const [row, col] = STATE_GRID_POSITIONS[state];
    const count = countByState[state] || 0;
    return '<div class="loc-state-tile" style="grid-row:' + row + ';grid-column:' + col + ';background:' + locStateIntensityColor(count, maxCount) + '" title="' + escapeHtml(state) + ': ' + count + ' member' + (count === 1 ? '' : 's') + '"><span>' + escapeHtml(stateAbbreviation(state)) + '</span></div>';
  }).join('');
}
function locBarRowHtml(label, count, max){
  return '<div class="loc-bar-row"><span class="loc-bar-label">' + escapeHtml(label) + '</span>' +
    '<span class="loc-bar-track"><span class="loc-bar-fill" style="width:' + Math.max(4, Math.round((count / max) * 100)) + '%"></span></span>' +
    '<strong class="loc-bar-count">' + count + '</strong></div>';
}
function renderLocStateTable(byState){
  const wrap = document.getElementById('locStateTable');
  if(!wrap) return;
  wrap.innerHTML = byState.length === 0 ? '<p class="admin-hint">No location data yet.</p>' : byState.slice(0, 10).map(s => locBarRowHtml(s.state, s.count, byState[0].count)).join('');
}
function renderLocCityTable(byCity){
  const wrap = document.getElementById('locCityTable');
  if(!wrap) return;
  wrap.innerHTML = byCity.length === 0 ? '<p class="admin-hint">No city data yet.</p>' : byCity.slice(0, 10).map(c => locBarRowHtml(c.label, c.count, byCity[0].count)).join('');
}
function renderLocRegionBars(byRegion){
  const wrap = document.getElementById('locRegionBars');
  if(!wrap) return;
  const max = Math.max(1, ...byRegion.map(r => r.count));
  wrap.innerHTML = byRegion.map(r =>
    '<div class="loc-bar-row"><span class="loc-bar-label">' + escapeHtml(r.region) + '</span>' +
    '<span class="loc-bar-track"><span class="loc-bar-fill" style="width:' + Math.max(4, Math.round((r.count / max) * 100)) + '%"></span></span>' +
    '<strong class="loc-bar-count">' + r.count + ' <span class="loc-bar-pct">(' + r.pct + '%)</span></strong></div>'
  ).join('');
}
// Presents concentrations only — deliberately no "you should hold an
// event in X" logic or scoring, per instruction: this is data for the
// owner to interpret, not a conclusion the data doesn't support.
function renderLocEventInsights(byCity){
  const wrap = document.getElementById('locEventInsights');
  if(!wrap) return;
  if(byCity.length === 0){ wrap.innerHTML = '<p class="admin-hint">Not enough location data yet to show concentrations.</p>'; return; }
  const ordinals = ['Largest Community Concentration', 'Second-Largest Concentration', 'Third-Largest Concentration'];
  wrap.innerHTML = '<div class="loc-insight-row">' + byCity.slice(0, 3).map((c, i) =>
    '<div class="loc-insight-card"><span class="admin-microlabel">' + escapeHtml(c.label) + '</span><strong>' + c.count + ' member' + (c.count === 1 ? '' : 's') + '</strong><span class="loc-insight-note">' + ordinals[i] + '</span></div>'
  ).join('') + '</div>';
}
function renderLocationAnalytics(){
  const members = locFilterMembers(locAllMembers(), locActiveFilter);
  const data = computeLocationAnalytics(members);
  const stats = document.getElementById('locOverviewStats');
  if(stats) stats.innerHTML =
    '<div class="admin-stat-tile"><span>Total Members</span><strong>' + data.totalMembers + '</strong></div>' +
    '<div class="admin-stat-tile"><span>States Represented</span><strong>' + data.statesRepresented + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Cities Represented</span><strong>' + data.citiesRepresented + '</strong></div>' +
    '<div class="admin-stat-tile"><span>With Location Data</span><strong>' + data.membersWithLocation + ' / ' + data.totalMembers + '</strong></div>';
  renderLocStateGrid(data.byState);
  renderLocStateTable(data.byState);
  renderLocCityTable(data.byCity);
  renderLocRegionBars(data.byRegion);
  renderLocEventInsights(data.byCity);
}
document.getElementById('locFilterTabs')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-loc-filter]');
  if(!btn) return;
  document.querySelectorAll('#locFilterTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  locActiveFilter = btn.dataset.locFilter;
  renderLocationAnalytics();
});

/* ---------------------------------------------------------------
   People profile drawer — Overview / Classes / Sessions / Payments /
   Activity / Notes. Activity is a unified but privacy-aware timeline:
   a prayer request shows only as "Prayer Request Submitted" — its
   content stays behind the real Prayer Requests area (section 17).
   --------------------------------------------------------------- */
const PERSON_NOTES_KEY = 'ua_preview_person_notes_v1';
let PERSON_NOTES = {};
(function loadPersonNotes(){
  try { const raw = localStorage.getItem(PERSON_NOTES_KEY); if(raw) PERSON_NOTES = JSON.parse(raw); } catch (err) { /* keep defaults */ }
})();
function savePersonNotes(){
  try { localStorage.setItem(PERSON_NOTES_KEY, JSON.stringify(PERSON_NOTES)); } catch (err) { /* ignore */ }
}
// Normalizes a Firestore Timestamp/Date/ISO-string into the plain ISO
// string every existing consumer here (classRegRowHtml,
// bookingsLookupRowHtml, personActivityTimeline's own `new Date(e.at)`)
// already expects, since those were all written against DEMO_MODE's
// plain-string sample data. Doing this once at the fetch boundary below
// means none of them needed to change to accept real production data.
function toIsoStringSafe(ts){
  if(!ts) return null;
  if(typeof ts === 'string') return ts;
  if(ts instanceof Date) return ts.toISOString();
  if(typeof ts.toDate === 'function') return ts.toDate().toISOString();
  return null;
}
// The production half of Section 25.2's "known gap" — fetches one
// specific member's real class registrations and bookings by uid, for
// the Classes/Sessions/Payments/Activity tabs in their People profile
// drawer. isAdmin() already permits this per firestore.rules (verified
// before writing this, not assumed) — no rule change needed.
async function fetchPersonRecordsForKey(key){
  try {
    const [regsSnap, bookingsSnap] = await Promise.all([
      getDocs(query(collection(db, 'teachingRegistrations'), where('uid', '==', key))),
      getDocs(query(collection(db, 'bookings'), where('uid', '==', key)))
    ]);
    const regs = [];
    regsSnap.forEach(d => {
      const data = d.data();
      regs.push({ id: d.id, ...data, registeredAt: toIsoStringSafe(data.registeredAt || data.createdAt) });
    });
    const bookings = [];
    bookingsSnap.forEach(d => {
      const data = d.data();
      bookings.push({ id: d.id, ...data, bookedAt: toIsoStringSafe(data.bookedAt || data.createdAt) });
    });
    return { regs, bookings };
  } catch (err) {
    console.error('[people] fetchPersonRecordsForKey failed', err);
    return { regs: [], bookings: [] };
  }
}
function personActivityTimeline(key, profile, preloadedRecords){
  const events = [];
  const { regs, bookings } = preloadedRecords || memberRecordsForKey(key);
  regs.forEach(r => {
    events.push({ at: r.registeredAt, label: 'Registered for ' + (r.teachingTitle || 'a class'), meta: r.confirmationId });
    if(Number(r.amountPaid) > 0) events.push({ at: r.registeredAt, label: 'Paid $' + Number(r.amountPaid).toFixed(2) + ' for ' + (r.teachingTitle || 'a class'), meta: r.confirmationId });
    if(r.status === 'cancelled') events.push({ at: r.registeredAt, label: 'Cancelled registration for ' + (r.teachingTitle || 'a class'), meta: r.confirmationId });
  });
  bookings.forEach(b => {
    events.push({ at: b.bookedAt, label: 'Booked ' + sessionTypeName(b.sessionType), meta: b.confirmationId });
    if(Number(b.amountPaid) > 0) events.push({ at: b.bookedAt, label: 'Paid $' + Number(b.amountPaid).toFixed(2) + ' for ' + sessionTypeName(b.sessionType), meta: b.confirmationId });
  });
  const emailLower = normalizeEmail(profile.email);
  if(emailLower){
    PRAYER_REQUESTS.filter(p => normalizeEmail(p.email) === emailLower).forEach(p => events.push({ at: p.createdAt, label: 'Prayer Request Submitted', meta: null }));
    TESTIMONIALS.filter(t => normalizeEmail(t.email) === emailLower).forEach(t => events.push({ at: t.createdAt, label: 'Testimony Submitted', meta: null }));
    CLASS_REVIEWS.filter(c => normalizeEmail(c.email) === emailLower).forEach(c => events.push({ at: c.createdAt, label: 'Class Review Submitted', meta: null }));
  }
  return events.filter(e => e.at).sort((a, b) => new Date(b.at) - new Date(a.at));
}
// Fills the Classes/Sessions/Payments/Activity tabs from whatever
// records were resolved (demo array lookup or a real production
// fetch — see openPersonProfile). Split out so both paths render
// identically instead of duplicating this block.
function renderPersonRecordsTabs(key, profile, regs, bookings){
  const revenue = [...regs, ...bookings].reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  document.getElementById('personProfileStats').innerHTML =
    '<div class="admin-stat-tile"><span>Classes</span><strong>' + regs.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Sessions</span><strong>' + bookings.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Total Paid</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  document.getElementById('personProfileClasses').innerHTML = regs.length === 0 ? '<p style="color:var(--owner-text-faint)">No class registrations.</p>' : regs.map(classRegRowHtml).join('');
  document.getElementById('personProfileSessions').innerHTML = bookings.length === 0 ? '<p style="color:var(--owner-text-faint)">No sessions booked.</p>' : bookings.map(bookingsLookupRowHtml).join('');
  const paid = [...regs, ...bookings].filter(r => Number(r.amountPaid) > 0);
  document.getElementById('personProfilePayments').innerHTML = paid.length === 0 ? '<p style="color:var(--owner-text-faint)">No payments yet.</p>' :
    paid.map(r => '<div class="portal-row"><div><strong>$' + Number(r.amountPaid).toFixed(2) + '</strong><small>' + escapeHtml(r.teachingTitle || sessionTypeName(r.sessionType)) + ' · ' + escapeHtml(r.confirmationId || '') + '</small></div></div>').join('');
  const timeline = personActivityTimeline(key, profile, { regs, bookings });
  document.getElementById('personProfileActivity').innerHTML = timeline.length === 0 ? '<p style="color:var(--owner-text-faint)">No activity yet.</p>' :
    timeline.map(e => '<div class="portal-row"><div><strong>' + escapeHtml(e.label) + '</strong><small>' + escapeHtml(shortDate(e.at)) + (e.meta ? ' · ' + escapeHtml(e.meta) : '') + '</small></div></div>').join('');
}
let personProfileKey = null;
async function openPersonProfile(key){
  // DEMO_MODE simulates against the sample data set; production reads
  // the real user docs loadOwnerMembers() just fetched (see the cache's
  // own comment for why this branch had to exist at all).
  const profile = DEMO_MODE ? resolveAllMemberProfiles().find(m => m.key === key) : PRODUCTION_MEMBERS_CACHE.find(m => m.key === key);
  if(!profile) return;
  personProfileKey = key;
  document.getElementById('personProfileTitle').textContent = profile.name || profile.email;
  document.getElementById('personProfileMeta').textContent = profile.email + (profile.phone ? ' · ' + profile.phone : '') + (profile.role === 'admin' ? ' · Admin' : ' · Member');
  const photoEl = document.getElementById('personProfilePhoto');
  const detailsEl = document.getElementById('personProfileDetails');
  if(photoEl){
    if(profile.photoURL){ photoEl.style.backgroundImage = "url('" + profile.photoURL.replace(/'/g, '%27') + "')"; photoEl.textContent = ''; }
    else { photoEl.style.backgroundImage = ''; photoEl.textContent = (profile.nickname || profile.name || profile.email || '?').trim().charAt(0).toUpperCase(); }
  }
  if(detailsEl){
    const lines = [];
    if(profile.nickname) lines.push('Goes by <strong>' + escapeHtml(profile.nickname) + '</strong>');
    if(profile.birthday) lines.push('Birthday <strong>' + escapeHtml(formatTeachingDate ? formatTeachingDate(profile.birthday) : profile.birthday) + '</strong>');
    detailsEl.innerHTML = lines.length ? lines.map(l => '<div>' + l + '</div>').join('') : '<div style="font-style:italic">No nickname or birthday on file.</div>';
  }
  document.getElementById('personProfileNotes').value = PERSON_NOTES[key] || '';
  document.getElementById('personProfileNotesStatus').textContent = '';
  document.querySelectorAll('#personProfileTabs .admin-tab').forEach(b => b.classList.toggle('active', b.dataset.personTab === 'overview'));
  document.querySelectorAll('[data-person-panel]').forEach(p => { p.hidden = p.dataset.personPanel !== 'overview'; });
  if(DEMO_MODE){
    const { regs, bookings } = memberRecordsForKey(key);
    renderPersonRecordsTabs(key, profile, regs, bookings);
    document.getElementById('personProfileDialog').showModal();
    return;
  }
  // Real per-member query — this is what was missing before (see
  // Section 25.2): Classes/Sessions/Payments/Activity now show this
  // specific person's actual history instead of always reading empty.
  // The dialog opens right away with a loading state rather than
  // waiting on the fetch, and personProfileKey is re-checked after it
  // resolves so a slower response can't land on a different (by-then-
  // reopened) profile if the owner clicks to someone else while it's
  // still in flight.
  const loadingHtml = '<p style="color:var(--owner-text-faint)">Loading…</p>';
  document.getElementById('personProfileClasses').innerHTML = loadingHtml;
  document.getElementById('personProfileSessions').innerHTML = loadingHtml;
  document.getElementById('personProfilePayments').innerHTML = loadingHtml;
  document.getElementById('personProfileActivity').innerHTML = loadingHtml;
  document.getElementById('personProfileStats').innerHTML = '';
  document.getElementById('personProfileDialog').showModal();
  const { regs, bookings } = await fetchPersonRecordsForKey(key);
  if(personProfileKey !== key) return;
  renderPersonRecordsTabs(key, profile, regs, bookings);
}
document.getElementById('personProfileTabs').addEventListener('click', event => {
  const btn = event.target.closest('[data-person-tab]');
  if(!btn) return;
  document.querySelectorAll('#personProfileTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-person-panel]').forEach(p => { p.hidden = p.dataset.personPanel !== btn.dataset.personTab; });
});
document.getElementById('closePersonProfile').addEventListener('click', () => document.getElementById('personProfileDialog').close());
document.getElementById('personProfileDialog').addEventListener('click', event => {
  if(event.target.id === 'personProfileDialog') document.getElementById('personProfileDialog').close();
});
document.getElementById('personProfileClasses').addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});
document.getElementById('personProfileSessions').addEventListener('click', event => {
  const row = event.target.closest('[data-booking-view]');
  if(row) openBookingDetail(row.dataset.bookingView);
});
document.getElementById('personProfileSaveNotesBtn').addEventListener('click', () => {
  if(!personProfileKey) return;
  PERSON_NOTES[personProfileKey] = document.getElementById('personProfileNotes').value.trim();
  savePersonNotes();
  document.getElementById('personProfileNotesStatus').textContent = 'Saved.';
});

/* ---------------------------------------------------------------
   Owner: Learning Paths management — kept deliberately simple
   (create, assign/remove classes, delete) per the "simple interface"
   rule; no manual reordering yet, classes display in stored order.
   --------------------------------------------------------------- */
function pathAvailableClasses(){
  return Object.values(TEACHINGS).filter(t => !t.archived && t.status !== 'draft').sort((a, b) => (a.title || '').localeCompare(b.title || ''));
}
function ownerLearningPathRowHtml(p){
  const classes = pathAvailableClasses();
  const checks = classes.map(t =>
    '<label class="admin-checkbox-field" style="display:block;margin:4px 0"><input type="checkbox" class="path-class-check" data-path-id="' + escapeHtml(p.id) + '" data-class-id="' + escapeHtml(t.id) + '"' +
    (p.classIds.includes(t.id) ? ' checked' : '') + ' /> ' + escapeHtml(t.title) + '</label>'
  ).join('');
  return '<div class="detail-section" data-path-id="' + escapeHtml(p.id) + '" style="padding:16px 0">' +
    '<div class="detail-section-title-row"><div class="detail-section-title">' + escapeHtml(p.title) + ' · ' + p.classIds.length + ' Classes</div>' +
    '<button type="button" class="admin-btn-ghost path-delete">Delete Path</button></div>' +
    (p.description ? '<p class="admin-hint" style="margin-bottom:10px">' + escapeHtml(p.description) + '</p>' : '') +
    '<div class="admin-microlabel" style="margin-bottom:6px">Classes In This Path</div>' + checks +
    '</div>';
}
function renderOwnerLearningPaths(){
  const wrap = document.getElementById('ownerLearningPathsList');
  if(!wrap) return;
  wrap.innerHTML = LEARNING_PATHS.length === 0 ? '<p style="color:var(--owner-text-faint)">No learning paths yet.</p>' : LEARNING_PATHS.map(ownerLearningPathRowHtml).join('');
}
document.getElementById('pathNewBtn').addEventListener('click', () => {
  const title = document.getElementById('pathNewTitle').value.trim();
  if(!title) return;
  LEARNING_PATHS.push({ id: 'path-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title, description: '', classIds: [] });
  saveLearningPaths();
  document.getElementById('pathNewTitle').value = '';
  renderOwnerLearningPaths();
});
document.getElementById('ownerLearningPathsList').addEventListener('change', event => {
  const check = event.target.closest('.path-class-check');
  if(!check) return;
  const path = LEARNING_PATHS.find(p => p.id === check.dataset.pathId);
  if(!path) return;
  if(check.checked){ if(!path.classIds.includes(check.dataset.classId)) path.classIds.push(check.dataset.classId); }
  else path.classIds = path.classIds.filter(id => id !== check.dataset.classId);
  saveLearningPaths();
  renderOwnerLearningPaths();
});
document.getElementById('ownerLearningPathsList').addEventListener('click', event => {
  const btn = event.target.closest('.path-delete');
  if(!btn) return;
  const row = event.target.closest('[data-path-id]');
  LEARNING_PATHS = LEARNING_PATHS.filter(p => p.id !== row.dataset.pathId);
  saveLearningPaths();
  renderOwnerLearningPaths();
});

/* ---------------------------------------------------------------
   Teaching registration — public. Mirrors the one-on-one booking
   dialog's pattern exactly: the registration itself is written for
   real right now (pending payment), and only the payment step is a
   visual demonstration until a real processor is connected.
   --------------------------------------------------------------- */
async function createTeachingRegistration({ teachingId, firstName, lastName, email, phone, uid, smsConsent, discount }){
  const t = TEACHINGS[teachingId] || {};
  const confirmationId = generateConfirmationId(classConfirmationPrefix(t));
  const data = {
    teachingId, teachingTitle: t.title || '', teachingDate: t.date || '',
    firstName, lastName, email, phone, status: 'pending_payment', uid: uid || null,
    attendanceStatus: 'not-marked', amountPaid: 0, notes: '', confirmationId, smsConsent: !!smsConsent, ...(discount || {})
  };
  if(DEMO_MODE){
    const registeredAt = new Date().toISOString();
    const notificationLog = buildInitialNotificationLog(smsConsent);
    const record = { id: 'demo-reg-' + (++DEMO_TEACHING_REG_SEQ), ...data, registeredAt, notificationLog };
    DEMO_TEACHING_REGISTRATIONS.push(record);
    saveTeachingRegistrationsToStorage();
    renderClassRegistrationsPanel();
    // Demo registrations stay pending until the demo owner confirms
    // them. This mirrors production's registration-vs-access boundary
    // without writing a separate Firestore enrollment in preview mode.
    pushMemberNotification(uid, 'registration-received', 'Registration Received', (t.title || 'Class') + ' — payment or owner approval is still pending.');
    const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(registeredAt));
    DEMO_NOTIFICATIONS.unshift({
      id: 'n' + (++DEMO_NOTIF_SEQ), read: false, title: 'New Class Registration',
      detail: (firstName + ' ' + (lastName ? lastName.charAt(0) + '.' : '')).trim() + ' — ' + (t.title || 'Class') +
        (t.date ? ', ' + formatTeachingDate(t.date) : '') + (t.startTime ? ' · ' + formatTeachingTime(t.startTime, t.timeZone) : '') +
        '. Registered at ' + timeLabel + ' ET. Confirmation: ' + confirmationId
    });
    renderOwnerNotifications();
    return record;
  }
  const ref = doc(collection(db, 'teachingRegistrations'));
  await setDoc(ref, {
    ...data,
    paymentStatus: 'pending',
    accessGranted: false,
    registeredAt: serverTimestamp()
  });
  // Do not create classEnrollments here. This browser has not verified a
  // payment, and granting enrollment before verification would expose
  // private classroom materials. The owner/payment-confirmation workflow
  // creates that access record later.
  const record = {
    id: ref.id,
    ...data,
    paymentStatus: 'pending',
    accessGranted: false,
    registeredAt: new Date().toISOString()
  };
  MEMBER_OWN_TEACHING_REGISTRATIONS.unshift(record);
  if(typeof renderMemberClassesList === 'function') renderMemberClassesList();
  if(typeof renderMemberDashboardPanels === 'function') renderMemberDashboardPanels();
  if(typeof renderMemberPurchases === 'function') renderMemberPurchases();
  return record;
}

async function fetchTeachingRegistrations(teachingId){
  if(DEMO_MODE) return DEMO_TEACHING_REGISTRATIONS.filter(r => r.teachingId === teachingId);
  try {
    const snap = await getDocs(query(collection(db, 'teachingRegistrations'), where('teachingId', '==', teachingId)));
    const rows = [];
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
    return rows;
  } catch (err) { return []; }
}

const teachingRegisterDialog = document.getElementById('teachingRegisterDialog');
const teachingRegisterForm = document.getElementById('teachingRegisterForm');
const teachingRegisterStatus = document.getElementById('teachingRegisterStatus');
const teachingRegisterSubmitBtn = document.getElementById('teachingRegisterSubmitBtn');

// Classes require a signed-in account before completing registration
// (member notes/resources access depends on it) — one-on-ones now do
// too, per ministry policy (see requireAccountForBooking()/
// resumePendingBooking() near the booking wizard's session step, the
// same pattern as this function). Stashes intent, shows Sign In / Create
// Account, and resumePendingTeachingRegistration() continues straight
// into registration the moment auth succeeds.
let pendingTeachingRegisterId = null;
function requireAccountForTeachingRegister(teachingId){
  pendingTeachingRegisterId = teachingId;
  showAuthPanel('signin');
  showPortalView('prospect');
  const title = memberPortalDialog.querySelector('#memberPortalTitle');
  if(title) title.textContent = 'Sign in to register for this class.';
  memberPortalDialog.showModal();
}
function resumePendingTeachingRegistration(){
  if(!pendingTeachingRegisterId) return;
  const id = pendingTeachingRegisterId;
  pendingTeachingRegisterId = null;
  memberPortalDialog.close();
  openTeachingRegister(id);
}
function renderTeachingRegistrationOrderSummary(){
  const wrap = document.getElementById('teachingRegisterOrderSummary');
  if(!wrap) return;
  const teachingId = teachingRegisterForm.dataset.teachingId;
  const t = TEACHINGS[teachingId];
  if(!t) return;
  const price = Number(t.price) || 0;
  const pricing = siteManagement ? siteManagement.pricing('teaching', price) : { total: price };
  const discountRow = siteManagement ? siteManagement.discountSummaryHtml('teaching', price) : '';
  wrap.innerHTML =
    '<div class="checkout-order-row"><span>' + escapeHtml(t.title || 'Teaching') + '</span><span>' + (price ? '$' + price.toFixed(2) : 'Free') + '</span></div>' +
    discountRow +
    '<div class="checkout-order-total"><span>Total</span><span>' + (pricing.total ? '$' + pricing.total.toFixed(2) : '$0.00') + '</span></div>';
}
// Schedule wording for a teaching (class: date + time; series: sessions
// + next date; group: recurrence + next meeting).
function teachingScheduleSummary(t){
  const kind = TeachingCore.teachingKind(t);
  const sessions = TeachingCore.teachingSessions(t, { horizonEnd: TeachingCore.addDays(new Date().toISOString().slice(0, 10), 400) });
  const { next } = TeachingCore.splitSessions(sessions, Date.now());
  const when = s => formatTeachingDate(s.date) + ' · ' + formatTeachingTime(s.startTime, t.timeZone);
  if(kind === 'class') return [t.date ? formatTeachingDate(t.date) : '', t.startTime ? formatTeachingTime(t.startTime, t.timeZone) : ''].filter(Boolean);
  if(kind === 'series') return [sessions.filter(s => s.status !== 'cancelled').length + ' sessions', next ? 'Next: ' + when(next) : 'Series complete'];
  return [teachingRecurrenceLabel(t), next ? 'Next: ' + when(next) : 'No upcoming meetings'];
}
function teachingRecurrenceLabel(t){
  const r = t.recurrence || {};
  if(!r.frequency || r.frequency === 'custom') return 'Meets on scheduled dates';
  const start = TeachingCore.parseYmd(r.startDate);
  const day = start === null ? '' : new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(start));
  const time = r.startTime ? ' · ' + formatTeachingTime(r.startTime, t.timeZone) : '';
  if(r.frequency === 'weekly') return 'Every ' + day + time;
  if(r.frequency === 'biweekly') return 'Every other ' + day + time;
  if(r.monthlyMode === 'date') return 'Monthly on day ' + new Date(start).getUTCDate() + time;
  const nth = Math.ceil(new Date(start).getUTCDate() / 7);
  return 'Every ' + (nth >= 5 ? 'last' : ['', '1st', '2nd', '3rd', '4th'][nth]) + ' ' + day + time;
}
// Free classes, series and study groups: the trusted joinTeaching server
// function decides (preview mode simulates the same rules locally).
async function joinTeachingFor({ teachingId, firstName, lastName, email, phone, smsConsent }){
  const t = TEACHINGS[teachingId];
  if(!t || !currentUser) throw new Error('Please sign in to register.');
  if(!DEMO_MODE){
    try {
      const res = await httpsCallable(getFunctions(fbApp), 'joinTeaching')({ teachingId, firstName, lastName, email, phone, smsConsent });
      await Promise.all([loadMemberOwnTeachingRegistrations(), loadMemberOwnEnrollments()]);
      return res.data;
    } catch (err) {
      throw new Error((err && err.message ? err.message.replace(/^.*?:\s*/, '') : '') || 'Could not complete your registration. Please try again.');
    }
  }
  const existing = DEMO_TEACHING_REGISTRATIONS.find(r => r.teachingId === teachingId && r.uid === currentUser.uid && !TEACHING_INACTIVE_REG.includes(r.status));
  if(existing) return { status: existing.status, confirmationId: existing.confirmationId, existing: true };
  const policy = TeachingCore.teachingPolicy(t);
  const state = TeachingCore.registrationState(t, { now: Date.now(), enrolledCount: teachingEnrolledCount(t) });
  if(!state.open) throw new Error(state.label + '.');
  if(state.action === 'waitlist') throw new Error('This teaching is full. Please join the waitlist.');
  const needsApproval = state.action === 'request';
  const confirmationId = generateConfirmationId(classConfirmationPrefix(t));
  const record = {
    id: 'demo-reg-' + (++DEMO_TEACHING_REG_SEQ), teachingId, teachingTitle: t.title || '', teachingDate: t.date || '', teachingKind: policy.kind,
    firstName, lastName, email, phone, uid: currentUser.uid, status: needsApproval ? 'pending_approval' : 'confirmed',
    accessGranted: !needsApproval, paymentStatus: 'free', amountPaid: 0, attendanceStatus: 'not-marked', notes: '', confirmationId,
    smsConsent: !!smsConsent, registeredAt: new Date().toISOString(), notificationLog: buildInitialNotificationLog(smsConsent)
  };
  DEMO_TEACHING_REGISTRATIONS.push(record);
  saveTeachingRegistrationsToStorage();
  await refreshTeachingSeatCount(teachingId);
  renderClassRegistrationsPanel();
  pushMemberNotification(currentUser.uid, needsApproval ? 'membership-requested' : 'registration-confirmed',
    needsApproval ? 'Membership Request Received' : (policy.kind === 'group' ? 'Welcome To The Group' : 'Classroom Access Ready'),
    (t.title || 'Your teaching') + (needsApproval ? ' — the ministry will review your request.' : ' — your classroom is now available.'));
  DEMO_NOTIFICATIONS.unshift({ id: 'n' + (++DEMO_NOTIF_SEQ), read: false,
    title: needsApproval ? 'New Membership Request' : (policy.kind === 'group' ? 'New Group Member' : 'New Class Registration'),
    detail: (firstName + ' ' + (lastName ? lastName.charAt(0) + '.' : '')).trim() + ' — ' + (t.title || 'Teaching') + '. Confirmation: ' + confirmationId });
  renderOwnerNotifications();
  return { status: record.status, confirmationId };
}
function showTeachingJoinConfirmation(t, result, firstName, lastName){
  const policy = TeachingCore.teachingPolicy(t);
  const pending = result.status === 'pending_approval';
  const label = document.querySelector('#teachingRegisterConfirmStep .admin-microlabel');
  if(label) label.textContent = pending ? 'Membership Request Sent' : policy.kind === 'group' ? 'Welcome To The Group' : 'You’re Registered';
  document.getElementById('teachingRegisterConfirmTitle').textContent = t.title || 'Teaching';
  document.getElementById('teachingRegisterConfirmSubtitle').textContent = t.subtitle || '';
  document.getElementById('teachingRegisterConfirmName').textContent = (firstName + ' ' + lastName).trim();
  document.getElementById('teachingRegisterConfirmWhen').textContent = teachingScheduleSummary(t).join(' · ');
  document.getElementById('teachingRegisterConfirmFormat').textContent = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Online';
  document.getElementById('teachingRegisterConfirmPayment').textContent = pending ? 'Free · awaiting ministry approval' : 'Free · confirmed';
  document.getElementById('teachingRegisterConfirmId').textContent = result.confirmationId || '';
  teachingRegisterForm.hidden = true;
  document.getElementById('teachingRegisterConfirmStep').hidden = false;
  teachingRegisterForm.reset();
  if(typeof renderPublicTeachingPages === 'function') renderPublicTeachingPages();
}

function openTeachingRegister(teachingId){
  const t = TEACHINGS[teachingId];
  if(!t) return;
  if(!currentUser){ requireAccountForTeachingRegister(teachingId); return; }
  teachingRegisterForm.reset();
  if(siteManagement) siteManagement.resetCheckout('teaching');
  teachingRegisterForm.hidden = false;
  document.getElementById('teachingRegisterConfirmStep').hidden = true;
  teachingRegisterStatus.textContent = '';
  teachingRegisterForm.dataset.teachingId = teachingId;
  document.getElementById('teachingRegisterTitle').textContent = t.title || 'Reserve your seat.';
  document.getElementById('teachingRegisterIntro').textContent = t.shortDescription || '';
  const formatLabel = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
  document.getElementById('teachingRegisterMeta').innerHTML =
    '<span>' + escapeHtml(formatTeachingDate(t.date || '')) + '</span>' +
    '<span>' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) + '</span>' +
    '<span>' + escapeHtml(formatLabel) + '</span>';
  const artEl = document.getElementById('teachingRegisterSummaryArt');
  const art = teachingCardArt(t);
  artEl.className = 'checkout-summary' + (art ? '' : ' ' + teachingArtClass(t.category));
  artEl.style.backgroundImage = art ? "url('" + art + "')" : '';
  renderTeachingRegistrationOrderSummary();
  document.getElementById('teachingRegisterSubmitLabel').textContent = t.price ? 'Continue To Payment' : 'Reserve My Seat';
  // Teaching platform: free teachings skip payment, discount and the
  // no-refund agreement; groups and series get their own wording.
  const regPolicy = TeachingCore.teachingPolicy(t);
  teachingRegisterForm.dataset.free = regPolicy.paid ? 'false' : 'true';
  document.getElementById('teachingRegisterAgreeNoRefund').required = regPolicy.paid;
  const regKicker = document.getElementById('teachingRegisterKicker');
  if(regKicker) regKicker.textContent = regPolicy.kind === 'group' ? 'Join This Group' : regPolicy.kind === 'series' ? 'Register For This Series' : 'Reserve Your Seat';
  if(!regPolicy.paid) document.getElementById('teachingRegisterSubmitLabel').textContent = regPolicy.kind === 'group' ? (regPolicy.approval === 'approval' ? 'Request To Join' : 'Join Group') : 'Reserve My Seat';
  if(regPolicy.kind !== 'class'){
    document.getElementById('teachingRegisterMeta').innerHTML = teachingScheduleSummary(t).map(x => '<span>' + escapeHtml(x) + '</span>').join('');
  }
  if(currentUser && currentProfile){
    const parts = (currentProfile.name || '').split(' ');
    document.getElementById('teachingRegisterFirstName').value = parts[0] || '';
    document.getElementById('teachingRegisterLastName').value = parts.slice(1).join(' ') || '';
    document.getElementById('teachingRegisterEmail').value = currentProfile.email || '';
  }
  teachingRegisterDialog.showModal();
}
window.openTeachingRegister = openTeachingRegister;

document.addEventListener('click', event => {
  const trigger = event.target.closest('.teaching-register-btn');
  if(!trigger || !trigger.dataset.teachingId) return;
  if(!DEMO_MODE && SAMPLE_TEACHING_IDS.has(trigger.dataset.teachingId)){
    trigger.textContent = 'Sample Class · Registration Opens Soon';
    trigger.disabled = true;
    return;
  }
  const t = TEACHINGS[trigger.dataset.teachingId];
  const state = t ? teachingRegistrationStateFor(t) : null;
  if(state && state.action === 'waitlist') openWaitlistJoin(trigger.dataset.teachingId);
  else if(state && !state.open){ trigger.textContent = state.label; trigger.disabled = true; }
  else openTeachingRegister(trigger.dataset.teachingId);
});
document.getElementById('closeTeachingRegister').addEventListener('click', () => teachingRegisterDialog.close());
teachingRegisterDialog.addEventListener('click', event => {
  if(event.target === teachingRegisterDialog) teachingRegisterDialog.close();
});

/* ---------------------------------------------------------------
   Class waitlist — public join flow. Shown instead of registration
   once a class is full (manually marked "sold-out" or capacity
   reached). Owner side: Teaching Edit → Waitlist tab, above.
   --------------------------------------------------------------- */
let waitlistJoinTeachingId = null;
function openWaitlistJoin(teachingId){
  const t = TEACHINGS[teachingId];
  if(!t) return;
  waitlistJoinTeachingId = teachingId;
  document.getElementById('waitlistJoinTitle').textContent = t.title || 'Join The Waitlist.';
  document.getElementById('waitlistJoinIntro').textContent = 'This class is full. Join the waitlist and we\'ll reach out the moment a seat opens up.';
  document.getElementById('waitlistJoinForm').reset();
  document.getElementById('waitlistJoinForm').hidden = false;
  document.getElementById('waitlistJoinConfirm').hidden = true;
  document.getElementById('waitlistJoinStatus').textContent = '';
  if(currentUser && currentProfile){
    document.getElementById('waitlistJoinName').value = currentProfile.name || '';
    document.getElementById('waitlistJoinEmail').value = currentProfile.email || '';
  }
  document.getElementById('waitlistJoinDialog').showModal();
}
document.getElementById('waitlistJoinForm').addEventListener('submit', event => {
  event.preventDefault();
  const name = document.getElementById('waitlistJoinName').value.trim();
  const email = document.getElementById('waitlistJoinEmail').value.trim();
  const phone = toE164(document.getElementById('waitlistJoinPhoneCountry'), document.getElementById('waitlistJoinPhoneNumber'));
  if(!phone){ document.getElementById('waitlistJoinStatus').textContent = 'Enter a valid phone number, including country code.'; return; }
  const entry = {
    id: 'wl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), teachingId: waitlistJoinTeachingId,
    name, email, phone, uid: currentUser ? currentUser.uid : null, joinedAt: new Date().toISOString(), status: 'waiting', offerExpiresAt: null
  };
  CLASS_WAITLIST.push(entry);
  saveClassWaitlist();
  const t = TEACHINGS[waitlistJoinTeachingId];
  DEMO_NOTIFICATIONS.unshift({ id: 'n' + (++DEMO_NOTIF_SEQ), read: false, title: 'New Waitlist Signup', detail: name + ' joined the waitlist for ' + (t ? t.title : 'a class') + '.' });
  renderOwnerNotifications();
  document.getElementById('waitlistJoinPosition').textContent = '#' + waitlistPosition(entry);
  document.getElementById('waitlistJoinForm').hidden = true;
  document.getElementById('waitlistJoinConfirm').hidden = false;
});
document.getElementById('waitlistJoinCloseBtn').addEventListener('click', () => document.getElementById('waitlistJoinDialog').close());
document.getElementById('closeWaitlistJoin').addEventListener('click', () => document.getElementById('waitlistJoinDialog').close());
document.getElementById('waitlistJoinDialog').addEventListener('click', event => {
  if(event.target.id === 'waitlistJoinDialog') document.getElementById('waitlistJoinDialog').close();
});

teachingRegisterForm.addEventListener('submit', async event => {
  event.preventDefault();
  const honeypot = document.getElementById('teachingRegisterWebsite').value;
  const teachingId = teachingRegisterForm.dataset.teachingId;
  const t = TEACHINGS[teachingId];
  if(honeypot || !t) return;
  if(!currentUser){ requireAccountForTeachingRegister(teachingId); return; }
  if(throttledRecently('lastTeachingRegisterSubmit')){
    teachingRegisterStatus.textContent = 'Please wait a moment before submitting another request.';
    return;
  }
  const firstName = document.getElementById('teachingRegisterFirstName').value.trim();
  const lastName = document.getElementById('teachingRegisterLastName').value.trim();
  const email = document.getElementById('teachingRegisterEmail').value.trim();
  const phone = toE164(document.getElementById('teachingRegisterPhoneCountry'), document.getElementById('teachingRegisterPhoneNumber'));
  const smsConsent = document.getElementById('teachingRegisterAgreeSms').checked;
  const teachingPrice = Number(t.price) || 0;
  if(!phone){ teachingRegisterStatus.textContent = 'Enter a valid phone number, including country code.'; return; }
  const joinPolicy = TeachingCore.teachingPolicy(t);
  if(!joinPolicy.paid){
    teachingRegisterSubmitBtn.disabled = true;
    teachingRegisterStatus.textContent = joinPolicy.kind === 'group' ? 'Joining…' : 'Reserving your seat…';
    try {
      const result = await joinTeachingFor({ teachingId, firstName, lastName, email, phone, smsConsent });
      markThrottled('lastTeachingRegisterSubmit');
      teachingRegisterStatus.textContent = '';
      showTeachingJoinConfirmation(t, result, firstName, lastName);
    } catch (err) {
      teachingRegisterStatus.textContent = (err && err.message) || 'Could not complete your registration. Please try again.';
    } finally {
      teachingRegisterSubmitBtn.disabled = false;
    }
    return;
  }
  if(!document.getElementById('teachingRegisterAgreeNoRefund').checked){
    teachingRegisterStatus.textContent = 'Please agree to the No Refund Policy to continue.';
    return;
  }
  teachingRegisterSubmitBtn.disabled = true;
  teachingRegisterStatus.textContent = 'Reserving your seat…';
  // Claim a limited-use code BEFORE creating the registration at its
  // discounted price — see the matching comment in the booking submit
  // handler above for why claim-then-register (not the reverse) is
  // what makes maxUses race-safe, and why a price increase after the
  // fact must be explicitly accepted, never applied automatically.
  let discountClaim = siteManagement ? await siteManagement.claimDiscount('teaching', currentUser.uid) : null;
  let discountLimitReached = false;
  let discountLostReason = 'limit';
  if(discountClaim && !discountClaim.ok){
    discountLostReason = discountClaim.reason === 'unavailable' ? 'unavailable' : 'limit';
    const oldTotal = siteManagement.pricing('teaching', teachingPrice).total;
    siteManagement.resetCheckout('teaching');
    renderTeachingRegistrationOrderSummary();
    discountClaim = null;
    discountLimitReached = true;
    teachingRegisterStatus.textContent = '';
    teachingRegisterSubmitBtn.disabled = false;
    const proceed = await waitForPriceChangeConfirm('teachingRegister', oldTotal, teachingPrice, discountLostReason);
    if(!proceed){
      teachingRegisterStatus.textContent = 'Registration not submitted — the ' + discountLostNote(discountLostReason) + '.';
      return;
    }
    teachingRegisterSubmitBtn.disabled = true;
    teachingRegisterStatus.textContent = 'Reserving your seat…';
  }
  const discount = siteManagement ? siteManagement.discountRecord('teaching', teachingPrice) : { subtotal: teachingPrice, discountCode: null, discountAmount: 0, totalAfterDiscount: teachingPrice };
  try {
    const record = await createTeachingRegistration({ teachingId, firstName, lastName, email, phone, uid: currentUser.uid, smsConsent, discount });
    markThrottled('lastTeachingRegisterSubmit');
    // Awaited: the payment server only honors a confirmed discount claim.
    if(siteManagement && discountClaim) await siteManagement.confirmDiscountClaim(discountClaim.claimId, { collection: 'teachingRegistrations', id: record.id, uid: currentUser.uid });
    // If this registration fulfills an active waitlist offer, close
    // that loop out — the seat is now taken, so the offer is done.
    const claimedOffer = CLASS_WAITLIST.find(w => w.teachingId === teachingId && liveWaitlistStatus(w) === 'offer-sent' &&
      (w.uid === currentUser.uid || (w.email && w.email.toLowerCase() === email.toLowerCase())));
    if(claimedOffer){ claimedOffer.status = 'registered'; saveClassWaitlist(); }
    if(LIVE_PAYMENTS && discount.totalAfterDiscount > 0){
      teachingRegisterStatus.textContent = 'Opening secure checkout…';
      try {
        if(await redirectToStripeCheckout({ kind: 'teaching', id: record.id }) === 'redirecting') return;
      } catch (checkoutErr) {
        teachingRegisterDialog.close();
        showCheckoutNotice({
          title: 'Your Seat Is Held',
          message: checkoutErr.message + ' Your seat stays held for a short while — try payment again below.',
          resume: { kind: 'teaching', id: record.id }
        });
        return;
      }
    }
    teachingRegisterStatus.textContent = '';
    const formatLabel = t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class';
    document.getElementById('teachingRegisterConfirmTitle').textContent = t.title || 'Class';
    document.getElementById('teachingRegisterConfirmSubtitle').textContent = t.subtitle || '';
    document.getElementById('teachingRegisterConfirmName').textContent = (firstName + ' ' + lastName).trim();
    document.getElementById('teachingRegisterConfirmWhen').textContent = formatTeachingDate(t.date || '') + ' · ' + formatTeachingTime(t.startTime, t.timeZone);
    document.getElementById('teachingRegisterConfirmFormat').textContent = formatLabel;
    document.getElementById('teachingRegisterConfirmPayment').textContent = previewPaymentStatusLabel(discount.totalAfterDiscount) +
      (discountLimitReached ? ' (' + discountLostNote(discountLostReason) + ' — full price applied)' : '');
    document.getElementById('teachingRegisterConfirmId').textContent = record.confirmationId;
    teachingRegisterForm.hidden = true;
    document.getElementById('teachingRegisterConfirmStep').hidden = false;
    teachingRegisterForm.reset();
  } catch (err) {
    // The registration never happened, so a claimed discount use must
    // be given back rather than left counted against maxUses for nothing.
    if(siteManagement && discountClaim) siteManagement.releaseDiscountClaim(discountClaim.claimId);
    teachingRegisterStatus.textContent = 'Could not submit your registration. Please try again.';
  } finally {
    teachingRegisterSubmitBtn.disabled = false;
  }
});
document.getElementById('teachingRegisterCopyIdBtn').addEventListener('click', event => {
  copyConfirmationId(document.getElementById('teachingRegisterConfirmId').textContent, event.currentTarget);
});
document.getElementById('teachingRegisterAddCalendarBtn').addEventListener('click', () => {
  const teachingId = teachingRegisterForm.dataset.teachingId;
  const t = TEACHINGS[teachingId];
  if(!t) return;
  downloadIcsEvent({
    title: t.title, description: 'The Unveiled Assembly — ' + (t.subtitle || t.title),
    location: t.format === 'zoom' ? 'Live on Zoom' : (t.location || 'The Unveiled Assembly'),
    dateStr: t.date, hhmm: t.startTime, durationMinutes: 60
  });
});
document.getElementById('teachingRegisterViewClassesBtn').addEventListener('click', () => {
  teachingRegisterDialog.close();
  openPortal();
  showMemberTab('classes');
});
document.getElementById('teachingRegisterConfirmCloseBtn').addEventListener('click', () => teachingRegisterDialog.close());

/* ---------------------------------------------------------------
   Teaching Manager — admin. Same real/demo split as the rest of the
   admin dashboard. Zoom fields are written to a separate admin-only
   collection (teachingZoomInfo) and are never merged into the public
   TEACHINGS map, so a public page can never see them (Section 6/8 of
   the request this was built from).
   --------------------------------------------------------------- */
async function fetchTeachingZoomInfo(id){
  if(DEMO_MODE) return DEMO_TEACHING_ZOOM[id] || {};
  try {
    const snap = await getDoc(doc(db, 'teachingZoomInfo', id));
    return snap.exists() ? snap.data() : {};
  } catch (err) { return {}; }
}

async function saveTeaching(publicFields, zoomFields, existingId, makeFeatured){
  const id = existingId || ('teaching-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  if(DEMO_MODE){
    TEACHINGS[id] = { ...(TEACHINGS[id] || demoTeachingDefaults()), ...publicFields, id };
    if(zoomFields.zoomUrl || zoomFields.meetingId || zoomFields.passcode) DEMO_TEACHING_ZOOM[id] = zoomFields;
    if(makeFeatured) TEACHING_PAGE_SETTINGS.featuredTeachingId = id;
    if(!savePreviewToStorage()) throw new Error('This browser\'s preview storage is full — try smaller images, or use Reset Preview Data.');
    return id;
  }
  await setDoc(doc(db, 'teachings', id), { ...publicFields, updatedAt: serverTimestamp() }, { merge: true });
  if(zoomFields.zoomUrl || zoomFields.meetingId || zoomFields.passcode){
    await setDoc(doc(db, 'teachingZoomInfo', id), zoomFields, { merge: true });
  }
  if(makeFeatured){
    await setDoc(doc(db, 'teachingPageSettings', 'global'), { ...TEACHING_PAGE_SETTINGS, featuredTeachingId: id }, { merge: true });
  }
  await loadTeachingPageConfig();
  return id;
}

async function setTeachingArchived(id, archived){
  if(DEMO_MODE){
    if(TEACHINGS[id]) TEACHINGS[id].archived = archived;
    savePreviewToStorage();
    return;
  }
  await updateDoc(doc(db, 'teachings', id), { archived });
  await loadTeachingPageConfig();
}

/* ---------------------------------------------------------------
   Owner image uploads. No Firebase Storage is connected in this
   project yet — rather than block real "upload a file" on that (a
   separate setup/possibly-billing decision), an uploaded image is
   resized and compressed client-side into a compact data URL and
   stored directly in the same URL field the "advanced" paste-a-link
   option already uses. Everything downstream (saving, rendering,
   preview) treats it exactly like any other image URL — the only
   difference is where the string came from. Kept deliberately small
   (max ~1400px, JPEG ~70%) so a teaching's images stay well inside
   both Firestore's 1MB-per-document limit and this browser's
   localStorage quota in preview mode.
   --------------------------------------------------------------- */
function resizeImageToDataUrl(file, maxDim, quality){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Could not read that file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.onload = () => {
        let width = img.naturalWidth, height = img.naturalHeight;
        if(width > maxDim || height > maxDim){
          if(width >= height){ height = Math.round(height * maxDim / width); width = maxDim; }
          else { width = Math.round(width * maxDim / height); height = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

let adminImagePreviewRefreshers = [];
function wireAdminImageField(fieldId, previewId, fileId, removeId, label, maxDim, categoryFieldId){
  const input = document.getElementById(fieldId);
  const preview = document.getElementById(previewId);
  const fileInput = document.getElementById(fileId);
  const removeBtn = document.getElementById(removeId);
  if(!input || !preview || !fileInput || !removeBtn) return;
  const uploadLabel = fileInput.closest('label');
  const uploadLabelText = uploadLabel ? uploadLabel.querySelector('.admin-image-upload-btn-text') : null;
  function refresh(){
    const val = input.value.trim();
    preview.className = preview.className.replace(/\bteaching-art-\S+/g, '').trim();
    if(val){
      preview.style.backgroundImage = "url('" + val.replace(/'/g, "%27") + "')";
      preview.innerHTML = '';
    } else {
      preview.style.backgroundImage = '';
      const category = categoryFieldId && document.getElementById(categoryFieldId) ? document.getElementById(categoryFieldId).value : '';
      if(categoryFieldId) preview.classList.add(teachingArtClass(category));
      preview.innerHTML = '<span class="admin-image-empty">Drop an image here, or use Upload</span>';
    }
    if(uploadLabelText) uploadLabelText.textContent = val ? 'Replace Image' : 'Upload Image';
    // The Hero field also drives the plain-language position/zoom/
    // brightness live preview below it — keep that in sync too.
    if(fieldId === 'teachingEditArtHero' && typeof updateHeroLivePreview === 'function') updateHeroLivePreview();
  }
  async function handleFile(file){
    if(!file || !file.type || !file.type.startsWith('image/')){ alert('Please choose an image file.'); return; }
    preview.innerHTML = '<span class="admin-image-empty">Processing…</span>';
    try {
      input.value = await resizeImageToDataUrl(file, maxDim || 1400, 0.72);
    } catch (err) {
      console.error('image resize failed', err);
      alert('Could not use that image — try a different file.');
    }
    refresh();
  }
  refresh();
  input.addEventListener('input', refresh);
  fileInput.addEventListener('change', () => { handleFile(fileInput.files[0]); fileInput.value = ''; });
  removeBtn.addEventListener('click', () => { input.value = ''; refresh(); });
  preview.addEventListener('dragover', event => { event.preventDefault(); preview.classList.add('is-drag-over'); });
  preview.addEventListener('dragleave', () => preview.classList.remove('is-drag-over'));
  preview.addEventListener('drop', event => {
    event.preventDefault();
    preview.classList.remove('is-drag-over');
    handleFile(event.dataTransfer.files && event.dataTransfer.files[0]);
  });
  adminImagePreviewRefreshers.push(refresh);
}
wireAdminImageField('teachingEditArtHero', 'teachingEditArtHeroPreview', 'teachingEditArtHeroFile', 'teachingEditArtHeroRemove', 'Hero', 1600, 'teachingEditCategory');
wireAdminImageField('teachingEditArtCard', 'teachingEditArtCardPreview', 'teachingEditArtCardFile', 'teachingEditArtCardRemove', 'Card', 1200, 'teachingEditCategory');
wireAdminImageField('teachingEditArtHeroMobile', 'teachingEditArtHeroMobilePreview', 'teachingEditArtHeroMobileFile', 'teachingEditArtHeroMobileRemove', 'Mobile', 1000, 'teachingEditCategory');
wireAdminImageField('teachingSettingsScriptureImage', 'teachingSettingsScriptureImagePreview', 'teachingSettingsScriptureImageFile', 'teachingSettingsScriptureImageRemove', 'Scripture', 1400);
wireAdminImageField('schedTypeImage', 'schedTypeImagePreview', 'schedTypeImageFile', 'schedTypeImageRemove', 'SessionType', 1200);
document.getElementById('teachingEditCategory').addEventListener('input', () => adminImagePreviewRefreshers.forEach(fn => fn()));

/* ---------------------------------------------------------------
   Plain-language image position/zoom/brightness controls for the
   Hero image — "the image beside Discernment." Nudges a focal point
   (0-100% across, 0-100% down), a zoom amount, and how dark the
   overlay is, all in plain button clicks with a live preview —
   no crop tool, no "object-position" terminology anywhere in the UI.
   --------------------------------------------------------------- */
function updateHeroLivePreview(){
  const preview = document.getElementById('teachingEditHeroLivePreview');
  if(!preview) return;
  const heroUrl = document.getElementById('teachingEditArtHero').value.trim();
  const focalX = Number(document.getElementById('teachingEditFocalX').value) || 50;
  const focalY = Number(document.getElementById('teachingEditFocalY').value) || 50;
  const zoom = Number(document.getElementById('teachingEditZoom').value) || 100;
  const overlayStrength = Number(document.getElementById('teachingEditOverlayStrength').value) || 0;
  const category = document.getElementById('teachingEditCategory').value;
  preview.className = 'admin-image-adjust-preview' + (heroUrl ? '' : ' ' + teachingArtClass(category));
  preview.style.backgroundImage = heroUrl ? "url('" + heroUrl.replace(/'/g, '%27') + "')" : '';
  preview.style.backgroundPosition = focalX + '% ' + focalY + '%';
  preview.style.transform = 'scale(' + (zoom / 100) + ')';
  preview.style.transformOrigin = focalX + '% ' + focalY + '%';
  const overlay = document.getElementById('teachingEditHeroLiveOverlay');
  if(overlay) overlay.style.opacity = overlayStrength / 100;
}
document.getElementById('teachingEditArtHero').addEventListener('input', updateHeroLivePreview);
document.getElementById('teachingEditCategory').addEventListener('input', updateHeroLivePreview);

document.querySelector('.admin-image-adjust-controls').addEventListener('click', event => {
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const fx = document.getElementById('teachingEditFocalX');
  const fy = document.getElementById('teachingEditFocalY');
  const zoomInput = document.getElementById('teachingEditZoom');
  const overlayInput = document.getElementById('teachingEditOverlayStrength');
  const nudgeBtn = event.target.closest('[data-nudge]');
  const zoomBtn = event.target.closest('[data-zoom]');
  const brightBtn = event.target.closest('[data-brightness]');
  const resetBtn = event.target.closest('#teachingEditResetImageBtn');
  if(nudgeBtn){
    const dir = nudgeBtn.dataset.nudge;
    if(dir === 'center'){ fx.value = 50; fy.value = 50; }
    else if(dir === 'left') fx.value = clamp(Number(fx.value) - 10, 0, 100);
    else if(dir === 'right') fx.value = clamp(Number(fx.value) + 10, 0, 100);
    else if(dir === 'up') fy.value = clamp(Number(fy.value) - 10, 0, 100);
    else if(dir === 'down') fy.value = clamp(Number(fy.value) + 10, 0, 100);
  } else if(zoomBtn){
    zoomInput.value = clamp(Number(zoomInput.value) + (zoomBtn.dataset.zoom === 'in' ? 10 : -10), 100, 160);
  } else if(brightBtn){
    overlayInput.value = clamp(Number(overlayInput.value) + (brightBtn.dataset.brightness === 'darken' ? 10 : -10), 0, 85);
  } else if(resetBtn){
    fx.value = 50; fy.value = 50; zoomInput.value = 100; overlayInput.value = 45;
  } else {
    return;
  }
  updateHeroLivePreview();
});

function collectTeachingEditForm(){
  const whatYouWillLearn = document.getElementById('teachingEditLearn').value.split('\n').map(s => s.trim()).filter(Boolean);
  const priceRaw = document.getElementById('teachingEditPrice').value;
  const publicFields = {
    title: document.getElementById('teachingEditTitleInput').value.trim(),
    subtitle: document.getElementById('teachingEditSubtitle').value.trim(),
    shortDescription: document.getElementById('teachingEditShortDesc').value.trim(),
    fullDescription: document.getElementById('teachingEditFullDesc').value.trim(),
    whatYouWillLearn,
    instructor: document.getElementById('teachingEditInstructor').value.trim(),
    category: document.getElementById('teachingEditCategory').value.trim(),
    date: document.getElementById('teachingEditDate').value,
    startTime: document.getElementById('teachingEditStartTime').value,
    endTime: document.getElementById('teachingEditEndTime').value || null,
    timeZone: document.getElementById('teachingEditTimeZone').value,
    price: priceRaw ? Number(priceRaw) : null,
    isFree: !priceRaw,
    capacity: document.getElementById('teachingEditUnlimited').checked ? null : (Number(document.getElementById('teachingEditCapacity').value) || null),
    unlimitedCapacity: document.getElementById('teachingEditUnlimited').checked,
    format: document.getElementById('teachingEditFormat').value,
    location: document.getElementById('teachingEditLocation').value.trim() || null,
    artwork: {
      hero: document.getElementById('teachingEditArtHero').value.trim(),
      heroMobile: document.getElementById('teachingEditArtHeroMobile').value.trim(),
      card: document.getElementById('teachingEditArtCard').value.trim(),
      focalX: Number(document.getElementById('teachingEditFocalX').value) || 50,
      focalY: Number(document.getElementById('teachingEditFocalY').value) || 50,
      zoom: Number(document.getElementById('teachingEditZoom').value) || 100,
      overlayStrength: Number(document.getElementById('teachingEditOverlayStrength').value)
    },
    status: document.getElementById('teachingEditStatus').value
  };
  const zoomFields = {
    zoomUrl: document.getElementById('teachingEditZoomUrl').value.trim(),
    meetingId: document.getElementById('teachingEditZoomId').value.trim(),
    passcode: document.getElementById('teachingEditZoomPasscode').value.trim()
  };
  return { publicFields, zoomFields, makeFeatured: document.getElementById('teachingEditFeatured').checked };
}

const TEACHING_STATUS_LABELS = {
  draft: 'Draft', published: 'Published', 'registration-open': 'Registration Open',
  'sold-out': 'Sold Out', completed: 'Completed', cancelled: 'Cancelled'
};
function updateTeachingEditStatusPill(){
  const pill = document.getElementById('teachingEditStatusPill');
  const status = document.getElementById('teachingEditStatus').value || 'draft';
  pill.textContent = TEACHING_STATUS_LABELS[status] || status;
  pill.className = 'admin-status-pill ' + status;
}

async function populateTeachingEditRegistrationTab(t){
  const statusEl = document.getElementById('teachingEditRegStatus');
  const countEl = document.getElementById('teachingEditRegCount');
  const capEl = document.getElementById('teachingEditRegCapacity');
  const revEl = document.getElementById('teachingEditRegRevenue');
  statusEl.textContent = t ? (TEACHING_STATUS_LABELS[t.status] || t.status) : '—';
  capEl.textContent = t ? (t.unlimitedCapacity !== false ? 'Unlimited' : (t.capacity || '—')) : '—';
  if(!t){ countEl.textContent = '—'; revEl.textContent = '—'; return; }
  countEl.textContent = 'Loading…';
  const rows = await fetchTeachingRegistrations(t.id);
  const active = rows.filter(r => r.status !== 'cancelled');
  countEl.textContent = String(active.length);
  revEl.textContent = t.price ? '$' + (active.length * Number(t.price)).toFixed(2) : 'Free class';
}

/* ---------------------------------------------------------------
   Owner: Classroom Content (Teaching Editor → tab 8). Publishing an
   item here notifies every currently-registered (non-cancelled)
   member for this class — both an in-portal MEMBER_NOTIFICATIONS
   entry and a simulated "email" log line, Preview Mode only.
   --------------------------------------------------------------- */
const CLASSROOM_KIND_LABELS = { note: 'Text Note', 'lesson-summary': 'Lesson Summary', 'study-guide': 'Study Guide', scripture: 'Scripture Focus', resource: 'Resource' };
function teachingEditClassroomRowHtml(item){
  return '<div class="portal-row" data-classroom-content-id="' + escapeHtml(item.id) + '" style="padding:10px 0">' +
    '<div><strong>' + escapeHtml(item.title) + '</strong><small>' + escapeHtml(CLASSROOM_KIND_LABELS[item.kind] || item.kind) + ' · Published ' + escapeHtml(shortDate(item.publishedAt)) + '</small></div>' +
    '<button type="button" class="portal-secondary classroom-content-delete" style="min-height:28px;padding:0 10px;font-size:9px">Remove</button>' +
    '</div>';
}
function renderTeachingEditClassroomList(teachingId){
  const wrap = document.getElementById('teachingEditClassroomList');
  const addBtn = document.getElementById('classroomAddPublishBtn');
  if(!wrap) return;
  if(!teachingId){
    wrap.innerHTML = '<p style="color:#656565">Save this class first, then come back here to publish notes and resources.</p>';
    if(addBtn) addBtn.disabled = true;
    return;
  }
  if(addBtn) addBtn.disabled = false;
  const items = (CLASSROOM_CONTENT[teachingId] || []).slice().sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  wrap.innerHTML = items.length === 0
    ? '<p style="color:#656565">Nothing published to this class yet.</p>'
    : items.map(teachingEditClassroomRowHtml).join('');
}
document.getElementById('classroomAddKind').addEventListener('change', () => {
  const kind = document.getElementById('classroomAddKind').value;
  document.getElementById('classroomAddUrlField').hidden = kind !== 'resource';
  document.getElementById('classroomAddBodyField').hidden = kind === 'resource';
  document.getElementById('classroomAddRefField').hidden = kind !== 'scripture';
});
document.getElementById('classroomAddReleaseMode').addEventListener('change', () => {
  const mode = document.getElementById('classroomAddReleaseMode').value;
  document.getElementById('classroomAddReleaseHoursField').hidden = mode !== 'hours-before-class';
  document.getElementById('classroomAddReleaseAtField').hidden = mode !== 'fixed-datetime';
});
document.getElementById('classroomAddPublishBtn').addEventListener('click', () => {
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(!teachingId || !t) return;
  const kind = document.getElementById('classroomAddKind').value;
  const title = document.getElementById('classroomAddTitle').value.trim();
  const body = document.getElementById('classroomAddBody').value.trim();
  const url = document.getElementById('classroomAddUrl').value.trim();
  const ref = document.getElementById('classroomAddRef').value.trim();
  const releaseMode = document.getElementById('classroomAddReleaseMode').value;
  const releaseHours = document.getElementById('classroomAddReleaseHours').value;
  const releaseAtRaw = document.getElementById('classroomAddReleaseAt').value;
  if(!title || (kind === 'resource' && !url) || (kind !== 'resource' && !body)){
    document.getElementById('classroomAddStatus').textContent = 'Add a title, and either content or a resource URL.';
    return;
  }
  const item = {
    id: 'cc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, title, body, url, ref, publishedAt: new Date().toISOString(),
    releaseMode, releaseHours: releaseMode === 'hours-before-class' ? Number(releaseHours) || 24 : null,
    releaseAt: releaseMode === 'fixed-datetime' && releaseAtRaw ? new Date(releaseAtRaw).toISOString() : null
  };
  if(!CLASSROOM_CONTENT[teachingId]) CLASSROOM_CONTENT[teachingId] = [];
  CLASSROOM_CONTENT[teachingId].unshift(item);
  saveClassroomContent();
  document.getElementById('classroomAddTitle').value = '';
  document.getElementById('classroomAddBody').value = '';
  document.getElementById('classroomAddUrl').value = '';
  document.getElementById('classroomAddRef').value = '';
  document.getElementById('classroomAddReleaseMode').value = 'immediate';
  document.getElementById('classroomAddReleaseHoursField').hidden = true;
  document.getElementById('classroomAddReleaseAtField').hidden = true;
  renderTeachingEditClassroomList(teachingId);
  const notifyType = kind === 'resource' ? 'New Resource Added' : 'New Class Notes Available';
  const enrolled = DEMO_TEACHING_REGISTRATIONS.filter(r => r.teachingId === teachingId && r.status !== 'cancelled' && r.uid);
  enrolled.forEach(r => pushMemberNotification(r.uid, kind === 'resource' ? 'new-resource' : 'new-notes', notifyType, t.title + ' — "' + title + '". View →'));
  document.getElementById('classroomAddStatus').textContent = 'Published — ' + enrolled.length + ' enrolled member' + (enrolled.length === 1 ? '' : 's') +
    ' notified in-portal (simulated email: "New class notes are available for ' + t.title + '. View Notes →" — Preview Mode, no real email sent).';
});
document.getElementById('classroomAddPreviewBtn').addEventListener('click', () => {
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(!teachingId || !t){ document.getElementById('classroomAddStatus').textContent = 'Save this class first.'; return; }
  const kind = document.getElementById('classroomAddKind').value;
  const title = document.getElementById('classroomAddTitle').value.trim() || '(untitled — draft preview)';
  const body = document.getElementById('classroomAddBody').value.trim();
  const url = document.getElementById('classroomAddUrl').value.trim();
  const ref = document.getElementById('classroomAddRef').value.trim();
  const releaseMode = document.getElementById('classroomAddReleaseMode').value;
  const releaseHours = document.getElementById('classroomAddReleaseHours').value;
  const releaseAtRaw = document.getElementById('classroomAddReleaseAt').value;
  // Transient only — never pushed to CLASSROOM_CONTENT/saveClassroomContent,
  // so nothing here counts as "publishing" this draft.
  ownerPreviewDraftOverlay = {
    teachingId, listKind: 'content',
    item: {
      id: 'draft-preview', kind, title, body, url, ref, publishedAt: new Date().toISOString(),
      releaseMode, releaseHours: releaseMode === 'hours-before-class' ? Number(releaseHours) || 24 : null,
      releaseAt: releaseMode === 'fixed-datetime' && releaseAtRaw ? new Date(releaseAtRaw).toISOString() : null
    }
  };
  document.getElementById('classroomAddStatus').textContent = 'Showing this draft in Member View — it has not been published.';
  // Close Teaching Edit first — otherwise it stays stacked underneath
  // the classroom preview (both are dialogs opened on top of the same
  // #memberPortalDialog) and blocks "Exit Member View" once the
  // classroom closes.
  document.getElementById('teachingEditDialog').close();
  enterOwnerMemberPreview(undefined, teachingId);
});
document.getElementById('teachingEditClassroomList').addEventListener('click', event => {
  const btn = event.target.closest('.classroom-content-delete');
  if(!btn) return;
  const row = event.target.closest('[data-classroom-content-id]');
  const teachingId = document.getElementById('teachingEditId').value;
  if(!teachingId || !CLASSROOM_CONTENT[teachingId]) return;
  CLASSROOM_CONTENT[teachingId] = CLASSROOM_CONTENT[teachingId].filter(c => c.id !== row.dataset.classroomContentId);
  saveClassroomContent();
  renderTeachingEditClassroomList(teachingId);
});
document.getElementById('teachingEditPrepChecklistSaveBtn').addEventListener('click', () => {
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(!teachingId || !t){ document.getElementById('teachingEditPrepChecklistStatus').textContent = 'Save this class first.'; return; }
  t.prepChecklist = document.getElementById('teachingEditPrepChecklist').value.split('\n').map(s => s.trim()).filter(Boolean);
  savePreviewToStorage();
  document.getElementById('teachingEditPrepChecklistStatus').textContent = 'Saved.';
});

/* ---- Owner: Class Questions (per-class tab) ---- */
const CLASS_QUESTION_STATUS_LABELS = { pending: 'Pending', answered: 'Answered', 'addressed-in-class': 'Addressed In Class', archived: 'Archived' };
function teachingEditQuestionRowHtml(q){
  const statusClass = q.status === 'answered' || q.status === 'addressed-in-class' ? 'confirmed' : q.status === 'archived' ? 'cancelled' : 'pending';
  return '<div class="detail-section" data-class-question-id="' + escapeHtml(q.id) + '" style="padding:14px 0">' +
    '<div class="detail-section-title-row"><div class="detail-section-title">' + escapeHtml(q.name || 'Member') + ' · ' + (q.timing === 'after' ? 'After Class' : 'Before Class') + ' · ' + escapeHtml(shortDate(q.submittedAt)) + '</div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + CLASS_QUESTION_STATUS_LABELS[q.status] + '</span></div>' +
    (q.topic ? '<p style="color:var(--owner-text-muted);font-style:italic;margin:0 0 6px">' + escapeHtml(q.topic) + '</p>' : '') +
    '<p style="margin:0 0 10px">' + escapeHtml(q.question) + '</p>' +
    '<div class="booking-field full" style="margin-bottom:8px"><textarea class="class-question-answer-input" rows="2" placeholder="Write an answer…" style="background:#fdfcfb;color:var(--black);border-color:#bfbfbf">' + escapeHtml(q.answer || '') + '</textarea></div>' +
    '<div class="detail-action-row">' +
    '<button type="button" class="admin-btn-solid class-question-save-answer">Save Answer</button>' +
    '<button type="button" class="admin-btn-ghost class-question-mark-addressed">Mark Addressed In Class</button>' +
    '<button type="button" class="admin-btn-ghost class-question-archive">Archive</button>' +
    '</div></div>';
}
function renderTeachingEditQuestions(teachingId){
  const wrap = document.getElementById('teachingEditQuestionsList');
  const badge = document.getElementById('teachingEditQuestionsCount');
  if(!wrap) return;
  if(!teachingId){ wrap.innerHTML = '<p style="color:var(--owner-text-faint)">Save this class first.</p>'; if(badge) badge.hidden = true; return; }
  const items = CLASS_QUESTIONS.filter(q => q.teachingId === teachingId).sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
  wrap.innerHTML = items.length === 0 ? '<p style="color:var(--owner-text-faint)">No questions yet.</p>' : items.map(teachingEditQuestionRowHtml).join('');
  const pending = items.filter(q => q.status === 'pending').length;
  if(badge){ badge.hidden = pending === 0; badge.textContent = String(pending); }
}
document.getElementById('teachingEditQuestionsList').addEventListener('click', event => {
  const row = event.target.closest('[data-class-question-id]');
  if(!row) return;
  const q = CLASS_QUESTIONS.find(x => x.id === row.dataset.classQuestionId);
  if(!q) return;
  const teachingId = document.getElementById('teachingEditId').value;
  if(event.target.closest('.class-question-save-answer')){
    const answer = row.querySelector('.class-question-answer-input').value.trim();
    q.answer = answer; q.answeredAt = new Date().toISOString();
    if(answer && q.status === 'pending') q.status = 'answered';
    saveClassQuestions();
    if(q.uid) pushMemberNotification(q.uid, 'question-answered', 'Question Answered', (TEACHINGS[teachingId] ? TEACHINGS[teachingId].title : 'Your class') + ' — the ministry team answered your question.');
    renderTeachingEditQuestions(teachingId);
  } else if(event.target.closest('.class-question-mark-addressed')){
    q.status = 'addressed-in-class'; saveClassQuestions(); renderTeachingEditQuestions(teachingId);
  } else if(event.target.closest('.class-question-archive')){
    q.status = 'archived'; saveClassQuestions(); renderTeachingEditQuestions(teachingId);
  }
});

/* ---- Owner: Class Announcements (per-class tab) ---- */
document.getElementById('classAnnStatus').addEventListener('change', () => {
  document.getElementById('classAnnScheduleField').hidden = document.getElementById('classAnnStatus').value !== 'scheduled';
});
let classAnnEditingId = null;
function teachingEditAnnouncementRowHtml(a){
  const statusClass = a.status === 'published' ? 'published' : a.status === 'scheduled' ? 'pending' : a.status === 'archived' ? 'cancelled' : 'draft';
  return '<div class="detail-section" data-class-ann-id="' + escapeHtml(a.id) + '" style="padding:14px 0">' +
    '<div class="detail-section-title-row"><div class="detail-section-title">' + escapeHtml(a.title) + (a.pinned ? ' · 📌 Pinned' : '') + '</div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + escapeHtml(a.status) + '</span></div>' +
    '<p style="margin:0 0 10px;color:var(--owner-text-muted)">' + escapeHtml(a.body) + '</p>' +
    '<div class="detail-action-row">' +
    '<button type="button" class="admin-btn-ghost class-ann-edit">Edit</button>' +
    '<button type="button" class="admin-btn-ghost class-ann-pin">' + (a.pinned ? 'Unpin' : 'Pin') + '</button>' +
    (a.status !== 'archived' ? '<button type="button" class="admin-btn-ghost class-ann-archive">Archive</button>' : '') +
    '</div></div>';
}
function renderTeachingEditAnnouncements(teachingId){
  const wrap = document.getElementById('teachingEditAnnouncementsList');
  if(!wrap) return;
  if(!teachingId){ wrap.innerHTML = '<p style="color:var(--owner-text-faint)">Save this class first.</p>'; return; }
  const items = CLASS_ANNOUNCEMENTS.filter(a => a.teachingId === teachingId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  wrap.innerHTML = items.length === 0 ? '<p style="color:var(--owner-text-faint)">No announcements yet.</p>' : items.map(teachingEditAnnouncementRowHtml).join('');
}
document.getElementById('classAnnPublishBtn').addEventListener('click', () => {
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(!teachingId || !t) return;
  const title = document.getElementById('classAnnTitle').value.trim();
  const body = document.getElementById('classAnnBody').value.trim();
  const status = document.getElementById('classAnnStatus').value;
  const pinned = document.getElementById('classAnnPinned').checked;
  const publishAtRaw = document.getElementById('classAnnPublishAt').value;
  if(!title || !body){ document.getElementById('classAnnStatusMsg').textContent = 'Add a title and body.'; return; }
  const publishAt = status === 'scheduled' && publishAtRaw ? new Date(publishAtRaw).toISOString() : new Date().toISOString();
  if(classAnnEditingId){
    const existing = CLASS_ANNOUNCEMENTS.find(a => a.id === classAnnEditingId);
    if(existing) Object.assign(existing, { title, body, status, pinned, publishAt });
    classAnnEditingId = null;
  } else {
    CLASS_ANNOUNCEMENTS.unshift({ id: 'ann-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), teachingId, title, body, status, pinned, publishAt, createdAt: new Date().toISOString() });
  }
  saveClassAnnouncements();
  document.getElementById('classAnnTitle').value = '';
  document.getElementById('classAnnBody').value = '';
  document.getElementById('classAnnStatus').value = 'published';
  document.getElementById('classAnnPinned').checked = false;
  document.getElementById('classAnnScheduleField').hidden = true;
  renderTeachingEditAnnouncements(teachingId);
  if(status === 'published'){
    const enrolled = DEMO_TEACHING_REGISTRATIONS.filter(r => r.teachingId === teachingId && r.status !== 'cancelled' && r.uid);
    enrolled.forEach(r => pushMemberNotification(r.uid, 'new-announcement', 'New Announcement', t.title + ' — "' + title + '"'));
    document.getElementById('classAnnStatusMsg').textContent = 'Published — ' + enrolled.length + ' enrolled member' + (enrolled.length === 1 ? '' : 's') + ' notified in-portal.';
  } else {
    document.getElementById('classAnnStatusMsg').textContent = 'Saved as ' + status + '.';
  }
});
document.getElementById('classAnnPreviewBtn').addEventListener('click', () => {
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(!teachingId || !t){ document.getElementById('classAnnStatusMsg').textContent = 'Save this class first.'; return; }
  const title = document.getElementById('classAnnTitle').value.trim() || '(untitled — draft preview)';
  const body = document.getElementById('classAnnBody').value.trim();
  const pinned = document.getElementById('classAnnPinned').checked;
  // Transient only — never pushed to CLASS_ANNOUNCEMENTS/saved, so
  // nothing here counts as "publishing" this draft, regardless of
  // whatever status (Draft/Scheduled/Published) is selected above.
  ownerPreviewDraftOverlay = {
    teachingId, listKind: 'announcement',
    item: { id: 'draft-preview', title, body, pinned, publishAt: new Date().toISOString(), createdAt: new Date().toISOString() }
  };
  document.getElementById('classAnnStatusMsg').textContent = 'Showing this draft in Member View — it has not been published.';
  document.getElementById('teachingEditDialog').close();
  enterOwnerMemberPreview(undefined, teachingId);
});
document.getElementById('teachingEditAnnouncementsList').addEventListener('click', event => {
  const row = event.target.closest('[data-class-ann-id]');
  if(!row) return;
  const a = CLASS_ANNOUNCEMENTS.find(x => x.id === row.dataset.classAnnId);
  if(!a) return;
  const teachingId = document.getElementById('teachingEditId').value;
  if(event.target.closest('.class-ann-edit')){
    classAnnEditingId = a.id;
    document.getElementById('classAnnTitle').value = a.title;
    document.getElementById('classAnnBody').value = a.body;
    document.getElementById('classAnnStatus').value = a.status;
    document.getElementById('classAnnPinned').checked = a.pinned;
    document.getElementById('classAnnScheduleField').hidden = a.status !== 'scheduled';
    document.getElementById('classAnnStatusMsg').textContent = 'Editing "' + a.title + '" — Save Announcement to update it.';
  } else if(event.target.closest('.class-ann-pin')){
    a.pinned = !a.pinned; saveClassAnnouncements(); renderTeachingEditAnnouncements(teachingId);
  } else if(event.target.closest('.class-ann-archive')){
    a.status = 'archived'; saveClassAnnouncements(); renderTeachingEditAnnouncements(teachingId);
  }
});

/* ---- Owner: Class Waitlist (per-class tab) ---- */
const CLASS_WAITLIST_STATUS_LABELS = { waiting: 'Waiting', 'offer-sent': 'Offer Sent', registered: 'Registered', expired: 'Expired', removed: 'Removed' };
function teachingEditWaitlistRowHtml(w){
  const status = liveWaitlistStatus(w);
  const statusClass = status === 'registered' ? 'confirmed' : status === 'offer-sent' ? 'pending' : status === 'waiting' ? 'draft' : 'cancelled';
  const position = status === 'waiting' ? waitlistPosition(w) : null;
  return '<div class="admin-teaching-row" data-class-waitlist-id="' + escapeHtml(w.id) + '">' +
    '<div class="admin-teaching-info"><div class="admin-teaching-title-row"><strong>' + (position ? '#' + position + ' — ' : '') + escapeHtml(w.name) + '</strong>' +
    '<span class="admin-status-pill ' + statusClass + '">' + CLASS_WAITLIST_STATUS_LABELS[status] + '</span></div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(w.email) + (w.phone ? ' · ' + escapeHtml(w.phone) : '') + ' · Joined ' + escapeHtml(shortDate(w.joinedAt)) + '</div></div>' +
    '<div class="admin-teaching-actions" style="display:flex;gap:6px;flex-wrap:wrap">' +
    (status === 'waiting' ? '<button type="button" class="admin-btn-solid class-waitlist-offer">Send Offer</button>' : '') +
    (status !== 'removed' && status !== 'registered' ? '<button type="button" class="admin-btn-ghost class-waitlist-remove">Remove</button>' : '') +
    '</div></div>';
}
function renderTeachingEditWaitlist(teachingId){
  const wrap = document.getElementById('teachingEditWaitlistList');
  const statsWrap = document.getElementById('teachingEditWaitlistStats');
  const badge = document.getElementById('teachingEditWaitlistCount');
  if(!wrap) return;
  if(!teachingId){ wrap.innerHTML = '<p style="color:var(--owner-text-faint)">Save this class first.</p>'; if(statsWrap) statsWrap.innerHTML = ''; if(badge) badge.hidden = true; return; }
  const items = waitlistFor(teachingId);
  const waiting = items.filter(w => w.status === 'waiting').length;
  const offered = items.filter(w => w.status === 'offer-sent').length;
  if(statsWrap) statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Waiting</span><strong>' + waiting + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Offer Sent</span><strong>' + offered + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Registered From Waitlist</span><strong>' + items.filter(w => w.status === 'registered').length + '</strong></div>';
  wrap.innerHTML = items.length === 0 ? '<p style="color:var(--owner-text-faint)">Nobody has joined the waitlist for this class yet.</p>' : items.map(teachingEditWaitlistRowHtml).join('');
  if(badge){ badge.hidden = waiting === 0; badge.textContent = String(waiting); }
}
document.getElementById('teachingEditWaitlistList').addEventListener('click', event => {
  const row = event.target.closest('[data-class-waitlist-id]');
  if(!row) return;
  const w = CLASS_WAITLIST.find(x => x.id === row.dataset.classWaitlistId);
  if(!w) return;
  const teachingId = document.getElementById('teachingEditId').value;
  const t = TEACHINGS[teachingId];
  if(event.target.closest('.class-waitlist-offer')){
    w.status = 'offer-sent';
    w.offerExpiresAt = new Date(Date.now() + 2 * 3600000).toISOString();
    saveClassWaitlist();
    if(w.uid) pushMemberNotification(w.uid, 'waitlist-offer', 'A Seat Is Available', (t ? t.title : 'A class') + ' — you have 2 hours to claim your spot.');
    renderTeachingEditWaitlist(teachingId);
  } else if(event.target.closest('.class-waitlist-remove')){
    w.status = 'removed'; saveClassWaitlist(); renderTeachingEditWaitlist(teachingId);
  }
});

function fillTeachingEditForm(t, zoom){
  const g = id => document.getElementById(id);
  g('teachingEditId').value = t ? t.id : '';
  g('teachingEditTitle').textContent = t ? 'Edit Teaching' : 'New Teaching';
  g('teachingEditTitleInput').value = t ? t.title || '' : '';
  g('teachingEditSubtitle').value = t ? t.subtitle || '' : '';
  g('teachingEditShortDesc').value = t ? t.shortDescription || '' : '';
  g('teachingEditFullDesc').value = t ? t.fullDescription || '' : '';
  g('teachingEditLearn').value = t && t.whatYouWillLearn ? t.whatYouWillLearn.join('\n') : '';
  g('teachingEditInstructor').value = t ? (t.instructor || 'The Unveiled Assembly') : 'The Unveiled Assembly';
  g('teachingEditCategory').value = t ? t.category || '' : '';
  g('teachingEditDate').value = t ? t.date || '' : '';
  g('teachingEditStartTime').value = t ? t.startTime || TEACHING_PAGE_SETTINGS.defaultThursdayTime : TEACHING_PAGE_SETTINGS.defaultThursdayTime;
  g('teachingEditEndTime').value = t ? t.endTime || '' : '';
  g('teachingEditTimeZone').value = 'America/New_York';
  g('teachingEditPrice').value = t && t.price ? t.price : '';
  const isPaid = !!(t && t.price);
  document.querySelectorAll('#teachingEditFreePaidRow .admin-tab').forEach(b => b.classList.toggle('active', (b.dataset.freePaid === 'paid') === isPaid));
  document.getElementById('teachingEditPriceFieldWrap').hidden = !isPaid;
  g('teachingEditCapacity').value = t && t.capacity ? t.capacity : '';
  g('teachingEditUnlimited').checked = t ? !!t.unlimitedCapacity : true;
  g('teachingEditFormat').value = t ? t.format || 'zoom' : 'zoom';
  g('teachingEditLocation').value = t ? t.location || '' : '';
  g('teachingEditZoomUrl').value = zoom ? zoom.zoomUrl || '' : '';
  g('teachingEditZoomId').value = zoom ? zoom.meetingId || '' : '';
  g('teachingEditZoomPasscode').value = zoom ? zoom.passcode || '' : '';
  const art = (t && t.artwork) || {};
  g('teachingEditArtHero').value = art.hero || '';
  g('teachingEditArtHeroMobile').value = art.heroMobile || '';
  g('teachingEditArtCard').value = art.card || '';
  g('teachingEditFocalX').value = art.focalX != null ? art.focalX : 50;
  g('teachingEditFocalY').value = art.focalY != null ? art.focalY : 50;
  g('teachingEditZoom').value = art.zoom != null ? art.zoom : 100;
  g('teachingEditOverlayStrength').value = art.overlayStrength != null ? art.overlayStrength : 45;
  updateHeroLivePreview();
  g('teachingEditStatus').value = t ? t.status || 'draft' : 'draft';
  g('teachingEditFeatured').checked = t ? TEACHING_PAGE_SETTINGS.featuredTeachingId === t.id : false;
  updateTeachingEditStatusPill();
  adminImagePreviewRefreshers.forEach(fn => fn());
  populateTeachingEditRegistrationTab(t);
  renderTeachingEditClassroomList(t ? t.id : null);
  g('teachingEditPrepChecklist').value = t && t.prepChecklist ? t.prepChecklist.join('\n') : '';
  document.getElementById('teachingEditPrepChecklistStatus').textContent = '';
  renderTeachingEditQuestions(t ? t.id : null);
  renderTeachingEditAnnouncements(t ? t.id : null);
  renderTeachingEditWaitlist(t ? t.id : null);
  classAnnEditingId = null;
  showTeachingEditTab('content');
}

function showTeachingEditTab(name){
  document.querySelectorAll('#teachingEditTabs .admin-step').forEach(b => b.classList.toggle('active', b.dataset.editTab === name));
  document.querySelectorAll('.admin-edit-panel').forEach(p => { p.hidden = p.dataset.editPanel !== name; });
  if(name === 'preview') renderTeachingEditFullPreview();
  const teachingId = document.getElementById('teachingEditId').value;
  if(name === 'questions') renderTeachingEditQuestions(teachingId);
  if(name === 'announcements') renderTeachingEditAnnouncements(teachingId);
  if(name === 'waitlist') renderTeachingEditWaitlist(teachingId);
}
document.getElementById('teachingEditTabs').addEventListener('click', event => {
  const btn = event.target.closest('.admin-step');
  if(btn) showTeachingEditTab(btn.dataset.editTab);
});
document.getElementById('teachingEditFreePaidRow').addEventListener('click', event => {
  const btn = event.target.closest('[data-free-paid]');
  if(!btn) return;
  document.querySelectorAll('#teachingEditFreePaidRow .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  const isPaid = btn.dataset.freePaid === 'paid';
  document.getElementById('teachingEditPriceFieldWrap').hidden = !isPaid;
  if(!isPaid) document.getElementById('teachingEditPrice').value = '';
});
function renderTeachingEditFullPreview(){
  const wrap = document.getElementById('teachingEditFullPreview');
  if(!wrap) return;
  const { publicFields } = collectTeachingEditForm();
  const previewTeaching = { ...publicFields, id: document.getElementById('teachingEditId').value || 'preview' };
  wrap.innerHTML = '<div style="border-radius:var(--owner-radius);overflow:hidden;box-shadow:var(--owner-shadow)">' + teachingHeroMediaHtml(previewTeaching).replace('teaching-hero-media', 'teaching-hero-media admin-preview-embed') +
    '<div style="background:#0c0c0e;color:#fff;padding:28px;margin-top:-1px">' +
    '<div class="admin-microlabel" style="color:#9a9aa2">Upcoming Class</div>' +
    '<h3 style="font-family:var(--serif);font-size:28px;margin:8px 0 4px">' + escapeHtml(publicFields.title || 'Untitled Class') + '</h3>' +
    (publicFields.subtitle ? '<p style="font-family:var(--serif);font-style:italic;color:#c7c7cc;margin:0 0 12px">' + escapeHtml(publicFields.subtitle) + '</p>' : '') +
    '<p style="color:#a6a6ae;font-size:13.5px;max-width:52ch">' + escapeHtml(publicFields.shortDescription || '') + '</p>' +
    '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:14px;font-family:var(--mono);font-size:11px;color:#fff">' +
    '<span>' + escapeHtml(publicFields.date ? formatTeachingDate(publicFields.date) : 'No date set') + '</span>' +
    '<span>' + escapeHtml(publicFields.startTime ? formatTeachingTime(publicFields.startTime, 'America/New_York') : '') + '</span>' +
    '<span>' + (publicFields.price ? '$' + Number(publicFields.price).toFixed(2) : 'Free') + '</span>' +
    '</div></div></div>';
}
document.getElementById('teachingEditStatus').addEventListener('change', updateTeachingEditStatusPill);

const teachingEditDialog = document.getElementById('teachingEditDialog');
const teachingEditForm = document.getElementById('teachingEditForm');
const teachingEditStatusMsg = document.getElementById('teachingEditStatusMsg');

async function openTeachingEditor(id){
  const t = id ? TEACHINGS[id] : null;
  const zoom = id ? await fetchTeachingZoomInfo(id) : {};
  fillTeachingEditForm(t, zoom);
  teachingEditStatusMsg.textContent = '';
  teachingEditDialog.showModal();
}
document.getElementById('teachingMgrNewBtn').addEventListener('click', () => openTeachingEditor(null));
document.getElementById('closeTeachingEdit').addEventListener('click', () => teachingEditDialog.close());
teachingEditDialog.addEventListener('click', event => {
  if(event.target === teachingEditDialog) teachingEditDialog.close();
});

async function performTeachingSave(mode){
  const existingId = document.getElementById('teachingEditId').value || null;
  const { publicFields, zoomFields, makeFeatured } = collectTeachingEditForm();
  if(!publicFields.title || !publicFields.date || !publicFields.startTime){
    teachingEditStatusMsg.textContent = 'Title, date, and start time are required.';
    return null;
  }
  if(mode === 'draft') publicFields.status = 'draft';
  if(mode === 'publish' && publicFields.status === 'draft') publicFields.status = 'published';
  teachingEditStatusMsg.textContent = mode === 'preview' ? 'Saving preview…' : 'Saving…';
  try {
    const id = await saveTeaching(publicFields, zoomFields, existingId, makeFeatured);
    document.getElementById('teachingEditId').value = id;
    document.getElementById('teachingEditStatus').value = publicFields.status;
    updateTeachingEditStatusPill();
    renderTeachingManager();
    renderPublicTeachingPages();
    return id;
  } catch (err) {
    console.error('saveTeaching failed', err);
    teachingEditStatusMsg.textContent = 'Could not save that teaching — ' + (err && err.message ? err.message : 'please try again.');
    return null;
  }
}

document.getElementById('teachingEditSaveDraftBtn').addEventListener('click', async () => {
  const id = await performTeachingSave('draft');
  if(id) teachingEditStatusMsg.textContent = DEMO_MODE ? 'Draft saved to preview.' : 'Draft saved.';
});

document.getElementById('teachingEditPreviewBtn').addEventListener('click', async () => {
  const id = await performTeachingSave('preview');
  if(!id) return;
  teachingEditStatusMsg.textContent = 'Opening preview…';
  window.open(BASE + 'teaching-detail.html?id=' + encodeURIComponent(id), '_blank');
  teachingEditStatusMsg.textContent = DEMO_MODE
    ? 'Saved to this browser\'s preview and opened in a new tab.'
    : 'Saved and opened in a new tab.';
});

teachingEditForm.addEventListener('submit', async event => {
  event.preventDefault();
  const id = await performTeachingSave('publish');
  if(!id) return;
  teachingEditStatusMsg.textContent = DEMO_MODE
    ? 'Saved to preview — stays in this browser as you navigate and reload.'
    : 'Published — live on the public Teaching page now.';
});

document.getElementById('teachingEditOpenRegistrantsBtn').addEventListener('click', () => {
  const id = document.getElementById('teachingEditId').value;
  if(id) openTeachingRegistrants(id);
});

async function duplicateTeachingRecord(publicSource, zoomSource){
  const publicFields = JSON.parse(JSON.stringify(publicSource));
  delete publicFields.id;
  publicFields.title = (publicFields.title || 'Untitled') + ' (Copy)';
  publicFields.status = 'draft';
  const zoomFields = zoomSource ? JSON.parse(JSON.stringify(zoomSource)) : { zoomUrl: '', meetingId: '', passcode: '' };
  return saveTeaching(publicFields, zoomFields, null, false);
}

document.getElementById('teachingEditDuplicateBtn').addEventListener('click', async () => {
  const { publicFields, zoomFields } = collectTeachingEditForm();
  if(!publicFields.title){ teachingEditStatusMsg.textContent = 'Enter a title before duplicating.'; return; }
  teachingEditStatusMsg.textContent = 'Duplicating…';
  try {
    const newId = await duplicateTeachingRecord(publicFields, zoomFields);
    renderTeachingManager();
    renderPublicTeachingPages();
    await openTeachingEditor(newId);
    teachingEditStatusMsg.textContent = 'Duplicated as a new draft — adjust the date and publish when ready.';
  } catch (err) {
    console.error('duplicate teaching failed', err);
    teachingEditStatusMsg.textContent = 'Could not duplicate that teaching — ' + (err && err.message ? err.message : 'please try again.');
  }
});

/* ---- Registrants dialog ---- */
const teachingRegistrantsDialog = document.getElementById('teachingRegistrantsDialog');
let teachingRegistrantsCache = [];

function teachingRegistrantRowHtml(r){
  return '<div class="portal-row" style="padding:8px 0">' +
    '<div><strong>' + escapeHtml(r.firstName + ' ' + r.lastName) + '</strong><small>' + escapeHtml(r.email) +
    (r.phone ? ' · ' + escapeHtml(r.phone) : '') +
    '<br><span style="font-family:var(--font-mono);font-size:10px;letter-spacing:.04em">Registered ' + escapeHtml(formatRegisteredAt(r.registeredAt)) + '</span></small></div>' +
    '<span class="portal-access">' + escapeHtml(r.status === 'confirmed' ? 'Confirmed' : r.status === 'cancelled' ? 'Cancelled' : r.status === 'refunded' ? 'Refunded' : 'Pending Payment') + '</span>' +
    '</div>';
}

async function openTeachingRegistrants(id){
  const t = TEACHINGS[id];
  if(!t) return;
  document.getElementById('teachingRegistrantsTitle').textContent = t.title || 'Registrants';
  document.getElementById('teachingRegistrantsList').innerHTML = '<p style="color:#656565">Loading…</p>';
  document.getElementById('teachingRegistrantsSearch').value = '';
  teachingRegistrantsDialog.showModal();
  teachingRegistrantsCache = await fetchTeachingRegistrations(id);
  const revenue = teachingRegistrantsCache.filter(r => r.status !== 'cancelled').length * (t.price || 0);
  document.getElementById('teachingRegistrantsSummary').textContent =
    'Registered: ' + teachingRegistrantsCache.length +
    (t.unlimitedCapacity ? '' : ' · Capacity: ' + (t.capacity || '—')) +
    (t.price ? ' · Revenue (once paid): $' + revenue.toFixed(2) : '');
  renderTeachingRegistrantsList(teachingRegistrantsCache);
}
function renderTeachingRegistrantsList(rows){
  const container = document.getElementById('teachingRegistrantsList');
  container.innerHTML = rows.length === 0
    ? '<p style="color:#8a8a8a;font-size:12px">No registrations yet.</p>'
    : rows.map(teachingRegistrantRowHtml).join('');
}
document.getElementById('closeTeachingRegistrants').addEventListener('click', () => teachingRegistrantsDialog.close());
teachingRegistrantsDialog.addEventListener('click', event => {
  if(event.target === teachingRegistrantsDialog) teachingRegistrantsDialog.close();
});
document.getElementById('teachingRegistrantsSearch').addEventListener('input', event => {
  const q = event.target.value.trim().toLowerCase();
  renderTeachingRegistrantsList(!q ? teachingRegistrantsCache : teachingRegistrantsCache.filter(r =>
    (r.firstName + ' ' + r.lastName + ' ' + r.email).toLowerCase().includes(q)));
});

/* =================================================================
   Class Registrations — Owner Portal (Calendly-style roster, kept as
   its own system separate from One-on-One Bookings per requirement).
   Reads/writes the same classRegistrationSource() array the public
   checkout writes to via createTeachingRegistration — this is the
   real registration data, not a parallel demo list — persisted to
   this browser's localStorage like the rest of the Teaching preview.
   ================================================================= */
function classRegistrationSource(){
  return (DEMO_MODE || (ownerSim && ownerSim.isActive()))
    ? DEMO_TEACHING_REGISTRATIONS
    : OWNER_ALL_REGISTRATIONS_CACHE;
}
const CLASS_REG_STATUS_LABELS = { confirmed: 'Confirmed', complimentary: 'Complimentary', pending_payment: 'Pending', cancelled: 'Cancelled', refunded: 'Refunded' };
const CLASS_REG_ATTENDANCE_LABELS = { attended: 'Attended', 'no-show': 'No Show', 'not-marked': 'Not Marked' };
function formatRegisteredAt(iso){
  if(!iso) return '—';
  const d = typeof iso.toDate === 'function' ? iso.toDate() : new Date(iso);
  if(Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(d) +
    ' · ' + new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(d) + ' ET';
}
function classRegPaymentStatus(item){
  if(item.status === 'refunded' || item.paymentStatus === 'refunded') return 'refunded';
  return verifiedPaymentRecord(item) ? 'paid' : 'unpaid';
}
function bookingPaymentStatus(item){
  // Refund is tracked separately from the appointment lifecycle status
  // (pending/confirmed/completed/cancelled/declined) on purpose — an
  // appointment can be cancelled without a refund having happened yet,
  // or refunded after the fact, without touching the existing
  // Appointments-tab filters that key off `status`.
  if(item.paymentRefunded) return 'refunded';
  return Number(item.amountPaid) > 0 ? 'paid' : 'unpaid';
}
// No real payment processor is connected (see the disabled card-demo
// fieldsets on every checkout form) — this stands in for whatever
// processor reference ID would come back once one is, so the Payments
// view has something concrete to point at. Clearly "PVW" (preview)
// prefixed so it's never mistaken for a real transaction id.
function synthesizeTransactionId(){
  return 'PVW-' + Math.random().toString(36).slice(2, 8).toUpperCase();
}
function markBookingPaid(b){
  const price = SESSION_TYPES[b.sessionType] ? Number(SESSION_TYPES[b.sessionType].price) || 0 : 0;
  if(price > 0){
    b.amountPaid = price;
    b.paymentRefunded = false;
    if(!b.transactionId) b.transactionId = synthesizeTransactionId();
  }
}
function classRegPopulateClassFilter(){
  const sel = document.getElementById('classRegClassFilter');
  if(!sel) return;
  const current = sel.value || 'all';
  const options = Object.values(TEACHINGS).filter(t => !t.archived)
    .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  sel.innerHTML = '<option value="all">All Classes</option>' +
    options.map(t => '<option value="' + escapeHtml(t.id) + '">' + escapeHtml(t.title || 'Untitled') + '</option>').join('');
  if(options.some(t => t.id === current)) sel.value = current;
}
function classRegFilteredList(){
  const q = (document.getElementById('classRegSearch')?.value || '').trim().toLowerCase();
  const classId = document.getElementById('classRegClassFilter')?.value || 'all';
  const status = document.getElementById('classRegStatusFilter')?.value || 'all';
  const payment = document.getElementById('classRegPaymentFilter')?.value || 'all';
  return classRegistrationSource().filter(r => {
    if(classId !== 'all' && r.teachingId !== classId) return false;
    if(status !== 'all' && r.status !== status) return false;
    if(payment !== 'all' && classRegPaymentStatus(r) !== payment) return false;
    if(q && !((r.firstName + ' ' + r.lastName + ' ' + r.email + ' ' + (r.phone || '') + ' ' + (r.confirmationId || '') + ' ' + r.teachingTitle).toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0));
}
function classRegSearchMatch(r, q){
  return (r.firstName + ' ' + r.lastName + ' ' + r.email + ' ' + (r.phone || '') + ' ' + (r.confirmationId || '')).toLowerCase().includes(q);
}
const NOTIF_TYPE_LABELS = { 'confirmation': 'Confirmation', 'reminder-24h': '24-Hour Reminder', 'resend': 'Resend Confirmation' };
function notifLogRowHtml(entry){
  const statusClass = entry.status === 'sent' ? 'confirmed' : entry.status === 'passed' ? 'not-marked' : 'pending';
  return '<div class="portal-row" style="padding:8px 0">' +
    '<div><strong>' + escapeHtml(NOTIF_TYPE_LABELS[entry.type] || entry.type) + ' · ' + escapeHtml(entry.channel.toUpperCase()) + '</strong>' +
    '<small>' + (entry.at ? escapeHtml(formatRegisteredAt(entry.at)) : 'Not sent yet — Preview Mode simulation') + '</small></div>' +
    '<span class="admin-status-pill ' + statusClass + '">' + escapeHtml(entry.status) + '</span>' +
    '</div>';
}
// Deliberately just Name / Confirmation ID / Registered At / Payment /
// Status / Actions — attendance and notification detail moved to their
// own Attendance tab and the registrant detail drawer's Confirmation
// History section, so this row stays scannable at a glance.
function classRegRowHtml(item){
  const statusClass = item.status === 'pending_payment' ? 'pending' : item.status;
  const paymentStatus = classRegPaymentStatus(item);
  const paymentLabel = paymentStatus === 'paid' ? 'Paid' : paymentStatus === 'refunded' ? 'Refunded' : 'Unpaid';
  return '<div class="admin-teaching-row" data-classreg-row="' + escapeHtml(item.id) + '" style="cursor:pointer">' +
    '<div class="admin-teaching-info">' +
    '<div class="admin-teaching-title-row"><strong>' + escapeHtml((item.firstName + ' ' + item.lastName).trim() || 'Registrant') + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(statusClass) + '">' + escapeHtml(CLASS_REG_STATUS_LABELS[item.status] || item.status) + '</span>' +
    '<span class="admin-status-pill ' + escapeHtml(paymentStatus) + '">' + escapeHtml(paymentLabel) + '</span>' +
    '</div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(item.teachingTitle || 'Class') +
    ' · <span style="font-family:var(--font-mono)">' + escapeHtml(item.confirmationId || '—') + '</span>' +
    ' · Registered ' + escapeHtml(formatRegisteredAt(item.registeredAt)) + '</div>' +
    '</div>' +
    '<div class="admin-teaching-actions"><button type="button" class="admin-btn-ghost" data-classreg-view="' + escapeHtml(item.id) + '">View</button></div>' +
    '</div>';
}
function renderClassRegList(){
  const wrap = document.getElementById('classRegList');
  if(!wrap) return;
  const rows = classRegFilteredList();
  wrap.innerHTML = rows.length === 0
    ? '<p style="color:var(--owner-text-faint)">No registrations match these filters.</p>'
    : rows.map(classRegRowHtml).join('');
}
/* ---- Overview tab ---- */
function renderClassRegOverview(){
  const statsWrap = document.getElementById('classRegOverviewStats');
  if(!statsWrap) return;
  const confirmed = classRegistrationSource().filter(r => r.status === 'confirmed').length;
  const pending = classRegistrationSource().filter(r => r.status === 'pending_payment').length;
  const active = classRegistrationSource().filter(r => r.status !== 'cancelled');
  const revenue = active.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  let seatsRemaining = 0;
  Object.values(TEACHINGS).filter(t => !t.archived && t.unlimitedCapacity === false).forEach(t => {
    const registered = classRegistrationSource().filter(r => r.teachingId === t.id && r.status !== 'cancelled').length;
    seatsRemaining += Math.max(0, (Number(t.capacity) || 0) - registered);
  });
  statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Total Registered</span><strong>' + classRegistrationSource().length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Confirmed</span><strong>' + confirmed + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Pending</span><strong>' + pending + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Seats Remaining</span><strong>' + seatsRemaining + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  const upcoming = Object.values(TEACHINGS).filter(t => !t.archived && t.date && !teachingIsPast(t))
    .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  const next = upcoming[0];
  const nextWrap = document.getElementById('classRegNextClass');
  if(nextWrap) nextWrap.innerHTML = next
    ? '<div class="portal-row"><div><strong>' + escapeHtml(next.title) + '</strong><small>' + escapeHtml(formatTeachingDate(next.date)) + ' · ' + escapeHtml(formatTeachingTime(next.startTime, next.timeZone)) + '</small></div></div>'
    : '<p class="admin-hint">No upcoming classes scheduled.</p>';
  const recentWrap = document.getElementById('classRegRecentList');
  if(recentWrap){
    const recent = [...classRegistrationSource()].sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0)).slice(0, 5);
    recentWrap.innerHTML = recent.length ? recent.map(classRegRowHtml).join('') : '<p class="admin-hint">No registrations yet.</p>';
  }
  const activityWrap = document.getElementById('classRegRecentActivity');
  if(activityWrap){
    const recentActivity = DEMO_NOTIFICATIONS.filter(n => /Registration|Refund/.test(n.title || '')).slice(0, 6);
    activityWrap.innerHTML = recentActivity.length
      ? recentActivity.map(n => '<div class="portal-row"><div><strong>' + escapeHtml(n.title) + '</strong><small>' + escapeHtml(n.detail || '') + '</small></div></div>').join('')
      : '<p class="admin-hint">No recent activity.</p>';
  }
}
/* ---- Attendance tab ---- */
let classRegAttendanceActiveFilter = 'all';
function classRegAttendanceRowHtml(item){
  const attendance = item.attendanceStatus || 'not-marked';
  return '<div class="admin-teaching-row" data-classreg-att-row="' + escapeHtml(item.id) + '">' +
    '<div class="admin-teaching-info" style="cursor:pointer" data-classreg-view="' + escapeHtml(item.id) + '">' +
    '<div class="admin-teaching-title-row"><strong>' + escapeHtml((item.firstName + ' ' + item.lastName).trim() || 'Registrant') + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(attendance) + '">' + escapeHtml(CLASS_REG_ATTENDANCE_LABELS[attendance] || attendance) + '</span></div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(item.teachingTitle || 'Class') + (item.teachingDate ? ' · ' + escapeHtml(formatTeachingDate(item.teachingDate)) : '') + '</div>' +
    '</div>' +
    '<div class="admin-teaching-actions" style="display:flex;gap:6px;flex-wrap:wrap">' +
    '<button type="button" class="admin-btn-ghost" data-classreg-quick-attendance="attended" data-classreg-id="' + escapeHtml(item.id) + '">Attended</button>' +
    '<button type="button" class="admin-btn-ghost" data-classreg-quick-attendance="no-show" data-classreg-id="' + escapeHtml(item.id) + '">No Show</button>' +
    '</div></div>';
}
function classRegAttendanceFilteredList(){
  const rows = classRegistrationSource().filter(r => r.status !== 'cancelled');
  if(classRegAttendanceActiveFilter === 'all') return rows;
  return rows.filter(r => (r.attendanceStatus || 'not-marked') === classRegAttendanceActiveFilter);
}
function renderClassRegAttendanceList(){
  const wrap = document.getElementById('classRegAttendanceList');
  if(!wrap) return;
  const rows = classRegAttendanceFilteredList();
  wrap.innerHTML = rows.length === 0 ? '<p style="color:var(--owner-text-faint)">No registrations to show.</p>' : rows.map(classRegAttendanceRowHtml).join('');
}
/* ---- Payments tab ---- */
function classRegPaymentRowHtml(item){
  const paymentStatus = classRegPaymentStatus(item);
  const label = paymentStatus === 'paid' ? 'Paid' : paymentStatus === 'refunded' ? 'Refunded' : 'Unpaid';
  return '<div class="admin-teaching-row" data-classreg-row="' + escapeHtml(item.id) + '" style="cursor:pointer">' +
    '<div class="admin-teaching-info">' +
    '<div class="admin-teaching-title-row"><strong>$' + (Number(item.amountPaid) || 0).toFixed(2) + '</strong>' +
    '<span class="admin-status-pill ' + escapeHtml(paymentStatus) + '">' + escapeHtml(label) + '</span></div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(item.teachingTitle || 'Class') + ' · ' + escapeHtml((item.firstName + ' ' + item.lastName).trim()) +
    ' · <span style="font-family:var(--font-mono)">' + escapeHtml(item.confirmationId || '—') + '</span>' +
    (item.transactionId ? ' · <span style="font-family:var(--font-mono)">' + escapeHtml(item.transactionId) + '</span>' : '') + '</div>' +
    '</div><div class="admin-teaching-actions"><button type="button" class="admin-btn-ghost" data-classreg-view="' + escapeHtml(item.id) + '">View</button></div></div>';
}
function classRegPaymentsFilteredList(){
  return classRegistrationSource().filter(r => (Number(r.amountPaid) > 0 || r.status === 'pending_payment') && !isStripeTestRecord(r))
    .sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0));
}
function renderClassRegPayments(){
  const statsWrap = document.getElementById('classRegPaymentsStats');
  const listWrap = document.getElementById('classRegPaymentsList');
  if(!listWrap) return;
  const rows = classRegPaymentsFilteredList();
  const paid = rows.filter(r => classRegPaymentStatus(r) === 'paid');
  const refunded = rows.filter(r => classRegPaymentStatus(r) === 'refunded');
  const revenue = paid.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  if(statsWrap) statsWrap.innerHTML =
    '<div class="admin-stat-tile"><span>Paid</span><strong>' + paid.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Refunded</span><strong>' + refunded.length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
  listWrap.innerHTML = rows.length === 0 ? '<p style="color:var(--owner-text-faint)">No payment activity yet.</p>' : rows.map(classRegPaymentRowHtml).join('');
}
/* ---- Lookup tab ---- */
function classRegLookupFilteredList(){
  const q = (document.getElementById('classRegLookupSearch')?.value || '').trim().toLowerCase();
  if(!q) return [];
  return classRegistrationSource().filter(r => classRegSearchMatch(r, q))
    .sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0));
}
function renderClassRegLookup(){
  const wrap = document.getElementById('classRegLookupResults');
  if(!wrap) return;
  const q = (document.getElementById('classRegLookupSearch')?.value || '').trim();
  if(!q){ wrap.innerHTML = '<p class="admin-hint">Enter a confirmation ID, name, email, or phone number to search.</p>'; return; }
  const rows = classRegLookupFilteredList();
  wrap.innerHTML = rows.length === 0 ? '<p style="color:var(--owner-text-faint)">No matching registrations.</p>' : rows.map(classRegRowHtml).join('');
}
function renderClassRegStats(){
  const wrap = document.getElementById('classRegStats');
  if(!wrap) return;
  const classId = document.getElementById('classRegClassFilter')?.value || 'all';
  if(classId !== 'all' && TEACHINGS[classId]){
    const t = TEACHINGS[classId];
    const rows = classRegistrationSource().filter(r => r.teachingId === classId);
    const active = rows.filter(r => r.status !== 'cancelled');
    const revenue = active.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
    const attended = rows.filter(r => r.attendanceStatus === 'attended').length;
    const capacity = t.unlimitedCapacity !== false ? null : Number(t.capacity) || 0;
    const available = capacity !== null ? Math.max(0, capacity - active.length) : null;
    wrap.innerHTML =
      '<div class="admin-stat-tile"><span>Registered</span><strong>' + active.length + (capacity !== null ? ' / ' + capacity : '') + '</strong></div>' +
      '<div class="admin-stat-tile"><span>Seats Remaining</span><strong>' + (capacity !== null ? available : 'Unlimited') + '</strong></div>' +
      '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>' +
      '<div class="admin-stat-tile"><span>Attended</span><strong>' + attended + '</strong></div>';
    return;
  }
  const active = classRegistrationSource().filter(r => r.status !== 'cancelled');
  const confirmed = classRegistrationSource().filter(r => r.status === 'confirmed').length;
  const cancelled = classRegistrationSource().filter(r => r.status === 'cancelled').length;
  const revenue = active.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  wrap.innerHTML =
    '<div class="admin-stat-tile"><span>Total Registered</span><strong>' + classRegistrationSource().length + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Confirmed</span><strong>' + confirmed + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Cancelled</span><strong>' + cancelled + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Revenue</span><strong>$' + revenue.toFixed(2) + '</strong></div>';
}
let classRegActiveTab = 'overview';
function showClassRegTab(name){
  classRegActiveTab = name;
  document.querySelectorAll('#classRegSubNav .admin-tab').forEach(b => b.classList.toggle('active', b.dataset.classregTab === name));
  document.querySelectorAll('[data-classreg-panel]').forEach(p => { p.hidden = p.dataset.classregPanel !== name; });
  renderClassRegistrationsPanel();
}
// Refreshes whichever Class Registrations tab is currently showing —
// called from every place data changes (new registration, status or
// attendance change, CSV export panel load, preview reset) so those
// call sites don't need to know which tab is active.
function renderClassRegistrationsPanel(){
  if(!document.getElementById('classRegList')) return;
  classRegPopulateClassFilter();
  if(classRegActiveTab === 'registrations'){ renderClassRegStats(); renderClassRegList(); }
  else if(classRegActiveTab === 'attendance') renderClassRegAttendanceList();
  else if(classRegActiveTab === 'payments') renderClassRegPayments();
  else if(classRegActiveTab === 'lookup') renderClassRegLookup();
  else renderClassRegOverview();
}
function classRegCsvValue(v){
  const s = String(v == null ? '' : v);
  return '"' + s.replace(/"/g, '""') + '"';
}
function exportClassRegistrationsCsv(){
  const rows = classRegFilteredList();
  const header = ['First Name', 'Last Name', 'Email', 'Phone', 'Class', 'Class Date', 'Registered At', 'Registration Status', 'Attendance', 'Payment Status', 'Amount Paid', 'Notes'];
  const lines = [header.map(classRegCsvValue).join(',')];
  rows.forEach(r => {
    lines.push([
      r.firstName, r.lastName, r.email, r.phone || '', r.teachingTitle,
      r.teachingDate ? formatTeachingDate(r.teachingDate) : '',
      formatRegisteredAt(r.registeredAt),
      CLASS_REG_STATUS_LABELS[r.status] || r.status,
      CLASS_REG_ATTENDANCE_LABELS[r.attendanceStatus || 'not-marked'],
      classRegPaymentStatus(r), (Number(r.amountPaid) || 0).toFixed(2), r.notes || ''
    ].map(classRegCsvValue).join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'class-registrations-' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
let classRegDetailId = null;
function detailFieldHtml(label, value, opts){
  const mono = opts && opts.mono ? ' mono' : '';
  const full = opts && opts.full ? ' full' : '';
  return '<div class="detail-field' + full + '"><span class="detail-field-label">' + escapeHtml(label) +
    '</span><span class="detail-field-value' + mono + '">' + escapeHtml(value || '—') + '</span></div>';
}
function detailSectionHtml(title, fieldsHtml, actionHtml){
  const heading = actionHtml
    ? '<div class="detail-section-title-row"><div class="detail-section-title">' + escapeHtml(title) + '</div>' + actionHtml + '</div>'
    : '<div class="detail-section-title">' + escapeHtml(title) + '</div>';
  return '<div class="detail-section">' + heading + '<div class="detail-grid">' + fieldsHtml + '</div></div>';
}
function appendResendToLog(log, smsConsent){
  const now = new Date().toISOString();
  log.push({ type: 'resend', channel: 'email', status: 'sent', at: now });
  if(smsConsent) log.push({ type: 'resend', channel: 'sms', status: 'sent', at: now });
  return log;
}
function openClassRegDetail(id){
  const item = classRegistrationSource().find(r => r.id === id);
  if(!item) return;
  classRegDetailId = id;
  document.getElementById('classRegDetailTitle').textContent = (item.firstName + ' ' + item.lastName).trim() || 'Registrant';
  const t = TEACHINGS[item.teachingId];
  const formatLabel = t ? (t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? ('In Person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? 'Hybrid' : 'Class') : '—';
  const paymentStatus = classRegPaymentStatus(item);
  const paymentLabel = paymentStatus === 'paid' ? 'Paid' : paymentStatus === 'refunded' ? 'Refunded' : 'Unpaid';
  document.getElementById('classRegDetailFields').innerHTML =
    detailSectionHtml('Registrant',
      detailFieldHtml('Full Name', (item.firstName + ' ' + item.lastName).trim(), { full: true }) +
      detailFieldHtml('Email', item.email) +
      detailFieldHtml('Phone', item.phone || 'Not provided')
    ) +
    detailSectionHtml('Registration',
      detailFieldHtml('Class', item.teachingTitle, { full: true }) +
      detailFieldHtml('Class Date & Time', item.teachingDate ? formatTeachingDate(item.teachingDate) + (t ? ' · ' + formatTeachingTime(t.startTime, t.timeZone) : '') : '—', { full: true }) +
      detailFieldHtml('Location', formatLabel) +
      detailFieldHtml('Registered At', formatRegisteredAt(item.registeredAt)) +
      detailFieldHtml('Confirmation ID', item.confirmationId, { mono: true, full: true })
    ) +
    detailSectionHtml('Payment',
      detailFieldHtml('Amount', '$' + (Number(item.amountPaid) || 0).toFixed(2)) +
      detailFieldHtml('Payment Status', paymentLabel) +
      detailFieldHtml('Payment Method', verifiedPaymentRecord(item) ? (item.paymentMethod || 'Verified payment') : 'Not verified / not connected') +
      detailFieldHtml('Transaction ID', item.transactionId || item.paymentIntentId || 'No verified transaction', { mono: !!(item.transactionId || item.paymentIntentId) })
    );
  const target = t ? etWallTimeToDate(item.teachingDate, hhmmToMinutes(t.startTime)) : null;
  const liveLog = notificationLogWithLiveReminders(item.notificationLog, target);
  document.getElementById('classRegDetailNotifLog').innerHTML = liveLog.length
    ? liveLog.map(notifLogRowHtml).join('')
    : '<p style="color:var(--stone);font-size:12px">No notifications logged.</p>';
  document.getElementById('classRegResendStatus').textContent = '';
  document.querySelectorAll('#classRegDetailStatusBtns [data-classreg-status]').forEach(btn => {
    btn.classList.toggle('admin-btn-solid', btn.dataset.classregStatus === item.status);
    btn.classList.toggle('admin-btn-ghost', btn.dataset.classregStatus !== item.status);
    if(btn.dataset.classregStatus === 'refunded') btn.disabled = !verifiedPaymentRecord(item);
  });
  const attendance = item.attendanceStatus || 'not-marked';
  document.querySelectorAll('#classRegDetailAttendanceBtns [data-classreg-attendance]').forEach(btn => {
    btn.classList.toggle('admin-btn-solid', btn.dataset.classregAttendance === attendance);
    btn.classList.toggle('admin-btn-ghost', btn.dataset.classregAttendance !== attendance);
  });
  document.getElementById('classRegDetailNotes').value = item.notes || '';
  document.getElementById('classRegDetailStatus').textContent = '';
  document.getElementById('classRegDetailDialog').showModal();
}
document.getElementById('classRegList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});
document.getElementById('closeClassRegDetail').addEventListener('click', () => document.getElementById('classRegDetailDialog').close());
document.getElementById('classRegDetailDialog').addEventListener('click', event => {
  if(event.target.id === 'classRegDetailDialog') document.getElementById('classRegDetailDialog').close();
});
document.getElementById('classRegResendBtn').addEventListener('click', () => {
  if(!classRegDetailId) return;
  const item = classRegistrationSource().find(r => r.id === classRegDetailId);
  if(!item) return;
  if(!(DEMO_MODE || (ownerSim && ownerSim.isActive()))){
    document.getElementById('classRegResendStatus').textContent = 'Email and SMS delivery are not connected yet, so nothing was sent.';
    return;
  }
  if(!Array.isArray(item.notificationLog)) item.notificationLog = [];
  appendResendToLog(item.notificationLog, item.smsConsent);
  saveTeachingRegistrationsToStorage();
  openClassRegDetail(classRegDetailId);
  document.getElementById('classRegResendStatus').textContent = 'Preview only — no real email' +
    (item.smsConsent ? ' or text message' : ' message') + ' was sent.';
});

/* ---------------------------------------------------------------
   One-on-One booking detail drawer — the Bookings-side counterpart to
   the class registrant drawer above. Same sectioned layout, same
   Confirmation History / Resend pattern, kept as its own dialog and
   its own DEMO_BOOKINGS-backed functions per the "keep classes and
   one-on-ones separate" rule.
   --------------------------------------------------------------- */
let bookingDetailId = null;
function openBookingDetail(id){
  const item = DEMO_BOOKINGS.find(b => b.id === id);
  if(!item) return;
  bookingDetailId = id;
  document.getElementById('bookingDetailTitle').textContent = item.name || 'Guest';
  const format = (SESSION_TYPES[item.sessionType] && SESSION_TYPES[item.sessionType].format) || 'zoom';
  const formatLabel = format === 'phone' ? 'Phone' : format === 'in-person' ? 'In Person' : 'Zoom';
  const paymentStatus = bookingPaymentStatus(item);
  const paymentLabel = paymentStatus === 'paid' ? 'Paid' : paymentStatus === 'refunded' ? 'Refunded' : 'Unpaid';
  const statusLabel = item.status === 'confirmed' ? 'Confirmed' : item.status === 'declined' ? 'Declined' : item.status === 'cancelled' ? 'Cancelled' : 'Pending';
  document.getElementById('bookingDetailFields').innerHTML =
    detailSectionHtml('Client',
      detailFieldHtml('Full Name', item.name, { full: true }) +
      detailFieldHtml('Email', item.email) +
      detailFieldHtml('Phone', item.phone || 'Not provided')
    ) +
    detailSectionHtml('Appointment',
      detailFieldHtml('Session', sessionTypeName(item.sessionType), { full: true }) +
      detailFieldHtml('Date & Time', formatLocalDateTime(item.date, item.time, item.clientTimeZone), { full: true }) +
      detailFieldHtml('Format', formatLabel) +
      detailFieldHtml('Status', statusLabel) +
      detailFieldHtml('Booked At', item.bookedAt ? formatRegisteredAt(item.bookedAt) : '—') +
      detailFieldHtml('Confirmation ID', item.confirmationId, { mono: true, full: true })
    ) +
    detailSectionHtml('Payment',
      detailFieldHtml('Amount', '$' + (Number(item.amountPaid) || 0).toFixed(2)) +
      detailFieldHtml('Payment Status', paymentLabel) +
      detailFieldHtml('Payment Method', Number(item.amountPaid) > 0 ? 'Preview Checkout (Card Demo)' : 'Not applicable') +
      detailFieldHtml('Transaction ID', item.transactionId || 'Not applicable in Preview Mode', { mono: !!item.transactionId }),
      '<button class="admin-btn-ghost" type="button" data-booking-refund-id="' + escapeHtml(item.id) + '"' + (paymentStatus !== 'paid' ? ' disabled' : '') + '>Mark Refunded</button>'
    );
  const target = item.date && item.time ? etWallTimeToDate(item.date, hhmmToMinutes(item.time)) : null;
  const liveLog = notificationLogWithLiveReminders(item.notificationLog, target);
  document.getElementById('bookingDetailNotifLog').innerHTML = liveLog.length
    ? liveLog.map(notifLogRowHtml).join('')
    : '<p style="color:var(--stone);font-size:12px">No notifications logged.</p>';
  document.getElementById('bookingDetailResendStatus').textContent = '';
  document.getElementById('bookingDetailNotes').value = item.notes || '';
  document.getElementById('bookingDetailStatus').textContent = '';
  document.getElementById('bookingDetailDialog').showModal();
}
document.getElementById('closeBookingDetail').addEventListener('click', () => document.getElementById('bookingDetailDialog').close());
document.getElementById('bookingDetailDialog').addEventListener('click', event => {
  if(event.target.id === 'bookingDetailDialog') document.getElementById('bookingDetailDialog').close();
});
document.getElementById('bookingDetailFields').addEventListener('click', event => {
  const btn = event.target.closest('[data-booking-refund-id]');
  if(!btn || btn.disabled) return;
  const item = DEMO_BOOKINGS.find(b => b.id === btn.dataset.bookingRefundId);
  if(!item) return;
  item.paymentRefunded = true;
  if(!ownerSim.isActive()) saveBookingsPreviewToStorage();
  openBookingDetail(item.id);
  document.getElementById('bookingDetailStatus').textContent = ownerSim.isActive() ? 'Marked refunded in this simulation.' : 'Marked refunded (Preview Mode — no real refund was issued).';
});
document.getElementById('bookingDetailResendBtn').addEventListener('click', () => {
  if(!bookingDetailId) return;
  const item = DEMO_BOOKINGS.find(b => b.id === bookingDetailId);
  if(!item) return;
  appendResendToLog(item.notificationLog, item.smsConsent);
  saveBookingsPreviewToStorage();
  openBookingDetail(bookingDetailId);
  document.getElementById('bookingDetailResendStatus').textContent = 'Resent — Preview Mode simulation, no real email' +
    (item.smsConsent ? ' or text message' : ' message') + ' was sent.';
});
document.getElementById('bookingDetailSaveNotesBtn').addEventListener('click', () => {
  if(!bookingDetailId) return;
  const item = DEMO_BOOKINGS.find(b => b.id === bookingDetailId);
  if(!item) return;
  item.notes = document.getElementById('bookingDetailNotes').value.trim();
  saveBookingsPreviewToStorage();
  document.getElementById('bookingDetailStatus').textContent = 'Notes saved.';
});

// Shared by the registration detail dialog and Teaching Manager → Members
// (approve / decline / remove). One code path writes the registration,
// the enrollment that unlocks access, and the member notification.
async function applyClassRegistrationStatus(item, nextStatus){
  const prevStatus = item.status;
  if(DEMO_MODE || (ownerSim && ownerSim.isActive())){
    item.status = nextStatus;
    if(nextStatus === 'confirmed' && !item.amountPaid){
      const t = TEACHINGS[item.teachingId];
      item.amountPaid = t && t.price ? Number(t.price) : item.amountPaid;
      if(item.amountPaid > 0 && !item.transactionId) item.transactionId = synthesizeTransactionId();
    }
    if(nextStatus === 'cancelled') item.amountPaid = 0;
    saveTeachingRegistrationsToStorage();
    if(nextStatus === 'cancelled' && prevStatus !== 'cancelled'){
      DEMO_NOTIFICATIONS.unshift({ id: 'n' + (++DEMO_NOTIF_SEQ), read: false, title: 'Registration Cancelled',
        detail: (item.firstName + ' ' + item.lastName).trim() + ' — ' + item.teachingTitle + '. Confirmation: ' + item.confirmationId });
      renderOwnerNotifications();
      pushMemberNotification(item.uid, 'class-cancelled', 'Class Cancelled', item.teachingTitle + ' — your registration was cancelled.');
    }
  } else {
    const grantsAccess = nextStatus === 'confirmed' || nextStatus === 'complimentary';
    const regRef = doc(db, 'teachingRegistrations', item.id);
    const enrollmentRef = item.uid ? doc(db, 'classEnrollments', item.teachingId + '_' + item.uid) : null;
    const notificationRef = item.uid ? doc(collection(db, 'memberNotifications')) : null;
    const notificationTitle = grantsAccess ? 'Classroom Access Ready'
      : nextStatus === 'cancelled' ? 'Registration Cancelled'
      : nextStatus === 'refunded' ? 'Payment Status Updated'
      : 'Registration Updated';
    const notificationDetail = (item.teachingTitle || 'Your class') + ' — ' + (grantsAccess ? 'your classroom is now available.' : 'status: ' + nextStatus.replace(/_/g, ' ') + '.');
    await runTransaction(db, async tx => {
      const patch = { status: nextStatus, accessGranted: grantsAccess, updatedAt: serverTimestamp() };
      if(nextStatus === 'refunded') patch.paymentStatus = 'refunded';
      tx.update(regRef, patch);
      if(enrollmentRef){
        if(grantsAccess){
          tx.set(enrollmentRef, {
            memberUid: item.uid,
            teachingId: item.teachingId,
            registrationId: item.id,
            confirmationId: item.confirmationId || '',
            status: 'confirmed',
            paymentStatus: item.paymentStatus || 'pending',
            accessSource: 'owner-confirmed',
            enrolledAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        } else {
          tx.delete(enrollmentRef);
        }
      }
      if(notificationRef){
        tx.set(notificationRef, {
          uid: item.uid,
          type: grantsAccess ? 'registration-confirmed' : 'registration-status',
          title: notificationTitle,
          detail: notificationDetail,
          deepLink: grantsAccess ? 'classes' : 'receipts',
          read: false,
          createdAt: serverTimestamp()
        });
      }
    });
    item.status = nextStatus;
    item.accessGranted = grantsAccess;
    if(nextStatus === 'refunded') item.paymentStatus = 'refunded';
  }
  await refreshTeachingSeatCount(item.teachingId);
}

document.getElementById('classRegDetailStatusBtns').addEventListener('click', async event => {
  const btn = event.target.closest('[data-classreg-status]');
  if(!btn || !classRegDetailId) return;
  const item = classRegistrationSource().find(r => r.id === classRegDetailId);
  if(!item) return;
  const nextStatus = btn.dataset.classregStatus;
  btn.disabled = true;
  document.getElementById('classRegDetailStatus').textContent = 'Saving…';
  try {
    await applyClassRegistrationStatus(item, nextStatus);
    openClassRegDetail(classRegDetailId);
    renderClassRegistrationsPanel();
    document.getElementById('classRegDetailStatus').textContent = 'Updated.';
  } catch (err) {
    console.error('[registrations] status update failed', err);
    document.getElementById('classRegDetailStatus').textContent = 'Could not update this registration.';
  } finally {
    btn.disabled = false;
  }
});
document.getElementById('classRegDetailAttendanceBtns').addEventListener('click', async event => {
  const btn = event.target.closest('[data-classreg-attendance]');
  if(!btn || !classRegDetailId) return;
  const item = classRegistrationSource().find(r => r.id === classRegDetailId);
  if(!item) return;
  const attendanceStatus = btn.dataset.classregAttendance;
  try {
    if(!(DEMO_MODE || (ownerSim && ownerSim.isActive()))){
      await updateDoc(doc(db, 'teachingRegistrations', item.id), { attendanceStatus, updatedAt: serverTimestamp() });
    }
    item.attendanceStatus = attendanceStatus;
    if(DEMO_MODE || (ownerSim && ownerSim.isActive())) saveTeachingRegistrationsToStorage();
    openClassRegDetail(classRegDetailId);
    renderClassRegistrationsPanel();
    document.getElementById('classRegDetailStatus').textContent = 'Updated.';
  } catch (err) {
    console.error('[registrations] attendance update failed', err);
    document.getElementById('classRegDetailStatus').textContent = 'Could not update attendance.';
  }
});
document.getElementById('classRegDetailSaveNotesBtn').addEventListener('click', async () => {
  if(!classRegDetailId) return;
  const item = classRegistrationSource().find(r => r.id === classRegDetailId);
  if(!item) return;
  const notes = document.getElementById('classRegDetailNotes').value.trim();
  try {
    if(!(DEMO_MODE || (ownerSim && ownerSim.isActive()))){
      await updateDoc(doc(db, 'teachingRegistrations', item.id), { notes, updatedAt: serverTimestamp() });
    }
    item.notes = notes;
    if(DEMO_MODE || (ownerSim && ownerSim.isActive())) saveTeachingRegistrationsToStorage();
    document.getElementById('classRegDetailStatus').textContent = 'Notes saved.';
    renderClassRegList();
  } catch (err) {
    console.error('[registrations] notes update failed', err);
    document.getElementById('classRegDetailStatus').textContent = 'Could not save notes.';
  }
});
['classRegSearch'].forEach(id => document.getElementById(id)?.addEventListener('input', renderClassRegList));
['classRegClassFilter'].forEach(id => document.getElementById(id)?.addEventListener('change', () => { renderClassRegStats(); renderClassRegList(); }));
['classRegStatusFilter', 'classRegPaymentFilter'].forEach(id => document.getElementById(id)?.addEventListener('change', renderClassRegList));
document.getElementById('classRegExportBtn')?.addEventListener('click', exportClassRegistrationsCsv);
document.getElementById('classRegSubNav')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-classreg-tab]');
  if(btn) showClassRegTab(btn.dataset.classregTab);
});
document.getElementById('classRegAttendanceSubTabs')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-attendance-filter]');
  if(!btn) return;
  classRegAttendanceActiveFilter = btn.dataset.attendanceFilter;
  document.querySelectorAll('#classRegAttendanceSubTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  renderClassRegAttendanceList();
});
document.getElementById('classRegAttendanceList')?.addEventListener('click', async event => {
  const quickBtn = event.target.closest('[data-classreg-quick-attendance]');
  if(quickBtn){
    const item = classRegistrationSource().find(r => r.id === quickBtn.dataset.classregId);
    if(item){
      const attendanceStatus = quickBtn.dataset.classregQuickAttendance;
      try {
        if(!(DEMO_MODE || (ownerSim && ownerSim.isActive()))){
          await updateDoc(doc(db, 'teachingRegistrations', item.id), { attendanceStatus, updatedAt: serverTimestamp() });
        }
        item.attendanceStatus = attendanceStatus;
        if(DEMO_MODE || (ownerSim && ownerSim.isActive())) saveTeachingRegistrationsToStorage();
        renderClassRegAttendanceList();
      } catch (err) {
        console.error('[registrations] quick attendance update failed', err);
      }
    }
    return;
  }
  const row = event.target.closest('[data-classreg-view]');
  if(row) openClassRegDetail(row.dataset.classregView);
});
document.getElementById('classRegPaymentsList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});
document.getElementById('classRegLookupSearch')?.addEventListener('input', renderClassRegLookup);
document.getElementById('classRegLookupResults')?.addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});
document.getElementById('classRegRecentList')?.addEventListener('click', event => {
  const row = event.target.closest('[data-classreg-view], [data-classreg-row]');
  if(row) openClassRegDetail(row.dataset.classregView || row.dataset.classregRow);
});

/* ---- List / calendar / tabs ---- */
let teachingMgrActiveTab = 'upcoming';

function teachingsForTab(tab){
  const all = Object.values(TEACHINGS);
  if(tab === 'drafts') return all.filter(t => t.status === 'draft');
  if(tab === 'cancelled') return all.filter(t => t.status === 'cancelled');
  if(tab === 'completed') return all.filter(t => t.status === 'completed' || (teachingIsPast(t) && t.status !== 'cancelled' && t.status !== 'draft'));
  if(tab === 'all') return all;
  return all.filter(t => t.status !== 'draft' && t.status !== 'cancelled' && t.status !== 'completed' && !teachingIsPast(t));
}

function teachingMgrRowHtml(t){
  const featured = TEACHING_PAGE_SETTINGS.featuredTeachingId === t.id;
  const art = teachingCardArt(t);
  const status = t.status || 'draft';
  return '<div class="admin-teaching-row" data-teaching-id="' + escapeHtml(t.id) + '">' +
    '<div class="admin-teaching-thumb' + (art ? '' : ' ' + teachingArtClass(t.category)) + '"' +
      (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + '></div>' +
    '<div class="admin-teaching-info">' +
    '<div class="admin-teaching-title-row"><strong>' + escapeHtml(t.title || '(untitled)') + '</strong>' +
    (featured ? '<span class="admin-featured-badge">★ Featured</span>' : '') + '</div>' +
    '<div class="admin-teaching-meta">' + escapeHtml(formatTeachingDate(t.date || '')) + ' · ' + escapeHtml(formatTeachingTime(t.startTime, t.timeZone)) +
    ' · ' + (t.price ? '$' + Number(t.price).toFixed(2) : 'Free') + '</div>' +
    '</div>' +
    '<span class="admin-status-pill ' + status + '">' + (TEACHING_STATUS_LABELS[status] || status) + '</span>' +
    '<div class="admin-teaching-actions">' +
    '<button class="admin-btn-ghost teaching-mgr-edit" type="button">Edit</button>' +
    '<button class="admin-btn-ghost teaching-mgr-preview" type="button">Preview</button>' +
    '<button class="admin-btn-ghost teaching-mgr-preview-member" type="button">Preview As Member</button>' +
    '<button class="admin-btn-ghost teaching-mgr-registrants" type="button">Registrants</button>' +
    '<button class="admin-btn-ghost teaching-mgr-duplicate" type="button">Duplicate</button>' +
    '<button class="admin-btn-ghost teaching-mgr-archive" type="button">' + (t.archived ? 'Unarchive' : 'Archive') + '</button>' +
    '</div></div>';
}

function renderTeachingMgrOverview(){
  const wrap = document.getElementById('teachingMgrOverview');
  if(!wrap) return;
  const all = Object.values(TEACHINGS);
  const counts = {
    upcoming: teachingsForTab('upcoming').length,
    drafts: all.filter(t => t.status === 'draft').length,
    completed: teachingsForTab('completed').length,
    cancelled: all.filter(t => t.status === 'cancelled').length
  };
  const featured = featuredTeaching();
  wrap.innerHTML =
    '<div class="admin-stat-tile"><span>Upcoming</span><strong>' + counts.upcoming + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Drafts</span><strong>' + counts.drafts + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Completed</span><strong>' + counts.completed + '</strong></div>' +
    '<div class="admin-stat-tile"><span>Cancelled</span><strong>' + counts.cancelled + '</strong></div>' +
    '<div class="admin-stat-tile admin-stat-tile-wide"><span>Featured Teaching</span><strong>' + (featured ? escapeHtml(featured.title) : 'None set') + '</strong></div>';
}

function renderTeachingManagerList(){
  const container = document.getElementById('teachingMgrList');
  if(!container) return;
  const items = teachingsForTab(teachingMgrActiveTab).sort((a, b) => ((a.date || '') + (a.startTime || '')).localeCompare((b.date || '') + (b.startTime || '')));
  container.innerHTML = items.length === 0
    ? '<p style="color:#8a8a8a;font-size:12px">No teachings in this view yet.</p>'
    : items.map(teachingMgrRowHtml).join('');
}

function renderTeachingManagerCalendar(){
  const container = document.getElementById('teachingMgrCalendar');
  if(!container) return;
  const items = Object.values(TEACHINGS).filter(t => t.date).sort((a, b) => (a.date + (a.startTime || '')).localeCompare(b.date + (b.startTime || '')));
  if(items.length === 0){ container.innerHTML = '<p style="color:#8a8a8a;font-size:12px">No teachings scheduled yet.</p>'; return; }
  const byMonth = {};
  items.forEach(t => { const key = t.date.slice(0, 7); (byMonth[key] = byMonth[key] || []).push(t); });
  container.innerHTML = Object.keys(byMonth).sort().map(key => {
    const [y, m] = key.split('-').map(Number);
    const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1)).toUpperCase();
    const rows = byMonth[key].map(t => {
      const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(new Date(t.date + 'T12:00:00'));
      const day = Number(t.date.split('-')[2]);
      const status = t.status || 'draft';
      return '<div class="admin-teaching-row teaching-mgr-cal-row" data-teaching-id="' + escapeHtml(t.id) + '" style="cursor:pointer">' +
        '<div class="admin-teaching-info"><div class="admin-teaching-title-row"><strong>' + escapeHtml(t.title || '(untitled)') + '</strong></div>' +
        '<div class="admin-teaching-meta">' + weekday + ' ' + day + '</div></div>' +
        '<span class="admin-status-pill ' + status + '">' + (TEACHING_STATUS_LABELS[status] || status) + '</span></div>';
    }).join('');
    return '<div style="margin-bottom:8px"><div class="admin-microlabel" style="margin-bottom:4px">' + monthLabel + '</div>' + rows + '</div>';
  }).join('');
}

function renderFeaturedTeachingPreview(){
  const wrap = document.getElementById('teachingSettingsFeaturedPreview');
  if(!wrap) return;
  const t = featuredTeaching();
  wrap.innerHTML = t ? teachingMgrRowHtml(t).replace('<div class="admin-teaching-actions">', '<div class="admin-teaching-actions" style="display:none">')
    : '<div class="admin-hint">No teaching is featured yet.</div>';
}

function populateFeaturedTeachingSelect(){
  const select = document.getElementById('teachingSettingsFeatured');
  if(!select) return;
  const current = TEACHING_PAGE_SETTINGS.featuredTeachingId;
  const items = Object.values(TEACHINGS).filter(t => t.status !== 'cancelled' && !t.archived);
  select.innerHTML = '<option value="">Automatic (next upcoming, then most recent)</option>' +
    items.map(t => '<option value="' + escapeHtml(t.id) + '">' + escapeHtml(t.title || t.id) + ' — ' + escapeHtml(formatTeachingDateShort(t.date || '')) + '</option>').join('');
  select.value = current && items.some(t => t.id === current) ? current : '';
  renderFeaturedTeachingPreview();
}
document.getElementById('teachingSettingsFeatured').addEventListener('change', () => {
  const wrap = document.getElementById('teachingSettingsFeaturedPreview');
  const id = document.getElementById('teachingSettingsFeatured').value;
  const t = id ? TEACHINGS[id] : automaticFeaturedTeaching();
  wrap.innerHTML = t ? teachingMgrRowHtml(t).replace('<div class="admin-teaching-actions">', '<div class="admin-teaching-actions" style="display:none">')
    : '<div class="admin-hint">No teaching is featured yet.</div>';
});

function renderTeachingManager(){
  if(!document.getElementById('teachingMgrList')) return;
  const notice = document.getElementById('teachingMgrModeNotice');
  if(notice){
    notice.innerHTML = DEMO_MODE
      ? '<strong>Preview Mode.</strong> Changes save to this browser only (not the real database) and stick around as you navigate and reload — use "Preview Page" to see them live, and "Reset Preview Data" to start over. Nothing here is visible to real visitors, and "Publish" only appears once this runs on theunveiledassembly.com.'
      : '<strong>Live Site.</strong> Save Draft and Publish write to the real database and update the public Teaching page immediately.';
  }
  const resetBtn = document.getElementById('teachingMgrResetPreviewBtn');
  if(resetBtn) resetBtn.hidden = !DEMO_MODE;
  renderTeachingMgrOverview();
  renderTeachingManagerList();
  renderTeachingManagerCalendar();
  populateFeaturedTeachingSelect();
  document.getElementById('teachingSettingsUpcomingCount').value = String(TEACHING_PAGE_SETTINGS.upcomingCount || 6);
  document.getElementById('teachingSettingsDefaultTime').value = TEACHING_PAGE_SETTINGS.defaultThursdayTime || '19:30';
  document.getElementById('teachingSettingsShowUpcoming').checked = TEACHING_PAGE_SETTINGS.showUpcoming !== false;
  document.getElementById('teachingSettingsShowFeatured').checked = TEACHING_PAGE_SETTINGS.showFeatured !== false;
  document.getElementById('teachingSettingsAutoArchive').checked = TEACHING_PAGE_SETTINGS.autoArchiveCompleted !== false;
  adminImagePreviewRefreshers.forEach(fn => fn());
  renderPolicyCardInto('teachingPolicyNoRefundEmbed', 'noRefund');
}

document.getElementById('teachingMgrTabs').addEventListener('click', event => {
  const btn = event.target.closest('.admin-tab');
  if(!btn) return;
  teachingMgrActiveTab = btn.dataset.teachingTab;
  document.querySelectorAll('#teachingMgrTabs .admin-tab').forEach(b => b.classList.toggle('active', b === btn));
  renderTeachingManagerList();
});

document.getElementById('teachingMgrPreviewPageBtn').addEventListener('click', () => {
  window.open(BASE + 'teachings.html', '_blank');
});
document.getElementById('teachingMgrResetPreviewBtn').addEventListener('click', () => {
  if(!confirm('Reset all preview Teaching data in this browser back to the original samples? This also removes any uploaded Media Library images, your profile photo, and any class registrations recorded in this browser. This cannot be undone.')) return;
  resetPreviewData();
  ownerProfilePhotoPending = undefined;
  renderTeachingManager();
  renderPublicTeachingPages();
  renderOwnerMediaGallery();
  renderOwnerProfilePhotoPreview();
  updateOwnerSidebarProfile();
  renderClassRegistrationsPanel();
  portalOwnerStatus.textContent = 'Preview data has been reset to the original samples.';
});
document.getElementById('teachingMgrViewList').addEventListener('click', () => {
  document.getElementById('teachingMgrList').hidden = false;
  document.getElementById('teachingMgrCalendar').hidden = true;
});
document.getElementById('teachingMgrViewCalendar').addEventListener('click', () => {
  document.getElementById('teachingMgrList').hidden = true;
  document.getElementById('teachingMgrCalendar').hidden = false;
});

document.getElementById('teachingMgrList').addEventListener('click', async event => {
  const row = event.target.closest('[data-teaching-id]');
  if(!row) return;
  const id = row.dataset.teachingId;
  if(event.target.closest('.teaching-mgr-edit')) return openTeachingEditor(id);
  if(event.target.closest('.teaching-mgr-registrants')) return openTeachingRegistrants(id);
  if(event.target.closest('.teaching-mgr-preview-member')){
    enterOwnerMemberPreview(null, id);
    return;
  }
  if(event.target.closest('.teaching-mgr-preview')){
    window.open(BASE + 'teaching-detail.html?id=' + encodeURIComponent(id), '_blank');
    return;
  }
  if(event.target.closest('.teaching-mgr-duplicate')){
    try {
      const zoom = await fetchTeachingZoomInfo(id);
      await duplicateTeachingRecord(TEACHINGS[id], zoom);
      renderTeachingManager();
      renderPublicTeachingPages();
      portalOwnerStatus.textContent = 'Duplicated as a new draft.';
    } catch (err) {
      console.error('duplicate from list failed', err);
      portalOwnerStatus.textContent = 'Could not duplicate that teaching — ' + (err && err.message ? err.message : 'please try again.');
    }
    return;
  }
  if(event.target.closest('.teaching-mgr-archive')){
    try {
      await setTeachingArchived(id, !TEACHINGS[id].archived);
      renderTeachingManagerList();
      renderPublicTeachingPages();
    } catch (err) {
      console.error('archive toggle failed', err);
      portalOwnerStatus.textContent = 'Could not update that teaching — ' + (err && err.message ? err.message : 'please try again.');
    }
  }
});
document.getElementById('teachingMgrCalendar').addEventListener('click', event => {
  const row = event.target.closest('.teaching-mgr-cal-row');
  if(row) openTeachingEditor(row.dataset.teachingId);
});

document.getElementById('teachingSettingsSaveBtn').addEventListener('click', async () => {
  const status = document.getElementById('teachingSettingsStatus');
  const updated = {
    ...TEACHING_PAGE_SETTINGS,
    featuredTeachingId: document.getElementById('teachingSettingsFeatured').value || null,
    upcomingCount: Number(document.getElementById('teachingSettingsUpcomingCount').value) || 6,
    defaultThursdayTime: document.getElementById('teachingSettingsDefaultTime').value || '19:30',
    showUpcoming: document.getElementById('teachingSettingsShowUpcoming').checked,
    showFeatured: document.getElementById('teachingSettingsShowFeatured').checked,
    autoArchiveCompleted: document.getElementById('teachingSettingsAutoArchive').checked
  };
  status.textContent = 'Saving…';
  if(DEMO_MODE){
    TEACHING_PAGE_SETTINGS = updated;
    if(!savePreviewToStorage()){
      status.textContent = "This browser's preview storage is full — try smaller images, or use Reset Preview Data.";
      return;
    }
  } else {
    try { await setDoc(doc(db, 'teachingPageSettings', 'global'), updated); await loadTeachingPageConfig(); }
    catch (err) {
      console.error('save teaching settings failed', err);
      status.textContent = 'Could not save settings — ' + (err && err.message ? err.message : 'please try again.');
      return;
    }
  }
  renderPublicTeachingPages();
  status.textContent = DEMO_MODE
    ? 'Saved to preview — stays in this browser as you navigate and reload. Not visible to real visitors.'
    : 'Saved and live on the public Teaching page.';
});

/* ---------------------------------------------------------------
   Public Teaching page rendering (teachings.html) and detail page
   (teaching-detail.html) — both no-op harmlessly on every other page.
   --------------------------------------------------------------- */
/* ---- Signature art (fallback when no real artwork URL is set yet) ----
   Five distinct abstract/atmospheric treatments, one per named teaching
   category from the request this was built from, plus a generic
   fallback — pure CSS gradients rather than sourced photography, so
   nothing here carries any licensing/rights question and every class
   still looks intentional and finished before the admin uploads real
   artwork. Matched by keyword against whatever the admin typed as the
   category, so it degrades gracefully for categories not in the list. */
function teachingArtClass(category){
  const c = (category || '').toLowerCase();
  if(c.includes('discern')) return 'teaching-art-discernment';
  if(c.includes('prophet')) return 'teaching-art-prophetic';
  if(c.includes('voice') || c.includes('hearing') || c.includes('prayer')) return 'teaching-art-voice';
  if(c.includes('warfare') || c.includes('battle')) return 'teaching-art-warfare';
  if(c.includes('identity')) return 'teaching-art-identity';
  if(c.includes('dream')) return 'teaching-art-dreams';
  return 'teaching-art-default';
}

const TEACHING_META_ICONS = {
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>',
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 20c.2-2.4 1.6-4.4 3.6-5.4"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M12 21s7-6.3 7-11.5A7 7 0 0 0 5 9.5C5 14.7 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.4"/></svg>'
};
function teachingMetaItem(icon, lines){
  const text = (Array.isArray(lines) ? lines : [lines]).filter(Boolean).map(l => '<span>' + escapeHtml(l) + '</span>').join('');
  return '<div class="teaching-meta-item">' + (TEACHING_META_ICONS[icon] || '') + '<div class="teaching-meta-text">' + text + '</div></div>';
}
function teachingFormatMeta(t){
  if(t.format === 'zoom') return teachingMetaItem('video', 'LIVE ON ZOOM');
  if(t.format === 'in-person') return teachingMetaItem('pin', ['IN PERSON', t.location || ''].filter(Boolean));
  if(t.format === 'hybrid') return teachingMetaItem('pin', 'HYBRID');
  return teachingMetaItem('video', 'CLASS');
}
function teachingCapacityMeta(t){
  return teachingMetaItem('people', t.unlimitedCapacity !== false ? 'OPEN TO ALL' : (t.capacity ? t.capacity + ' SEATS' : 'OPEN TO ALL'));
}

// Shared by the main hero and the detail-page hero — a media panel
// (real artwork if set, otherwise the signature art fallback) plus the
// dark overlay the admin controls from Teaching Manager.
function teachingHeroMediaHtml(t){
  const heroArt = teachingArtworkUrl(t, 'hero');
  const art = t.artwork || {};
  const overlayStrength = art.overlayStrength != null ? art.overlayStrength : 45;
  const focalX = art.focalX != null ? art.focalX : 50;
  const focalY = art.focalY != null ? art.focalY : 50;
  const zoom = art.zoom != null ? art.zoom : 100;
  const fallbackClass = heroArt ? '' : ' ' + teachingArtClass(t.category);
  const style = heroArt
    ? ' style="background-image:url(\'' + escapeHtml(heroArt) + '\');background-position:' + focalX + '% ' + focalY + '%;' +
      'transform:scale(' + (zoom / 100) + ');transform-origin:' + focalX + '% ' + focalY + '%"'
    : '';
  return '<div class="teaching-hero-media' + fallbackClass + '"' + style + '>' +
    '<div class="teaching-hero-overlay" style="opacity:' + (overlayStrength / 100) + '"></div></div>';
}

/* ---------------------------------------------------------------
   Teachings page (Oct 2026 redesign): Hero → Featured Teaching →
   All Teachings → Member account. Featured keeps the original split
   "teaching hero" look and All Teachings keeps the original poster
   cards; what changed is which classes qualify (see featuredTeaching)
   and the intentional empty states.
   --------------------------------------------------------------- */
const TEACHING_EMPTY_ART = 'assets/teachings/empty-archway-bw-1600.webp';

function teachingWhenLine(t){
  if(!t.date) return '';
  const date = formatTeachingDate(t.date);
  if(!teachingIsUpcoming(t)) return 'Taught ' + date;
  const time = formatTeachingTime(t.startTime, t.timeZone);
  return date + (time ? ' · ' + time : '');
}
function teachingDetailHref(t){
  return BASE + 'teaching-detail.html?id=' + encodeURIComponent(t.id);
}

function teachingCardHtml(t){
  const art = teachingCardArt(t);
  const fallbackClass = art ? '' : ' ' + teachingArtClass(t.category);
  const style = art ? ' style="background-image:linear-gradient(190deg,rgba(10,10,10,.1),rgba(10,10,10,.72)),url(\'' + escapeHtml(art) + '\')"' : '';
  return '<a class="teaching-card teaching-card-reveal' + fallbackClass + '" href="' + teachingDetailHref(t) + '"' + style +
    ' aria-label="' + escapeHtml((t.title || 'Teaching') + ' — read more') + '">' +
    '<div class="teaching-card-art-text">' +
    '<span class="teaching-card-eyebrow">' + escapeHtml(t.category || 'Teaching') + '</span>' +
    '<h3>' + escapeHtml(t.title || '') + '</h3>' +
    (t.subtitle ? '<p class="teaching-card-subtitle">' + escapeHtml(t.subtitle) + '</p>' : '') +
    '</div>' +
    '<div class="teaching-card-footer">' +
    '<div><strong>' + escapeHtml(t.title || '') + '</strong><span>' + escapeHtml(teachingWhenLine(t)) + '</span></div>' +
    '<span class="teaching-card-more">Read More <span class="teaching-card-arrow" aria-hidden="true">→</span></span>' +
    '</div></a>';
}

function renderFeaturedTeaching(){
  const wrap = document.getElementById('featuredTeaching');
  if(!wrap) return;
  const cta = document.getElementById('teachingHeroCta');
  const t = teachingsLoaded ? featuredTeaching() : null;
  if(cta) cta.hidden = !t;
  wrap.hidden = TEACHING_PAGE_SETTINGS.showFeatured === false;
  wrap.setAttribute('aria-busy', teachingsLoaded ? 'false' : 'true');
  if(!teachingsLoaded){ wrap.className = 'teaching-hero teaching-hero-pending'; wrap.innerHTML = ''; return; }
  if(!t){
    wrap.className = 'teaching-hero';
    wrap.innerHTML = teachingHeroMediaHtml({ artwork: { hero: TEACHING_EMPTY_ART, overlayStrength: 30 } }) +
      '<div class="teaching-hero-content reveal">' +
      '<div class="eyebrow">Featured Teaching</div>' +
      '<h2 class="teaching-display">Something Is Being Prepared.</h2>' +
      '<p class="teaching-hero-desc">New teachings are coming soon.</p>' +
      '</div>';
    return;
  }
  const upcoming = teachingIsUpcoming(t);
  wrap.className = 'teaching-hero';
  wrap.innerHTML = teachingHeroMediaHtml(t) +
    '<div class="teaching-hero-content reveal">' +
    '<div class="eyebrow">' + (upcoming ? 'Featured Teaching · Upcoming Class' : 'Featured Teaching') + '</div>' +
    '<h2 class="teaching-display" id="featuredTeachingTitle">' + escapeHtml(t.title || '') + '</h2>' +
    (t.subtitle ? '<p class="teaching-subtitle">' + escapeHtml(t.subtitle) + '</p>' : '') +
    '<p class="teaching-hero-desc">' + escapeHtml(t.shortDescription || '') + '</p>' +
    (upcoming
      ? '<div class="teaching-meta-row">' +
        teachingMetaItem('calendar', [formatTeachingDate(t.date || '').toUpperCase(), formatTeachingTime(t.startTime, t.timeZone)]) +
        teachingFormatMeta(t) + teachingCapacityMeta(t) +
        '</div>' +
        '<div class="teaching-price-line">' + (t.price ? '$' + Number(t.price).toFixed(2) : 'FREE') + '</div>' +
        '<div class="teaching-hero-actions">' +
        '<button class="btn fill teaching-register-btn" type="button" data-teaching-id="' + escapeHtml(t.id) + '"' +
          (teachingStatusButtonDisabled(t) ? ' disabled' : '') + '>' + teachingStatusButtonLabel(t) + '</button>' +
        '<a class="btn" href="' + teachingDetailHref(t) + '">View Details</a>' +
        '</div>'
      : (t.date ? '<div class="teaching-meta-row">' + teachingMetaItem('calendar', ['TAUGHT ' + formatTeachingDate(t.date).toUpperCase()]) + '</div>' : '') +
        '<div class="teaching-hero-actions"><a class="btn fill" href="' + teachingDetailHref(t) + '">Explore Teaching →</a></div>') +
    '</div>';
}

let teachingCardObserver = null;
function wireTeachingCardTransitions(wrap){
  if(!wrap) return;
  const cards = [...wrap.querySelectorAll('.teaching-card-reveal')];
  if(teachingCardObserver) teachingCardObserver.disconnect();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(reducedMotion){ cards.forEach(card => card.classList.add('is-visible')); return; }
  teachingCardObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if(!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      teachingCardObserver.unobserve(entry.target);
    });
  }, { threshold: .16, rootMargin: '0px 0px -7% 0px' });
  cards.forEach((card, index) => {
    card.style.setProperty('--teaching-delay', Math.min(index, 5) * 90 + 'ms');
    teachingCardObserver.observe(card);
    if(window.matchMedia('(hover: hover) and (pointer: fine)').matches){
      card.addEventListener('pointermove', event => {
        const rect = card.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width - .5;
        const y = (event.clientY - rect.top) / rect.height - .5;
        card.style.setProperty('--teaching-tilt-x', (-y * 3).toFixed(2) + 'deg');
        card.style.setProperty('--teaching-tilt-y', (x * 3).toFixed(2) + 'deg');
      });
      card.addEventListener('pointerleave', () => {
        card.style.setProperty('--teaching-tilt-x', '0deg');
        card.style.setProperty('--teaching-tilt-y', '0deg');
      });
    }
  });
}

// Teaching platform (Nov 2026): a Church Center-style directory of every
// published class, series and study group, filtered by type. Built only
// from published teaching records — sample classes exist only in the
// local preview (DEMO_MODE), never on the live site.
const TEACHING_KIND_LABELS = { class: 'Class', series: 'Teaching Series', group: 'Study Group' };
let teachingDirectoryFilter = 'all';
function teachingSessionsFor(t){
  // Recurring group meetings have no title of their own — they carry the
  // group's name; series sessions fall back to "Session N".
  const kind = TeachingCore.teachingKind(t);
  return TeachingCore.teachingSessions(t, { horizonEnd: TeachingCore.addDays(new Date().toISOString().slice(0, 10), 400) })
    .map((x, i) => x.title ? x : { ...x, title: kind === 'group' ? (t.title || 'Group Meeting') : kind === 'series' ? 'Session ' + (i + 1) : (t.title || 'Class') });
}
function teachingDurationLabel(minutes){
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if(!h) return m + ' minutes';
  return (h === 1 ? '1 hour' : h + ' hours') + (m ? ' ' + m + ' min' : '');
}
function teachingTypeLine(t){
  const kind = TeachingCore.teachingKind(t);
  if(kind === 'series'){
    const n = teachingSessionsFor(t).filter(x => x.status !== 'cancelled').length;
    return 'Teaching Series' + (n ? ' · ' + n + ' Sessions' : '');
  }
  return TEACHING_KIND_LABELS[kind] + (t.category ? ' · ' + t.category : '');
}
function teachingNextLine(t){
  const kind = TeachingCore.teachingKind(t);
  const { next } = TeachingCore.splitSessions(teachingSessionsFor(t), Date.now());
  if(kind === 'group') return teachingRecurrenceLabel(t) + (next ? ' · next ' + formatTeachingDateShort(next.date) : '');
  return next ? 'Next: ' + formatTeachingDateShort(next.date) + ' · ' + formatTeachingTime(next.startTime, t.timeZone) : 'Completed';
}
function teachingDirectoryCardHtml(t){
  const kind = TeachingCore.teachingKind(t);
  const art = teachingCardArt(t);
  const state = teachingRegistrationStateFor(t);
  const href = teachingDetailHref(t);
  return '<article class="tp-card" data-kind="' + kind + '">' +
    '<a class="tp-card-image' + (art ? '' : ' ' + teachingArtClass(t.category)) + '" href="' + href + '" tabindex="-1" aria-hidden="true"' + (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + '></a>' +
    '<div class="tp-card-body">' +
      '<span class="tp-label">' + escapeHtml(teachingTypeLine(t)) + '</span>' +
      '<h3 class="tp-card-title">' + escapeHtml(t.title || '') + '</h3>' +
      '<p class="tp-card-desc">' + escapeHtml(t.shortDescription || '') + '</p>' +
      '<p class="tp-card-meta">' + escapeHtml(teachingNextLine(t)) + '</p>' +
      '<p class="tp-card-status' + (state.open || state.reason === 'enrolled' ? ' is-open' : '') + '"><i aria-hidden="true"></i>' + escapeHtml(state.label) + '</p>' +
      '<a class="btn tp-card-btn" href="' + href + '">' + (kind === 'group' ? 'Explore Group' : 'Explore Class') + '</a>' +
    '</div></article>';
}
function teachingDirectoryOrder(list){
  const now = Date.now();
  const key = t => { const { next } = TeachingCore.splitSessions(teachingSessionsFor(t), now); return next ? next.startsAt : Number.MAX_SAFE_INTEGER; };
  return list.slice().sort((a, b) => key(a) - key(b) || (a.title || '').localeCompare(b.title || ''));
}
function renderTeachingLibrary(){
  const section = document.getElementById('teachingLibrary');
  const wrap = document.getElementById('teachingLibraryList');
  if(!section || !wrap) return;
  if(TEACHING_PAGE_SETTINGS.showUpcoming === false){ section.hidden = true; return; }
  section.setAttribute('aria-busy', teachingsLoaded ? 'false' : 'true');
  section.hidden = false;
  if(!teachingsLoaded){ wrap.innerHTML = ''; return; }
  wrap.className = 'tp-grid';
  let nav = document.getElementById('teachingDirectoryFilters');
  if(!nav){
    nav = document.createElement('nav');
    nav.id = 'teachingDirectoryFilters'; nav.className = 'tp-filters'; nav.setAttribute('aria-label', 'Filter teachings');
    nav.innerHTML = [['all', 'All'], ['class', 'Classes'], ['series', 'Teaching Series'], ['group', 'Study Groups']]
      .map(([k, l]) => '<button type="button" data-teaching-filter="' + k + '">' + l + '</button>').join('<span aria-hidden="true">|</span>');
    wrap.parentNode.insertBefore(nav, wrap);
    nav.addEventListener('click', event => {
      const btn = event.target.closest('[data-teaching-filter]');
      if(!btn) return;
      teachingDirectoryFilter = btn.dataset.teachingFilter;
      renderTeachingLibrary();
    });
  }
  nav.querySelectorAll('[data-teaching-filter]').forEach(b => {
    const on = b.dataset.teachingFilter === teachingDirectoryFilter;
    b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
  });
  const all = teachingDirectoryOrder(visibleTeachingsList());
  const items = all.filter(t => teachingDirectoryFilter === 'all' || TeachingCore.teachingKind(t) === teachingDirectoryFilter);
  if(!all.length){
    wrap.innerHTML = '<div class="teaching-library-empty"><h3 class="teaching-display">New Teachings Coming Soon.</h3><p>We\'re preparing something meaningful.</p></div>';
    return;
  }
  wrap.innerHTML = items.length ? items.map(teachingDirectoryCardHtml).join('')
    : '<p class="tp-empty">Nothing here yet — new ' + (teachingDirectoryFilter === 'group' ? 'study groups' : teachingDirectoryFilter === 'series' ? 'teaching series' : 'classes') + ' will appear when they are published.</p>';
}

// Class page — same building blocks as the Teachings page: the
// One-on-One style entry (with this class's own artwork), a dark details
// section, a few more classes as poster cards, and the member invitation.
function teachingMemberSectionHtml(){
  return '<section class="teaching-member-section" aria-labelledby="teachingMemberTitle">' +
    '<div class="section-inner reveal">' +
    '<div class="eyebrow" style="margin-bottom:16px">Continue In Your Account</div>' +
    '<h2 class="teaching-display teaching-section-title" id="teachingMemberTitle">Continue Your Study.</h2>' +
    '<p class="teaching-member-copy">Your teachings, classes, and resources in one place.</p>' +
    '<button class="btn" type="button" data-open-account>Go To My Account →</button>' +
    '</div></section>';
}
function teachingDetailEntryHtml(t){
  const art = t.artwork || {};
  const heroArt = teachingArtworkUrl(t, 'hero');
  const focalX = art.focalX != null ? art.focalX : 50;
  const focalY = art.focalY != null ? art.focalY : 50;
  const mediaStyle = heroArt ? ' style="background-image:url(\'' + escapeHtml(heroArt) + '\');background-position:' + focalX + '% ' + focalY + '%"' : '';
  const upcoming = teachingIsUpcoming(t);
  const words = [
    t.format === 'zoom' ? 'Live On Zoom' : t.format === 'in-person' ? 'In Person' : t.format === 'hybrid' ? 'Hybrid' : '',
    upcoming ? (t.price ? '$' + Number(t.price).toFixed(2) : 'Free') : '',
    t.instructor || ''
  ].filter(Boolean);
  return '<header class="oo-hero teaching-class-entry" aria-label="' + escapeHtml(t.title || 'Teaching') + '">' +
    '<div class="oo-hero-media' + (heroArt ? '' : ' ' + teachingArtClass(t.category)) + '"' + mediaStyle + ' aria-hidden="true"></div>' +
    '<div class="oo-hero-overlay" aria-hidden="true"></div>' +
    '<div class="oo-hero-content reveal">' +
    '<div class="eyebrow">Teachings' + (t.category ? ' · ' + escapeHtml(t.category) : '') + '</div>' +
    '<h1 class="teaching-display oo-hero-title">' + escapeHtml(t.title || '') + '</h1>' +
    (t.subtitle ? '<p class="oo-hero-sub">' + escapeHtml(t.subtitle) + '</p>' : '') +
    (upcoming && !teachingStatusButtonDisabled(t)
      ? '<button class="btn fill teaching-register-btn" type="button" data-teaching-id="' + escapeHtml(t.id) + '">' + teachingStatusButtonLabel(t) + ' →</button>' : '') +
    (t.date ? '<p class="oo-hero-desc">' + escapeHtml(teachingWhenLine(t)) + '</p>' : '') +
    '</div>' +
    (words.length ? '<div class="oo-hero-words" aria-hidden="true">' + words.map(escapeHtml).join('<br>') + '</div>' : '') +
    '</header>';
}
// Teaching / group page (Church Center-style): artwork, status, the
// Register / Join button (existing sign-in + registration flow), facts,
// and upcoming / past sessions with compact date blocks. Private meeting
// links and classroom materials are never on this public page — only in
// My Assembly for enrolled members (protected by firestore.rules).
function teachingSessionItemHtml(s, isPast){
  const flag = s.status === 'cancelled' ? '<span class="tp-session-flag">Cancelled</span>' : s.status === 'rescheduled' ? '<span class="tp-session-flag">Rescheduled</span>' : '';
  return '<li><button type="button" class="tp-session' + (isPast ? ' is-past' : '') + (s.status === 'cancelled' ? ' is-cancelled' : '') + '" data-teaching-session="' + escapeHtml(s.id) + '">' +
    '<span class="tp-date" aria-hidden="true"><span>' + escapeHtml(new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(TeachingCore.parseYmd(s.date)))) + '</span><strong>' + Number(s.date.slice(8, 10)) + '</strong></span>' +
    '<span class="tp-session-copy"><strong>' + escapeHtml(s.title || 'Session') + flag + '</strong><span>' + escapeHtml(teachingSessionWhen(s)) + '</span></span>' +
    '<span class="tp-session-go" aria-hidden="true">›</span></button></li>';
}
function teachingSessionWhen(s){
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(TeachingCore.parseYmd(s.date)));
  const t = hhmm => formatTeachingTime(hhmm, TEACHING_DEFAULT_TZ).replace(/\s?(AM|PM)/, (m, ap) => ap.toLowerCase()).replace(/\s?E[SD]T$/, '');
  return day + ', ' + t(s.startTime) + (s.endTime ? '–' + t(s.endTime) : '') + ' ET';
}
const TEACHING_DEFAULT_TZ = 'America/New_York';
function renderTeachingDetailPage(){
  const wrap = document.getElementById('teachingDetailRoot');
  if(!wrap) return;
  const id = new URLSearchParams(window.location.search).get('id');
  const t = id ? TEACHINGS[id] : null;
  const viewerIsAdmin = !!(currentProfile && currentProfile.role === 'admin');
  if(!teachingsLoaded){ wrap.innerHTML = '<div class="teaching-hero-pending"></div>'; return; }
  if(!t || (!teachingIsPublic(t) && !viewerIsAdmin)){
    wrap.innerHTML = '<section class="teaching-class-missing"><div class="section-inner reveal">' +
      '<div class="eyebrow">Teachings</div><h1 class="teaching-display">Not Available.</h1>' +
      '<p>This teaching isn\'t available right now.</p>' +
      '<a class="btn" href="' + BASE + 'teachings.html">← Back To All Teachings</a></div></section>' + teachingMemberSectionHtml();
    return;
  }
  const kind = TeachingCore.teachingKind(t);
  const policy = TeachingCore.teachingPolicy(t);
  const state = teachingRegistrationStateFor(t);
  const sessions = teachingSessionsFor(t);
  const { upcoming, past } = TeachingCore.splitSessions(sessions, Date.now());
  const first = sessions.find(x => x.status !== 'cancelled');
  const minutes = first && first.endTime ? Math.round((first.endsAt - first.startsAt) / 60000) : null;
  const per = minutes ? teachingDurationLabel(minutes) : '';
  const live = sessions.filter(x => x.status !== 'cancelled').length;
  const duration = !per ? '' : kind === 'series' ? live + ' sessions · ' + per + ' each' : kind === 'group' ? per + ' per meeting' : per;
  const delivery = t.format === 'zoom' ? 'Live on Zoom' : t.format === 'in-person' ? ('In person' + (t.location ? ' — ' + t.location : '')) : t.format === 'hybrid' ? ('Hybrid' + (t.location ? ' — ' + t.location : '')) : 'Online';
  const schedule = kind === 'group' ? teachingRecurrenceLabel(t)
    : kind === 'series' ? (first ? 'Starts ' + teachingSessionWhen(first) : 'Dates to be announced')
    : (first ? teachingSessionWhen(first) : 'Date to be announced');
  const facts = [['Format', TEACHING_KIND_LABELS[kind] + (kind === 'series' && live ? ' · ' + live + ' sessions' : '')], ['Schedule', schedule],
    ...(duration ? [['Duration', duration]] : []), ['Delivery', delivery], ['Instructor', t.instructor || 'The Unveiled Assembly'],
    [kind === 'group' ? 'Membership' : 'Price', policy.paid ? '$' + Number(policy.price).toFixed(2) : 'Free']];
  if(policy.deadline && state.open) facts.push(['Register By', new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TEACHING_DEFAULT_TZ }).format(new Date(policy.deadline)) + ' ET']);
  const actionLabel = state.action === 'waitlist' ? 'Join Waitlist' : state.action === 'join' ? 'Join Group' : state.action === 'request' ? 'Request To Join' : (policy.paid ? 'Register · $' + Number(policy.price).toFixed(2) : 'Register');
  const action = state.open
    ? '<button type="button" class="btn fill tp-action teaching-register-btn" data-teaching-id="' + escapeHtml(t.id) + '">' + escapeHtml(actionLabel) + '</button>'
    : state.reason === 'enrolled'
      ? '<button type="button" class="btn fill tp-action" data-open-account>Go To My Classes →</button>'
      : '<button type="button" class="btn tp-action" disabled>' + escapeHtml(state.label) + '</button>';
  const art = teachingArtworkUrl(t, 'hero') || teachingCardArt(t);
  const learn = (t.whatYouWillLearn || []).filter(Boolean);
  const sessionWord = kind === 'group' ? 'Meetings' : 'Sessions';
  const upList = upcoming.slice(0, 6), pastList = past.slice(0, 3);
  const ownerFlag = !teachingIsPublic(t) ? '<p class="tp-owner-flag">Owner preview · this teaching is ' + escapeHtml(t.archived ? 'archived' : t.status) + ' and not visible to visitors.</p>' : '';
  wrap.innerHTML = '<main class="tp-wrap tp-class-wrap" style="padding-top:140px"><div class="tp-inner">' + ownerFlag +
    '<a class="tp-back" href="' + BASE + 'teachings.html">← Back to Teachings</a>' +
    '<div class="tp-class-top">' +
      '<div class="tp-class-image' + (art ? '' : ' ' + teachingArtClass(t.category)) + '"' + (art ? ' style="background-image:url(\'' + escapeHtml(art) + '\')"' : '') + ' role="img" aria-label="' + escapeHtml((t.title || 'Teaching') + ' artwork') + '"></div>' +
      '<div class="tp-class-intro">' +
        '<span class="tp-label">' + escapeHtml(teachingTypeLine(t)) + '</span>' +
        '<h1 class="tp-class-title">' + escapeHtml(t.title || '') + '</h1>' +
        (t.subtitle ? '<p class="tp-class-sub">' + escapeHtml(t.subtitle) + '</p>' : '') +
        '<p class="tp-status' + (state.open || state.reason === 'enrolled' ? ' is-open' : '') + '"><i aria-hidden="true"></i>' + escapeHtml(state.label) + '</p>' +
        '<p class="tp-class-desc">' + escapeHtml(t.shortDescription || '') + '</p>' + action +
        '<p class="tp-note">' + (state.reason === 'enrolled' ? 'Meeting links, announcements and materials are in My Assembly → My Classes.' : 'Browsing is open to everyone. ' + (kind === 'group' ? 'Joining' : 'Registering') + ' uses your My Assembly account.') + '</p>' +
      '</div></div>' +
    '<dl class="tp-facts">' + facts.map(([k, v]) => '<div><dt>' + escapeHtml(k) + '</dt><dd>' + escapeHtml(v) + '</dd></div>').join('') + '</dl>' +
    (t.fullDescription && t.fullDescription !== t.shortDescription ? '<div class="tp-block"><h2 class="tp-block-title">About</h2><p class="tp-about">' + escapeHtml(t.fullDescription) + '</p></div>' : '') +
    (learn.length ? '<div class="tp-block"><h2 class="tp-block-title">What You Will Learn</h2><ul class="tp-learn">' + learn.map(l => '<li>' + escapeHtml(l) + '</li>').join('') + '</ul></div>' : '') +
    '<div class="tp-block"><h2 class="tp-block-title">Upcoming ' + sessionWord + '</h2>' +
      (upList.length ? '<ul class="tp-sessions" data-session-list="upcoming">' + upList.map(x => teachingSessionItemHtml(x, false)).join('') + '</ul>' + (upcoming.length > upList.length ? '<button type="button" class="tp-viewall" data-view-all="upcoming">View All (' + upcoming.length + ')</button>' : '')
        : '<p class="tp-empty">No upcoming ' + sessionWord.toLowerCase() + ' are scheduled yet.</p>') + '</div>' +
    (pastList.length ? '<div class="tp-block"><h2 class="tp-block-title">Past ' + sessionWord + '</h2><ul class="tp-sessions" data-session-list="past">' + pastList.map(x => teachingSessionItemHtml(x, true)).join('') + '</ul>' +
      (past.length > pastList.length ? '<button type="button" class="tp-viewall" data-view-all="past">View All (' + past.length + ')</button>' : '') + '</div>' : '') +
    '<div class="tp-block tp-members"><h2 class="tp-block-title">For Registered Members</h2>' +
      '<p>Meeting links, announcements, session notes, recordings and learning materials appear in <strong>My Assembly → My Classes</strong> once you are registered' + (kind === 'group' ? ' or have joined' : '') + '.</p>' +
      '<button type="button" class="btn" data-open-account>Go To My Assembly →</button>' +
      (kind === 'class' ? ' <button class="text-link" type="button" data-open-class-review-form data-review-class-title="' + escapeHtml(t.title || '') + '">Leave A Class Review →</button>' : '') + '</div>' +
    '<dialog class="tp-session-dialog" id="teachingSessionDialog" aria-labelledby="teachingSessionTitle"><button type="button" class="tp-close" data-close-session aria-label="Close session details">×</button><div id="teachingSessionBody"></div></dialog>' +
    '</div></main>';
  const dialog = document.getElementById('teachingSessionDialog');
  wrap.onclick = event => {
    const item = event.target.closest('[data-teaching-session]');
    if(item){
      const x = sessions.find(v => v.id === item.dataset.teachingSession);
      if(!x) return;
      const isPast = x.endsAt < Date.now();
      const enrolled = state.reason === 'enrolled';
      const statusText = x.status === 'cancelled' ? 'Cancelled' : x.status === 'rescheduled' ? 'Rescheduled' + (x.originalDate ? ' (originally ' + formatTeachingDateShort(x.originalDate) + ')' : '') : isPast ? 'Completed' : 'Upcoming';
      document.getElementById('teachingSessionBody').innerHTML =
        '<div class="tp-session-head"><span class="tp-date" aria-hidden="true"><span>' + escapeHtml(new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(TeachingCore.parseYmd(x.date)))) + '</span><strong>' + Number(x.date.slice(8, 10)) + '</strong></span>' +
        '<div><span class="tp-label">' + escapeHtml(t.title || '') + '</span><h2 id="teachingSessionTitle">' + escapeHtml(x.title || 'Session') + '</h2></div></div>' +
        '<dl class="tp-facts tp-facts-compact"><div><dt>When</dt><dd>' + escapeHtml(teachingSessionWhen(x)) + '</dd></div><div><dt>Location</dt><dd>' + escapeHtml(delivery) + '</dd></div><div><dt>Status</dt><dd>' + escapeHtml(statusText) + '</dd></div>' +
        (x.note ? '<div><dt>Note</dt><dd>' + escapeHtml(x.note) + '</dd></div>' : '') + '</dl>' +
        '<p class="tp-note">' + (x.status === 'cancelled' ? 'This meeting will not take place.' : enrolled ? (isPast ? 'Notes, materials and any recording for this session are in My Classes.' : 'Your private meeting link for this session is in My Classes.') : 'Meeting links and materials are shared with registered members in My Assembly.') + '</p>' +
        (enrolled && x.status !== 'cancelled' ? '<button type="button" class="btn" data-open-account>Open My Classes →</button>' : '');
      dialog.showModal();
      return;
    }
    if(event.target.closest('[data-close-session]') || event.target === dialog){ dialog.close(); return; }
    const all = event.target.closest('[data-view-all]');
    if(all){
      const which = all.dataset.viewAll;
      wrap.querySelector('[data-session-list="' + which + '"]').innerHTML = (which === 'past' ? past : upcoming).map(x => teachingSessionItemHtml(x, which === 'past')).join('');
      all.remove();
    }
  };
}

function renderPublicTeachingPages(){
  const page = document.body.dataset.page;
  if(page === 'teachings'){
    renderFeaturedTeaching();
    renderTeachingLibrary();
    if(typeof observeRevealTargets === 'function') requestAnimationFrame(() => { try { observeRevealTargets(); } catch (err) {} });
  } else if(page === 'teaching-detail'){
    renderTeachingDetailPage();
  } else if(page === 'one-on-one'){
    renderOneOnOnePage();
  }
}
renderPublicTeachingPages();

/* ---------------------------------------------------------------
   One-on-One Sessions — public selection page. Renders a card per
   active session type (the SAME `SESSION_TYPES` the Owner manages in
   Bookings → Session Types — nothing here is a separate data source),
   with a search box and Format/Time pill filters. "Select" reuses the
   site's existing `.book-session` + `openBooking(service)` mechanism,
   so it opens the exact same booking dialog everywhere else on the
   site already uses — this page is a nicer front door to it, not a
   second checkout system.
   --------------------------------------------------------------- */
function oneOnOneCardHtml(t){
  const artClass = t.imageUrl ? '' : teachingArtClass(t.name);
  const imageStyle = t.imageUrl ? ' style="background-image:url(\'' + t.imageUrl.replace(/'/g, '%27') + '\')"' : '';
  return '<article class="oneonone-card">' +
    '<div class="oneonone-card-image ' + artClass + '"' + imageStyle + '></div>' +
    '<div class="oneonone-card-body">' +
    '<h3 class="oneonone-card-name">' + escapeHtml(t.name) + '</h3>' +
    '<div class="oneonone-card-meta"><span>' + t.durationMinutes + ' Minutes</span></div>' +
    '<p class="oneonone-card-desc">' + escapeHtml(t.description || '') + '</p>' +
    '<div class="oneonone-card-footer">' +
    '<div class="oneonone-card-price">' + (t.price ? '$' + Number(t.price).toFixed(0) : 'Free') + (t.price ? '<small> one-time</small>' : '') + '</div>' +
    '<button type="button" class="oneonone-select-btn book-session" data-service="' + escapeHtml(t.id) + '">Select</button>' +
    '</div></div></article>';
}
// Only 15-Minute and 30-Minute One-on-One are active public options right
// now — this renders whatever is marked Active in Owner → Bookings →
// Session Types, so it stays correct automatically if that ever changes,
// without a second list of session types to keep in sync.
function renderOneOnOneCards(){
  const wrap = document.getElementById('oneOnOneCardsList');
  const empty = document.getElementById('oneOnOneEmptyState');
  if(!wrap) return;
  const types = Object.keys(SESSION_TYPES)
    .map(id => ({ id, ...SESSION_TYPES[id] }))
    .filter(t => t.active !== false)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  wrap.innerHTML = types.map(oneOnOneCardHtml).join('');
  if(empty) empty.hidden = types.length > 0;
}
/* ---------------------------------------------------------------
   One-on-One page — inline booking (Phase 4 "Option C" pass,
   2026-09-25). The approved reference shows session type, date, and
   available times all live on the page itself, not behind a click
   into the dialog. Rather than duplicating the dialog's calendar/
   time-slot rendering (a second, parallel implementation that could
   drift from the real one), this physically RELOCATES the dialog's
   already-real, already-wired elements — #bookingOptions (session
   cards) and .booking-date-time-layout (calendar + time grid) — out
   of #bookingDialog and into this page's own containers. Moving a
   DOM node (appendChild on a node already in the document) preserves
   its identity, so every existing event listener, every
   getElementById() lookup elsewhere in this file, and every
   availability/capacity/buffer/hold/double-booking rule keeps
   working completely unmodified — only where the node LIVES changed.
   Only #bookingDialog's own Details/Payment and Confirmation steps
   still open inside the dialog, once session+date+time are chosen.
   --------------------------------------------------------------- */
function renderOneOnOnePage(){
  const sessionSlot = document.getElementById('oneOnOneSessionSlot');
  const dateTimeSlot = document.getElementById('oneOnOneDateTimeSlot');
  const dialogDateStep = document.querySelector('#bookingDialog [data-booking-step="date"]');
  if(sessionSlot && bookingOptionsEl) sessionSlot.appendChild(bookingOptionsEl);
  if(dateTimeSlot && dialogDateStep){
    const tzField = document.getElementById('bookingTimeZone')?.closest('.booking-field');
    const dtLayout = dialogDateStep.querySelector('.booking-date-time-layout');
    if(dtLayout) dateTimeSlot.appendChild(dtLayout);
    // Time zone sits with the times it governs (display placement only).
    const tzNote = document.getElementById('bookingTimeZoneNote');
    if(tzField && tzNote) tzNote.after(tzField);
    else if(tzField) dateTimeSlot.appendChild(tzField);
  }
  const tzSelect = document.getElementById('bookingTimeZone');
  if(tzSelect && !tzSelect.hasAttribute('aria-label')) tzSelect.setAttribute('aria-label', 'Time zone');
  setDetectedTimeZoneDefault();
  updateBookingTimeZoneNote();
  bookingCalendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  renderBookingCalendar();
  renderBookingTimeButtons();

  // Deep link from Owner → Session Types → "Copy Link" (?service=30-minute)
  // pre-selects that session inline instead of opening a dialog.
  const params = new URLSearchParams(window.location.search);
  const preselect = params.get('service');
  if(preselect && SESSION_TYPES[preselect]){
    const radio = document.querySelector('input[name="sessionType"][value="' + preselect + '"]');
    if(radio){ radio.checked = true; loadTimeSlots(); }
  }

  // Booking summary — read-only mirror of the current selection. It never
  // writes to the form; it just re-reads it whenever the session, date,
  // time or time zone changes (the time-button list is re-rendered after
  // every date/session change, so observing it covers those cases).
  const summarySlot = document.getElementById('ooBookingSummary');
  if(summarySlot){
    if(sessionSlot) sessionSlot.addEventListener('change', updateOneOnOneSummary);
    bookingTimeSelect.addEventListener('change', updateOneOnOneSummary);
    bookingTimeZoneSelect?.addEventListener('change', updateOneOnOneSummary);
    const timesWrap = document.getElementById('bookingTimeButtons');
    if(timesWrap) new MutationObserver(updateOneOnOneSummary).observe(timesWrap, { childList: true });
    updateOneOnOneSummary();
  }

  const continueBtn = document.getElementById('oneOnOneContinueBtn');
  const hint = document.getElementById('oneOnOneBookingHint');
  if(continueBtn){
    continueBtn.addEventListener('click', () => {
      if(!document.querySelector('input[name="sessionType"]:checked')){
        if(hint) hint.textContent = 'Choose a session to continue.';
        return;
      }
      if(!bookingTimeSelect.value){
        if(hint) hint.textContent = 'Choose an available time to continue.';
        return;
      }
      if(!currentUser){ requireAccountForBooking(); return; }
      if(hint) hint.textContent = '';
      openOneOnOneInline();
    });
  }

  // Every sitewide "Book A Session" trigger (nav button, this page's
  // own hero/closing CTAs) normally opens #bookingDialog straight to
  // its Session step via the global .book-session listener below —
  // intercepted here, in the capture phase so it runs first, and
  // redirected into the inline flow instead.
  document.addEventListener('click', event => {
    const trigger = event.target.closest('.book-session');
    if(!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    openOneOnOneInline(trigger.dataset.service || null);
  }, true);
}
function updateOneOnOneSummary(){
  const box = document.getElementById('ooBookingSummary');
  if(!box) return;
  const set = (key, text) => { const el = box.querySelector('[data-oo-summary="' + key + '"]'); if(el) el.textContent = text; };
  const t = selectedSessionType();
  const dateStr = bookingDateInput.value;
  const time = bookingTimeSelect.value;
  set('session', t ? t.name : '—');
  set('duration', t && t.durationMinutes ? t.durationMinutes + ' minutes' : '—');
  set('price', t ? (t.price ? '$' + Number(t.price).toFixed(2) : 'Free') : '—');
  set('date', dateStr
    ? new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(dateStr + 'T12:00:00'))
    : 'Choose a date');
  set('time', dateStr && time ? formatLocalTime(dateStr, time, selectedBookingTimeZone()) : 'Choose a time');
  const panel = box.closest('.oo-booking-panel');
  if(panel){
    panel.dataset.ooHasDate = dateStr ? 'true' : 'false';
    panel.dataset.ooComplete = t && dateStr && time ? 'true' : 'false';
  }
}
// Shared entry point for every one-on-one-page booking trigger: pre-
// selects a session if given, always scrolls the inline widget into
// view, and — only once a session AND a time are both already chosen
// AND the visitor is signed in — opens #bookingDialog directly at its
// Details/Payment step (the same step the dialog's own Date-step
// "Continue" button already jumps to, see bookingStepDateNext above).
// Never resets the form: unlike openBooking() on every other page,
// nothing here needs to clear a prior selection, since a signed-out
// visitor's already-picked date/time survives the sign-in round trip
// untouched (it never left the page).
function openOneOnOneInline(service){
  if(service){
    const radio = document.querySelector('input[name="sessionType"][value="' + service + '"]');
    if(radio){ radio.checked = true; loadTimeSlots(); }
  }
  const bookingSection = document.getElementById('booking');
  if(bookingSection) bookingSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if(currentUser && bookingTimeSelect.value){
    if(currentProfile){
      document.getElementById('bookingName').value = currentProfile.name || '';
      document.getElementById('bookingEmail').value = currentProfile.email || '';
    }
    bookingStatus.textContent = '';
    updateBookingSummaryPanel();
    bookingDialog.showModal();
    showBookingWizardStep('details');
    renderBookingOrderSummary();
  }
}

/* ---------------------------------------------------------------
   Auth state
   --------------------------------------------------------------- */
onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if(digitalLibrary){
    digitalLibrary.resetMember();
    if(document.body.dataset.page === 'shop-confirmation') void digitalLibrary.renderConfirmation();
  }
  if(!user || (currentProfile && currentProfile.role !== 'admin')) stopOwnerAlertListeners();
  if(user){
    if(DEMO_MODE){
      // Never touch real Firestore in demo mode — the profile is built
      // straight from the sample user object the demo sign-in created.
      currentProfile = { name: user.displayName || '', email: user.email, role: user.role || 'member' };
    } else {
      try {
        const profileSnap = await getDoc(doc(db, 'users', user.uid));
        currentProfile = profileSnap.exists() ? profileSnap.data() : { name: user.displayName || '', email: user.email, role: 'member' };
      } catch (err) {
        currentProfile = { name: user.displayName || '', email: user.email, role: 'member' };
      }
      await Promise.all([
        loadMemberOwnBookings(),
        loadMemberOwnTeachingRegistrations(),
        loadMemberOwnEnrollments(),
        loadMemberOwnNotifications(),
        loadMemberOwnSubmissions()
      ]);
    }
    document.getElementById('memberWelcomeName').textContent = currentProfile.name ? currentProfile.name.split(' ')[0] : '';
    document.getElementById('memberAccountLabel').textContent = currentProfile.role === 'admin' ? 'Admin Account' : 'Student Account';
    updateAccountSettingsDisplay('member');
    updateAccountSettingsDisplay('owner');
    setAccountControlLabel(currentProfile.role === 'admin' ? 'Ministry' : 'My Account');
  } else {
    currentProfile = null;
    setAccountControlLabel('Sign In');
  }
  refreshPortalTabs();
  // A signed-in admin can preview their own drafts on the public
  // Teaching detail page — re-render now that we actually know who's
  // viewing (this listener resolves after the page's first paint).
  renderPublicTeachingPages();
  // The emailed report link page needs the owner role, known only now.
  if(ownerReports && document.body.dataset.page === 'owner-report') void ownerReports.renderLinkPage();
  if(memberPortalDialog.open){
    if(currentUser && currentProfile){
      // Right after registration, createUserWithEmailAndPassword signs the
      // account in and fires this listener immediately — without this
      // guard it would yank the dialog straight to the dashboard before
      // the person ever sees the verify-by-email/text choice.
      if(!awaitingVerifyChoice){ enterDashboard(); resumePendingTeachingRegistration(); resumePendingBooking(); }
    } else {
      showAuthPanel('signin');
      showPortalView('prospect');
    }
  }
});

/* ---------------------------------------------------------------
   Scroll reveal
   --------------------------------------------------------------- */
const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if(entry.isIntersecting) entry.target.classList.add('visible');
  });
}, { threshold: .12 });

function observeRevealTargets(){
  document.querySelectorAll('.reveal').forEach(el => observer.observe(el));
}
observeRevealTargets();
setTimeout(() => document.querySelector('.reveal')?.classList.add('visible'), 100);

/* Owner-managed page content and shared checkout discount codes. Kept
   in a focused module so page-by-page editors can be added without
   turning the already-large booking/portal file into one more monolith. */
siteManagement = initSiteManagement({
  DEMO_MODE,
  db,
  firestore: { doc, setDoc, getDoc, collection, getDocs, updateDoc, deleteDoc, serverTimestamp, runTransaction },
  escapeHtml,
  getBookingSubtotal: () => {
    const selected = selectedSessionType();
    return selected ? Number(selected.price) || 0 : 0;
  },
  getTeachingSubtotal: () => {
    const teaching = TEACHINGS[teachingRegisterForm.dataset.teachingId];
    return teaching ? Number(teaching.price) || 0 : 0;
  },
  rerenderBookingSummary: renderBookingOrderSummary,
  rerenderTeachingSummary: renderTeachingRegistrationOrderSummary,
  policyCardHtml,
  PAGE_VISIBILITY,
  savePageVisibility,
  applyPageVisibility,
  openEventsEditor: async () => {
    showOwnerSection('events');
    if(eventsSystem){
      await eventsSystem.loadAdmin();
      eventsSystem.openEditor();
    }
  }
});
eventsSystem = initEventsSystem({
  DEMO_MODE,
  db,
  firestore: { doc, setDoc, getDoc, collection, query, where, getDocs, deleteDoc, serverTimestamp },
  escapeHtml,
  resizeImage: resizeImageToDataUrl,
  base: BASE
});
digitalLibrary = initDigitalLibrary({
  DEMO_MODE,
  db,
  firestore: { doc, getDoc, setDoc, collection, query, where, getDocs, serverTimestamp },
  call: name => httpsCallable(getFunctions(fbApp), name),
  getUser: () => currentUser,
  escapeHtml,
  base: BASE,
  openAccount: tab => { openPortal(); if(tab && currentUser) showMemberTab(tab); },
  getProducts: () => (shopSystem && shopSystem.getProducts ? shopSystem.getProducts() : []),
  // Shop orders join Transactions & Confirmations once they've loaded.
  onMemberLoaded: () => renderMemberPurchases(),
  onOwnerChanged: () => { if(shopAdmin) void shopAdmin.reload(); }
});
// On the live site the auth listener (above) renders the confirmation
// page once sign-in resolves; the preview build's sample auth answers
// before this module exists, so render it here.
if(DEMO_MODE && document.body.dataset.page === 'shop-confirmation') void digitalLibrary.renderConfirmation();
ownerReports = initOwnerReports({
  DEMO_MODE,
  db,
  firestore: { collection, getDocs },
  call: name => httpsCallable(getFunctions(fbApp), name),
  escapeHtml,
  getUser: () => currentUser,
  isOwner: () => !!(currentProfile && currentProfile.role === 'admin'),
  openAccount: () => openPortal(),
  onAlertsChanged: () => { if(currentProfile && currentProfile.role === 'admin') void refreshOwnerReportAlerts(); }
});
if(DEMO_MODE && document.body.dataset.page === 'owner-report') void ownerReports.renderLinkPage();
// The Shop needs the server's whole answer (a $0 order verified by a
// discount comes back as { free, ref } instead of a Stripe URL).
async function shopCheckout(payload){
  const result = await startStripeCheckout(payload);
  if(result.url) window.location.assign(result.url);
  return result;
}
shopSystem = initShopSystem({
  DEMO_MODE,
  db,
  firestore: { doc, setDoc, getDoc, collection, query, where, getDocs, serverTimestamp },
  escapeHtml,
  resizeImage: resizeImageToDataUrl,
  base: BASE,
  checkout: LIVE_PAYMENTS ? shopCheckout : null,
  purchasesComingSoon: !DEMO_MODE && !LIVE_PAYMENTS,
  sandbox: IS_SANDBOX_PREVIEW,
  isSignedIn: () => !!currentUser,
  openAccount: () => openPortal(),
  getFileState: () => (shopAdmin && shopAdmin.getFileState()) || (digitalLibrary && digitalLibrary.getFileState()) || null,
  onOwnerRender: () => {
    if(digitalLibrary) void digitalLibrary.renderOwner();
    if(shopAdmin) void shopAdmin.open();
  },
  onOwnerOverview: () => { if(shopAdmin) shopAdmin.renderOverview(); },
  onStoreTab: tab => { if(shopAdmin) shopAdmin.renderTab(tab); },
  onProductsChanged: () => { if(shopAdmin) shopAdmin.renderOverview(); }
});
shopAdmin = initShopAdmin({
  DEMO_MODE,
  db,
  firestore: { doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, orderBy, limit, serverTimestamp },
  call: name => httpsCallable(getFunctions(fbApp), name),
  escapeHtml,
  base: BASE,
  shop: shopSystem,
  library: digitalLibrary,
  publicPaymentsEnabled: PUBLIC_PAYMENTS_ENABLED,
  sandbox: IS_SANDBOX_PREVIEW,
  onAlertsChanged: () => { if(currentProfile && currentProfile.role === 'admin') void refreshOwnerShopAlerts(); }
});
applyLivePaymentCopy();
handleCheckoutReturn();
// Event data is only needed on the Events page (or when the owner opens
// its editor). Do not make every unrelated page perform these requests.
eventsSystem.renderPublic();
renderOwnerWebsitePages();
if(document.body.dataset.page === 'events'){
  void eventsSystem.load()
    .then(renderOwnerWebsitePages)
    .catch(err => console.error('[events] background load failed', err));
}
if(document.body.dataset.page === 'shop' || document.body.dataset.page === 'shop-product'){
  void shopSystem.loadPublic().catch(err => console.error('[shop] background load failed', err));
}

/* ---------------------------------------------------------------
   Owner Portal Demo Mode — additive simulation layer (owner-simulation.js).
   Never touches DEMO_MODE or any real Firestore write path; see that
   file's header comment for the full safety reasoning.
   --------------------------------------------------------------- */
ownerSim = initOwnerSimulation({ SESSION_TYPES, getTeachings: () => TEACHINGS });
ownerSim.bindDataRefs({
  getDemoBookings: () => DEMO_BOOKINGS, setDemoBookings: v => { DEMO_BOOKINGS = v; },
  getDemoRegistrations: () => DEMO_TEACHING_REGISTRATIONS, setDemoRegistrations: v => { DEMO_TEACHING_REGISTRATIONS = v; },
  getDemoMembers: () => DEMO_MEMBERS, setDemoMembers: v => { DEMO_MEMBERS = v; },
  getPrayerRequests: () => PRAYER_REQUESTS, setPrayerRequests: v => { PRAYER_REQUESTS = v; },
  getTestimonials: () => TESTIMONIALS, setTestimonials: v => { TESTIMONIALS = v; },
  getClassReviews: () => CLASS_REVIEWS, setClassReviews: v => { CLASS_REVIEWS = v; },
  getOwnerAllBookingsCache: () => OWNER_ALL_BOOKINGS_CACHE, setOwnerAllBookingsCache: v => { OWNER_ALL_BOOKINGS_CACHE = v; },
  getOwnerAllRegistrationsCache: () => OWNER_ALL_REGISTRATIONS_CACHE, setOwnerAllRegistrationsCache: v => { OWNER_ALL_REGISTRATIONS_CACHE = v; },
  getProductionMembersCache: () => PRODUCTION_MEMBERS_CACHE, setProductionMembersCache: v => { PRODUCTION_MEMBERS_CACHE = v; }
});
ownerSim.onChange(() => {
  renderOwnerSimBar();
  if(document.getElementById('ownerSummaryCards')) renderOwnerDashboardStats();
  if(document.getElementById('ownerNotificationsList')) renderOwnerNotifications();
  renderMinistryInboxViews();
  if(document.getElementById('bookingsSubNav')) renderBookingsPanels();
  if(document.getElementById('ownerMembersList')) renderOwnerPeopleList();
  if(document.querySelector('[data-people-tab="analytics"].active')) renderLocationAnalytics();
});
