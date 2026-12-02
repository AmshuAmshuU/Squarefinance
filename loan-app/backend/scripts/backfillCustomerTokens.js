// Gives EVERY existing loan (all 4 types, any status incl. Closed) its permanent
// customer-app link token. New loans get one automatically when created.
// Report-only by default; add --apply to write. Safe to re-run - only touches
// loans that have no token yet, and never changes an existing one.
require("dotenv").config();
const mongoose = require("mongoose");
const { MODELS } = require("../utils/customerLocation");
const { generateCustomerToken } = require("../utils/customerApp");
const APPLY = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log("Connected to:", mongoose.connection.db.databaseName, APPLY ? "(APPLY)" : "(report only)");
  let total = 0;
  for (const { Model, name } of MODELS) {
    const all = await Model.countDocuments({});
    const missing = await Model.find({ $or: [{ customerToken: { $exists: false } }, { customerToken: null }] }).select("_id").lean();
    console.log(`${name}: ${all} loans, ${missing.length} without a customer link`);
    if (APPLY) {
      for (const l of missing) {
        await Model.updateOne({ _id: l._id }, { $set: { customerToken: generateCustomerToken() } }, { timestamps: false });
      }
    }
    total += missing.length;
  }
  console.log(APPLY ? `\nDone. ${total} loan(s) given a customer link.` : `\nReport only. ${total} loan(s) would get a link. Run with --apply to write.`);
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
