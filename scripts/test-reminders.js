const {
  shiftStartMs,
  assessmentStartMs,
  dueReminderMinutes,
  BOON_OFFSETS_MIN,
  ASSESS_OFFSETS_MIN
} = require('../src/services/reminderService');

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function main() {
  const start = shiftStartMs({
    shiftDateIso: '2026-12-27',
    startTime: '10:00 AM'
  });
  assert(start === Date.parse('2026-12-27T10:00:00+05:30'), 'boon start parses IST');

  const assess = assessmentStartMs({
    scheduledDate: '2026-12-27',
    slotTime: '4:30 PM'
  });
  assert(assess === Date.parse('2026-12-27T16:30:00+05:30'), 'assessment start parses IST');

  const t30 = start - 30 * 60 * 1000;
  const t20 = start - 20 * 60 * 1000;
  const t15 = start - 15 * 60 * 1000;
  const t8 = start - 8 * 60 * 1000;
  const t5 = start - 5 * 60 * 1000;
  const t2 = start - 2 * 60 * 1000;

  assert(dueReminderMinutes(start, t30, BOON_OFFSETS_MIN, []) === 30, '30 min boon reminder');
  assert(dueReminderMinutes(start, t20, BOON_OFFSETS_MIN, []) === 30, 'late 30 min window still due');
  assert(dueReminderMinutes(start, t20, BOON_OFFSETS_MIN, ['30']) === null, '30 min not repeated');
  assert(dueReminderMinutes(start, t15, BOON_OFFSETS_MIN, ['30']) === 15, '15 min boon reminder');
  assert(dueReminderMinutes(start, t8, BOON_OFFSETS_MIN, ['30']) === 15, 'late 15 min window');
  assert(dueReminderMinutes(start, t8, BOON_OFFSETS_MIN, ['30', '15']) === null, '15 min not repeated');
  assert(dueReminderMinutes(start, t5, BOON_OFFSETS_MIN, ['30', '15']) === 5, '5 min boon reminder');
  assert(dueReminderMinutes(start, t2, BOON_OFFSETS_MIN, ['30', '15', '5']) === null, 'no reminder after all sent');
  assert(dueReminderMinutes(start, start, BOON_OFFSETS_MIN, []) === null, 'no reminder at start');

  const a30 = assess - 30 * 60 * 1000;
  const a10 = assess - 10 * 60 * 1000;
  const a5 = assess - 5 * 60 * 1000;
  assert(dueReminderMinutes(assess, a30, ASSESS_OFFSETS_MIN, []) === 30, '30 min assessment reminder');
  assert(dueReminderMinutes(assess, a10, ASSESS_OFFSETS_MIN, ['30']) === 10, '10 min assessment reminder');
  assert(dueReminderMinutes(assess, a5, ASSESS_OFFSETS_MIN, ['30', '10']) === 5, '5 min assessment reminder');

  console.log('reminder tests passed');
}

main();
