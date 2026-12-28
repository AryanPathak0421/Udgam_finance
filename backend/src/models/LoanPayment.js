import mongoose from 'mongoose';

export const PAYMENT_MODES = ['cash', 'bank', 'upi', 'cheque'];

// The payment (disbursement) of an approved loan. One per requisition. The deductions are copied here, so the
// receipt stays exactly as it was printed even if the scheme or the stock price changes later.
const loanPaymentSchema = new mongoose.Schema(
  {
    receiptNo: { type: String, required: true, uppercase: true, trim: true, immutable: true },
    loanId: { type: String, uppercase: true, trim: true, immutable: true }, // Loan ID (EMI payments are made against it)
    requisition: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanRequisition', required: true },
    formId: String,
    kind: String,
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    group: { code: String, name: String },
    paidOn: { type: Date, required: true },
    emiStartDate: { type: Date, required: true }, // first installment
    emiEndDate: { type: Date, required: true }, // last installment
    installments: Number,
    modeLabel: String, // repayment mode (weekly, monthly ...)
    mode: String, // the same as a key (daily, weekly ...)
    loanType: String, // personal, business, msme, product or group
    schemeName: String,
    annualRateBp: Number,
    installmentPaise: Number,
    payMode: { type: String, enum: PAYMENT_MODES, required: true },
    reference: String,
    bankAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'BankAccount' }, // Account detail: the bank account of a bank transfer
    // installments of the loan (one borrower's); the due dates follow the first installment date chosen at payment
    schedule: [{ _id: false, no: Number, dueDate: Date, installmentPaise: Number, principalPaise: Number, interestPaise: Number }],
    // one line per borrower (a group loan has one per member)
    lines: [
      {
        _id: false,
        member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member' },
        code: String,
        name: String,
        amountPaise: Number,
        processingFeePaise: Number,
        fileChargePaise: Number,
        legalFeePaise: Number, // legal charges (a loan of the old system had them besides the processing fee)
        insuranceFeePaise: Number,
        securityPaise: Number,
        originalSecurityPaise: Number,
        productPaise: Number,
        products: [{ _id: false, code: String, name: String, unitPricePaise: Number, quantity: Number }],
        cashPaise: Number, // balance paid in cash (negative = the borrower pays the difference)
        extraEmiPaise: { type: Number, default: 0 }, // EMI of a product taken on top of a group loan, paid with every installment
      },
    ],
    totalAmountPaise: Number,
    totalCashPaise: Number,
    status: { type: String, enum: ['paid', 'cancelled'], default: 'paid' },
    cancelReason: String,
    cancelledAt: Date,
    // Weekly collection day tracking & preserved schedule change history (never deletes historical schedules)
    collectionDay: { type: Number, min: 1, max: 7 },
    otherBranchDayChangeCount: { type: Number, default: 0 },
    dayChangeHistory: [
      {
        _id: false,
        oldDay: Number,
        newDay: Number,
        oldDayName: String,
        newDayName: String,
        effectiveFromInstallment: Number,
        oldSchedule: [{ _id: false, no: Number, dueDate: Date }],
        oldEmiStartDate: Date,
        oldEmiEndDate: Date,
        newEmiEndDate: Date,
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedByName: String,
        changedByCode: String,
        actorBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
        actorBranchName: String,
        isOtherBranch: { type: Boolean, default: false },
        isAdminAction: { type: Boolean, default: false },
        viaAdminApproval: { type: Boolean, default: false },
        approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        approvedByName: String,
        reason: String,
        changedAt: { type: Date, default: Date.now },
      },
    ],
    employeeCode: String,
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    createdByCode: String,
  },
  { timestamps: true }
);

loanPaymentSchema.index({ receiptNo: 1 }, { unique: true });
loanPaymentSchema.index({ loanId: 1 }, { unique: true, partialFilterExpression: { loanId: { $type: 'string' } } });
loanPaymentSchema.index({ requisition: 1 }, { unique: true, partialFilterExpression: { status: 'paid' } });
loanPaymentSchema.index({ branch: 1, paidOn: -1 });
loanPaymentSchema.index({ status: 1, kind: 1, _id: -1 });
loanPaymentSchema.index({ branch: 1, status: 1, _id: -1 });
loanPaymentSchema.index({ createdAt: -1 });

export const LoanPayment = mongoose.model('LoanPayment', loanPaymentSchema);
