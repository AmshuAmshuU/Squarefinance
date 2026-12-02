const mongoose = require("mongoose");
const { houseLocationSchema } = require("../utils/houseLocation");

const interestLoanSchema = new mongoose.Schema(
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
    pledgedItemDetails: {
      type: String,
      trim: true,
    },
    // Loan Terms
    initialPrincipalAmount: {
      type: Number,
      required: true,
    },
    remainingPrincipalAmount: {
      type: Number,
      required: true,
    },
    interestRate: {
      type: Number,
      required: true,
    },
    processingFeeRate: {
      type: Number,
      default: 0,
    },
    processingFee: {
      type: Number,
      default: 0,
    },
    startDate: {
      type: Date,
      required: true,
    },
    emiStartDate: {
      type: Date,
      required: true,
    },
    paymentMode: {
      type: String,
      enum: ["Cash", "Online", "Cheque"],
      default: "Online",
    },

    // Payments tracking
    principalPayments: [
      {
        amount: { type: Number, required: true },
        paymentMode: {
          type: String,
          enum: ["Cash", "Online", "Cheque"],
          default: "Online",
        },
        paymentDate: { type: Date, required: true },
        remarks: { type: String, trim: true },
        addedAt: { type: Date, default: Date.now },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      },
    ],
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
      enum: ["Active", "Closed", "Pending", "Seized"],
      default: "Active",
      index: true,
    },
    nextFollowUpDate: {
      type: Date,
    },
    remarks: {
      type: String,
      trim: true,
    },
    clientResponse: {
      type: String,
      trim: true,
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
  }
);

module.exports = mongoose.model("InterestLoan", interestLoanSchema);
