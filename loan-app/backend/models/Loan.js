const mongoose = require("mongoose");
const { houseLocationSchema } = require("../utils/houseLocation");
const { seizingNoticeSchema } = require("../utils/seizingNotice");

const loanSchema = new mongoose.Schema(
  {
    siNo: {
      type: String,
      trim: true,
    },
    loanNumber: {
      type: String,
      required: [true, "Loan number is required"],
      unique: true,
      trim: true,
    },
    customerName: {
      type: String,
      trim: true,
      index: true,
    },
    address: {
      type: String,
      trim: true,
    },
    ownRent: {
      type: String,
      enum: ["Own", "Rent"],
      trim: true,
    },
    mobileNumbers: {
      type: [String],
      index: true,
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
    principalAmount: {
      type: Number,
    },
    processingFeeRate: {
      type: Number,
      default: 0,
    },
    processingFee: {
      type: Number,
    },
    tenureType: {
      type: String,
      default: "Monthly",
    },
    tenureMonths: {
      type: Number,
    },
    annualInterestRate: {
      type: Number,
    },
    dateLoanDisbursed: {
      type: Date,
    },
    emiStartDate: {
      type: Date,
    },
    emiEndDate: {
      type: Date,
    },
    monthlyEMI: {
      type: Number,
    },
    totalInterestAmount: {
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
    vehicleNumber: {
      type: String,
      trim: true,
    },
    chassisNumber: {
      type: String,
      trim: true,
    },
    engineNumber: {
      type: String,
      trim: true,
    },
    modelYear: {
      type: String,
      trim: true,
    },
    typeOfVehicle: {
      type: String,
      trim: true,
    },
    ywBoard: {
      type: String,
      trim: true,
    },
    docChecklist: {
      type: String,
      trim: true,
    },
    dealerName: {
      type: String,
      trim: true,
    },
    dealerNumber: {
      type: String,
      trim: true,
    },
    fcDate: {
      type: Date,
    },
    insuranceDate: {
      type: Date,
    },
    rtoWorkPending: {
      type: [String],
      default: [],
    },
    hpEntry: {
      type: String,
      enum: ["Not done", "Applied", "Finished"],
      default: "Not done",
      trim: true,
    },
    rtoWorkStatus: {
      type: String,
      enum: ["No work", "Yet to apply", "Applied", "Completed"],
      default: "No work",
      trim: true,
    },
    rtoDocsSubmittedDate: {
      type: Date,
    },
    rtoCompletedDate: {
      type: Date,
    },
    rtoNotes: {
      type: String,
      trim: true,
    },
    rtoWorkUpdatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    rtoWorkUpdatedAt: {
      type: Date,
    },
    isSeized: {
      type: Boolean,
      default: false,
    },
    seizedDate: {
      type: Date,
    },
    seizedStatus: {
      type: String,
      enum: ["For Seizing", "Seized", "Sold", "Re-activate"],
      default: "For Seizing",
    },
    remarks: {
      type: String,
      trim: true,
    },
    pledgedItemDetails: {
      type: String,
      trim: true,
    },
    clientResponse: {
      type: String,
      trim: true,
    },
    nextFollowUpDate: {
      type: Date,
    },
    status: {
      type: String,
      required: [true, "Status is required"],
      enum: {
        values: ["Active", "Closed", "Seized", "Pending", "Waiting for Approval", "For Seizing"],
        message: "Please select a valid status",
      },
      default: "Active",
      trim: true,
      index: true,
    },
    paymentStatus: {
      type: String,
      default: "Pending",
      trim: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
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
    odAmount: {
      type: Number,
      default: 0,
    },
    remainingPrincipal: {
      type: Number,
      default: 0,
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
    soldDetails: {
      sellAmount: {
        type: Number,
      },
      miscellaneousAmount: {
        type: Number,
        default: 0,
      },
      totalAmount: {
        type: Number,
      },
      soldDate: {
        type: Date,
      },
      soldBy: {
        type: mongoose.Schema.Types.Mixed,
        ref: "User",
      },
      paymentMode: {
        type: String,
      },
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
    // One entry every time the customer was sent a "For Seizing" notice
    // (WhatsApp + SMS) - see utils/seizingNotice.js.
    seizingNotices: { type: [seizingNoticeSchema], default: undefined },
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
    // Vehicle papers as pictures (RC front/back, Permit, FC, Insurance). Pictures live in
    // Cloudinary (private); only a tiny note per picture is kept here. See
    // controllers/documentController.js.
    vehicleDocuments: {
      rcFront: { type: Object },
      rcBack: { type: Object },
      permit: { type: Object },
      fc: { type: Object },
      insurance: { type: Object },
      housePhoto: { type: Object }, // photo of the customer's house (shown inside the House location card)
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
  },
);

// Virtual for Seized Vehicle details
loanSchema.virtual("seizedDetails", {
  ref: "SeizedVehicle",
  localField: "_id",
  foreignField: "loanId",
  justOne: true,
});

// Virtual for Closure details
loanSchema.virtual("closureDetails", {
  ref: "ClosedLoan",
  localField: "_id",
  foreignField: "loanId",
  justOne: true,
});

// Virtual for Follow-up history
loanSchema.virtual("followupHistory", {
  ref: "Followup",
  localField: "_id",
  foreignField: "loanId",
});

// Additional indexes for analytics and faster searching
loanSchema.index({ principalAmount: 1 });
loanSchema.index({ dateLoanDisbursed: 1 });
loanSchema.index({ foreclosureDate: 1 });
loanSchema.index({ foreclosureAmount: 1 });
loanSchema.index({ "soldDetails.totalAmount": 1 });
loanSchema.index({ "soldDetails.sellAmount": 1 });
loanSchema.index({ paymentStatus: 1 });
loanSchema.index({ isSeized: 1 });
loanSchema.index({ seizedStatus: 1 });

module.exports = mongoose.model("Loan", loanSchema);
