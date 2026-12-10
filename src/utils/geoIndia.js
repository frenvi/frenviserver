/**
 * India-only outlet geofence for boon posting.
 * Bounding box covers mainland India + Lakshadweep + Andaman & Nicobar.
 */
const INDIA_BOUNDS = {
  south: 6.45,
  north: 37.1,
  west: 68.1,
  east: 97.4
};

const OUTSIDE_INDIA_MESSAGE =
  'Boons can only be posted at locations inside India. Move the pin to an Indian outlet.';

function isInIndia(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
  return (
    la >= INDIA_BOUNDS.south &&
    la <= INDIA_BOUNDS.north &&
    ln >= INDIA_BOUNDS.west &&
    ln <= INDIA_BOUNDS.east
  );
}

function indiaLocationError(lat, lng, { required = true } = {}) {
  const hasLat = Number.isFinite(Number(lat));
  const hasLng = Number.isFinite(Number(lng));
  if (!hasLat || !hasLng) {
    return required ? 'Pin an outlet location inside India on the map' : null;
  }
  if (!isInIndia(lat, lng)) return OUTSIDE_INDIA_MESSAGE;
  return null;
}

module.exports = {
  INDIA_BOUNDS,
  OUTSIDE_INDIA_MESSAGE,
  isInIndia,
  indiaLocationError
};
