const { UserType, Industry, Designation } = require('../models/Catalog');
const { isConnected } = require('../config/db');

/** Bundled Who-are-you profiles — used when Mongo UserType collection is empty */
const FALLBACK_USER_TYPES = [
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

const catalogController = {
  async getFullCatalog(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({
          success: false,
          message: 'Database offline'
        });
      }

      const [userTypesDb, industries, designations] = await Promise.all([
        UserType.find().sort({ title: 1 }).lean(),
        Industry.find().sort({ title: 1 }).lean(),
        Designation.find().sort({ title: 1 }).lean()
      ]);

      const userTypes = userTypesDb.length ? userTypesDb : FALLBACK_USER_TYPES;

      return res.json({
        success: true,
        data: {
          userTypes,
          industries,
          designations
        },
        meta: {
          userTypes: userTypes.length,
          industries: industries.length,
          designations: designations.length,
          userTypesSource: userTypesDb.length ? 'db' : 'fallback'
        }
      });
    } catch (err) {
      console.error('Catalog fetch error:', err);
      return res.status(500).json({ success: false, message: 'Server error loading catalog' });
    }
  },

  async getDesignations(req, res) {
    try {
      const { industryId, userTypeId } = req.query;
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline', data: [] });
      }

      const query = {};
      if (industryId) query.industryId = industryId;
      if (userTypeId) query.userTypes = userTypeId;

      const designations = await Designation.find(query).sort({ title: 1 }).lean();
      return res.json({ success: true, data: designations });
    } catch (err) {
      console.error('Designations fetch error:', err);
      return res.status(500).json({ success: false, message: 'Server error', data: [] });
    }
  }
};

module.exports = catalogController;
module.exports.FALLBACK_USER_TYPES = FALLBACK_USER_TYPES;
