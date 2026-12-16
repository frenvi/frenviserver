/**
 * Admin CRUD for the app catalog: Who-are-you, industries, designations and
 * designation categories (tasks). Everything is stored in Mongo and served by
 * GET /api/catalog, so changes show up in the app on its next catalog sync.
 */
const { UserType, Industry, Designation } = require('../models/Catalog');
const { isConnected } = require('../config/db');
const { uploadDataUri, isConfigured: isCloudinaryReady } = require('../services/cloudinaryMedia');
const { deliveryUrl } = require('../config/cloudinary');
const { FALLBACK_USER_TYPES } = require('./catalogController');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const KIND_ALIASES = {
  usertype: 'userType',
  'user-type': 'userType',
  usertypes: 'userType',
  industry: 'industry',
  industries: 'industry',
  designation: 'designation',
  designations: 'designation'
};

function normKind(raw) {
  const k = KIND_ALIASES[String(raw || '').trim().toLowerCase()];
  if (!k) throw new HttpError(400, 'kind must be userType, industry, or designation');
  return k;
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function str(v, max = 300) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function modelFor(kind) {
  return kind === 'userType' ? UserType : kind === 'industry' ? Industry : Designation;
}

function ensureDb() {
  if (!isConnected()) throw new HttpError(503, 'Database offline');
}

/** Upload photoDataUri to Cloudinary, or accept photoUrl. Returns '' when none provided. */
async function resolvePhoto(body, folder, publicId) {
  const dataUri = str(body.photoDataUri || body.dataUri, 20 * 1024 * 1024);
  if (dataUri.startsWith('data:image')) {
    if (!isCloudinaryReady()) throw new HttpError(503, 'Cloudinary is not configured on the server');
    const uploaded = await uploadDataUri(dataUri, { folder, publicId: String(publicId).slice(0, 80) });
    return deliveryUrl(uploaded.publicId, 'f_auto,q_auto,c_fill,w_640,h_480') || uploaded.url;
  }
  const url = str(body.photoUrl, 600);
  if (url) {
    if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'photoUrl must be a valid http(s) URL');
    return url;
  }
  return '';
}

function folderFor(kind) {
  return kind === 'industry'
    ? 'frenvi/industries'
    : kind === 'designation'
      ? 'frenvi/designations'
      : 'frenvi/user-types';
}

async function uniqueId(Model, wanted) {
  const base = slugify(wanted) || `item-${Date.now().toString(36)}`;
  let id = base;
  let n = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await Model.exists({ id })) {
    id = `${base}-${n}`;
    n += 1;
  }
  return id;
}

function uniqueCategoryId(categories, wanted) {
  const base = slugify(wanted) || `task-${Date.now().toString(36)}`;
  let id = base;
  let n = 2;
  while (categories.some((c) => String(c.id) === id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  return id;
}

function cleanUserTypesArray(v) {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.map((x) => str(x, 80)).filter(Boolean)));
}

function fail(res, err, label) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  if (err && err.code === 11000) {
    return res.status(409).json({ success: false, message: 'An item with that id already exists' });
  }
  console.error(`${label} error:`, err);
  return res.status(500).json({ success: false, message: (err && err.message) || 'Server error' });
}

const catalogAdminController = {
  /** POST /api/catalog/admin/item  { kind, title, desc?, icon?, industryId?, userTypes?, count?, status?, photoDataUri? } */
  async createItem(req, res) {
    try {
      ensureDb();
      const body = req.body || {};
      const kind = normKind(body.kind);
      const title = str(body.title, 120);
      if (!title) throw new HttpError(400, 'title is required');
      const Model = modelFor(kind);
      const wantedId = str(body.id, 80) || title;

      let id;
      let revive = null;
      if (kind === 'userType') {
        // Re-adding a previously deleted bundled card brings it back
        const slug = slugify(wantedId);
        const existing = slug ? await UserType.findOne({ id: slug }) : null;
        if (existing && existing.hidden) {
          revive = existing;
          id = slug;
        }
      }
      if (!id) id = await uniqueId(Model, wantedId);

      const photo = await resolvePhoto(body, folderFor(kind), id);

      if (kind === 'userType') {
        const fields = {
          title,
          desc: str(body.desc, 200),
          icon: str(body.icon, 16),
          photo,
          hidden: false
        };
        const doc = revive ? Object.assign(revive, fields) : new UserType({ id, ...fields });
        await doc.save();
        return res.status(201).json({ success: true, kind, data: doc.toObject() });
      }

      if (kind === 'industry') {
        const doc = await Industry.create({
          id,
          title,
          count: Number(body.count) || 0,
          status: str(body.status, 60),
          icon: str(body.icon, 16),
          photo
        });
        return res.status(201).json({ success: true, kind, data: doc.toObject() });
      }

      // designation
      const industryId = str(body.industryId, 80);
      const industry = industryId ? await Industry.findOne({ id: industryId }).lean() : null;
      if (!industry) throw new HttpError(400, 'Choose a valid industry for this designation');
      const doc = await Designation.create({
        id,
        title,
        industryId: industry.id,
        industry: industry.title,
        desc: str(body.desc, 300),
        icon: str(body.icon, 16),
        photo,
        userTypes: cleanUserTypesArray(body.userTypes),
        categories: []
      });
      return res.status(201).json({ success: true, kind, data: doc.toObject() });
    } catch (err) {
      return fail(res, err, 'createItem');
    }
  },

  /** PATCH /api/catalog/admin/item/:kind/:id — edit text fields and/or image */
  async updateItem(req, res) {
    try {
      ensureDb();
      const kind = normKind(req.params.kind);
      const id = str(req.params.id, 80);
      const body = req.body || {};
      const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

      let doc = await modelFor(kind).findOne({ id });
      if (!doc && kind === 'userType') {
        const fb = FALLBACK_USER_TYPES.find((u) => u.id === id);
        if (fb) doc = new UserType({ id: fb.id, title: fb.title, desc: fb.desc, icon: fb.icon, photo: fb.photo });
      }
      if (!doc) throw new HttpError(404, 'Item not found');

      if (has('title')) {
        const t = str(body.title, 120);
        if (!t) throw new HttpError(400, 'title cannot be empty');
        doc.title = t;
      }
      if (has('desc') && kind !== 'industry') doc.desc = str(body.desc, kind === 'designation' ? 300 : 200);
      if (has('icon')) doc.icon = str(body.icon, 16);

      if (kind === 'industry') {
        if (has('count')) doc.count = Math.max(0, Number(body.count) || 0);
        if (has('status')) doc.status = str(body.status, 60);
      }

      if (kind === 'designation') {
        if (has('userTypes')) doc.userTypes = cleanUserTypesArray(body.userTypes);
        if (has('industryId')) {
          const ind = await Industry.findOne({ id: str(body.industryId, 80) }).lean();
          if (!ind) throw new HttpError(400, 'Industry not found');
          doc.industryId = ind.id;
          doc.industry = ind.title;
        }
      }

      const photo = await resolvePhoto(body, folderFor(kind), id);
      if (photo) doc.photo = photo;
      if (body.removePhoto === true) doc.photo = '';

      if (kind === 'userType') doc.hidden = false;
      await doc.save();

      // Keep the denormalized industry name on designations in sync
      if (kind === 'industry' && has('title')) {
        await Designation.updateMany({ industryId: id }, { $set: { industry: doc.title } });
      }
      return res.json({ success: true, kind, data: doc.toObject() });
    } catch (err) {
      return fail(res, err, 'updateItem');
    }
  },

  /** DELETE /api/catalog/admin/item/:kind/:id */
  async deleteItem(req, res) {
    try {
      ensureDb();
      const kind = normKind(req.params.kind);
      const id = str(req.params.id, 80);

      if (kind === 'userType') {
        const isBundled = FALLBACK_USER_TYPES.some((u) => u.id === id);
        if (isBundled) {
          await UserType.findOneAndUpdate(
            { id },
            { $set: { hidden: true }, $setOnInsert: { title: FALLBACK_USER_TYPES.find((u) => u.id === id).title } },
            { upsert: true, new: true }
          );
        } else {
          const r = await UserType.deleteOne({ id });
          if (!r.deletedCount) throw new HttpError(404, 'Item not found');
        }
        // Remove the type from designation targeting lists
        await Designation.updateMany({ userTypes: id }, { $pull: { userTypes: id } });
        return res.json({ success: true, kind, id });
      }

      if (kind === 'industry') {
        const count = await Designation.countDocuments({ industryId: id });
        if (count > 0 && String(req.query.cascade || '') !== '1') {
          throw new HttpError(
            409,
            `This industry has ${count} designation${count === 1 ? '' : 's'}. Delete or move them first (or delete with all designations).`
          );
        }
        if (count > 0) await Designation.deleteMany({ industryId: id });
        const r = await Industry.deleteOne({ id });
        if (!r.deletedCount) throw new HttpError(404, 'Item not found');
        return res.json({ success: true, kind, id, removedDesignations: count });
      }

      const r = await Designation.deleteOne({ id });
      if (!r.deletedCount) throw new HttpError(404, 'Item not found');
      return res.json({ success: true, kind, id });
    } catch (err) {
      return fail(res, err, 'deleteItem');
    }
  },

  /** POST /api/catalog/admin/category  { designationId, name, desc?, photoDataUri? } */
  async createCategory(req, res) {
    try {
      ensureDb();
      const body = req.body || {};
      const designationId = str(body.designationId, 80);
      const name = str(body.name, 120);
      if (!designationId) throw new HttpError(400, 'designationId is required');
      if (!name) throw new HttpError(400, 'name is required');
      const desig = await Designation.findOne({ id: designationId });
      if (!desig) throw new HttpError(404, 'Designation not found');

      const cats = Array.isArray(desig.categories) ? desig.categories.map((c) => c.toObject ? c.toObject() : c) : [];
      const id = uniqueCategoryId(cats, str(body.id, 80) || name);
      const photo = await resolvePhoto(body, 'frenvi/designations', `${designationId}-${id}`);
      cats.push({ id, name, desc: str(body.desc, 200), photo });
      desig.categories = cats;
      desig.markModified('categories');
      await desig.save();
      return res.status(201).json({ success: true, data: desig.toObject(), categoryId: id });
    } catch (err) {
      return fail(res, err, 'createCategory');
    }
  },

  /** PATCH /api/catalog/admin/category/:designationId/:categoryId */
  async updateCategory(req, res) {
    try {
      ensureDb();
      const body = req.body || {};
      const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
      const designationId = str(req.params.designationId, 80);
      const categoryId = str(req.params.categoryId, 80);
      const desig = await Designation.findOne({ id: designationId });
      if (!desig) throw new HttpError(404, 'Designation not found');
      const cats = Array.isArray(desig.categories) ? desig.categories : [];
      const idx = cats.findIndex((c) => String(c.id) === categoryId);
      if (idx < 0) throw new HttpError(404, 'Task not found on this designation');

      if (has('name')) {
        const n = str(body.name, 120);
        if (!n) throw new HttpError(400, 'name cannot be empty');
        cats[idx].name = n;
      }
      if (has('desc')) cats[idx].desc = str(body.desc, 200);
      const photo = await resolvePhoto(body, 'frenvi/designations', `${designationId}-${categoryId}`);
      if (photo) cats[idx].photo = photo;
      if (body.removePhoto === true) cats[idx].photo = '';

      desig.categories = cats;
      desig.markModified('categories');
      await desig.save();
      return res.json({ success: true, data: desig.toObject(), categoryId });
    } catch (err) {
      return fail(res, err, 'updateCategory');
    }
  },

  /** DELETE /api/catalog/admin/category/:designationId/:categoryId */
  async deleteCategory(req, res) {
    try {
      ensureDb();
      const designationId = str(req.params.designationId, 80);
      const categoryId = str(req.params.categoryId, 80);
      const desig = await Designation.findOne({ id: designationId });
      if (!desig) throw new HttpError(404, 'Designation not found');
      const before = Array.isArray(desig.categories) ? desig.categories : [];
      const next = before.filter((c) => String(c.id) !== categoryId);
      if (next.length === before.length) throw new HttpError(404, 'Task not found on this designation');
      desig.categories = next;
      desig.markModified('categories');
      await desig.save();
      return res.json({ success: true, data: desig.toObject(), categoryId });
    } catch (err) {
      return fail(res, err, 'deleteCategory');
    }
  }
};

module.exports = catalogAdminController;
