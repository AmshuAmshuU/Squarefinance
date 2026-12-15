const mongoose = require("mongoose");

// The latest known condition of a loan's customer-app phone, used to notice CHANGES (location turned off, SIM
// changed, restarted, silent, uninstalled). One row per loan. Changes become PhoneEvent rows.
const phoneStateSchema = new mongoose.Schema(
  {
    loanModel: { type: String, required: true },
    loanId: { type: mongoose.Schema.Types.ObjectId, required: true },
    lastReportAt: { type: Date },
    locationOn: { type: Boolean },
    permission: { type: String },
    simSig: { type: String }, // which SIM card(s) are in (Android subscription numbers) - changes when a SIM is swapped
    simCount: { type: Number },
    carrier: { type: String },
    bootAt: { type: Date }, // when the phone was last switched on
    battery: { type: Number },
    appVersion: { type: String },
    deviceModel: { type: String },
    silent: { type: Boolean, default: false },
    uninstalled: { type: Boolean, default: false },
    // How often (minutes) we last told this phone to report, and when we last woke it to switch it to the faster rate.
    intervalMin: { type: Number },
    speedUpAskedAt: { type: Date },
  },
  { timestamps: true }
);
phoneStateSchema.index({ loanModel: 1, loanId: 1 }, { unique: true });

module.exports = mongoose.model("PhoneState", phoneStateSchema);
