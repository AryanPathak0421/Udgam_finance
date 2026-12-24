import mongoose from 'mongoose';

const pinnedLoanSchema = new mongoose.Schema(
  {
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    loanPayment: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanPayment', required: true },
    loanId: { type: String, required: true, uppercase: true, trim: true },
    pinnedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    pinnedByName: String,
    pinnedByCode: String,
    note: String,
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

pinnedLoanSchema.index({ branch: 1, loanPayment: 1 }, { unique: true });
pinnedLoanSchema.index({ branch: 1, isActive: 1, updatedAt: -1 });

export const PinnedLoan = mongoose.model('PinnedLoan', pinnedLoanSchema);

const dayChangeRequestSchema = new mongoose.Schema(
  {
    loanPayment: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanPayment', required: true },
    loanId: { type: String, required: true, uppercase: true, trim: true },
    loanBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    requestedByBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch' },
    requestedByBranchName: String,
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    requestedByName: String,
    requestedByCode: String,
    oldDay: { type: Number, required: true, min: 1, max: 7 },
    newDay: { type: Number, required: true, min: 1, max: 7 },
    oldDayName: String,
    newDayName: String,
    reason: String,
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    decidedByName: String,
    decidedAt: Date,
    rejectReason: String,
  },
  { timestamps: true }
);

dayChangeRequestSchema.index({ status: 1, createdAt: -1 });
dayChangeRequestSchema.index({ loanPayment: 1, status: 1 });

export const DayChangeRequest = mongoose.model('DayChangeRequest', dayChangeRequestSchema);
