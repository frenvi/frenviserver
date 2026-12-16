const { UserType, Industry, Designation } = require('../models/Catalog');
const { isConnected } = require('../config/db');
const { uploadDataUri, isConfigured: isCloudinaryReady } = require('../services/cloudinaryMedia');
const { deliveryUrl } = require('../config/cloudinary');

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

/** Bundled defaults + DB overrides/additions, minus anything admin deleted (hidden). */
function mergeUserTypes(userTypesDb) {
  const rows = userTypesDb || [];
  const byId = new Map(rows.map((u) => [String(u.id), u]));
  const out = [];
  for (const fb of FALLBACK_USER_TYPES) {
    const row = byId.get(String(fb.id));
    if (row && row.hidden) continue;
    out.push(row ? { ...fb, ...row } : fb);
  }
  for (const row of rows) {
    if (row.hidden) continue;
    if (!out.some((u) => String(u.id) === String(row.id))) out.push(row);
  }
  return out;
}

const catalogController = {
  async getFullCatalog(req, res) {
    try {
      res.set('Cache-Control', 'no-store');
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

      // Merge DB overrides onto fallback Who-are-you cards so a single admin
      // photo update never hides the rest of the default profiles.
      const userTypes = mergeUserTypes(userTypesDb);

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
          userTypesSource: userTypesDb.length ? 'db+fallback' : 'fallback'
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
  },

  /**
   * PATCH /api/catalog/admin/photo
   * Update Who-are-you / industry / designation / category images from Admin.
   * Body: { kind, id, categoryId?, photoDataUri? | photoUrl? }
   */
  async updateCatalogPhoto(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const body = req.body || {};
      const kind = String(body.kind || '').trim().toLowerCase();
      const id = String(body.id || '').trim();
      const categoryId = String(body.categoryId || '').trim();
      if (!['usertype', 'user-type', 'industry', 'designation', 'category'].includes(kind)) {
        return res.status(400).json({
          success: false,
          message: 'kind must be userType, industry, designation, or category'
        });
      }
      if (!id) {
        return res.status(400).json({ success: false, message: 'id is required' });
      }
      if (kind === 'category' && !categoryId) {
        return res.status(400).json({
          success: false,
          message: 'categoryId is required when kind=category'
        });
      }

      let photoUrl = String(body.photoUrl || '').trim();
      const dataUri = String(body.photoDataUri || body.dataUri || '').trim();
      if (dataUri.startsWith('data:image')) {
        if (!isCloudinaryReady()) {
          return res.status(503).json({
            success: false,
            message: 'Cloudinary is not configured on the server'
          });
        }
        const folder =
          kind === 'industry'
            ? 'frenvi/industries'
            : kind === 'designation' || kind === 'category'
              ? 'frenvi/designations'
              : 'frenvi/user-types';
        const publicId =
          kind === 'category'
            ? `${id}-${categoryId}`.slice(0, 80)
            : id.slice(0, 80);
        const uploaded = await uploadDataUri(dataUri, { folder, publicId });
        photoUrl = deliveryUrl(uploaded.publicId, 'f_auto,q_auto,c_fill,w_640,h_480') || uploaded.url;
      }
      if (!photoUrl || !/^https?:\/\//i.test(photoUrl)) {
        return res.status(400).json({
          success: false,
          message: 'Provide photoDataUri (image upload) or a valid photoUrl'
        });
      }

      const normKind = kind === 'user-type' ? 'usertype' : kind;

      if (normKind === 'usertype') {
        const fallback = FALLBACK_USER_TYPES.find((u) => u.id === id);
        let doc = await UserType.findOne({ id });
        if (!doc && fallback) {
          doc = new UserType({
            id: fallback.id,
            title: fallback.title,
            desc: fallback.desc || '',
            icon: fallback.icon || '',
            photo: photoUrl
          });
        } else if (!doc) {
          return res.status(404).json({ success: false, message: 'User type not found' });
        } else {
          doc.photo = photoUrl;
        }
        await doc.save();
        return res.json({ success: true, data: doc.toObject(), kind: 'userType' });
      }

      if (normKind === 'industry') {
        const doc = await Industry.findOne({ id });
        if (!doc) {
          return res.status(404).json({ success: false, message: 'Industry not found' });
        }
        doc.photo = photoUrl;
        await doc.save();
        return res.json({ success: true, data: doc.toObject(), kind: 'industry' });
      }

      if (normKind === 'designation') {
        const doc = await Designation.findOne({ id });
        if (!doc) {
          return res.status(404).json({ success: false, message: 'Designation not found' });
        }
        doc.photo = photoUrl;
        await doc.save();
        return res.json({ success: true, data: doc.toObject(), kind: 'designation' });
      }

      // category photo inside a designation
      const desig = await Designation.findOne({ id });
      if (!desig) {
        return res.status(404).json({ success: false, message: 'Designation not found' });
      }
      const cats = Array.isArray(desig.categories) ? desig.categories : [];
      const idx = cats.findIndex((c) => String(c.id) === categoryId);
      if (idx < 0) {
        return res.status(404).json({ success: false, message: 'Category not found on designation' });
      }
      cats[idx].photo = photoUrl;
      desig.categories = cats;
      desig.markModified('categories');
      await desig.save();
      return res.json({
        success: true,
        data: desig.toObject(),
        kind: 'category',
        categoryId
      });
    } catch (err) {
      console.error('updateCatalogPhoto error:', err);
      return res.status(500).json({
        success: false,
        message: err.message || 'Failed to update catalog image'
      });
    }
  }
};

module.exports = catalogController;
module.exports.FALLBACK_USER_TYPES = FALLBACK_USER_TYPES;
module.exports.mergeUserTypes = mergeUserTypes;
