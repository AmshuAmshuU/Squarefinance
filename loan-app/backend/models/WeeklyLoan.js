const mongoose = require("mongoose");
const { houseLocationSchema } = require("../utils/houseLocation");

const weeklyLoanSchema = new mongoose.Schema(
  {
    loanNumber: {
      type: String,
      required: [true, "Loan number is required"],
      unique: true,
      trim: true,
    },
    customerName: {
      type: String,
      trim: true,
    },
    address: {
      type: String,
      trim: true,
    },
    ownRent: {
      type: String,
      enum: ["Own", "Rent", ""],
      trim: true,
    },
    mobileNumbers: {
      type: [String],
    },
    guarantorName: {
      type: String,
      trim: true,
    },
    guarantorMobileNumbers: {
      type: [String],
    },
    panNumber: {
      type: String,
      trim: true,
    },
    aadharNumber: {
      type: String,
      trim: true,
    },
    pledgedItemDetails: {
      type: String,
      trim: true,
    },
    disbursementAmount: {
      type: Number,
    },
    startDate: {
      type: Date,
    },
    dateLoanDisbursed: {
      type: Date,
    },
    totalEmis: {
      type: Number,
    },
    emiAmount: {
      type: Number,
    },
    paidEmis: {
      type: Number,
      default: 0,
    },
    remainingEmis: {
      type: Number,
    },
    totalAmount: {
      type: Number,
    },
    nextEmiDate: {
      type: Date,
    },
    processingFee: {
      type: Number,
    },
    totalCollected: {
      type: Number,
    },
    paymentMode: {
      type: String,
      enum: ["Cash", "Online", "Cheque"],
      default: "Online",
    },
    chequeNumber: {
      type: String,
      trim: true,
    },
    disbursement: [
      {
        amount: { type: Number, required: true },
        mode: {
          type: String,
          enum: ["Cash", "Online", "Cheque"],
          default: "Online",
        },
        chequeNumber: { type: String, trim: true },
        date: { type: Date, required: true },
        addedAt: { type: Date, default: Date.now },
      },
    ],
    status: {
      type: String,
      enum: ["Active", "Closed", "Pending", "Seized", "Waiting for Approval"],
      default: "Active",
    },
    nextFollowUpDate: {
      type: Date,
    },
    clientResponseUpdatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    clientResponseUpdatedAt: {
      type: Date,
    },
    odAmount: {
      type: Number,
      default: 0,
    },
    remarks: {
      type: String,
      trim: true,
    },
    clientResponse: {
      type: String,
      trim: true,
    },
    processingFeeRate: {
      type: Number,
      default: 0,
    },
    interestRate: {
      type: Number,
      default: 0,
    },
    emiStartDate: {
      type: Date,
    },
    emiEndDate: {
      type: Date,
    },
    totalInterestAmount: {
      type: Number,
      default: 0,
    },
    remainingPrincipalAmount: {
      type: Number,
    },
    expenses: {
      type: Number,
      default: 0,
    },
    type: {
      type: String,
      default: "Weekly",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    approvedAt: {
      type: Date,
    },
    foreclosedBy: {
      type: mongoose.Schema.Types.Mixed,
      ref: "User",
    },
    foreclosureDate: {
      type: Date,
    },
    foreclosureAmount: {
      type: Number,
    },
    // How the foreclosure money was paid (Cash / Online / Cheque). Kept apart from paymentMode, which is how the loan was
    // originally paid out - a foreclosure used to overwrite that (2026-11-14).
    foreclosurePaymentMode: {
      type: String,
      enum: ["Cash", "Online", "Cheque"],
    },
    foreclosureChargeAmount: {
      type: Number,
      default: 0,
    },
    foreclosureChargePercent: {
      type: Number,
      default: 0,
    },
    miscellaneousFee: {
      type: Number,
      default: 0,
    },
    // Customer photo: the picture itself is in Cloudinary (private); this is
    // just the note of where it is. See controllers/photoController.js.
    customerPhoto: {
      publicId: { type: String },
      version: { type: Number },
      bytes: { type: Number },
      uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      uploadedAt: { type: Date },
    },
    // Customer's HOUSE location on Google Maps (a link staff paste, or the spot
    // saved with "Use my current location"). Unrelated to the customer-shared
    // location below. See utils/houseLocation.js.
    houseLocation: { type: houseLocationSchema },
    // Permanent per-loan link a customer taps to share their current
    // location (WhatsApp signup/reminder messages) - see
    // utils/customerLocation.js. locationToken never changes once set;
    // lastLocation* is overwritten on every tap, no history kept.
    locationToken: {
      type: String,
      unique: true,
      sparse: true,
    },
    // Permanent link for the customer app (/c/<customerToken>), made when the
    // loan is created and never changed. See utils/customerApp.js.
    customerToken: {
      type: String,
      unique: true,
      sparse: true,
    },
    // The last 30 times the customer opened their app page (newest last): when,
    // and where the phone was if it allowed location. See customerAppController.js.
    customerAppOpens: {
      type: [
        {
          _id: false,
          at: { type: Date, default: Date.now },
          lat: { type: Number },
          lng: { type: Number },
          accuracy: { type: Number },
        },
      ],
      default: undefined,
    },
    lastLocationLat: {
      type: Number,
    },
    lastLocationLng: {
      type: Number,
    },
    lastLocationAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual for Closure details
weeklyLoanSchema.virtual("closureDetails", {
  ref: "ClosedLoan",
  localField: "_id",
  foreignField: "loanId",
  justOne: true,
});

// Virtual for Follow-up history
weeklyLoanSchema.virtual("followupHistory", {
  ref: "Followup",
  localField: "_id",
  foreignField: "loanId",
});

// Indexes
weeklyLoanSchema.index({ status: 1 });
weeklyLoanSchema.index({ loanNumber: 1 });
weeklyLoanSchema.index({ customerName: 1 });
weeklyLoanSchema.index({ mobileNumbers: 1 });
weeklyLoanSchema.index({ guarantorMobileNumbers: 1 });
weeklyLoanSchema.index({ disbursementAmount: 1 });
weeklyLoanSchema.index({ dateLoanDisbursed: 1 });
weeklyLoanSchema.index({ nextFollowUpDate: 1 });

module.exports = mongoose.model("WeeklyLoan", weeklyLoanSchema);
