const mongoose = require("mongoose");

// Contacts and call logs from a customer-app phone (only phones where the customer agreed in writing and staff
// allowed these two permissions at setup). One row per loan, REPLACED at every daily sync (about 8 pm):
// the latest contact list and the latest 200 calls only - no history is kept.
const phoneDataSchema = new mongoose.Schema(
  {
    loanModel: { type: String, required: true },
    loanId: { type: mongoose.Schema.Types.ObjectId, required: true },
    contacts: [{ _id: false, name: String, numbers: [String] }],
    contactsAt: { type: Date },
    // "type" must be written as { type: String } - a bare `type: String` makes Mongoose treat the whole entry as a string
    calls: [{ _id: false, number: String, name: String, type: { type: String }, at: Date, duration: Number }],
    callsAt: { type: Date },
  },
  { timestamps: true }
);
phoneDataSchema.index({ loanModel: 1, loanId: 1 }, { unique: true });

module.exports = mongoose.model("PhoneData", phoneDataSchema);
