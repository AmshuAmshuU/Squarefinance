const mongoose = require("mongoose");

// Something that happened to a customer-app phone (silent, back online, SIM changed/removed, location off/on,
// permission removed/restored, restarted, app uninstalled/reinstalled, watch on/off). Kept 90 days.
// alert = true only for WATCHED loans' events and for "uninstalled" on any loan: those show the red banner and
// a push to everyone; everything else is quiet history behind the "Phone events" button.
const phoneEventSchema = new mongoose.Schema({
  loanModel: { type: String, required: true },
  loanId: { type: mongoose.Schema.Types.ObjectId, required: true },
  loanNumber: { type: String },
  customerName: { type: String },
  type: { type: String, required: true },
  detail: { type: String },
  by: { type: String }, // staff name for watch on/off
  alert: { type: Boolean, default: false },
  at: { type: Date, default: Date.now },
  seenBy: [{ _id: false, user: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, userName: String, at: { type: Date, default: Date.now } }],
});
phoneEventSchema.index({ loanModel: 1, loanId: 1, at: -1 });
phoneEventSchema.index({ alert: 1, at: -1 });
phoneEventSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

module.exports = mongoose.model("PhoneEvent", phoneEventSchema);
