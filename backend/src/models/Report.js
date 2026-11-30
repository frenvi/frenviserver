const mongoose = require('mongoose');

const ReportSchema = new mongoose.Schema(
  {
    shiftId: { type: String, required: true, index: true },
    brand: { type: String, default: '' },
    role: { type: String, default: '' },
    location: { type: String, default: '' },
    pay: { type: Number, default: 0 },
    date: { type: String, default: '' },
    posterPhone: { type: String, default: '', index: true },
    posterName: { type: String, default: '' },
    doerPhone: { type: String, default: '', index: true },
    doerName: { type: String, default: '' },
    reportedBy: { type: String, enum: ['POSTER', 'DOER'], default: 'POSTER' },
    reason: { type: String, required: true, trim: true },
    note: { type: String, default: '', trim: true },
    status: { type: String, enum: ['OPEN', 'REVIEWED', 'RESOLVED'], default: 'OPEN', index: true },
    adminNote: { type: String, default: '', trim: true },
    resolvedBy: { type: String, default: '' },
    resolvedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Report', ReportSchema);
