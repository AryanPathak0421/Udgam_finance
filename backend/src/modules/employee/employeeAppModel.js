import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const employeeMpinSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    employeeCode: { type: String, required: true, uppercase: true, trim: true, unique: true },
    mobile: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true },
    mpinHash: { type: String, required: true, select: false },
    isSupervisor: { type: Boolean, default: false },
    ratings: [
      {
        _id: false,
        stars: { type: Number, min: 1, max: 5, required: true },
        review: String,
        supervisorCode: String,
        supervisorName: String,
        date: { type: Date, default: Date.now },
      },
    ],
    averageRating: { type: Number, default: 5 },
    lastLoginAt: Date,
  },
  { timestamps: true }
);

employeeMpinSchema.methods.compareMpin = async function (enteredMpin) {
  return bcrypt.compare(String(enteredMpin), this.mpinHash);
};

employeeMpinSchema.statics.hashMpin = async function (plainMpin) {
  return bcrypt.hash(String(plainMpin), 10);
};

export const EmployeeMpin = mongoose.model('EmployeeMpin', employeeMpinSchema);

// Guarantor Change Request (Requested by Employee/Field Officer, Approved by Branch Manager)
const guarantorChangeRequestSchema = new mongoose.Schema(
  {
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
    memberCode: { type: String, required: true, uppercase: true },
    memberName: { type: String, required: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    oldGuarantor: {
      name: String,
      mobile: String,
      aadhaar: String,
      relation: String,
      address: String,
    },
    newGuarantor: {
      name: { type: String, required: true, trim: true },
      mobile: { type: String, required: true, trim: true },
      aadhaar: { type: String, trim: true },
      relation: { type: String, required: true, trim: true },
      address: { type: String, trim: true },
      photo: String,
      signature: String,
      aadhaarPhoto: String,
      aadhaarBackPhoto: String,
      panPhoto: String,
      jointPhoto: String,
      pan: { type: String, trim: true },
    },
    reason: String,
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    requestedByCode: { type: String, required: true },
    requestedByName: String,
    decidedByCode: String,
    decidedByName: String,
    decidedAt: Date,
    decisionRemark: String,
  },
  { timestamps: true }
);

guarantorChangeRequestSchema.index({ member: 1, status: 1 });
guarantorChangeRequestSchema.index({ branch: 1, status: 1 });

export const GuarantorChangeRequest = mongoose.model('GuarantorChangeRequest', guarantorChangeRequestSchema);

// -----------------------------------------------------------------------------
// NEW CENTER VISIT
// -----------------------------------------------------------------------------
const centerVisitSchema = new mongoose.Schema(
  {
    employeeCode: { type: String, required: true },
    employeeName: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    centerName: { type: String, required: true },
    contactName: { type: String, required: true },
    contactNumber: { type: String, required: true },
    location: {
      lat: Number,
      lng: Number,
      address: String,
    },
    image: String,
    visitDate: { type: Date, default: Date.now },
    notes: String,
    status: { type: String, enum: ['done', 'not_done', 'cancelled'], default: 'done' },
  },
  { timestamps: true }
);

export const CenterVisit = mongoose.model('CenterVisit', centerVisitSchema);

// -----------------------------------------------------------------------------
// CGT (CONTINUOUS GROUP TRAINING) VISIT
// -----------------------------------------------------------------------------
const cgtDaySchema = new mongoose.Schema(
  {
    date: Date,
    photo: String,
    byCode: String,
    location: {
      lat: Number,
      lng: Number,
      address: String,
    },
    members: [{ type: String, trim: true }],
  },
  { _id: false }
);

const cgtVisitSchema = new mongoose.Schema(
  {
    centerName: { type: String, required: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    employeeCode: { type: String, required: true },
    day1: cgtDaySchema,
    day2: cgtDaySchema,
    day3: cgtDaySchema,
    status: { type: String, enum: ['in_progress', 'completed'], default: 'in_progress' },
  },
  { timestamps: true }
);

export const CgtVisit = mongoose.model('CgtVisit', cgtVisitSchema);

// -----------------------------------------------------------------------------
// FIRST MEETING ATTENDANCE
// -----------------------------------------------------------------------------
const firstMeetingAttendanceSchema = new mongoose.Schema(
  {
    employeeCode: { type: String, required: true },
    employeeName: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    date: { type: Date, required: true },
    photo: { type: String, required: true },
    location: {
      lat: Number,
      lng: Number,
      address: String,
    },
    status: { type: String, default: 'present' },
  },
  { timestamps: true }
);
firstMeetingAttendanceSchema.index({ employeeCode: 1, date: 1 });

export const FirstMeetingAttendance = mongoose.model('FirstMeetingAttendance', firstMeetingAttendanceSchema);

// -----------------------------------------------------------------------------
// PRODUCT SALE ORDER
// -----------------------------------------------------------------------------
const productSaleOrderSchema = new mongoose.Schema(
  {
    receiptNo: { type: String, required: true, uppercase: true },
    employeeCode: { type: String, required: true },
    employeeName: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    sellType: { type: String, enum: ['company_member', 'direct_customer'], default: 'company_member' },
    source: { type: String, enum: ['app', 'web'], default: 'app' },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member' },
    memberCode: { type: String, trim: true, default: 'DIRECT' },
    memberName: String,
    husbandName: String,
    customerMobile: String,
    customerAddress: String,
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockProduct' },
    productCode: { type: String, required: true },
    productName: String,
    quantity: { type: Number, default: 1, min: 1 },
    unitPrice: { type: Number, required: true },
    totalAmount: { type: Number, required: true },
    totalAmountPaise: { type: Number, min: 0 },
    payMode: { type: String, enum: ['cash', 'upi', 'bank', 'loan_adjust'], default: 'cash' },
    bankAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'BankAccount' },
    utrNumber: String,
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'completed'], default: 'pending' },
    approvedByCode: String,
    approvedAt: Date,
    rejectReason: String,
    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const ProductSaleOrder = mongoose.model('ProductSaleOrder', productSaleOrderSchema);

const deathRequestSchema = new mongoose.Schema(
  {
    receiptNo: { type: String, required: true, uppercase: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
    memberCode: { type: String, required: true },
    memberName: { type: String, required: true },
    targetType: { type: String, enum: ['member', 'guarantor'], default: 'member', required: true },
    guarantorName: String,
    guarantorMobile: String,
    requestDate: { type: Date, default: Date.now },
    deathDate: { type: Date, required: true },
    deathReason: { type: String, required: true },
    deathPhotos: [{ type: String }],
    houseVisitPhoto: { type: String },
    deathCertificate: { type: String },
    claimantName: String,
    claimantRelation: String,
    claimantAadhaar: String,
    claimantPan: String,
    claimantAadhaarVerified: { type: Boolean, default: false },
    claimantPanVerified: { type: Boolean, default: false },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    employeeCode: { type: String, required: true },
    employeeName: String,
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    adminRemark: String,
    decidedByCode: String,
    decidedAt: Date,
  },
  { timestamps: true }
);

export const DeathRequest = mongoose.model('DeathRequest', deathRequestSchema);

// -----------------------------------------------------------------------------
// CIVIL PROSPECT (Item 22: Credit check prospect record auto-assign to member)
// -----------------------------------------------------------------------------
const civilProspectSchema = new mongoose.Schema(
  {
    pan: { type: String, required: true, uppercase: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    mobile: { type: String, trim: true },
    aadhaar: { type: String, trim: true },
    dob: { type: String },
    gender: { type: String, default: 'female' },
    address: { type: String, trim: true },
    score: { type: Number },
    band: { type: String },
    bureau: { type: String, default: 'CIBIL' },
    reportNumber: { type: String },
    reportDate: { type: String },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    employeeCode: { type: String },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

civilProspectSchema.index({ pan: 1, createdAt: -1 });

export const CivilProspect = mongoose.model('CivilProspect', civilProspectSchema);

const npaVisitPhotoSchema = new mongoose.Schema(
  {
    loanPayment: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanPayment' },
    loanId: { type: String, required: true, index: true },
    memberCode: { type: String, index: true },
    memberName: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    photo: { type: String, required: true },
    visitDate: { type: String, required: true }, // YYYY-MM-DD
    capturedByCode: String,
    capturedByName: String,
    notes: String,
  },
  { timestamps: true }
);
npaVisitPhotoSchema.index({ loanId: 1, memberCode: 1, createdAt: -1 });
export const NpaVisitPhoto = mongoose.model('NpaVisitPhoto', npaVisitPhotoSchema);



