// The status pill on the dashboard follow-up lists (Vehicle loans, Active <-> For Seizing only):
//   - Super Admin: the change applies straight away.
//   - Anyone else: it becomes an approval request for the Super Admin.
//   - "For Seizing": the customer seizing notice (WhatsApp + SMS pop-up) must come first, for everyone.
const mongoose = require("mongoose");
const Loan = require("../models/Loan");
const Approval = require("../models/Approval");
const asyncHandler = require("../utils/asyncHandler");
const ErrorHandler = require("../utils/ErrorHandler");
const sendResponse = require("../utils/response");
const { buildSeizingNotice } = require("../utils/seizingNotice");
const { ALLOWED_STATUSES, applyStatusChange, pendingStatusRequests } = require("../utils/loanStatusChange");

const changeFollowupStatus = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const to = String(req.body?.status || "");
  if (!mongoose.Types.ObjectId.isValid(id)) return next(new ErrorHandler("Invalid loan", 400));
  if (!ALLOWED_STATUSES.includes(to)) return next(new ErrorHandler("Only Active and For Seizing can be set from the dashboard", 400));

  const loan = await Loan.findById(id);
  if (!loan) return next(new ErrorHandler("Loan not found", 404));
  const from = loan.status;
  if (from === to) return sendResponse(res, 200, "success", "No changes detected", null, { status: from, waiting: false });
  if (!ALLOWED_STATUSES.includes(from)) return next(new ErrorHandler(`This loan is ${from} - open the loan to change it`, 400));
  if ((await pendingStatusRequests(Approval, [loan._id])).length) {
    return next(new ErrorHandler("A status change for this loan is already waiting for approval", 400));
  }

  // Throws if the notice is missing or incomplete
  const notice = to === "For Seizing" ? buildSeizingNotice(req.body?.notice, req.user) : null;

  if (req.user.role === "SUPER_ADMIN") {
    const status = await applyStatusChange(loan._id, to, req.user._id, notice);
    return sendResponse(res, 200, "success", `Status changed to ${status}`, null, { status, waiting: false });
  }

  const { notifyAdmins } = require("./notificationController");
  if (notice) {
    // The customer has already been sent the notice, so it is saved on the loan now (status still waits)
    await Loan.updateOne({ _id: loan._id }, { $push: { seizingNotices: notice } }, { timestamps: false });
  }
  await Approval.create({
    requestType: notice ? "FOR_SEIZING" : "LOAN_EDIT",
    targetId: loan._id,
    targetModel: "Loan",
    loanNumber: loan.loanNumber,
    customerName: loan.customerName || "—",
    requestedBy: req.user._id,
    requestedData: notice
      ? { notice, summary: "Mark vehicle For Seizing" }
      : { statusChange: { from, to }, changes: [{ label: "Status", oldValue: from, newValue: to }] },
    status: "Pending",
  });
  await notifyAdmins({
    senderId: req.user._id,
    type: "LOAN_EDIT_REQUEST",
    title: notice ? "For Seizing Approval Request" : "Status Change Approval Request",
    message: `Employee ${req.user.name} requested to change loan ${loan.loanNumber} (${loan.customerName || "—"}) from ${from} to ${to}.`,
    data: { loanNumber: loan.loanNumber },
  });
  sendResponse(res, 200, "success", "Sent to Super Admin for approval", null, { status: from, waiting: true });
});

module.exports = { changeFollowupStatus };
