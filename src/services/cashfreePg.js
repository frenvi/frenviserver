const crypto = require('crypto');
const {
  isPgConfigured,
  getPgBaseUrl,
  getPgMode,
  getPgAuthHeaders,
  getPublicReturnUrl
} = require('../config/cashfreePg');

async function pgFetch(path, { method = 'GET', body, apiVersion } = {}) {
  if (!isPgConfigured()) {
    const err = new Error('Cashfree Payment Gateway is not configured');
    err.code = 'pg_not_configured';
    err.status = 503;
    throw err;
  }
  const url = `${getPgBaseUrl()}${path}`;
  const headers = { ...getPgAuthHeaders() };
  if (apiVersion) headers['x-api-version'] = apiVersion;
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  let json = {};
  try {
    json = await res.json();
  } catch (_) {
    json = {};
  }
  return { ok: res.ok, status: res.status, json };
}

/** HMAC verify for Cashfree PG webhooks (timestamp + rawBody, client secret). */
function verifyPgWebhookSignature(rawBody, timestamp, signature) {
  const secret =
    process.env.CASHFREE_PG_CLIENT_SECRET ||
    process.env.CASHFREE_CLIENT_SECRET ||
    '';
  if (!secret || !timestamp || !signature) return false;
  const signedPayload = String(timestamp) + String(rawBody || '');
  const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('base64');
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

function makeOrderId(phone) {
  const p = String(phone || '').replace(/\D/g, '').slice(-10);
  return `frenvi_${p}_${Date.now()}`;
}

/**
 * Create a Cashfree PG order for wallet top-up.
 */
async function createTopupOrder({ phone, amount, customerName, returnUrl }) {
  const amt = Math.round(Number(amount));
  if (!(amt > 0)) {
    return { success: false, status: 'INVALID', message: 'Enter an amount greater than 0' };
  }
  const orderId = makeOrderId(phone);
  // Production Cashfree requires HTTPS return_url. Modal checkout confirms via API anyway.
  const httpsReturn = returnUrl || getPublicReturnUrl();

  const payload = {
    order_id: orderId,
    order_amount: amt,
    order_currency: 'INR',
    customer_details: {
      customer_id: `worker_${String(phone).replace(/\D/g, '').slice(-10)}`,
      customer_phone: String(phone).replace(/\D/g, '').slice(-10),
      customer_name: customerName || 'Frenvi Worker'
    },
    order_note: 'Frenvi wallet top-up',
    order_meta: {
      return_url: httpsReturn
    }
  };

  const { ok, status, json } = await pgFetch('/orders', { method: 'POST', body: payload });
  console.log(`💳 [CASHFREE-PG] create-order mode=${getPgMode()} status=${status} body=${JSON.stringify(json)}`);

  if (!ok || !json.payment_session_id) {
    const msg =
      (json && (json.message || (json.error && json.error.message))) ||
      'Could not start Cashfree payment';
    const transactionsDisabled = /transactions are not enabled/i.test(String(msg));
    return {
      success: false,
      status: transactionsDisabled ? 'PG_TRANSACTIONS_DISABLED' : 'FAILED',
      message: msg,
      cashfree: json
    };
  }

  return {
    success: true,
    status: 'ACTIVE',
    mode: getPgMode(),
    orderId: json.order_id || orderId,
    paymentSessionId: json.payment_session_id,
    orderAmount: Number(json.order_amount) || amt,
    orderCurrency: json.order_currency || 'INR',
    raw: json
  };
}

/**
 * Fetch order status from Cashfree PG.
 */
async function getOrder(orderId) {
  const id = encodeURIComponent(String(orderId || ''));
  const { ok, status, json } = await pgFetch(`/orders/${id}`, { method: 'GET' });
  console.log(`💳 [CASHFREE-PG] get-order ${orderId} status=${status} order_status=${json.order_status || ''}`);
  if (!ok) {
    return {
      success: false,
      message: (json && json.message) || 'Could not fetch payment status',
      cashfree: json
    };
  }
  return {
    success: true,
    orderId: json.order_id,
    orderStatus: json.order_status,
    orderAmount: Number(json.order_amount) || 0,
    paymentSessionId: json.payment_session_id,
    raw: json
  };
}

/**
 * Create a Cashfree hosted payment link so a friend can clear someone's outstanding.
 */
async function createPaymentLink({
  phone,
  amount,
  customerName,
  purpose,
  linkId,
  returnUrl,
  notifyUrl,
  notes
}) {
  const amt = Math.round(Number(amount) * 100) / 100;
  if (!(amt > 0)) {
    return { success: false, status: 'INVALID', message: 'Amount must be greater than 0' };
  }
  const phone10 = String(phone || '').replace(/\D/g, '').slice(-10);
  if (phone10.length !== 10) {
    return { success: false, status: 'INVALID', message: 'Valid phone required' };
  }

  const id =
    String(linkId || '').trim() ||
    `fvpay_${phone10}_${Date.now().toString(36)}`;

  const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const expiryIso = expiry.toISOString().replace(/\.\d{3}Z$/, '+05:30');

  const payload = {
    link_id: id,
    link_amount: amt,
    link_currency: 'INR',
    link_purpose: String(purpose || 'Frenvi outstanding balance').slice(0, 500),
    customer_details: {
      customer_phone: phone10,
      customer_name: customerName || 'Frenvi User',
      customer_email: `${phone10}@frenvi.pay`
    },
    link_expiry_time: expiryIso,
    link_auto_reminders: false,
    link_notify: { send_sms: false, send_email: false },
    link_meta: {
      return_url: returnUrl || getPublicReturnUrl().replace('{order_id}', id),
      notify_url: notifyUrl || undefined,
      upi_intent: 'true',
      payment_methods: 'cc,dc,upi,nb'
    },
    link_notes: notes && typeof notes === 'object' ? notes : { phone: phone10 }
  };
  if (!payload.link_meta.notify_url) delete payload.link_meta.notify_url;

  const { ok, status, json } = await pgFetch('/links', {
    method: 'POST',
    body: payload,
    apiVersion: process.env.CASHFREE_PG_LINKS_API_VERSION || '2025-01-01'
  });
  console.log(
    `💳 [CASHFREE-LINK] create mode=${getPgMode()} status=${status} link_id=${id} body=${JSON.stringify(json)}`
  );

  if (!ok || !json.link_url) {
    const msg =
      (json && (json.message || (json.error && json.error.message))) ||
      'Could not create payment link';
    return {
      success: false,
      status: 'FAILED',
      message: msg,
      cashfree: json
    };
  }

  return {
    success: true,
    mode: getPgMode(),
    linkId: json.link_id || id,
    cfLinkId: json.cf_link_id,
    linkUrl: json.link_url,
    linkStatus: json.link_status || 'ACTIVE',
    linkAmount: Number(json.link_amount) || amt,
    linkExpiry: json.link_expiry_time || expiryIso,
    raw: json
  };
}

async function getPaymentLink(linkId) {
  const id = encodeURIComponent(String(linkId || ''));
  const { ok, status, json } = await pgFetch(`/links/${id}`, {
    method: 'GET',
    apiVersion: process.env.CASHFREE_PG_LINKS_API_VERSION || '2025-01-01'
  });
  console.log(
    `💳 [CASHFREE-LINK] fetch ${linkId} status=${status} link_status=${json.link_status || ''}`
  );
  if (!ok) {
    return {
      success: false,
      message: (json && json.message) || 'Could not fetch payment link',
      cashfree: json
    };
  }
  return {
    success: true,
    linkId: json.link_id,
    linkUrl: json.link_url,
    linkStatus: json.link_status,
    linkAmount: Number(json.link_amount) || 0,
    linkAmountPaid: Number(json.link_amount_paid) || 0,
    raw: json
  };
}

module.exports = {
  createTopupOrder,
  getOrder,
  createPaymentLink,
  getPaymentLink,
  verifyPgWebhookSignature,
  isPgConfigured,
  getPgMode
};
