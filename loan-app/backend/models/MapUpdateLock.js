const mongoose = require("mongoose");

// "Update all now" on the Full map: one shared row ("updateAll") remembering when the button was last used and by
// whom. It gives the 10-minute wait between presses (shared by everyone, survives a server restart) so the office
// never floods Firebase with wake-up messages.
const mapUpdateLockSchema = new mongoose.Schema({
  _id: { type: String },
  at: { type: Date },
  by: { type: String },
  asked: { type: Number, default: 0 },
  skipped: { type: Number, default: 0 },
});

module.exports = mongoose.model("MapUpdateLock", mapUpdateLockSchema);
