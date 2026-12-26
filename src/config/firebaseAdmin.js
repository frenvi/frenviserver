const fs = require('fs');
const path = require('path');

let admin = null;
let messaging = null;
let initError = null;
let initialized = false;

function resolveCredentialPath() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim();
  if (!raw) return '';
  return path.isAbsolute(raw) ? raw : path.join(__dirname, '../../', raw);
}

function initFirebaseAdmin() {
  if (initialized) return isConfigured();
  initialized = true;
  try {
    const credPath = resolveCredentialPath();
    if (!credPath || !fs.existsSync(credPath)) {
      initError = 'FIREBASE_SERVICE_ACCOUNT_PATH missing or file not found';
      console.warn('⚠️  [FCM] Firebase Admin not configured:', initError);
      return false;
    }
    const serviceAccount = JSON.parse(fs.readFileSync(credPath, 'utf8'));
    if (!serviceAccount || serviceAccount.type !== 'service_account' || !serviceAccount.private_key) {
      initError = 'Firebase service-account JSON is invalid';
      console.warn('⚠️  [FCM]', initError);
      return false;
    }
    const expectedProject = String(process.env.FIREBASE_PROJECT_ID || '').trim();
    if (expectedProject && serviceAccount.project_id && serviceAccount.project_id !== expectedProject) {
      initError = 'Firebase project_id does not match FIREBASE_PROJECT_ID';
      console.warn('⚠️  [FCM]', initError);
      return false;
    }
    admin = require('firebase-admin');
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || expectedProject || undefined
      });
    }
    messaging = admin.messaging();
    initError = null;
    console.log(`✅ [FCM] Firebase Admin ready project=${serviceAccount.project_id || expectedProject}`);
    return true;
  } catch (e) {
    initError = e && e.message ? e.message : 'Firebase Admin init failed';
    console.warn('⚠️  [FCM] Firebase Admin init failed:', initError);
    admin = null;
    messaging = null;
    return false;
  }
}

function isConfigured() {
  return Boolean(messaging);
}

function getMessaging() {
  if (!initialized) initFirebaseAdmin();
  return messaging;
}

function getInitError() {
  return initError;
}

module.exports = {
  initFirebaseAdmin,
  isConfigured,
  getMessaging,
  getInitError,
  resolveCredentialPath
};
