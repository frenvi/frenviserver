/**
 * Local FCM wiring checks. Does not send a live notification.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { initFirebaseAdmin, isConfigured, getInitError, resolveCredentialPath } = require('../src/config/firebaseAdmin');
const { isValidFcmToken, notificationToData } = require('../src/services/fcmService');

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const credPath = resolveCredentialPath();
  assert(credPath, 'credential path missing');
  assert(!credPath.includes(`${path.sep}app${path.sep}`), 'service account must stay outside the Android app');

  assert(!isValidFcmToken(''), 'empty token rejected');
  assert(!isValidFcmToken('short'), 'short token rejected');
  assert(!isValidFcmToken('has space in token value that is otherwise long enough 123'), 'spaced token rejected');
  assert(isValidFcmToken('a'.repeat(140)), 'long token accepted');

  const data = notificationToData({
    _id: 'abc123',
    title: 'New matching boon nearby',
    body: 'Outlet posted a role boon',
    type: 'shift',
    createdAt: new Date('2026-12-26T10:00:00.000Z'),
    meta: {
      shiftId: 'shift1',
      role: 'Helper',
      isNewBoon: true,
      pay: 450,
      distanceKm: 1.2
    }
  });
  assert(data.notifId === 'abc123', 'notifId mapped');
  assert(data.isNewBoon === 'true', 'isNewBoon mapped');
  assert(data.shiftId === 'shift1', 'shiftId mapped');
  assert(typeof data.pay === 'string', 'payload values are strings');

  const ready = initFirebaseAdmin();
  assert(ready && isConfigured(), `Firebase Admin init failed: ${getInitError()}`);
  console.log('FCM local checks passed');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
