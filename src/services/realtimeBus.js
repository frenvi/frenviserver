let _io = null;

function normalizePhone(raw) {
  return String(raw || '').replace(/\D/g, '').slice(-10);
}

function setIo(ioInstance) {
  _io = ioInstance;
}

function getIo() {
  return _io;
}

/**
 * Emit a real-time event to one or more users by 10-digit phone number.
 * Clients join `user:<10-digit-phone>` on connect via `register_user`.
 */
function emitToPhones(phones, event, payload) {
  if (!_io) return;
  const set = new Set();
  (Array.isArray(phones) ? phones : [phones]).forEach((p) => {
    const clean = normalizePhone(p);
    if (clean.length === 10) set.add(clean);
  });
  set.forEach((p) => {
    _io.to(`user:${p}`).emit(event, payload || {});
  });
}

/**
 * Broadcast that the global live shifts list changed (new boon live, boosted, reopened, filled, cancelled).
 */
function emitShiftsRefresh(payload) {
  if (!_io) return;
  _io.emit('shifts:refresh', payload || {});
}

module.exports = {
  setIo,
  getIo,
  emitToPhones,
  emitShiftsRefresh
};
