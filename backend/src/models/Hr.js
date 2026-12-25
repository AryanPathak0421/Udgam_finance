import mongoose from 'mongoose';

const ci = { locale: 'en', strength: 2 };

// ---- HR Department ------------------------------------------------------------------------------------------------------

const departmentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    isActive: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
    createdByCode: String,
  },
  { timestamps: true }
);
departmentSchema.index({ name: 1 }, { unique: true, collation: ci, partialFilterExpression: { isDeleted: false } });
export const Department = mongoose.model('Department', departmentSchema);

const designationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
    isActive: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
    createdByCode: String,
  },
  { timestamps: true }
);
designationSchema.index({ name: 1 }, { unique: true, collation: ci, partialFilterExpression: { isDeleted: false } });
export const Designation = mongoose.model('Designation', designationSchema);

// An employee of the company: the HR record behind a staff login (User Master) or a person without a login yet.
const employeeSchema = new mongoose.Schema(
  {
    employeeCode: { type: String, required: true, uppercase: true, trim: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // the staff login of this employee, when there is one
    name: { type: String, required: true, trim: true },
    mobile: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    address: { type: String, trim: true },
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
    designation: { type: mongoose.Schema.Types.ObjectId, ref: 'Designation' },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    joiningDate: { type: Date },
    monthlySalaryPaise: { type: Number, default: 0, min: 0 },
    bankName: String,
    ifsc: { type: String, uppercase: true, trim: true },
    accountNumber: String,
    // personal details
    homeTown: { type: String, trim: true },
    homeTownPincode: String, // the home town is found from this pincode
    originalMarksheet: { type: Boolean, default: false }, // the original marksheet is kept with the company
    originalMarksheetTypes: [{ type: String }], // 'matric', 'inter', 'graduate', 'other'
    originalMarksheetOther: { type: String, trim: true }, // specified when 'other' is checked
    fatherName: { type: String, trim: true },
    fatherMobile: { type: String, trim: true },
    motherName: { type: String, trim: true },
    dob: { type: Date },
    maritalStatus: { type: String, enum: ['', 'single', 'married', 'divorced', 'widowed'], default: '' },
    pincode: String,
    state: String,
    district: String,
    area: String,
    // reports to (the supervisor sees the details of the employees who report to them)
    supervisor: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
    supervisedBranches: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Branch' }], // the branches under this employee, when they are a supervisor
    pfDeduction: { type: Boolean, default: false },
    pfNumber: { type: String, trim: true, uppercase: true },
    uanNumber: { type: String, trim: true },
    esiNumber: { type: String, trim: true },
    // where the employee marks the attendance from: the attendance passes only within `radius` metres of this point
    attendanceLocation: { lat: Number, lng: Number, radius: { type: Number, default: 100 } },
    // the places the employee can mark the attendance from (more than one): within `radius` metres of any of them (the single place above is the older form)
    attendanceLocations: [{ _id: false, name: String, lat: Number, lng: Number, radius: { type: Number, default: 100 } }],
    // the time of the day (Indian time, HH:MM) the employee can mark the attendance in the app: from - to; empty = any time
    // dayWise: Day-wise timing schedule (Monday to Sunday)
    attendanceTime: {
      from: String,
      to: String,
      dayWiseEnabled: { type: Boolean, default: false },
      dayWise: {
        monday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        tuesday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        wednesday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        thursday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        friday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        saturday: { from: String, to: String, enabled: { type: Boolean, default: true } },
        sunday: { from: String, to: String, enabled: { type: Boolean, default: false } },
      },
    },
    esiDeduction: { type: Boolean, default: false },
    // verification: all optional, each with the copy as a small PNG / JPEG data URL (not loaded unless asked for)
    aadhaarNo: String,
    panNo: { type: String, uppercase: true, trim: true },
    drivingLicenceNo: { type: String, uppercase: true, trim: true },
    voterIdNo: { type: String, uppercase: true, trim: true },
    vehicleNumber: { type: String, uppercase: true, trim: true },
    photo: { type: String, select: false },
    aadhaarCopy: { type: String, select: false }, // the front of the Aadhaar card
    aadhaarBackCopy: { type: String, select: false },
    panCopy: { type: String, select: false },
    drivingLicenceCopy: { type: String, select: false },
    voterIdCopy: { type: String, select: false },
    vehicleCopy: { type: String, select: false },
    // CGPey verification timestamps and snapshots (kept for HR / Admin portal visibility)
    aadhaarVerifiedAt: Date,
    aadhaarVerifiedData: { type: mongoose.Schema.Types.Mixed },
    panVerifiedAt: Date,
    panVerifiedData: { type: mongoose.Schema.Types.Mixed },
    dlVerifiedAt: Date,
    dlVerifiedData: { type: mongoose.Schema.Types.Mixed },
    voterVerifiedAt: Date,
    voterVerifiedData: { type: mongoose.Schema.Types.Mixed },
    vehicleVerifiedAt: Date,
    vehicleVerifiedData: { type: mongoose.Schema.Types.Mixed },
    bankVerifiedAt: Date,
    bankVerifiedData: { type: mongoose.Schema.Types.Mixed },
    // experience
    hasExperience: { type: Boolean, default: false },
    previousCompany: { type: String, trim: true },
    previousPost: { type: String, trim: true },
    relievingLetter: { type: String, select: false },
    salarySlipCopy: { type: String, select: false },
    // salary set-up (Set Salary): the fixed components of the monthly salary, in paise
    salaryStructure: {
      basic: { type: Number, default: 0 }, hra: { type: Number, default: 0 }, ta: { type: Number, default: 0 }, allowance: { type: Number, default: 0 }, da: { type: Number, default: 0 },
      fuel: { type: Number, default: 0 }, transport: { type: Number, default: 0 }, bike: { type: Number, default: 0 }, otherAllowance: { type: Number, default: 0 },
    },
    pfPercent: { type: Number, default: 12 }, // of the basic, when PF deduction is on
    esiPercent: { type: Number, default: 0.75 }, // of the basic, when ESI deduction is on
    professionalTaxPaise: { type: Number, default: 0 },
    advanceDeductionPaise: { type: Number, default: 0 }, // monthly cut for an advance
    securityAmountPaise: { type: Number, default: 0 }, // security kept from the salary: cut in 1 to 5 equal months once the verification is complete
    securityMonths: { type: Number, default: 1, min: 1, max: 5 },
    securityNeverEnds: { type: Boolean, default: false }, // the security amount is cut every month, with no end
    yearlyIncrementPercent: { type: Number, default: 10, min: 0, max: 100 }, // the Basic grows by this much every April (financial year) by itself
    // the salary set-up by month (Set Salary): what holds from that month on; the fields above are the latest
    salaryHistory: [{
      _id: false, month: String, salaryStructure: Object, monthlySalaryPaise: Number, pfPercent: Number, esiPercent: Number, professionalTaxPaise: Number, advanceDeductionPaise: Number,
      securityAmountPaise: Number, securityMonths: Number, securityNeverEnds: Boolean, yearlyIncrementPercent: Number, pfDeduction: Boolean, esiDeduction: Boolean,
    }],
    // verification: mobile and email by OTP, documents by hand
    mobileVerifiedAt: Date,
    emailVerifiedAt: Date,
    documentsVerifiedAt: Date,
    status: { type: String, enum: ['active', 'left'], default: 'active' },
    leftOn: Date,
    isBlocked: { type: Boolean, default: false }, // a blocked employee cannot sign in (staff login and app)
    blockReason: String,
    blockedAt: Date,
    blockedByCode: String,
    isDeleted: { type: Boolean, default: false },
    createdByCode: String,
    averageRating: { type: Number, default: 5 },
    ratings: [
      {
        stars: { type: Number, default: 5 },
        review: String,
        supervisorCode: String,
        supervisorName: String,
        date: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);
employeeSchema.index({ employeeCode: 1 }, { unique: true, partialFilterExpression: { isDeleted: false } });
employeeSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { user: { $type: 'objectId' }, isDeleted: false } });
employeeSchema.index({ branch: 1, status: 1 });
export const Employee = mongoose.model('Employee', employeeSchema);

export const ATTENDANCE_STATUS = ['present', 'absent', 'half_day', 'leave', 'holiday'];
// One employee, one day. "auto" is worked out from what the employee did in the system that day; "manual" is marked by hand and is never overwritten by auto.
const attendanceSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    date: { type: Date, required: true },
    status: { type: String, enum: ATTENDANCE_STATUS, required: true },
    source: { type: String, enum: ['auto', 'manual', 'app'], default: 'manual' },
    presentBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    lat: Number, // the place the attendance was marked from (app) and how far it was from the attendance location
    lng: Number,
    distanceM: Number,
    address: String, // the address of the place (Google Maps)
    firstActivity: Date,
    lastActivity: Date,
    remark: String,
    markedByCode: String,
  },
  { timestamps: true }
);
attendanceSchema.index({ employee: 1, date: 1 }, { unique: true });
attendanceSchema.index({ date: 1 });
export const Attendance = mongoose.model('Attendance', attendanceSchema);

export const SALARY_STATUS = ['generated', 'sent', 'paid'];
// The salary of one employee for one month, worked out from the attendance.
const salarySchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    employeeCode: String,
    name: String,
    mobile: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    department: String,
    designation: String,
    month: { type: String, required: true }, // YYYY-MM
    daysInMonth: Number,
    sundays: Number,
    presentDays: Number,
    halfDays: Number,
    leaveDays: Number,
    holidayDays: Number,
    absentDays: Number, // including the days that were not marked
    unmarkedDays: Number,
    ruleAbsentDays: { type: Number, default: 0 }, // the Sunday and the Monday lost after an absence on a Saturday without leave
    payableDays: Number,
    grossPaise: Number, // monthly salary
    earnedPaise: Number, // for the payable days
    bonusPaise: { type: Number, default: 0 },
    otherDeductionPaise: { type: Number, default: 0 },
    netPaise: Number,
    branchBreakdown: [{
      _id: false,
      branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
      days: { type: Number, default: 0 },
      grossPaise: { type: Number, default: 0 },
      earnedPaise: { type: Number, default: 0 },
      bonusPaise: { type: Number, default: 0 },
      deductionPaise: { type: Number, default: 0 },
      netPaise: { type: Number, default: 0 },
    }],
    // the slip line by line (see services/salaryLines.js); the fields above stay as the totals the lists use
    lines: [{ _id: false, key: String, label: String, side: { type: String, enum: ['earn', 'ded'] }, amountPaise: { type: Number, default: 0 }, manual: { type: Boolean, default: false } }],
    totalEarningPaise: Number,
    totalDeductionPaise: Number,
    securityCutPaise: { type: Number, default: 0 },
    remark: String,
    status: { type: String, enum: SALARY_STATUS, default: 'generated' },
    sentAt: Date,
    sentTo: String,
    paidOn: Date,
    payMode: String,
    bankAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'BankAccount' },
    cashEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'CashEntry' }, // the Cashbook entry of the payment (the last one)
    paidByCode: String,
    // payments are made in parts: what has been paid so far and each payment (the slip is paid when this reaches the net salary)
    paidPaise: { type: Number, default: 0 },
    payments: [{ _id: false, on: Date, amountPaise: Number, mode: String, cashEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'CashEntry' }, byCode: String }],
    generatedByCode: String,
  },
  { timestamps: true }
);
salarySchema.index({ employee: 1, month: 1 }, { unique: true });
salarySchema.index({ month: 1, branch: 1 });
export const Salary = mongoose.model('Salary', salarySchema);
