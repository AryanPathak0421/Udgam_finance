import mongoose from 'mongoose';

// A member imported from the old system (legacyImport) comes without details the app asks for on a new member (mobile, bank, documents ...).
// Those details are not "required" for such a record, so it can still be edited and saved (nominee, mobile, KYC ...) while the details are filled in;
// the forms of the app check them as before.
const needed = function needed() { return !this.legacyImport; };
const neededInPerson = function neededInPerson() { return !this.ownerDocument().legacyImport; };

// Guarantor / nominee of a member. Photos are small PNG/JPEG data URLs.
const personSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    relation: { type: String, trim: true },
    occupation: { type: String, trim: true },
    address: { type: String, trim: true },
    // The phone number is optional; when given it has to be verified with an OTP.
    mobile: { type: String, trim: true },
    mobileVerifiedAt: { type: Date },
    aadhaar: { type: String, required: neededInPerson },
    aadhaarVerifiedAt: { type: Date },
    aadhaarDetails: { type: mongoose.Schema.Types.Mixed },
    pan: { type: String, uppercase: true, trim: true },
    panVerifiedAt: { type: Date },
    panHolderName: { type: String, trim: true },
    panFromAadhaar: { type: Boolean, default: false },
    panDetails: { type: mongoose.Schema.Types.Mixed },
    // Nominee only: ticked when the nominee is the guarantor (details are copied from the guarantor).
    sameAsGuarantor: { type: Boolean, default: false },
    // Photo of the member together with the guarantor / nominee (optional).
    jointPhoto: { type: String, select: false },
    photo: { type: String, required: neededInPerson, select: false },
    signature: { type: String, required: neededInPerson, select: false },
    aadhaarPhoto: { type: String, required: neededInPerson, select: false }, // the front of the Aadhaar card
    aadhaarBackPhoto: { type: String, select: false }, // the back of the Aadhaar card
    panPhoto: { type: String, select: false },
    voterId: { type: String, uppercase: true, trim: true },
    voterPhoto: { type: String, select: false },
    voterVerifiedAt: { type: Date },
    voterDetails: { type: mongoose.Schema.Types.Mixed },
    employeeCode: { type: String },
    savedAt: { type: Date, default: Date.now },
    savedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Guarantor only: recorded under Death Settlement. A member whose guarantor has died needs a new guarantor before a new loan.
    deceasedOn: { type: Date },
    deathCertificate: { type: String, select: false },
    deathPhotos: [{ type: String }],
    houseVisitPhoto: { type: String },
    deathRemark: { type: String },
    deathRecordedAt: { type: Date },
    deathRecordedByCode: { type: String },
  },
  { _id: false }
);

// A guarantor that was replaced, with when / by whom / why.
const historySchema = new mongoose.Schema(
  {
    name: String,
    mobile: String,
    mobileVerifiedAt: Date,
    aadhaar: String,
    pan: String,
    panVerifiedAt: Date,
    jointPhoto: { type: String, select: false },
    photo: { type: String, select: false },
    signature: { type: String, select: false },
    aadhaarPhoto: { type: String, select: false },
    aadhaarBackPhoto: { type: String, select: false },
    panPhoto: { type: String, select: false },
    voterId: { type: String, uppercase: true, trim: true },
    voterPhoto: { type: String, select: false },
    employeeCode: String,
    savedAt: Date,
    savedBy: mongoose.Schema.Types.ObjectId,
    deceasedOn: Date,
    deathCertificate: { type: String, select: false },
    deathPhotos: [{ type: String }],
    houseVisitPhoto: String,
    deathRemark: String,
    deathRecordedAt: Date,
    deathRecordedByCode: String,
    replacedAt: { type: Date, required: true },
    replacedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    replacedByCode: String,
    reason: String,
  },
  { _id: false }
);

// Review state of one uploaded document (no record = pending).
const kycDocSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    reason: String,
    reviewedAt: Date,
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedByCode: String,
    resubmittedAt: Date,
  },
  { _id: false }
);

// One block / unblock decision.
const blockSchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['block', 'unblock'], required: true },
    reason: { type: String, required: true },
    at: { type: Date, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    byCode: String,
  },
  { _id: false }
);

// History of phone number updates (Item 24: retain old numbers)
const phoneHistorySchema = new mongoose.Schema(
  {
    targetType: { type: String, enum: ['member', 'guarantor'], required: true },
    oldNumber: { type: String, default: '' },
    newNumber: { type: String, required: true },
    reason: { type: String, default: '' },
    requestedByCode: { type: String, default: '' },
    requestedAt: { type: Date, default: Date.now },
    approvedByCode: { type: String, default: '' },
    approvedAt: { type: Date },
  },
  { _id: false }
);

// A borrower (member). Photos are stored as small PNG/JPEG data URLs.
const memberSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true, immutable: true },
    formId: { type: String, required: true, uppercase: true, trim: true, immutable: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    joiningDate: { type: Date, required: true },
    name: { type: String, required: true, trim: true },
    dob: { type: Date, required: true },
    gender: { type: String, enum: ['male', 'female', 'other'], required: true },
    mobile: { type: String, required: needed, trim: true },
    mobileVerifiedAt: { type: Date },
    email: { type: String, trim: true, lowercase: true },
    husbandName: { type: String, trim: true },
    occupation: { type: String, required: needed, trim: true },
    education: { type: String, required: needed, trim: true },
    address: { type: String, required: needed, trim: true },
    pincode: { type: String, required: needed },
    state: { type: String, required: needed },
    district: { type: String, required: needed },
    area: { type: String, trim: true }, // post office / locality, filled in from the pincode
    aadhaar: { type: String, required: needed },
    aadhaarVerifiedAt: { type: Date },
    aadhaarDetails: { type: mongoose.Schema.Types.Mixed },
    pan: { type: String, uppercase: true, trim: true },
    panVerifiedAt: { type: Date },
    panHolderName: { type: String, trim: true },
    panFromAadhaar: { type: Boolean, default: false },
    panDetails: { type: mongoose.Schema.Types.Mixed },
    pincodeVerified: { type: Boolean, default: false },
    ifscVerified: { type: Boolean, default: false },
    accountVerifiedAt: { type: Date },
    accountHolderName: { type: String, trim: true },
    bankVerifiedDetails: { type: mongoose.Schema.Types.Mixed },
    bankName: { type: String, required: needed, trim: true },
    ifsc: { type: String, required: needed, uppercase: true, trim: true },
    accountNumber: { type: String, required: needed, trim: true },
    aadhaarPhoto: { type: String, required: needed, select: false }, // the front of the Aadhaar card (older members have this one only)
    aadhaarBackPhoto: { type: String, select: false }, // the back of the Aadhaar card
    panPhoto: { type: String, select: false },
    voterId: { type: String, uppercase: true, trim: true },
    voterVerifiedAt: { type: Date },
    voterDetails: { type: mongoose.Schema.Types.Mixed },
    voterPhoto: { type: String, select: false },
    passbookPhoto: { type: String, select: false },
    memberPhoto: { type: String, required: needed, select: false },
    signaturePhoto: { type: String, required: needed, select: false },
    // Staff ID of the user who registered the member.
    employeeCode: { type: String },
    joiningFeePaise: { type: Number, default: 0 },
    guarantor: { type: personSchema },
    guarantorHistory: { type: [historySchema], default: [] },
    guarantorChangeRequest: {
      status: { type: String, enum: ['pending', 'approved', 'rejected'] },
      reason: String,
      newGuarantor: { type: personSchema },
      requestedAt: Date,
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      requestedByCode: String,
      decidedAt: Date,
      decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      decidedByCode: String,
      rejectReason: String,
    },
    phoneHistory: { type: [phoneHistorySchema], default: [] },
    // Which documents exist (kept in step with the uploads) and how each was reviewed.
    kycKeys: { type: [String], default: [] },
    // kept in step with the documents when the member is saved (see below): a document waits for its review / a document was rejected
    kycPending: { type: Boolean, default: false },
    kycRejected: { type: Boolean, default: false },
    isKycApproved: { type: Boolean, default: false },
    kycDocs: { type: [kycDocSchema], default: [] },
    nominee: { type: personSchema },
    // A blocked borrower is kept on record but must not be given new loans or services.
    // Imported from the old system (see above).
    legacyImport: { type: Boolean, default: false },
    isBlocked: { type: Boolean, default: false },
    // A member registered in the mobile app waits for approval (App Section → Member Joining Approval) before a loan can be made. Others have no such record.
    joiningApproval: { source: String, status: { type: String, enum: ['pending', 'approved', 'rejected'] }, byCode: String, at: Date, reason: String },
    blockHistory: { type: [blockSchema], default: [] },
    blockRequest: {
      action: { type: String, enum: ['block', 'unblock'] },
      reason: String,
      status: { type: String, enum: ['pending', 'awaiting_branch', 'approved', 'rejected'] },
      requestedAt: Date,
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      requestedByCode: String,
      requestedBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
      requestedBranchName: String,
      securityAmountPaise: { type: Number, default: 0 },
      adminDecidedAt: Date,
      adminDecidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      adminDecidedByCode: String,
      rejectReason: String,
      decidedAt: Date,
      decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      decidedByCode: String,
    },
    unblockSecurityCredits: {
      type: [
        {
          amountPaise: { type: Number, required: true },
          branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
          branchName: String,
          cashEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'CashEntry' },
          creditedAt: Date,
          creditedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          creditedByCode: String,
          requestedByCode: String,
          approvedByAdminCode: String,
          isDeleted: { type: Boolean, default: false },
          deletedAt: Date,
          deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          deletedByCode: String,
        },
      ],
      default: [],
    },
    // The balance of NPA loans the company has written off (admin). The member stays blocked until the admin unblocks him; the balance can still be paid.
    writeOff: {
      totalPaise: { type: Number, default: 0 },
      paidPaise: { type: Number, default: 0 },
      at: Date,
      byCode: String,
      loans: { type: [{ _id: false, loanPayment: mongoose.Schema.Types.ObjectId, loanId: String, paise: Number, at: Date, remark: String }], default: [] },
      payments: { type: [{ _id: false, receiptNo: String, amountPaise: Number, paidOn: Date, payMode: String, byCode: String }], default: [] },
    },
    isActive: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// 1x1 blank PNG used only to satisfy Mongoose `required` on quick/draft app member creation (never counts as a real KYC upload).
export const DUMMY_BLANK_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

/** True only when `val` is a real non-empty uploaded image (never empty or the 1x1 blank placeholder). */
export function isRealUploadedDoc(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!s || s === DUMMY_BLANK_IMAGE) return false;
  if (s.startsWith('data:image/') && s.length <= 180) return false;
  return true;
}

const pathValue = (obj, key) => key.split('.').reduce((o, p) => (o ? o[p] : undefined), obj);

/** The flags of the document review of a member (a document without a review record waits for its review). */
export function kycFlags(m) {
  const reviewed = new Map((m.kycDocs || []).map((d) => [d.key, d.status]));
  const sameNom = Boolean(m.nominee?.sameAsGuarantor);
  const validKey = (k) => {
    if (sameNom && String(k).startsWith('nominee.')) return false;
    const raw = pathValue(m, k);
    // When photo fields are loaded on the document, ignore empty or placeholder images
    if (raw !== undefined && !isRealUploadedDoc(raw)) return false;
    return true;
  };
  const keys = (m.kycKeys || []).filter(validKey);
  const docs = (m.kycDocs || []).filter((d) => validKey(d.key));
  return {
    kycPending: keys.some((k) => !['approved', 'rejected'].includes(reviewed.get(k))) || docs.some((d) => d.status === 'pending'),
    kycRejected: keys.some((k) => reviewed.get(k) === 'rejected') || docs.some((d) => d.status === 'rejected'),
  };
}
memberSchema.pre('save', function kycFlagsOnSave(next) {
  Object.assign(this, kycFlags(this));
  next();
});

const live = { isDeleted: false };
memberSchema.index({ code: 1 }, { unique: true, partialFilterExpression: live });
memberSchema.index({ formId: 1 }, { unique: true, partialFilterExpression: live });
// (a member of the old system may have no Aadhaar number yet: only a number that is there has to be unique)
// one bank account number belongs to one member (checked when a member is registered or changed)
memberSchema.index({ kycPending: 1 }, { partialFilterExpression: { kycPending: true } });
memberSchema.index({ kycRejected: 1 }, { partialFilterExpression: { kycRejected: true } });
memberSchema.index({ accountNumber: 1 }, { partialFilterExpression: { isDeleted: false, accountNumber: { $type: 'string' } } });
memberSchema.index({ aadhaar: 1 }, { unique: true, partialFilterExpression: { isDeleted: false, aadhaar: { $type: 'string' } } });
memberSchema.index({ pan: 1 }, { unique: true, partialFilterExpression: { isDeleted: false, pan: { $type: 'string' } } });
memberSchema.index({ branch: 1, createdAt: -1 });

export const Member = mongoose.model('Member', memberSchema);
