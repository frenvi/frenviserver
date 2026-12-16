/**
 * Designations that count as the same skill: an assessment for any one of them
 * qualifies the doer for boons posted under the others.
 */
const EQUIVALENT_GROUPS = [
  ['catering-service-associate', 'event-catering-service-associate']
];

function equivalentDesignationIds(id) {
  const key = String(id || '').trim();
  if (!key) return [];
  const group = EQUIVALENT_GROUPS.find((g) => g.includes(key));
  return group ? [...group] : [key];
}

/** Assessed ids + everything equivalent to them (de-duplicated, original order first). */
function expandDesignationIds(ids) {
  const out = [];
  const seen = new Set();
  (Array.isArray(ids) ? ids : []).forEach((raw) => {
    equivalentDesignationIds(raw).forEach((id) => {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    });
  });
  return out;
}

module.exports = { equivalentDesignationIds, expandDesignationIds };