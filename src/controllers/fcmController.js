const fcmService = require('../services/fcmService');

function requestPhone(req) {
  const authPhone = req.auth && req.auth.phone ? String(req.auth.phone).replace(/\D/g, '').slice(-10) : '';
  const bodyPhone = String((req.body && req.body.phone) || req.query.phone || '')
    .replace(/\D/g, '')
    .slice(-10);
  if (authPhone.length === 10 && bodyPhone.length === 10 && authPhone !== bodyPhone) {
    return { error: 'Phone does not match the signed-in account', status: 403 };
  }
  const phone = authPhone.length === 10 ? authPhone : bodyPhone;
  if (phone.length !== 10) return { error: 'Valid phone required', status: 400 };
  return { phone };
}

exports.registerToken = async (req, res) => {
  try {
    const resolved = requestPhone(req);
    if (resolved.error) {
      return res.status(resolved.status).json({ success: false, message: resolved.error });
    }
    const token = String((req.body && req.body.token) || '').trim();
    const deviceId = (req.body && req.body.deviceId) || (req.auth && req.auth.deviceId) || '';
    const result = await fcmService.registerToken(resolved.phone, token, deviceId);
    return res.json({ success: true, data: result });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ success: false, message: err.message || 'Could not register FCM token' });
  }
};

exports.removeToken = async (req, res) => {
  try {
    const resolved = requestPhone(req);
    if (resolved.error) {
      return res.status(resolved.status).json({ success: false, message: resolved.error });
    }
    const token = String((req.body && req.body.token) || req.query.token || '').trim();
    const deviceId = (req.body && req.body.deviceId) || req.query.deviceId || (req.auth && req.auth.deviceId) || '';
    if (!token && !deviceId) {
      return res.status(400).json({ success: false, message: 'token or deviceId required' });
    }
    const result = await fcmService.removeToken(resolved.phone, token, deviceId);
    return res.json({ success: true, data: result });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ success: false, message: err.message || 'Could not remove FCM token' });
  }
};
