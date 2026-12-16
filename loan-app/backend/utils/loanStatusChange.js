// The dashboard follow-up status pill: a Vehicle loan moves between "Active" and "For Seizing" only
// (Karthik, 2026-12-16: nothing else from the dashboard, to avoid accidental closes and seizes).
// Also used when such a request is approved. Effects are the same as on the loan page.
const Loan = require("../models/Loan");
const { applyForSeizing } = require("./seizingNotice");

const ALLOWED_STATUSES = ["Active", "For Seizing"];

// Returns the status the loan ends up with, or null if there is no such loan.
// `notice` is only needed (and only used) for "For Seizing".
async function applyStatusChange(loanId, to, userId, notice) {
  const loan = await Loan.findById(loanId);
  if (!loan) return null;
  // Only ever Active <-> For Seizing: a loan that has since been closed, seized or sold is left alone
  if (!ALLOWED_STATUSES.includes(loan.status) || !ALLOWED_STATUSES.includes(to)) return loan.status;
  if (to === "For Seizing") {
    loan.updatedBy = userId;
    await applyForSeizing(loan, userId, notice);
  } else {
    await Loan.updateOne({ _id: loanId }, { $set: { status: "Active", isSeized: false, updatedBy: userId } });
  }
  return to;
}

// Approval requests that are still waiting and would change these loans' status
const pendingStatusRequests = (Approval, ids) =>
  Approval.find({
    status: "Pending",
    targetId: { $in: ids },
    $or: [{ requestType: "FOR_SEIZING" }, { requestType: "LOAN_EDIT", "requestedData.statusChange": { $exists: true } }],
  }).select("targetId").lean();

module.exports = { ALLOWED_STATUSES, applyStatusChange, pendingStatusRequests };
