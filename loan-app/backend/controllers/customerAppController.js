// Staff-side only for now: hands the permanent customer-app link of a loan to
// the loan page (the customer page itself comes in a later step).
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const ErrorHandler = require("../utils/ErrorHandler");
const { MODELS } = require("../utils/customerLocation");
const { buildCustomerAppLink } = require("../utils/customerApp");

const getCustomerAppLink = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  const entry = MODELS.find((m) => m.name === loanModel);
  if (!entry) return next(new ErrorHandler("Invalid loan type", 400));

  const loan = await entry.Model.findById(loanId).select("customerToken mobileNumbers");
  if (!loan) return next(new ErrorHandler("Loan not found", 404));
  if (!loan.customerToken) {
    return next(new ErrorHandler("This loan has no customer link yet", 404));
  }
  sendResponse(res, 200, "success", "Customer link", null, {
    link: buildCustomerAppLink(loan.customerToken),
    // numbers on file, for the "Send on WhatsApp" button on the loan page
    mobileNumbers: (loan.mobileNumbers || []).filter(Boolean),
  });
});

module.exports = { getCustomerAppLink };

// ---------------------------------------------------------------------------
// PUBLIC (no login): what a customer sees on their own page. Everything here is
// a hand-picked whitelist - customer name, loan number, vehicle number (vehicle loans only),
// photo, and the EMI table WITHOUT any amounts. Nothing else may be added
// without Karthik's say-so. Read-only: opening the page changes nothing.
// ---------------------------------------------------------------------------
const EMI = require("../models/EMI");
const InterestEMI = require("../models/InterestEMI");
const { listPhotoUrl } = require("../utils/cloudinaryPhotos");

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16}$/;
const OFFICE_PHONE = "9900900007";

const istDay = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD
const dayNumber = (ymd) => { const [y, m, d] = ymd.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

// One EMI row for the customer: state + dates + days overdue, never an amount.
const toRow = (emi, todayYmd) => {
  const due = istDay(emi.dueDate);
  const row = { no: emi.emiNumber, dueDate: due, state: "upcoming", paidDate: null, daysPending: 0 };
  if (emi.status === "Paid") {
    row.state = "paid";
    row.paidDate = emi.paymentDate ? istDay(emi.paymentDate) : null;
    return row;
  }
  if (emi.status === "Waiting for Approval") { row.state = "waiting"; return row; }
  const part = (emi.amountPaid || 0) > 0;
  const days = dayNumber(todayYmd) - dayNumber(due);
  if (days > 0) { row.state = part ? "part_overdue" : "overdue"; row.daysPending = days; }
  else if (days === 0) row.state = part ? "part" : "due_today";
  else row.state = part ? "part" : "upcoming";
  return row;
};

// Daily and Interest loans can have a very long list: show the last 3 paid, every
// EMI that is due / overdue / part paid / waiting, and the next 3 upcoming.
const shorten = (rows) => {
  const paid = rows.filter((r) => r.state === "paid");
  const upcoming = rows.filter((r) => r.state === "upcoming");
  const active = rows.filter((r) => r.state !== "paid" && r.state !== "upcoming");
  return [...paid.slice(-3), ...active, ...upcoming.slice(0, 3)].sort((a, b) => a.no - b.no);
};

const getCustomerPage = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  res.set("Cache-Control", "no-store");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));

  let loan = null, loanModel = null;
  for (const { Model, name } of MODELS) {
    loan = await Model.findOne({ customerToken: token }).select("loanNumber customerName vehicleNumber status customerPhoto").lean();
    if (loan) { loanModel = name; break; }
  }
  if (!loan) return next(new ErrorHandler("This link is not valid", 404));

  const out = {
    officePhone: OFFICE_PHONE,
    customerName: loan.customerName || null,
    loanNumber: loan.loanNumber,
    vehicleNumber: loanModel === "Loan" ? loan.vehicleNumber || null : null,
    photoUrl: listPhotoUrl(loan.customerPhoto),
    loanType: loanModel, // Loan / WeeklyLoan / DailyLoan / InterestLoan
    closed: loan.status === "Closed",
    emis: [],
    paidCount: 0,
    totalCount: 0,
    pending: null,
  };
  // Closed loans show only "Loan Closed": no table at all.
  if (out.closed) return sendResponse(res, 200, "success", "Customer page", null, out);

  const todayYmd = istDay(new Date());
  let emiDocs;
  if (loanModel === "InterestLoan") {
    emiDocs = await InterestEMI.find({ interestLoanId: loan._id }).select("emiNumber dueDate status paymentDate amountPaid").sort({ emiNumber: 1 }).lean();
  } else {
    emiDocs = await EMI.find({ loanId: loan._id, loanModel }).select("emiNumber dueDate status paymentDate amountPaid").sort({ emiNumber: 1 }).lean();
  }
  let rows = emiDocs.map((e) => toRow(e, todayYmd));
  out.totalCount = rows.length;
  out.paidCount = rows.filter((r) => r.state === "paid").length;
  const overdue = rows.filter((r) => r.daysPending > 0);
  if (overdue.length) out.pending = { count: overdue.length, oldestNo: overdue[0].no, oldestDays: Math.max(...overdue.map((r) => r.daysPending)) };
  if (loanModel === "DailyLoan" || loanModel === "InterestLoan") rows = shorten(rows);
  out.emis = rows;
  sendResponse(res, 200, "success", "Customer page", null, out);
});

module.exports.getCustomerPage = getCustomerPage;
