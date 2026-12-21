/**
 * Pre-launch cleanup: wipe USER / KYC / BOON / PAYMENT data, keep the catalog + pricing.
 *
 *   KEEP   usertypes, industries, designations   (catalog)
 *          pricingtiers                          (launch pricing floors: boon length x skill)
 *   WIPE   users (profiles, wallet, payouts, notifications, UPI, KYC fields)
 *          digilockerverifications (KYC)
 *          shifts (boons + payment records)
 *          assessments, evaluations (per-user skill tests)
 *          reports
 *
 * Safe by default: prints counts only. Needs --confirm to actually delete.
 *   node scripts/reset-user-data.js            (dry run)
 *   node scripts/reset-user-data.js --confirm  (deletes)
 */
require('dotenv').config();
const mongoose = require('mongoose');

const KEEP = ['usertypes', 'industries', 'designations', 'pricingtiers'];
const WIPE = ['users', 'digilockerverifications', 'shifts', 'assessments', 'evaluations', 'reports'];

(async () => {
  const confirm = process.argv.includes('--confirm');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const existing = (await db.listCollections().toArray()).map((c) => c.name);

  console.log(`Database: ${db.databaseName}  (${confirm ? 'DELETING' : 'dry run'})`);
  for (const name of KEEP) {
    if (existing.includes(name)) console.log(`  KEEP  ${name}: ${await db.collection(name).countDocuments()}`);
  }
  const unknown = existing.filter((n) => !KEEP.includes(n) && !WIPE.includes(n) && !n.startsWith('system.'));
  if (unknown.length) console.log('  Untouched (not listed):', unknown.join(', '));

  for (const name of WIPE) {
    if (!existing.includes(name)) continue;
    const before = await db.collection(name).countDocuments();
    if (confirm) {
      const r = await db.collection(name).deleteMany({});
      console.log(`  WIPED ${name}: ${r.deletedCount}/${before}`);
    } else {
      console.log(`  would wipe ${name}: ${before}`);
    }
  }
  if (!confirm) console.log('\nNothing deleted. Re-run with --confirm to apply.');
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
