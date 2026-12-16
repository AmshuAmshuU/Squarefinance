// Dashboard search: every loan (all four types, any status) where a mobile number - full or part of it - belongs
// to the customer OR a guarantor. Read only. Each person sees only the loan types they may view.
const Loan = require("../models/Loan");
const WeeklyLoan = require("../models/WeeklyLoan");
const DailyLoan = require("../models/DailyLoan");
const InterestLoan = require("../models/InterestLoan");
const asyncHandler = require("../utils/asyncHandler");
const ErrorHandler = require("../utils/ErrorHandler");
const sendResponse = require("../utils/response");

const MIN_DIGITS = 4;
const MAX_RESULTS = 100;
const TYPES = [
  { Model: Loan, type: "Vehicle", permission: "loans" },
  { Model: WeeklyLoan, type: "Weekly", permission: "weeklyLoans" },
  { Model: DailyLoan, type: "Daily", permission: "dailyLoans" },
  { Model: InterestLoan, type: "Interest", permission: "interestLoans" },
];
// Live loans first, closed ones last
const rank = (status) => (status === "Active" || status === "For Seizing" ? 0 : status === "Closed" ? 2 : 1);

const searchByMobile = asyncHandler(async (req, res, next) => {
  let q = String(req.query.q || "").replace(/\D/g, "");
  if (q.length > 10) q = q.slice(-10); // pasted with +91
  if (q.length < MIN_DIGITS) return next(new ErrorHandler(`Type at least ${MIN_DIGITS} digits of the mobile number`, 400));

  const allowed = TYPES.filter((t) => req.user.role === "SUPER_ADMIN" || req.user.permissions?.[t.permission]?.view === true);
  const match = { $regex: q }; // q is digits only
  const found = await Promise.all(
    allowed.map(async ({ Model, type }) => {
      const loans = await Model.find({ $or: [{ mobileNumbers: match }, { guarantorMobileNumbers: match }] })
        .select("loanNumber customerName guarantorName status vehicleNumber mobileNumbers guarantorMobileNumbers")
        .lean();
      return loans.map((l) => {
        const hits = (list, who) => (list || []).filter((n) => String(n || "").includes(q)).map((number) => ({ number, who }));
        return {
          _id: l._id,
          type,
          loanNumber: l.loanNumber,
          customerName: l.customerName || "",
          guarantorName: l.guarantorName || "",
          vehicleNumber: type === "Vehicle" ? l.vehicleNumber || "" : "",
          status: l.status || "",
          matches: [...hits(l.mobileNumbers, "customer"), ...hits(l.guarantorMobileNumbers, "guarantor")],
        };
      });
    }),
  );
  const all = found
    .flat()
    .sort((a, b) => rank(a.status) - rank(b.status) || String(a.loanNumber).localeCompare(String(b.loanNumber), undefined, { numeric: true }));
  sendResponse(res, 200, "success", "Search complete", null, { q, total: all.length, items: all.slice(0, MAX_RESULTS) });
});

module.exports = { searchByMobile };
