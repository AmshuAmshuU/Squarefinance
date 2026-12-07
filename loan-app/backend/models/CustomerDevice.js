const mongoose = require("mongoose");

// A customer phone running the Square Finance customer APP (Android), tied to one loan through the
// loan's permanent customer link. Holds the phone's Firebase notification ID (fcmToken). One loan can
// have a few phones (newest 3 are kept). Written only by the app itself; read by staff screens.
const customerDeviceSchema = new mongoose.Schema(
  {
    loanModel: { type: String, enum: ["Loan", "WeeklyLoan", "DailyLoan", "InterestLoan"], required: true },
    loanId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    fcmToken: { type: String, required: true, unique: true },
    platform: { type: String, default: "android" },
    appVersion: { type: String, default: "" },
    deviceModel: { type: String, default: "" },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model("CustomerDevice", customerDeviceSchema);
