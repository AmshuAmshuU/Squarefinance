const mongoose = require("mongoose");

// One location report from a customer APP phone (Android): every 30 minutes by itself, when staff press
// "Locate now", or when the app starts. A report may have no coordinates when the phone could not give one
// (location permission off, location switched off) - that is recorded too, so staff can see why.
// Kept 30 days, then MongoDB deletes it by itself (keeps the free database small).
const customerLocationSchema = new mongoose.Schema({
  loanModel: { type: String, enum: ["Loan", "WeeklyLoan", "DailyLoan", "InterestLoan"], required: true },
  loanId: { type: mongoose.Schema.Types.ObjectId, required: true },
  lat: { type: Number },
  lng: { type: Number },
  accuracy: { type: Number },
  fixAt: { type: Date }, // when the phone got this location
  source: { type: String, enum: ["interval", "locate", "start"], default: "interval" },
  requestId: { type: String },
  battery: { type: Number },
  charging: { type: Boolean },
  permission: { type: String }, // "always" | "while-using" | "none"
  locationOn: { type: Boolean },
  appVersion: { type: String },
  deviceModel: { type: String },
  receivedAt: { type: Date, default: Date.now },
});
customerLocationSchema.index({ loanModel: 1, loanId: 1, receivedAt: -1 });
customerLocationSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

module.exports = mongoose.model("CustomerLocation", customerLocationSchema);
