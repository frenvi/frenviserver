const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const { Server } = require('socket.io');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { connectDB, isConnected, getActiveUriLabel } = require('./config/db');
const { initFirebaseAdmin, isConfigured: isFcmConfigured } = require('./config/firebaseAdmin');
const { isConfigured: isCloudinaryConfigured, cloudName } = require('./config/cloudinary');
const shiftController = require('./controllers/shiftController');
const { startReminderTicker } = require('./services/reminderService');

// Routes
const authController = require('./controllers/authController');
const authRoutes = require('./routes/authRoutes');
const assessmentRoutes = require('./routes/assessmentRoutes');
const agoraRoutes = require('./routes/agoraRoutes');
const evaluationRoutes = require('./routes/evaluationRoutes');
const shiftRoutes = require('./routes/shiftRoutes');
const catalogRoutes = require('./routes/catalogRoutes');
const userRoutes = require('./routes/userRoutes');
const kycRoutes = require('./routes/kycRoutes');
const pricingRoutes = require('./routes/pricingRoutes');
const pricingService = require('./services/pricingService');
const {
  isConfigured: isCashfreeConfigured,
  getBaseUrl: cashfreeBaseUrl,
  getMinAge
} = require('./config/cashfree');

const app = express();
const server = http.createServer(app);

// Initialize Socket.io
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});
app.set('socketio', io);
const realtimeBus = require('./services/realtimeBus');
realtimeBus.setIo(io);

// Global Middleware (10mb so outlet photo data-URIs can reach Cloudinary upload)
app.use(cors());
app.use(
  express.json({
    limit: '10mb',
    verify: (req, res, buf) => {
      // Cashfree DigiLocker + PG webhooks need the exact raw body for HMAC signature checks
      const url = String(req.originalUrl || '');
      if (
        url.includes('/api/kyc/webhooks/') ||
        url.includes('/api/payments/webhooks/')
      ) {
        req.rawBody = buf.toString('utf8');
      }
    }
  })
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request / session logger (every /api call)
app.use((req, res, next) => {
  if (!req.path.startsWith('/api')) return next();
  // Avoid WebView/proxy serving stale wallet/KYC/profile JSON
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  const started = Date.now();
  const phone =
    (req.body && (req.body.phone || req.body.posterPhone)) ||
    req.query.phone ||
    '';
  const sessionBit = phone ? ` session=${String(phone).replace(/\D/g, '').slice(-10)}` : '';
  console.log(`➡️  [API] ${req.method} ${req.originalUrl}${sessionBit}`);
  res.on('finish', () => {
    const ms = Date.now() - started;
    const mark = res.statusCode >= 500 ? '❌' : res.statusCode >= 400 ? '⚠️' : '✅';
    console.log(`${mark} [API] ${req.method} ${req.originalUrl} → ${res.statusCode} (${ms}ms)${sessionBit}`);
  });
  next();
});

// Serve Static files for Assessor Admin App (React build prioritized)
const fs = require('fs');
const reactAdminDist = path.join(__dirname, '../../admin/dist');
if (fs.existsSync(reactAdminDist)) {
  app.use('/admin', express.static(reactAdminDist));
}
app.use('/admin', express.static(path.join(__dirname, '../public/admin')));
app.use(express.static(path.join(__dirname, '../public')));

// Mount API Routes
app.use('/api/auth', authRoutes);
app.use('/api/assessments', assessmentRoutes);
app.use('/api/agora', agoraRoutes);
app.use('/api/evaluations', evaluationRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/catalog', catalogRoutes);
app.use('/api/users', userRoutes);
app.use('/api/kyc', kycRoutes);
app.use('/api/pricing', pricingRoutes);

// Public share-to-pay (Cashfree Payment Links) — no JWT
const userDataController = require('./controllers/userDataController');
app.get('/api/pay/thanks', userDataController.sharePayThanks);
app.get('/api/pay/:linkId', userDataController.openSharePay);
app.post('/api/payments/webhooks/cashfree-pg', userDataController.cashfreePgWebhook);

function resolvePublicLinks(req) {
  const port = process.env.PORT || 5000;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${port}`).split(',')[0].trim();
  const origin = `${proto}://${host}`.replace(/\/$/, '');
  const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  // On local requests, show the local API bind so Admin vs Backend stay obvious.
  // PUBLIC_API_BASE_URL is still used for DigiLocker / production public origin.
  const backend = isLocalHost
    ? origin
    : String(process.env.PUBLIC_API_BASE_URL || origin).replace(/\/$/, '') || origin;
  const admin = String(
    process.env.ADMIN_PUBLIC_URL || `${origin}/admin/`
  ).replace(/\/?$/, '/');
  return {
    backend,
    admin,
    api: `${backend}/api`,
    health: `${backend}/api/health`,
    adminHostedOnApi: `${origin}/admin/`,
    publicApiBase: String(process.env.PUBLIC_API_BASE_URL || '').replace(/\/$/, '')
  };
}

// Health Check Endpoint
app.get('/api/health', (req, res) => {
  const links = resolvePublicLinks(req);
  res.json({
    status: 'ONLINE',
    service: 'FRENVI Production API',
    timestamp: new Date().toISOString(),
    links: {
      backend: links.backend,
      admin: links.admin,
      api: links.api,
      health: links.health
    },
    agoraConfigured: Boolean(process.env.AGORA_APP_ID && process.env.AGORA_APP_ID !== 'YOUR_AGORA_APP_ID'),
    mongoConfigured: Boolean(process.env.MONGODB_URI || process.env.MONGODB_URI_FALLBACK),
    mongoConnected: isConnected(),
    mongoTarget: getActiveUriLabel() || null,
    cloudinaryConfigured: isCloudinaryConfigured(),
    cloudinaryCloud: cloudName() || null,
    cashfreeConfigured: isCashfreeConfigured(),
    cashfreeBase: isCashfreeConfigured() ? cashfreeBaseUrl() : null,
    aadhaarOtpEnabled: true,
    digilockerEnabled: true,
    kycMinAge: getMinAge(),
    fcmConfigured: isFcmConfigured()
  });
});

// Root — JSON only. Admin UI panels live on the Admin app (:5173 /admin).
app.get('/', (req, res) => {
  res.json({
    ok: true,
    status: 'running',
    service: 'FRENVI Backend API',
    message: 'Backend is running',
    health: '/api/health',
    code: 'updated-2026-11-30',
    build: 'KYC dual + share-pay links (229a1d0+)'
  });
});

// Real-time Socket.io signaling & live assessment synchronization
io.on('connection', (socket) => {
  console.log(`⚡ [SOCKET] Client connected: ${socket.id}`);

  // Register logged-in user phone room for instant shift/response/OTP UI updates
  socket.on('register_user', (payload) => {
    const raw = typeof payload === 'string' ? payload : (payload && payload.phone);
    const phone = String(raw || '').replace(/\D/g, '').slice(-10);
    if (phone.length === 10) {
      socket.join(`user:${phone}`);
    }
  });

  // Assessor or candidate joins an assessment room
  socket.on('join_assessment', (roomId) => {
    socket.join(roomId);
    console.log(`👥 [SOCKET] ${socket.id} joined assessment room: ${roomId}`);
    socket.to(roomId).emit('peer_joined', { socketId: socket.id });
  });

  // Assessor updates evaluation draft
  socket.on('update_draft_score', ({ roomId, scores, totalScore }) => {
    socket.to(roomId).emit('draft_score_updated', { scores, totalScore });
  });

  // Candidate finishes assessment or assessor ends session
  // Results / acceptance / call-end are private to the call room (and the candidate's own
  // user room). They must NEVER be broadcast to every connected phone.
  const phoneOf = (v) => String(v || '').replace(/\D/g, '').slice(-10);

  socket.on('finish_assessment', ({ roomId, evaluation, userPhone, assessmentId } = {}) => {
    const phone = phoneOf(userPhone || (evaluation && evaluation.userPhone));
    const payload = { evaluation, userPhone: phone, assessmentId: assessmentId ? String(assessmentId) : '' };
    if (roomId) io.to(roomId).emit('assessment_completed', payload);
    if (phone.length === 10) io.to(`user:${phone}`).emit('assessment_completed', payload);
  });

  socket.on('assessment_accepted', (payload) => {
    if (!payload) return;
    if (payload.channelName) io.to(payload.channelName).emit('assessment_accepted', payload);
    const phone = phoneOf(payload.userPhone);
    if (phone.length === 10) io.to(`user:${phone}`).emit('assessment_accepted', payload);
  });

  socket.on('call_ended', (payload) => {
    if (payload && payload.channelName) {
      io.to(payload.channelName).emit('call_ended', payload);
    }
  });

  socket.on('disconnect', () => {
    console.log(`🔌 [SOCKET] Client disconnected: ${socket.id}`);
  });
});

const PORT = process.env.PORT || 5000;

// Connect Database & Start Server
async function startServer() {
  initFirebaseAdmin();
  await connectDB();
  await shiftController.seedIfEmpty();
  await pricingService.seedIfEmpty();
  await authController.seedStaffAccounts();
  startReminderTicker();

  server.listen(PORT, '0.0.0.0', () => {
    const adminUrl = String(process.env.ADMIN_PUBLIC_URL || `http://localhost:${PORT}/admin/`).replace(
      /\/?$/,
      '/'
    );
    const apiUrl = String(process.env.PUBLIC_API_BASE_URL || `http://localhost:${PORT}`).replace(
      /\/$/,
      ''
    );
    console.log(`=======================================================`);
    console.log(`🚀 FRENVI BACKEND API  ·  port ${PORT}`);
    console.log(`-------------------------------------------------------`);
    console.log(`📡 Backend API:   ${apiUrl}`);
    console.log(`   Health:        ${apiUrl}/api/health`);
    console.log(`   Local bind:    http://localhost:${PORT}`);
    console.log(`-------------------------------------------------------`);
    console.log(`👑 Admin UI:      ${adminUrl}`);
    console.log(`   (separate)     also mirrored at http://localhost:${PORT}/admin/`);
    console.log(`-------------------------------------------------------`);
    console.log(`🪪 Cashfree KYC:  ${isCashfreeConfigured() ? cashfreeBaseUrl() : 'NOT CONFIGURED'}`);
    console.log(`=======================================================`);
  });
}

startServer();
