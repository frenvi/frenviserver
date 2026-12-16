/**
 * Same-day scheduling tests — server rules + the app's post-shift.js (run in a stubbed DOM).
 *   node scripts/test-schedule.js
 */
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

process.on('unhandledRejection', () => {}); // pricing fetches are stubbed away

let pass = 0;
let fail = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fail++;
    console.log('  ✗ ' + name + '\n      ' + (e && e.message));
  }
}

/** Freeze "now" at an IST wall-clock time (date + HH:MM). */
const realNow = Date.now;
function setIst(dateIso, hh, mm) {
  const [y, m, d] = dateIso.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d, hh, mm, 0) - 5.5 * 3600 * 1000;
  Date.now = () => ms;
}

const SAME_DAY = 'Jobs must start and finish on the same day. Please select a shorter duration.';
const TODAY = '2026-12-16';
const TOMORROW = '2026-12-17';

/* ───────────────────────── SERVER ───────────────────────── */
console.log('\nServer — postingWindowError');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
const ctrl = require('../src/controllers/shiftController');
const { postingWindowError: pwe } = ctrl.__scheduling;

setIst(TODAY, 10, 0); // 10:00 AM IST on TODAY

test('same-day 1-hour posting is accepted', () => {
  assert.strictEqual(pwe('11:00 AM', '12:00 PM', TODAY, '', { durationHours: 1, shiftEndDateIso: TODAY }), null);
});
test('same-day multi-hour posting (9h) is accepted', () => {
  assert.strictEqual(pwe('11:00 AM', '8:00 PM', TODAY, '', { durationHours: 9 }), null);
});
test('start earlier than now + 15 min is rejected (today)', () => {
  assert.ok(/at least 15 minutes/.test(pwe('10:10 AM', '11:10 AM', TODAY, '')));
});
test('start exactly now + 15 min is accepted', () => {
  assert.strictEqual(pwe('10:15 AM', '11:15 AM', TODAY, ''), null);
});
test('past start (earlier today) is rejected', () => {
  assert.ok(/at least 15 minutes/.test(pwe('8:00 AM', '9:00 AM', TODAY, '')));
});
test('tomorrow is not subject to the lead-time check', () => {
  assert.strictEqual(pwe('4:00 AM', '5:00 AM', TOMORROW, ''), null);
});
test('end date different from start date is rejected', () => {
  assert.strictEqual(pwe('11:00 AM', '12:00 PM', TODAY, '', { shiftEndDateIso: TOMORROW }), SAME_DAY);
});
test('duration that crosses midnight is rejected (7:30 PM + 9h)', () => {
  assert.strictEqual(pwe('7:30 PM', '4:30 AM', TODAY, '', { durationHours: 9 }), SAME_DAY);
});
test('end clock earlier than start (overnight) is rejected', () => {
  assert.strictEqual(pwe('9:00 PM', '2:00 AM', TODAY, ''), SAME_DAY);
});
test('start + duration reaching exactly midnight is rejected', () => {
  assert.strictEqual(pwe('3:00 PM', '11:59 PM', TODAY, '', { durationHours: 9 }), SAME_DAY);
});
test('end == start is rejected', () => {
  assert.ok(/later than start/.test(pwe('2:00 PM', '2:00 PM', TODAY, '')));
});
test('end past 10 PM cut-off is rejected', () => {
  assert.ok(/between 4:00 AM and 10:00 PM/.test(pwe('9:00 PM', '11:00 PM', TODAY, '')));
});
test('durationHours that disagrees with the window is rejected', () => {
  assert.ok(/does not match/.test(pwe('11:00 AM', '1:00 PM', TODAY, '', { durationHours: 5 })));
});
test('non whole-hour window is rejected', () => {
  assert.ok(/whole hours/.test(pwe('11:00 AM', '12:30 PM', TODAY, '')));
});
test('more than 9 hours is rejected', () => {
  assert.ok(/Maximum 9 hours/.test(pwe('5:00 AM', '3:00 PM', TOMORROW, '')));
});
test('derived hours helper', () => {
  assert.strictEqual(ctrl.__scheduling.scheduledHoursFromTimes('11:00 AM', '3:00 PM'), 4);
  assert.strictEqual(ctrl.__scheduling.scheduledHoursFromTimes('3:00 PM', '11:00 AM'), null);
});

console.log('\nServer — posting near midnight / timezone');
test('23:50 IST today: no valid start remains today', () => {
  setIst(TODAY, 23, 50);
  assert.ok(pwe('10:00 PM', '11:00 PM', TODAY, '')); // nothing left today
  // 9:00 PM start (<10PM) is in the past
  assert.ok(pwe('9:00 PM', '10:00 PM', TODAY, ''));
  // tomorrow still works
  assert.strictEqual(pwe('8:00 AM', '9:00 AM', TOMORROW, ''), null);
});
test('00:05 IST: new calendar day — "today" has rolled over', () => {
  setIst(TOMORROW, 0, 5);
  assert.strictEqual(pwe('4:00 AM', '5:00 AM', TOMORROW, ''), null); // 4 AM is > 00:20
});
test('UTC clock ≠ IST clock: 19:00 UTC = 00:30 IST next day', () => {
  // 2026-12-16 19:00 UTC → 2026-12-17 00:30 IST. "today" for the server is the 17th.
  Date.now = () => Date.UTC(2026, 11, 16, 19, 0, 0);
  assert.strictEqual(pwe('8:00 AM', '9:00 AM', TOMORROW, ''), null); // 17th is today, lead ok
  assert.ok(pwe('12:00 AM', '1:00 AM', TOMORROW, '')); // outside work window
});

/* ───────────────────────── CLIENT (post-shift.js in a stub DOM) ───────────────────────── */
console.log('\nClient — post-shift.js');

function makeClient() {
  const nodes = {};
  const mk = (id) =>
    (nodes[id] = {
      id,
      value: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {}
    });
  ['postDateIso', 'postDateInput', 'postDateBtn', 'postDateNative', 'postStartInput', 'postStartBtn',
    'postEndInput', 'postEndBtn', 'postDurationSelect', 'postDurationInput', 'postStartMinHint', 'payInput'
  ].forEach(mk);
  nodes.postStartInput.value = '2:00 PM';
  nodes.postEndInput.value = '8:00 PM';
  const toasts = [];
  const sandbox = {
    console,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    Date,
    Math,
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    showToast: (m) => toasts.push(m),
    document: {
      getElementById: (id) => nodes[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: {}
    },
    window: {},
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: (f) => f(),
    navigator: {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  let src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'src', 'main', 'assets', 'js', 'post-shift.js'), 'utf8');
  src += '\n;this.__PostShift = PostShift;';
  vm.runInContext(src, sandbox);
  const S = sandbox.__PostShift.__sched;
  return { S, nodes, toasts };
}

function freshClient(dateIso, hh, mm) {
  setIst(dateIso, hh, mm);
  const c = makeClient();
  c.S.setDateFromIso(dateIso);
  return c;
}
const start = (c) => c.nodes.postStartInput.value;
const end = (c) => c.nodes.postEndInput.value;

test('default: today starts at now + 15 (grid) with 1-hour duration', () => {
  const c = freshClient(TODAY, 10, 0);
  assert.strictEqual(start(c), '10:15 AM');
  assert.strictEqual(end(c), '11:15 AM');
  assert.strictEqual(c.S.getDuration(), 1);
});
test('changing duration moves the end automatically (3h)', () => {
  const c = freshClient(TODAY, 10, 0);
  assert.strictEqual(c.S.setDurationHours(3), true);
  assert.strictEqual(end(c), '1:15 PM');
});
test('changing start keeps duration and moves end', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setDurationHours(4);
  assert.strictEqual(c.S.setTime('start', '12:00 PM'), true);
  assert.strictEqual(end(c), '4:00 PM');
  assert.strictEqual(c.S.getDuration(), 4);
});
test('manual end change recalculates duration (start 12:00, end 5:00 PM → 5h)', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setTime('start', '12:00 PM');
  assert.strictEqual(c.S.setTime('end', '5:00 PM'), true);
  assert.strictEqual(c.S.getDuration(), 5);
  assert.strictEqual(end(c), '5:00 PM');
});
test('manual end earlier than start is blocked with the same-day message', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setTime('start', '7:30 PM');
  const before = end(c);
  assert.strictEqual(c.S.setTime('end', '5:30 PM'), false);
  assert.ok(c.toasts.includes(SAME_DAY));
  assert.strictEqual(end(c), before); // untouched
});
test('duration crossing midnight is blocked and the old value stays (start 7:30 PM, 9h)', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setTime('start', '7:30 PM');
  assert.strictEqual(c.S.setDurationHours(9), false);
  assert.ok(c.toasts.includes(SAME_DAY));
  assert.strictEqual(c.S.getDuration(), 1); // unchanged — selection was refused
  assert.strictEqual(end(c), '8:30 PM');
});
test('screenshot bug: 7:30 PM start can never show an end before the start', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setDurationHours(9); // 10:15 → 7:15 PM
  c.S.setTime('start', '7:30 PM'); // would overflow → duration trimmed, never wraps
  const dur = c.S.syncDuration();
  assert.strictEqual(start(c), '7:30 PM');
  assert.ok(dur >= 1 && dur <= 2);
  assert.ok(c.S.shiftInsidePostWindow(start(c), end(c)));
});
test('syncDuration repairs a stale inconsistent pair (end before start)', () => {
  const c = freshClient(TOMORROW, 10, 0);
  c.nodes.postStartInput.value = '7:30 PM';
  c.nodes.postEndInput.value = '5:30 PM';
  const hrs = c.S.syncDuration();
  assert.ok(hrs >= 1 && hrs <= 2);
  assert.ok(c.S.shiftInsidePostWindow(start(c), end(c)));
});
test('start after 9 PM (no room for 1 hour) is blocked', () => {
  const c = freshClient(TOMORROW, 10, 0);
  const before = start(c);
  assert.strictEqual(c.S.setTime('start', '9:30 PM'), false);
  assert.strictEqual(start(c), before);
});
test('fractional end snaps to whole hours (12:00 → 3:30 PM gives 4h, 4:00 PM)', () => {
  const c = freshClient(TOMORROW, 10, 0);
  c.S.setTime('start', '12:00 PM');
  assert.strictEqual(c.S.setTime('end', '3:30 PM'), true);
  assert.strictEqual(end(c), '4:00 PM');
  assert.strictEqual(c.S.getDuration(), 4);
});
test('every end is on the same day as the start for all start × duration combos', () => {
  const c = freshClient(TOMORROW, 10, 0);
  for (let s = 4 * 60; s <= 21 * 60; s += 15) {
    for (let h = 1; h <= 9; h++) {
      const mins = s;
      const lbl = (m) => {
        const h24 = Math.floor(m / 60), mm = m % 60;
        return ((h24 % 12) || 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h24 >= 12 ? 'PM' : 'AM');
      };
      c.S.setTime('start', lbl(mins), { silent: true });
      c.S.setDurationHours(h);
      const a = parseInt(start(c), 10);
      const toM = (t) => { const m = t.match(/(\d+):(\d+) (AM|PM)/); let hh = +m[1] % 12; if (m[3] === 'PM') hh += 12; return hh * 60 + +m[2]; };
      const sm = toM(start(c)), em = toM(end(c));
      assert.ok(em > sm && em <= 22 * 60 && (em - sm) % 60 === 0, `start=${start(c)} end=${end(c)}`);
    }
  }
});
test('near midnight (23:50 today): form falls over to tomorrow', () => {
  setIst(TODAY, 23, 50);
  const c = makeClient();
  c.S.applyScheduleDefaults({ force: true });
  assert.strictEqual(c.nodes.postDateIso.value, TOMORROW);
});
test('date change today → tomorrow resets to a valid default window', () => {
  const c = freshClient(TODAY, 10, 0);
  c.S.setDateFromIso(TOMORROW);
  assert.strictEqual(c.nodes.postDateIso.value, TOMORROW);
  assert.ok(c.S.shiftInsidePostWindow(start(c), end(c)));
});
test('timezone: UTC device clock at 19:00 UTC is already the next IST day', () => {
  Date.now = () => Date.UTC(2026, 11, 16, 19, 0, 0); // 00:30 IST on the 17th
  const c = makeClient();
  c.S.setDateFromIso('2026-12-17'); // "today" in IST
  assert.strictEqual(c.nodes.postDateIso.value, '2026-12-17');
  assert.ok(c.S.earliestStartMinutes() <= 4 * 60 + 15);
});

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
