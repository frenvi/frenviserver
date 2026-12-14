/**
 * Seed only Who-are-you user types (Student, Freelancer, Professional, …).
 * Usage: node scripts/seed-user-types.js
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { connectDB, isConnected } = require('../src/config/db');
const { UserType } = require('../src/models/Catalog');

const DESIGNATIONS_JS = path.join(
  __dirname,
  '../../app/src/main/assets/js/designations-data.js'
);

const FALLBACK = [
  {
    id: 'student',
    title: 'Student',
    desc: 'Campus-friendly shifts around class hours',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/student',
    icon: '🎓'
  },
  {
    id: 'freelancer',
    title: 'Freelancer',
    desc: 'Flexible gigs that fit your clients',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/freelancer',
    icon: '💼'
  },
  {
    id: 'self-employed',
    title: 'Self-employed',
    desc: 'Grow skills while running your craft',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/self-employed',
    icon: '🏪'
  },
  {
    id: 'part-time-job-seeker',
    title: 'Part-time Job Seeker',
    desc: 'Extra shifts after or between work',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/part-time-job-seeker',
    icon: '⏱️'
  },
  {
    id: 'working-professional',
    title: 'Working Professional',
    desc: 'Side shifts that match your experience',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/working-professional',
    icon: '🧑‍💻'
  },
  {
    id: 'between-jobs-career-starter',
    title: 'Between Jobs / Career Starter',
    desc: 'Build proof and start earning fast',
    photo:
      'https://res.cloudinary.com/krcjcb8y/image/upload/f_auto,q_auto,c_fill,w_640,h_480/frenvi/user-types/between-jobs-career-starter',
    icon: '🚀'
  }
];

function loadUserTypes() {
  try {
    if (!fs.existsSync(DESIGNATIONS_JS)) return FALLBACK;
    const raw = fs.readFileSync(DESIGNATIONS_JS, 'utf8');
    const match = raw.match(/window\.FRENVI_DESIGNATIONS\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
    if (!match) return FALLBACK;
    const catalog = JSON.parse(match[1]);
    return Array.isArray(catalog.userTypes) && catalog.userTypes.length
      ? catalog.userTypes
      : FALLBACK;
  } catch (_) {
    return FALLBACK;
  }
}

async function main() {
  await connectDB();
  if (!isConnected()) {
    console.error('MongoDB not connected');
    process.exit(1);
  }

  const userTypes = loadUserTypes();
  console.log('Seeding ' + userTypes.length + ' user types...');
  for (const u of userTypes) {
    await UserType.findOneAndUpdate({ id: u.id }, { $set: u }, { upsert: true });
    console.log('  ' + u.id + ' — ' + u.title);
  }
  console.log('Done. UserType count=' + (await UserType.countDocuments()));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
