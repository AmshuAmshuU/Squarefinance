const mongoose = require("mongoose");

// "Watch this phone": loans the office chose to follow closely. Only watched loans' phone events raise red
// banners/pushes. Anyone may switch it on or off; who/when/why is kept here and in the phone events.
const phoneWatchSchema = new mongoose.Schema(
  {
    loanModel: { type: String, required: true },
    loanId: { type: mongoose.Schema.Types.ObjectId, required: true },
    on: { type: Boolean, default: false },
    reason: { type: String, default: "" },
    changedBy: { type: String },
    changedAt: { type: Date },
  },
  { timestamps: true }
);
phoneWatchSchema.index({ loanModel: 1, loanId: 1 }, { unique: true });

module.exports = mongoose.model("PhoneWatch", phoneWatchSchema);
