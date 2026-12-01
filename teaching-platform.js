/* ============================================================
   The Unveiled Assembly — Teaching platform core (client copy)
   Pure scheduling + registration-policy logic shared with the server
   (functions/teaching-policy.js). The block between CORE-BEGIN and
   CORE-END must stay byte-identical in both files —
   tests/teaching-platform.test.mjs enforces it.

   Kinds: 'class' (single scheduled teaching), 'series' (several
   sessions, one registration) and 'group' (recurring study group /
   ministry community). A teaching record without `kind` is a 'class',
   so existing records keep working unchanged.
   ============================================================ */

/* CORE-BEGIN */
const TEACHING_KINDS = ['class', 'series', 'group'];
const TEACHING_TZ = 'America/New_York';
const MAX_OCCURRENCES = 80;
const DAY_MS = 86400000;

function teachingKind(t){ return t && TEACHING_KINDS.indexOf(t.kind) >= 0 ? t.kind : 'class'; }

// Every registration rule comes from the record (owner-configured);
// these are only the defaults for fields the owner has not set.
function teachingPolicy(t){
  const kind = teachingKind(t);
  const r = (t && t.registration) || {};
  const price = Number(t && t.price) || 0;
  const paid = !(t && t.isFree === true) && price > 0;
  const capacity = t && t.unlimitedCapacity === false && Number(t.capacity) > 0 ? Number(t.capacity) : null;
  return {
    kind,
    paid,
    price: paid ? price : 0,
    capacity,
    waitlist: r.waitlist !== false,
    deadline: typeof r.deadline === 'string' && r.deadline ? r.deadline : null,
    lateJoin: kind === 'series' ? r.lateJoin === true : true,
    approval: kind === 'group' && r.approval === 'approval' ? 'approval' : 'automatic'
  };
}

// ---- date helpers (YYYY-MM-DD strings, calendar math in UTC) ----
function parseYmd(s){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function ymd(ms){ return new Date(ms).toISOString().slice(0, 10); }
function addDays(s, n){ const ms = parseYmd(s); return ms === null ? null : ymd(ms + n * DAY_MS); }
function validTime(s){ return /^\d{2}:\d{2}$/.test(String(s || '')) ? s : null; }

// Minutes east of UTC for a time zone at a given instant (e.g. -300 for EST).
function tzOffsetMinutes(ms, tz){
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const get = type => Number(parts.find(p => p.type === type).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - ms) / 60000);
}
// Wall-clock date + time in `tz` → epoch ms.
function zonedEpoch(dateStr, timeStr, tz){
  const day = parseYmd(dateStr);
  if(day === null) return null;
  const t = validTime(timeStr) || '00:00';
  const naive = day + (Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))) * 60000;
  const first = naive - tzOffsetMinutes(naive, tz || TEACHING_TZ) * 60000;
  return naive - tzOffsetMinutes(first, tz || TEACHING_TZ) * 60000;
}

// ---- recurrence ----
// recurrence: { frequency: 'weekly'|'biweekly'|'monthly'|'custom',
//   monthlyMode: 'weekday'|'date', startDate, startTime, endTime,
//   until?: 'YYYY-MM-DD', count?: number }
function nthWeekdayOfMonth(year, month, weekday, nth){
  if(nth === 5){ // "last"
    const last = Date.UTC(year, month + 1, 0);
    const back = (new Date(last).getUTCDay() - weekday + 7) % 7;
    return last - back * DAY_MS;
  }
  const first = Date.UTC(year, month, 1);
  const fwd = (weekday - new Date(first).getUTCDay() + 7) % 7;
  const ms = first + (fwd + (nth - 1) * 7) * DAY_MS;
  return new Date(ms).getUTCMonth() === month ? ms : null;
}
function recurrenceDates(rec, horizonEndYmd){
  if(!rec || !rec.frequency || rec.frequency === 'custom') return [];
  const start = parseYmd(rec.startDate);
  if(start === null) return [];
  const until = parseYmd(rec.until);
  const horizon = parseYmd(horizonEndYmd);
  const limitCount = Number(rec.count) > 0 ? Math.min(Number(rec.count), MAX_OCCURRENCES) : MAX_OCCURRENCES;
  const out = [];
  const within = ms => (until === null || ms <= until) && (horizon === null || ms <= horizon);
  if(rec.frequency === 'weekly' || rec.frequency === 'biweekly'){
    const step = rec.frequency === 'weekly' ? 7 : 14;
    for(let ms = start; out.length < limitCount && within(ms); ms += step * DAY_MS) out.push(ymd(ms));
  } else if(rec.frequency === 'monthly'){
    const d = new Date(start);
    const weekday = d.getUTCDay();
    const nth = rec.monthlyMode === 'date' ? null : (Math.ceil(d.getUTCDate() / 7) === 5 ? 5 : Math.ceil(d.getUTCDate() / 7));
    for(let i = 0; out.length < limitCount && i < MAX_OCCURRENCES * 2; i++){
      const y = d.getUTCFullYear() + Math.floor((d.getUTCMonth() + i) / 12);
      const m = (d.getUTCMonth() + i) % 12;
      let ms = nth ? nthWeekdayOfMonth(y, m, weekday, nth) : Date.UTC(y, m, d.getUTCDate());
      if(!nth && new Date(ms).getUTCMonth() !== m) ms = null; // e.g. the 31st in a short month
      if(ms === null || ms < start) continue;
      if(!within(ms)) break;
      out.push(ymd(ms));
    }
  }
  return out;
}

// ---- sessions ----
// Returns every session (including cancelled ones) sorted by time:
// { id, date, startTime, endTime, title, note, status, originalDate,
//   originalStartTime, startsAt, endsAt }
// status: 'scheduled' | 'cancelled' | 'rescheduled'. Skipped meetings of
// a recurring group are dropped entirely.
function teachingSessions(t, opts){
  const kind = teachingKind(t);
  const tz = (t && t.timeZone) || TEACHING_TZ;
  const horizon = (opts && opts.horizonEnd) || null;
  let raw = [];
  if(kind === 'class'){
    if(t && parseYmd(t.date) !== null) raw = [{ id: 'main', date: t.date, startTime: t.startTime, endTime: t.endTime, title: t.title || '' }];
  } else if(kind === 'group' && t.recurrence && t.recurrence.frequency && t.recurrence.frequency !== 'custom'){
    raw = recurrenceDates(t.recurrence, horizon).map(date => ({ id: 'r-' + date, date, startTime: t.recurrence.startTime, endTime: t.recurrence.endTime, title: '' }));
  } else {
    raw = Array.isArray(t && t.sessions) ? t.sessions.slice() : [];
  }
  const changes = (t && t.sessionChanges) || {};
  const out = [];
  raw.forEach((s, i) => {
    if(!s || parseYmd(s.date) === null) return;
    const id = String(s.id || ('s' + (i + 1)));
    const change = changes[id] || {};
    const status = change.status || s.status || 'scheduled';
    if(status === 'skipped') return;
    const moved = status === 'rescheduled' && parseYmd(change.date || s.newDate) !== null;
    const date = moved ? (change.date || s.newDate) : s.date;
    const startTime = validTime(moved ? (change.startTime || s.newStartTime || s.startTime) : s.startTime) || validTime(t && t.startTime) || '00:00';
    const endTime = validTime(moved ? (change.endTime || s.newEndTime || s.endTime) : s.endTime) || null;
    const startsAt = zonedEpoch(date, startTime, tz);
    let endsAt = endTime ? zonedEpoch(date, endTime, tz) : null;
    if(endsAt === null || endsAt <= startsAt) endsAt = startsAt + 90 * 60000;
    out.push({
      id, date, startTime, endTime,
      title: String(change.title || s.title || ''),
      note: String(change.note || s.note || ''),
      status: status === 'rescheduled' && !moved ? 'scheduled' : status,
      originalDate: moved ? s.date : null,
      originalStartTime: moved ? (validTime(s.startTime) || null) : null,
      startsAt, endsAt
    });
  });
  out.sort((a, b) => a.startsAt - b.startsAt);
  return out;
}
function splitSessions(sessions, now){
  const upcoming = [], past = [];
  sessions.forEach(s => (s.endsAt >= now ? upcoming : past).push(s));
  past.reverse();
  return { upcoming, past, next: upcoming.find(s => s.status !== 'cancelled') || null };
}

// ---- registration state ----
// ctx: { now, enrolledCount, memberStatus } — memberStatus is the
// visitor's own registration status for this teaching, if any.
function registrationState(t, ctx){
  const c = ctx || {};
  const now = typeof c.now === 'number' ? c.now : Date.now();
  const p = teachingPolicy(t);
  const group = p.kind === 'group';
  const done = (label, extra) => Object.assign({ open: false, action: null, label, reason: 'closed' }, extra || {});
  const ms = c.memberStatus;
  if(ms === 'confirmed' || ms === 'complimentary') return done(group ? 'You’re a member' : 'You’re registered', { reason: 'enrolled' });
  if(ms === 'pending_approval') return done('Membership request pending', { reason: 'pending-approval' });
  if(ms === 'pending_payment') return done('Registration started · payment pending', { reason: 'pending-payment' });
  if(ms === 'pending_seat') return done('Payment received · seat pending', { reason: 'pending-seat' });
  if(ms === 'waiting' || ms === 'offer-sent') return done('You’re on the waitlist', { reason: 'waitlisted' });
  const status = (t && t.status) || 'draft';
  if(t && t.archived) return done('Archived');
  if(status === 'cancelled') return done('Cancelled');
  if(status === 'completed') return done('Completed');
  if(status === 'draft') return done('Not yet published');
  const sessions = teachingSessions(t, { horizonEnd: ymd(now + 400 * DAY_MS) }).filter(s => s.status !== 'cancelled');
  const firstStart = sessions.length ? sessions[0].startsAt : null;
  const lastEnd = sessions.length ? sessions[sessions.length - 1].endsAt : null;
  if(p.kind !== 'group' && lastEnd !== null && lastEnd < now) return done('This teaching has ended', { reason: 'ended' });
  if(status !== 'registration-open' && status !== 'sold-out') return done(group ? 'Membership not open yet' : 'Registration not open yet', { reason: 'not-open' });
  if(p.deadline){
    const dl = Date.parse(p.deadline);
    if(!isNaN(dl) && now > dl) return done('Registration closed', { reason: 'deadline' });
  }
  if(p.kind === 'series' && !p.lateJoin && firstStart !== null && firstStart <= now) return done('Series in progress · registration closed', { reason: 'late' });
  const full = status === 'sold-out' || (p.capacity !== null && Number(c.enrolledCount || 0) >= p.capacity);
  if(full){
    return p.waitlist
      ? { open: true, action: 'waitlist', label: 'Full · join the waitlist', reason: 'full' }
      : done('Full', { reason: 'full' });
  }
  if(group) return p.approval === 'approval'
    ? { open: true, action: 'request', label: 'Membership by approval', reason: 'open' }
    : { open: true, action: 'join', label: 'Group is open', reason: 'open' };
  return { open: true, action: 'register', label: 'Registration open', reason: 'open' };
}
/* CORE-END */

export { TEACHING_KINDS, TEACHING_TZ, teachingKind, teachingPolicy, parseYmd, addDays, zonedEpoch, recurrenceDates, teachingSessions, splitSessions, registrationState };
