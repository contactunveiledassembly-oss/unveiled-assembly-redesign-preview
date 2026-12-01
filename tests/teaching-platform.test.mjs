// Teaching platform core — unit tests (no browser, no Firebase).
//   node tests/teaching-platform.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as C from '../teaching-platform.js';
const require = createRequire(import.meta.url);
const S = require('../functions/teaching-policy.js');

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS', name); };
const at = (date, time) => C.zonedEpoch(date, time, 'America/New_York');

ok('server copy of the core is byte-identical', () => {
  const core = f => { const s = readFileSync(new URL(f, import.meta.url), 'utf8'); return s.slice(s.indexOf('/* CORE-BEGIN */'), s.indexOf('/* CORE-END */')); };
  assert.equal(core('../teaching-platform.js'), core('../functions/teaching-policy.js'));
});

ok('existing records default to a single class', () => {
  assert.equal(C.teachingKind({}), 'class');
  assert.equal(C.teachingKind({ kind: 'nonsense' }), 'class');
  const s = C.teachingSessions({ title: 'Discernment', date: '2026-12-03', startTime: '19:30' });
  assert.equal(s.length, 1); assert.equal(s[0].id, 'main'); assert.equal(s[0].title, 'Discernment');
});

ok('policy defaults (group free + automatic; series no late join; waitlist on)', () => {
  const g = C.teachingPolicy({ kind: 'group' });
  assert.deepEqual([g.paid, g.approval, g.waitlist, g.capacity], [false, 'automatic', true, null]);
  assert.equal(C.teachingPolicy({ kind: 'group', price: 10, isFree: false }).paid, true);
  assert.equal(C.teachingPolicy({ kind: 'group', price: 10, isFree: true }).paid, false);
  assert.equal(C.teachingPolicy({ kind: 'series' }).lateJoin, false);
  assert.equal(C.teachingPolicy({ kind: 'series', registration: { lateJoin: true } }).lateJoin, true);
  assert.equal(C.teachingPolicy({ kind: 'group', registration: { approval: 'approval' } }).approval, 'approval');
  assert.equal(C.teachingPolicy({ kind: 'class', registration: { approval: 'approval' } }).approval, 'automatic');
  assert.equal(C.teachingPolicy({ unlimitedCapacity: false, capacity: 12 }).capacity, 12);
  assert.equal(C.teachingPolicy({ unlimitedCapacity: true, capacity: 12 }).capacity, null);
});

ok('time zone: EST and EDT both resolve to the right instant', () => {
  assert.equal(new Date(at('2026-12-03', '19:30')).toISOString(), '2026-12-04T00:30:00.000Z'); // EST (-5)
  assert.equal(new Date(at('2026-07-09', '19:30')).toISOString(), '2026-07-09T23:30:00.000Z'); // EDT (-4)
});

ok('weekly, biweekly and count/until limits', () => {
  assert.deepEqual(C.recurrenceDates({ frequency: 'weekly', startDate: '2026-12-01', count: 3 }), ['2026-12-01', '2026-12-08', '2026-12-15']);
  assert.deepEqual(C.recurrenceDates({ frequency: 'biweekly', startDate: '2026-12-01', until: '2026-12-31' }), ['2026-12-01', '2026-12-15', '2026-12-29']);
  assert.equal(C.recurrenceDates({ frequency: 'weekly', startDate: '2026-01-01' }).length, 80); // safety cap
});

ok('monthly by weekday (3rd Tuesday; last Thursday) and by date (skips short months)', () => {
  assert.deepEqual(C.recurrenceDates({ frequency: 'monthly', startDate: '2026-12-15', count: 3 }), ['2026-12-15', '2027-01-19', '2027-02-16']);
  assert.deepEqual(C.recurrenceDates({ frequency: 'monthly', startDate: '2026-12-31', count: 3 }), ['2026-12-31', '2027-01-28', '2027-02-25']);
  assert.deepEqual(C.recurrenceDates({ frequency: 'monthly', monthlyMode: 'date', startDate: '2027-01-31', count: 3 }), ['2027-01-31', '2027-03-31', '2027-05-31']);
});

ok('recurring group: cancel, skip and reschedule individual meetings', () => {
  const t = { kind: 'group', recurrence: { frequency: 'weekly', startDate: '2026-12-01', startTime: '19:00', endTime: '20:00', count: 4 },
    sessionChanges: { 'r-2026-12-08': { status: 'cancelled', note: 'Holiday' }, 'r-2026-12-15': { status: 'skipped' }, 'r-2026-12-22': { status: 'rescheduled', date: '2026-12-23', startTime: '18:30' } } };
  const s = C.teachingSessions(t);
  assert.deepEqual(s.map(x => [x.id, x.date, x.status]), [['r-2026-12-01', '2026-12-01', 'scheduled'], ['r-2026-12-08', '2026-12-08', 'cancelled'], ['r-2026-12-22', '2026-12-23', 'rescheduled']]);
  assert.equal(s[1].note, 'Holiday'); assert.equal(s[2].originalDate, '2026-12-22'); assert.equal(s[2].startTime, '18:30'); assert.equal(s[2].endTime, '20:00');
});

ok('series sessions sorted; upcoming/past split; next skips cancelled', () => {
  const t = { kind: 'series', sessions: [{ id: 'b', date: '2026-12-10', startTime: '19:00', title: 'Two' }, { id: 'a', date: '2026-12-03', startTime: '19:00', title: 'One' }, { id: 'c', date: '2026-12-17', startTime: '19:00', title: 'Three', status: 'cancelled' }, { id: 'd', date: '2026-12-24', startTime: '19:00', title: 'Four' }] };
  const s = C.teachingSessions(t);
  assert.deepEqual(s.map(x => x.id), ['a', 'b', 'c', 'd']);
  const split = C.splitSessions(s, at('2026-12-12', '12:00'));
  assert.deepEqual(split.past.map(x => x.id), ['b', 'a']);
  assert.deepEqual(split.upcoming.map(x => x.id), ['c', 'd']);
  assert.equal(split.next.id, 'd');
});

const open = extra => Object.assign({ status: 'registration-open', date: '2026-12-20', startTime: '19:00' }, extra);
const now = at('2026-12-01', '12:00');
ok('class: open / not open / ended / deadline', () => {
  assert.equal(C.registrationState(open(), { now }).action, 'register');
  assert.equal(C.registrationState(open({ status: 'published' }), { now }).reason, 'not-open');
  assert.equal(C.registrationState(open({ date: '2026-11-01' }), { now }).reason, 'ended');
  assert.equal(C.registrationState(open({ registration: { deadline: '2026-11-30T23:59:00-05:00' } }), { now }).reason, 'deadline');
  assert.equal(C.registrationState(open({ registration: { deadline: '2026-12-10T23:59:00-05:00' } }), { now }).action, 'register');
  assert.equal(C.registrationState(open({ status: 'draft' }), { now }).reason, 'closed');
});

ok('capacity: full with waitlist vs full without waitlist; sold-out status', () => {
  const cap = open({ unlimitedCapacity: false, capacity: 2 });
  assert.equal(C.registrationState(cap, { now, enrolledCount: 1 }).action, 'register');
  assert.equal(C.registrationState(cap, { now, enrolledCount: 2 }).action, 'waitlist');
  assert.equal(C.registrationState({ ...cap, registration: { waitlist: false } }, { now, enrolledCount: 2 }).reason, 'full');
  assert.equal(C.registrationState(open({ status: 'sold-out' }), { now }).action, 'waitlist');
});

ok('series: late registration disabled vs allowed', () => {
  const series = extra => open({ kind: 'series', sessions: [{ id: 'a', date: '2026-11-26', startTime: '19:00' }, { id: 'b', date: '2026-12-03', startTime: '19:00' }], ...extra });
  assert.equal(C.registrationState(series(), { now }).reason, 'late');
  assert.equal(C.registrationState(series({ registration: { lateJoin: true } }), { now }).action, 'register');
  const notStarted = open({ kind: 'series', sessions: [{ id: 'a', date: '2026-12-03', startTime: '19:00' }] });
  assert.equal(C.registrationState(notStarted, { now }).action, 'register');
});

ok('group: automatic join vs approval; never "ended"; membership closed', () => {
  const g = extra => ({ kind: 'group', status: 'registration-open', recurrence: { frequency: 'weekly', startDate: '2026-01-06', startTime: '19:00' }, ...extra });
  assert.equal(C.registrationState(g(), { now }).action, 'join');
  assert.equal(C.registrationState(g({ registration: { approval: 'approval' } }), { now }).action, 'request');
  assert.equal(C.registrationState(g({ status: 'published' }), { now }).label, 'Membership not open yet');
});

ok('member status overrides', () => {
  assert.equal(C.registrationState(open(), { now, memberStatus: 'confirmed' }).reason, 'enrolled');
  assert.equal(C.registrationState(open({ kind: 'group' }), { now, memberStatus: 'confirmed' }).label, 'You’re a member');
  assert.equal(C.registrationState(open(), { now, memberStatus: 'pending_approval' }).reason, 'pending-approval');
  assert.equal(C.registrationState(open(), { now, memberStatus: 'waiting' }).reason, 'waitlisted');
  assert.equal(C.registrationState(open(), { now, memberStatus: 'pending_seat' }).reason, 'pending-seat');
});

ok('server copy gives the same answers', () => {
  const cases = [open(), open({ kind: 'series', sessions: [{ id: 'a', date: '2026-11-26', startTime: '19:00' }] }), { kind: 'group', status: 'registration-open', registration: { approval: 'approval' }, recurrence: { frequency: 'monthly', startDate: '2026-12-15' } }];
  for(const c of cases) assert.deepEqual(S.registrationState(c, { now }), C.registrationState(c, { now }));
  assert.deepEqual(S.recurrenceDates({ frequency: 'monthly', startDate: '2026-12-31', count: 5 }), C.recurrenceDates({ frequency: 'monthly', startDate: '2026-12-31', count: 5 }));
});

console.log(n + '/' + n + ' passed');
