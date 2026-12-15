const mongoose = require("mongoose");
const Loan = require("../models/Loan");
const DailyLoan = require("../models/DailyLoan");
const WeeklyLoan = require("../models/WeeklyLoan");
const EMI = require("../models/EMI");
const Expense = require("../models/Expense");
const User = require("../models/User");
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");

const InterestLoan = require("../models/InterestLoan");
const InterestEMI = require("../models/InterestEMI");
const Payment = require("../models/Payment");
const MonthlyProfitSnapshot = require("../models/MonthlyProfitSnapshot");
const { getTodayIST, normalizeToMidnight, normalizeToEndOfDay } = require("../utils/dateUtils");

// Invokes an existing asyncHandler-wrapped route handler internally (no real
// HTTP request/response) so its exact calculation logic can be reused without
// duplicating the aggregation pipelines. Captures the `data` field that
// handler would normally send via sendResponse().
const invokeInternal = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { status: () => res, json: (payload) => resolve(payload.data) };
    handler(req, res, (err) => reject(err));
  });

const getAnalyticsStats = asyncHandler(async (req, res, next) => {
  const startTotal = performance.now();

  const [
    loanMetrics,
    dailyMetrics,
    weeklyMetrics,
    interestMetrics,
    expenseStats,
    userStats,
    pendingMetricsArr,
    totalLoanCounts,
    monthlyEmiExpected,
    activeDisbursements,
    futureIncomeData,
  ] = await Promise.all([
    // 1. Monthly Loan Metrics
    Loan.aggregate([
      {
        $facet: {
          disbursement: [{ $group: { _id: null, total: { $sum: "$principalAmount" } } }],
          foreclosure: [{ $group: { _id: null, total: { $sum: { $ifNull: ["$foreclosureAmount", 0] } } } }],
          processingFees: [{ $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } }],
          sold: [{ $group: { _id: null, total: { $sum: { $ifNull: ["$soldDetails.totalAmount", "$soldDetails.sellAmount", 0] } } } }],
          active: [{ $match: { status: { $ne: "Closed" }, seizedStatus: { $ne: "Sold" } } }, { $count: "count" }],
          closed: [{ $match: { status: "Closed" } }, { $count: "count" }],
        }
      }
    ]),

    // 2. Daily Loan Metrics
    DailyLoan.aggregate([
      {
        $facet: {
          disbursement: [{ $group: { _id: null, total: { $sum: "$disbursementAmount" } } }],
          active: [{ $match: { status: { $ne: "Closed" } } }, { $count: "count" }],
          closed: [{ $match: { status: "Closed" } }, { $count: "count" }],
        }
      }
    ]),

    // 3. Weekly Loan Metrics
    WeeklyLoan.aggregate([
      {
        $facet: {
          disbursement: [{ $group: { _id: null, total: { $sum: "$disbursementAmount" } } }],
          active: [{ $match: { status: { $ne: "Closed" } } }, { $count: "count" }],
          closed: [{ $match: { status: "Closed" } }, { $count: "count" }],
        }
      }
    ]),

    // 4. Interest Loan Metrics
    InterestLoan.aggregate([
      {
        $facet: {
          disbursement: [{ $group: { _id: null, total: { $sum: "$initialPrincipalAmount" }, processingFees: { $sum: "$processingFee" } } }],
          principalCollected: [{ $group: { _id: null, total: { $sum: { $sum: { $ifNull: ["$principalPayments.amount", []] } } } } }],
          active: [{ $match: { status: { $ne: "Closed" } } }, { $count: "count" }],
          closed: [{ $match: { status: "Closed" } }, { $count: "count" }],
        }
      }
    ]),

    // 5. EMI Collections (Monthly + Interest) & Expenses
    Promise.all([
      EMI.aggregate([
        { $match: { loanModel: "Loan" } },
        { $group: { _id: null, total: { $sum: { $add: [{ $ifNull: ["$amountPaid", 0] }, { $ifNull: [{ $sum: { $ifNull: ["$overdue.amount", []] } }, 0] }] } } } }
      ]),
      InterestEMI.aggregate([
        { $group: { _id: null, total: { $sum: { $add: [{ $ifNull: ["$amountPaid", 0] }, { $ifNull: [{ $sum: { $ifNull: ["$overdue.amount", []] } }, 0] }] } } } }
      ]),
      Expense.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }]),
    ]),

    // 6. User Roles
    User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]),

    // 7. Pending Collections - per type breakdown (loans count + EMIs count)
    Promise.all([
      // Vehicle loans pending — only from active loans, only past due date
      EMI.aggregate([
        { $match: { status: "Pending", loanModel: "Loan", dueDate: { $lte: new Date() } } },
        { $lookup: { from: "loans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $facet: {
          loanCount: [{ $group: { _id: "$loanId" } }, { $count: "count" }],
          emiCount: [{ $count: "count" }],
          amountSum: [{ $group: { _id: null, total: { $sum: "$emiAmount" } } }]
        }}
      ]),
      // Weekly loans pending — only from active loans, only past due date
      EMI.aggregate([
        { $match: { status: "Pending", loanModel: "WeeklyLoan", dueDate: { $lte: new Date() } } },
        { $lookup: { from: "weeklyloans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $facet: {
          loanCount: [{ $group: { _id: "$loanId" } }, { $count: "count" }],
          emiCount: [{ $count: "count" }],
          amountSum: [{ $group: { _id: null, total: { $sum: "$emiAmount" } } }]
        }}
      ]),
      // Daily loans pending — only from active loans, only past due date
      EMI.aggregate([
        { $match: { status: "Pending", loanModel: "DailyLoan", dueDate: { $lte: new Date() } } },
        { $lookup: { from: "dailyloans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $facet: {
          loanCount: [{ $group: { _id: "$loanId" } }, { $count: "count" }],
          emiCount: [{ $count: "count" }],
          amountSum: [{ $group: { _id: null, total: { $sum: "$emiAmount" } } }]
        }}
      ]),
      // Interest loans pending — only from active loans, only past due date
      InterestEMI.aggregate([
        { $match: { status: "Pending", dueDate: { $lte: new Date() } } },
        { $lookup: { from: "interestloans", localField: "interestLoanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $facet: {
          loanCount: [{ $group: { _id: "$interestLoanId" } }, { $count: "count" }],
          emiCount: [{ $count: "count" }],
          amountSum: [{ $group: { _id: null, total: { $sum: "$interestAmount" } } }]
        }}
      ]),
    ]),
    
    // 9. Total loans given (all types, all statuses)
    Promise.all([
      Loan.countDocuments({}),
      DailyLoan.countDocuments({}),
      WeeklyLoan.countDocuments({}),
      InterestLoan.countDocuments({}),
    ]),

    // 10. Monthly EMI expected from active loans (all 4 types)
    Promise.all([
      // Vehicle loans: sum of monthlyEMI for Active and For Seizing loans (excludes Seized, Closed, Pending, Waiting for Approval).
      // "For Seizing" (2026-10-23, Karthik) = the vehicle is only being looked for on the
      // street, the customer still owes the EMIs; "Seized" = vehicle is with us, so stays out.
      Loan.aggregate([
        { $match: { status: { $in: ["Active", "For Seizing"] } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$monthlyEMI", 0] } } } }
      ]),
      // Weekly loans: sum of emiAmount for active loans
      WeeklyLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$emiAmount", 0] } } } }
      ]),
      // Daily loans: sum of emiAmount * 30 for active loans (monthly equivalent)
      DailyLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$emiAmount", 0] } } } }
      ]),
      // Interest loans: sum of (remainingPrincipal * interestRate / 100) for active loans
      InterestLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $multiply: [{ $ifNull: ["$remainingPrincipalAmount", 0] }, { $divide: [{ $ifNull: ["$interestRate", 0] }, 100] }] } } } }
      ]),
    ]),

    // 11. Active loan disbursement totals (currently active only)
    Promise.all([
      Loan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$principalAmount", 0] } } } }
      ]),
      WeeklyLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$disbursementAmount", 0] } } } }
      ]),
      DailyLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$disbursementAmount", 0] } } } }
      ]),
      InterestLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$initialPrincipalAmount", 0] } } } }
      ]),
    ]),

    // 12. Future expected income (unpaid EMIs from active loans only)
    Promise.all([
      EMI.aggregate([
        { $match: { loanModel: "Loan", status: { $ne: "Paid" } } },
        { $lookup: { from: "loans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$emiAmount", 0] } } } }
      ]),
      EMI.aggregate([
        { $match: { loanModel: "WeeklyLoan", status: { $ne: "Paid" } } },
        { $lookup: { from: "weeklyloans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$emiAmount", 0] } } } }
      ]),
      EMI.aggregate([
        { $match: { loanModel: "DailyLoan", status: { $ne: "Paid" } } },
        { $lookup: { from: "dailyloans", localField: "loanId", foreignField: "_id", as: "loan" } },
        { $match: { "loan.status": { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$emiAmount", 0] } } } }
      ]),
      require("../models/InterestEMI").aggregate([
        { $match: { status: { $ne: "Paid" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$interestAmount", 0] } } } }
      ]),
      InterestLoan.aggregate([
        { $match: { status: { $ne: "Closed" } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$remainingPrincipalAmount", 0] } } } }
      ]),
    ]),
  ]);

  // Safe extraction helper for facet results
  const getSum = (facetResult, facetName, field = "total") => {
    const data = facetResult && facetResult[0] ? facetResult[0][facetName] : null;
    return data && data[0] ? (data[0][field] || 0) : 0;
  };

  const getCount = (facetResult, facetName) => {
    const data = facetResult && facetResult[0] ? facetResult[0][facetName] : null;
    return data && data[0] ? (data[0].count || 0) : 0;
  };

  // Safe extraction for individual aggregates (not facets)
  const getAggSum = (arr, field = "total") => arr && arr[0] ? (arr[0][field] || 0) : 0;

  // 1. Disbursement Breakdown
  const monthlyDisbursed = Math.round(getSum(loanMetrics, "disbursement"));
  const dailyDisbursed = Math.round(getSum(dailyMetrics, "disbursement"));
  const weeklyDisbursed = Math.round(getSum(weeklyMetrics, "disbursement"));
  const interestDisbursed = Math.round(getSum(interestMetrics, "disbursement"));
  const totalLoanAmount = monthlyDisbursed + dailyDisbursed + weeklyDisbursed + interestDisbursed;

  // 2. Collection Breakdown
  const [emiMonthlyArr, emiInterestArr, expenseResultsArr] = expenseStats || [[], [], []];

  // All loan types now sum directly from EMI paymentHistory/overdue (ground truth),
  // the same way each individual loan's own totalCollected is recalculated after
  // every approval — NOT from the Payment collection, which can drift out of sync
  // whenever a payment is edited (mode-only corrections in particular don't always
  // produce a matching Payment record, so summing Payment records can over/under-count).
  const [emiDailyPayArr, emiDailyOdArr, dailyProcFeeArr, dailyForeclosureArr,
         emiWeeklyPayArr, emiWeeklyOdArr, weeklyProcFeeArr, weeklyForeclosureArr,
         emiMonthlyPayArr, emiInterestPayArr] = await Promise.all([
    EMI.aggregate([
      { $match: { loanModel: "DailyLoan" } },
      { $unwind: { path: "$paymentHistory", preserveNullAndEmptyArrays: false } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$paymentHistory.amount", 0] } } } }
    ]),
    EMI.aggregate([
      { $match: { loanModel: "DailyLoan" } },
      { $unwind: { path: "$overdue", preserveNullAndEmptyArrays: false } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$overdue.amount", 0] } } } }
    ]),
    DailyLoan.aggregate([
      { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } }
    ]),
    // Foreclosure amounts from DailyLoan documents - same gap as the
    // Collections/ROI fix, this "Total Collected" card had its own separate
    // computation that never accounted for foreclosure either.
    DailyLoan.aggregate([
      { $match: { status: "Closed", foreclosureAmount: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$foreclosureAmount", 0] } } } }
    ]),
    EMI.aggregate([
      { $match: { loanModel: "WeeklyLoan" } },
      { $unwind: { path: "$paymentHistory", preserveNullAndEmptyArrays: false } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$paymentHistory.amount", 0] } } } }
    ]),
    EMI.aggregate([
      { $match: { loanModel: "WeeklyLoan" } },
      { $unwind: { path: "$overdue", preserveNullAndEmptyArrays: false } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$overdue.amount", 0] } } } }
    ]),
    WeeklyLoan.aggregate([
      { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } }
    ]),
    // Foreclosure amounts from WeeklyLoan documents
    WeeklyLoan.aggregate([
      { $match: { status: "Closed", foreclosureAmount: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$foreclosureAmount", 0] } } } }
    ]),
    // Vehicle loans: sum EMI paymentHistory + OD + processing fees directly
    Promise.all([
      EMI.aggregate([
        { $match: { loanModel: "Loan" } },
        { $unwind: { path: "$paymentHistory", preserveNullAndEmptyArrays: false } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$paymentHistory.amount", 0] } } } }
      ]),
      EMI.aggregate([
        { $match: { loanModel: "Loan" } },
        { $unwind: { path: "$overdue", preserveNullAndEmptyArrays: false } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$overdue.amount", 0] } } } }
      ]),
      Loan.aggregate([
        { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } }
      ]),
      // Foreclosure amounts from Loan documents
      Loan.aggregate([
        { $match: { status: "Closed", foreclosureAmount: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$foreclosureAmount", 0] } } } }
      ]),
      // Sold vehicle amounts — matched on seizedStatus alone (not isSeized, which can
      // drift independently and isn't the authoritative "was this vehicle sold" signal)
      Loan.aggregate([
        { $match: { seizedStatus: "Sold" } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$soldDetails.totalAmount", "$soldDetails.sellAmount", 0] } } } }
      ]),
    ]),
    // Interest loan: sum from InterestEMI paymentHistory (Payment records may have duplicates)
    require("../models/InterestEMI").aggregate([
      { $unwind: { path: "$paymentHistory", preserveNullAndEmptyArrays: false } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$paymentHistory.amount", 0] } } } }
    ]),
  ]);

  const weeklyCollected = Math.round(
    getAggSum(emiWeeklyPayArr) + getAggSum(emiWeeklyOdArr) + getAggSum(weeklyProcFeeArr) + getAggSum(weeklyForeclosureArr)
  );

  const dailyCollected = Math.round(
    getAggSum(emiDailyPayArr) + getAggSum(emiDailyOdArr) + getAggSum(dailyProcFeeArr) + getAggSum(dailyForeclosureArr)
  );

  // Monthly collected: EMI payments + OD + processing fees + foreclosure + sold amounts
  const [loanEmiPayArr, loanOdArr, loanProcFeeArr, loanForeclosureArr, loanSoldArr] = emiMonthlyPayArr || [[], [], [], [], []];
  const monthlyCollected = Math.round(
    getAggSum(loanEmiPayArr) +
    getAggSum(loanOdArr) +
    getAggSum(loanProcFeeArr) +
    getAggSum(loanForeclosureArr) +
    getAggSum(loanSoldArr)
  );

  // Interest collected = interest paid (InterestEMI paymentHistory, avoids
  // duplicate Payment records) + principal repaid (InterestLoan.principalPayments -
  // e.g. a loan closed out via a lump-sum principal payment, like M2/M3).
  // The principalCollected facet above was already being computed but never
  // actually added in here, silently excluding closed-out principal from
  // Total Collected.
  const interestCollected = Math.round(getAggSum(emiInterestPayArr) + getSum(interestMetrics, "principalCollected"));
  const totalCollectedAmount = monthlyCollected + dailyCollected + weeklyCollected + interestCollected;

  // 3. Global Counts
  const activeLoansCount = 
    getCount(loanMetrics, "active") + 
    getCount(dailyMetrics, "active") + 
    getCount(weeklyMetrics, "active") + 
    getCount(interestMetrics, "active");

  const closedLoansCount = 
    getCount(loanMetrics, "closed") + 
    getCount(dailyMetrics, "closed") + 
    getCount(weeklyMetrics, "closed") + 
    getCount(interestMetrics, "closed");

  const totalExpenses = Math.round(getAggSum(expenseResultsArr));

  // 4. User Stats
  const userData = { SUPER_ADMIN: 0, ADMIN: 0, EMPLOYEE: 0 };
  if (userStats) {
    userStats.forEach(s => { 
      if (s._id) userData[s._id] = s.count || 0; 
    });
  }

  // 5. Payment Mode Stats (Granular) - the Payment Mode Analysis card now loads
  // on its own "Check" click (GET /api/analytics/payment-mode), so the page's
  // main call no longer pays for it (it re-reads every loan). Anything that
  // needs it inside this call (the Excel report) asks with ?paymentMode=1.
  let paymentModeStats;
  if (req.query?.paymentMode === "1") {
    // Collection side: what was paid in cash vs everything else, taken from the same collection events the
    // Collections page shows (utils/collectionEvents.js) and classified the same way (CASH in any spelling = cash,
    // anything else = account). It used to sum the separate Payment records and test the mode text exactly
    // ("Cash"), so every "CASH" record (400 of them, about Rs 12.6 L) and every mixed "Cash, Online" record landed
    // in the account side, and duplicate Payment records (e.g. repeated foreclosures) were counted twice (2026-11-13).
    const { getAllCollectionEvents } = require("../utils/collectionEvents");
    const modeEvents = await getAllCollectionEvents({});
    const accountFromEvents = modeEvents
      .filter((e) => String(e.paymentMode || "").trim().toUpperCase() !== "CASH")
      .reduce((sum, e) => sum + (e.totalAmount || 0), 0);
    const collectionModes = [{ _id: "account", total: accountFromEvents }];

    const [dMonthly, dDaily, dWeekly, dInterest] = await Promise.all([
      Loan.find({}, "disbursement paymentMode principalAmount"),
      DailyLoan.find({}, "disbursement paymentMode disbursementAmount"),
      WeeklyLoan.find({}, "disbursement paymentMode disbursementAmount"),
      InterestLoan.find({}, "disbursement paymentMode initialPrincipalAmount"),
    ]);

    const calcD = (loans, amtField) => {
      let c = 0; let a = 0;
      loans.forEach(l => {
        if (l.disbursement?.length > 0) {
          l.disbursement.forEach(d => {
            if (d.mode === "Cash") c += (d.amount || 0);
            else a += (d.amount || 0);
          });
        } else {
          if (l.paymentMode === "Cash") c += (l[amtField] || 0);
          else a += (l[amtField] || 0);
        }
      });
      return { c, a };
    };

    const mD = calcD(dMonthly, "principalAmount");
    const dD = calcD(dDaily, "disbursementAmount");
    const wD = calcD(dWeekly, "disbursementAmount");
    const iD = calcD(dInterest, "initialPrincipalAmount");

    const collByMode = { cash: 0, account: 0 };
    collectionModes.forEach(m => {
      if (m._id === "account") collByMode.account = Math.round(m.total);
      else collByMode.cash += Math.round(m.total);
    });

    paymentModeStats = {
      disbursement: {
        cash: Math.round(mD.c + dD.c + wD.c + iD.c),
        account: Math.round(mD.a + dD.a + wD.a + iD.a),
        total: totalLoanAmount
      },
      collection: {
        cash: Math.max(0, totalCollectedAmount - collByMode.account),
        account: collByMode.account,
        total: totalCollectedAmount
      }
    };
  }

  // Pending breakdown per type
  const [vPend, wPend, dPend, iPend] = pendingMetricsArr || [[], [], [], []];
  const pendingBreakdown = {
    monthly: {
      loans: vPend[0]?.loanCount?.[0]?.count || 0,
      emis: vPend[0]?.emiCount?.[0]?.count || 0,
      amount: Math.round(vPend[0]?.amountSum?.[0]?.total || 0),
    },
    weekly: {
      loans: wPend[0]?.loanCount?.[0]?.count || 0,
      emis: wPend[0]?.emiCount?.[0]?.count || 0,
      amount: Math.round(wPend[0]?.amountSum?.[0]?.total || 0),
    },
    daily: {
      loans: dPend[0]?.loanCount?.[0]?.count || 0,
      emis: dPend[0]?.emiCount?.[0]?.count || 0,
      amount: Math.round(dPend[0]?.amountSum?.[0]?.total || 0),
    },
    interest: {
      loans: iPend[0]?.loanCount?.[0]?.count || 0,
      emis: iPend[0]?.emiCount?.[0]?.count || 0,
      amount: Math.round(iPend[0]?.amountSum?.[0]?.total || 0),
    },
  };
  const totalPendingLoans = pendingBreakdown.monthly.loans + pendingBreakdown.weekly.loans + pendingBreakdown.daily.loans + pendingBreakdown.interest.loans;
  const totalPendingEmis = pendingBreakdown.monthly.emis + pendingBreakdown.weekly.emis + pendingBreakdown.daily.emis + pendingBreakdown.interest.emis;
  const totalPendingAmount = pendingBreakdown.monthly.amount + pendingBreakdown.weekly.amount + pendingBreakdown.daily.amount + pendingBreakdown.interest.amount;

  // Future expected income breakdown
  const [futVehicleArr, futWeeklyArr, futDailyArr, futInterestEmiArr, futInterestPrinArr] = futureIncomeData || [[], [], [], [], []];
  const futureMonthly = Math.round(getAggSum(futVehicleArr));
  const futureWeekly = Math.round(getAggSum(futWeeklyArr));
  const futureDaily = Math.round(getAggSum(futDailyArr));
  const futureInterestEmi = Math.round(getAggSum(futInterestEmiArr));
  const futureInterestPrincipal = Math.round(getAggSum(futInterestPrinArr));
  const futureInterest = futureInterestEmi + futureInterestPrincipal;
  const totalFutureIncome = futureMonthly + futureWeekly + futureDaily + futureInterest;

  // Active loan disbursement breakdown
  const [actMonthlyArr, actWeeklyArr, actDailyArr, actInterestArr] = activeDisbursements || [[], [], [], []];
  const activeDisbursedMonthly = Math.round(actMonthlyArr[0]?.total || 0);
  const activeDisbursedWeekly = Math.round(actWeeklyArr[0]?.total || 0);
  const activeDisbursedDaily = Math.round(actDailyArr[0]?.total || 0);
  const activeDisbursedInterest = Math.round(actInterestArr[0]?.total || 0);
  const totalActiveDisbursed = activeDisbursedMonthly + activeDisbursedWeekly + activeDisbursedDaily + activeDisbursedInterest;

  // Total loans given
  const [totalMonthly, totalDaily, totalWeekly, totalInterest] = totalLoanCounts || [0, 0, 0, 0];
  const totalLoansGiven = totalMonthly + totalDaily + totalWeekly + totalInterest;

  // Monthly EMI expected from active loans
  const [emiVehicle, emiWeekly, emiDaily, emiInterest] = monthlyEmiExpected || [[], [], [], []];
  const monthlyEmiVehicle = Math.round(emiVehicle[0]?.total || 0);
  const monthlyEmiWeeklyVal = Math.round((emiWeekly[0]?.total || 0) * 4); // weekly amount × 4 = monthly equivalent
  const monthlyEmiDailyVal = Math.round((emiDaily[0]?.total || 0) * 30); // daily amount * 30 = monthly equivalent
  const monthlyEmiInterestVal = Math.round(emiInterest[0]?.total || 0);
  const totalMonthlyEmiExpected = monthlyEmiVehicle + monthlyEmiWeeklyVal + monthlyEmiDailyVal + monthlyEmiInterestVal;

  const duration = (performance.now() - startTotal).toFixed(2);

  const statsResponse = {
    cards: {
      totalLoanAmount,
      totalCollectedAmount,
      disbursementBreakdown: {
        monthly: monthlyDisbursed,
        daily: dailyDisbursed,
        weekly: weeklyDisbursed,
        interest: interestDisbursed
      },
      collectedBreakdown: {
        monthly: monthlyCollected,
        daily: dailyCollected,
        weekly: weeklyCollected,
        interest: interestCollected
      },
      ...(paymentModeStats ? { paymentModeStats } : {}),
      pendingLoansCount: totalPendingLoans,
      pendingEmisCount: totalPendingEmis,
      totalPendingAmount,
      pendingBreakdown,
      activeLoansCount,
      closedLoansCount,
      totalLoansGiven,
      futureIncome: {
        monthly: futureMonthly,
        weekly: futureWeekly,
        daily: futureDaily,
        interest: futureInterest,
        interestEmi: futureInterestEmi,
        interestPrincipal: futureInterestPrincipal,
        total: totalFutureIncome,
      },
      activeDisbursed: {
        monthly: activeDisbursedMonthly,
        weekly: activeDisbursedWeekly,
        daily: activeDisbursedDaily,
        interest: activeDisbursedInterest,
        total: totalActiveDisbursed,
      },
      totalLoansBreakdown: {
        monthly: totalMonthly,
        daily: totalDaily,
        weekly: totalWeekly,
        interest: totalInterest,
      },
      activeByType: {
        monthly: getCount(loanMetrics, "active"),
        daily: getCount(dailyMetrics, "active"),
        weekly: getCount(weeklyMetrics, "active"),
        interest: getCount(interestMetrics, "active"),
      },
      closedByType: {
        monthly: getCount(loanMetrics, "closed"),
        daily: getCount(dailyMetrics, "closed"),
        weekly: getCount(weeklyMetrics, "closed"),
        interest: getCount(interestMetrics, "closed"),
      },
      totalMonthlyEmiExpected,
      monthlyEmiBreakdown: {
        monthly: monthlyEmiVehicle,
        weekly: monthlyEmiWeeklyVal,
        daily: monthlyEmiDailyVal,
        interest: monthlyEmiInterestVal,
      },
      totalExpenses,
      userCounts: userData,
    },
    performance: { totalTime: `${duration}ms` },
  };

  sendResponse(res, 200, "success", "Analytics stats fetched successfully", null, statsResponse);
});

// Payment Mode Analysis card ("Check" button). Runs the very same stats
// calculation as the page's main call with the payment-mode part switched on,
// so the numbers can never differ from what the Excel report shows.
const getPaymentModeStats = asyncHandler(async (req, res, next) => {
  const data = await invokeInternal(getAnalyticsStats, { query: { paymentMode: "1" } });
  sendResponse(res, 200, "success", "Payment mode stats fetched successfully", null, data.cards.paymentModeStats);
});

// Shared data-gathering logic for the "Consolidated Report" — used by both
// the manual Export button (exportAllData) and the automated daily email
// (reportController.js), so both always produce identical data.
const getConsolidatedReportData = async () => {
  const InterestEMI = require("../models/InterestEMI");
  const User = require("../models/User");

  const [
    monthlyLoans,
    dailyLoans,
    weeklyLoans,
    interestLoans,
    expenses,
    allEmis,
    allInterestEmis,
    allUsers,
  ] = await Promise.all([
    Loan.find().sort({ createdAt: -1 }).lean(),
    DailyLoan.find().sort({ createdAt: -1 }).lean(),
    WeeklyLoan.find().sort({ createdAt: -1 }).lean(),
    InterestLoan.find().sort({ createdAt: -1 }).lean(),
    Expense.find().sort({ date: -1 }).lean(),
    EMI.find().sort({ loanNumber: 1, emiNumber: 1 }).lean(),
    InterestEMI.find().sort({ loanNumber: 1, emiNumber: 1 }).lean(),
    User.find().lean(),
  ]);

  const userNameById = {};
  allUsers.forEach((u) => (userNameById[u._id.toString()] = u.name));

  // Vehicle loans' "Total Collected" used to read from the Payment
  // collection - rebuilt 2026-08-06 to read EMI/Loan data directly (see
  // utils/collectionEvents.js), same fix as the Collections page.
  const { getAllCollectionEvents } = require("../utils/collectionEvents");
  const collectionEventsForExport = await getAllCollectionEvents({});
  const collectedByLoanId = {};
  collectionEventsForExport.forEach((e) => {
    if (e.loanModel !== "Loan") return;
    const key = String(e.loanId);
    collectedByLoanId[key] = (collectedByLoanId[key] || 0) + (e.totalAmount || 0);
  });

  const vehicleEmis = allEmis.filter((e) => e.loanModel === "Loan");
  const weeklyEmis = allEmis.filter((e) => e.loanModel === "WeeklyLoan");
  const dailyEmis = allEmis.filter((e) => e.loanModel === "DailyLoan");
  const groupByLoanId = (arr) => {
    const map = {};
    arr.forEach((e) => {
      const k = String(e.loanId);
      (map[k] = map[k] || []).push(e);
    });
    return map;
  };
  const weeklyEmisByLoan = groupByLoanId(weeklyEmis);
  const dailyEmisByLoan = groupByLoanId(dailyEmis);

  // A loan's real, non-cosmetic paid count: closedWithoutPayment EMIs are
  // bulk-marked "Paid" only to tidy up the schedule display after a
  // foreclosure/vehicle-sale (see EMI.js) - no cash actually came in for
  // them, same exclusion rule the profit calculation already uses. Without
  // this, a foreclosed loan's export showed every EMI as "paid" (reported
  // by Karthik 2026-10-01). Export-only fix - the live app's own displays
  // and the closedWithoutPayment marking logic itself are untouched.
  const genuinePaidCount = (emis) => emis.filter((e) => e.status === "Paid" && !e.closedWithoutPayment).length;

  // Enhance monthly loans with computed fields from EMI records
  // (All EMIs are already loaded above, so group them in memory instead of
  // running one database query per loan.)
  const vehicleEmisByLoan = groupByLoanId(vehicleEmis);
  const enhancedMonthly = monthlyLoans.map((loan) => {
    const emis = vehicleEmisByLoan[String(loan._id)] || [];
    const paidEmis = genuinePaidCount(emis);
    const unpaidEmis = emis.filter(e => e.status !== "Paid");
    const remainingTenure = unpaidEmis.length;
    const nextEmi = unpaidEmis.sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate))[0];
    const nextEmiDueDate = nextEmi ? nextEmi.dueDate : null;

    // Remaining principal - the same live calculation the loan's own edit
    // page uses (loanController.js getLoanById/getLoanByLoanNumber), NOT
    // the raw loan.remainingPrincipal DB field - that field is only ever
    // populated for foreclosure-detail display and defaults to 0 for every
    // ordinary loan, which is why the export always showed 0 (reported by
    // Karthik 2026-10-01). Duplicated here deliberately rather than shared,
    // so the live webapp calculation itself is never touched by this fix.
    let remainingTenureCount = 0;
    if (emis.length > 0) {
      emis.forEach((emi) => {
        const emiAmount = parseFloat(emi.emiAmount) || 0;
        const amountPaid = parseFloat(emi.amountPaid) || 0;
        if (emiAmount > 0) {
          let remainingPortion = (emiAmount - amountPaid) / emiAmount;
          if (remainingPortion < 0) remainingPortion = 0;
          remainingTenureCount += remainingPortion;
        }
      });
    } else {
      remainingTenureCount = loan.tenureMonths || 0;
    }
    const principalPerMonth = (loan.principalAmount || 0) / (loan.tenureMonths || 1);
    const remainingPrincipalAmount =
      loan.status?.toLowerCase() === "closed" && loan.foreclosureAmount
        ? 0
        : Math.ceil(remainingTenureCount * principalPerMonth);

    // Total collected - EMI payments + OD + foreclosure + vehicle sale
    // (collectedByLoanId) plus the processing fee, matching exactly what
    // the loan's own edit page shows (LoanForm.jsx "Total Collected
    // Amount"). collectedByLoanId alone deliberately excludes the fee,
    // same as the Collections tab - this export is the one place that
    // needs the fee added back in to match the per-loan page Karthik
    // checks against (reported 2026-10-01).
    const totalCollected = (collectedByLoanId[String(loan._id)] || 0) + (loan.processingFee || 0);

    // Client response
    const clientResponse = loan.status?.clientResponse || loan.clientResponse || "";

    return {
      ...loan,
      paidEmisCount: paidEmis,
      remainingTenure,
      nextEmiDueDate,
      totalCollected,
      clientResponse,
      remainingPrincipalAmount,
    };
  });

  // Enhance weekly/daily loans with client response field + the same
  // genuine (non-cosmetic) paid EMI count as monthly loans above.
  const enhancedWeekly = weeklyLoans.map(loan => ({
    ...loan,
    clientResponse: loan.status?.clientResponse || loan.clientResponse || "",
    genuinePaidEmis: genuinePaidCount(weeklyEmisByLoan[String(loan._id)] || []),
  }));

  const enhancedDaily = dailyLoans.map(loan => ({
    ...loan,
    clientResponse: loan.status?.clientResponse || loan.clientResponse || "",
    genuinePaidEmis: genuinePaidCount(dailyEmisByLoan[String(loan._id)] || []),
  }));

  // Enhance interest loans with total collected
  const interestEmisByLoan = {};
  allInterestEmis.forEach((e) => {
    const k = String(e.interestLoanId);
    (interestEmisByLoan[k] = interestEmisByLoan[k] || []).push(e);
  });
  const enhancedInterest = interestLoans.map((loan) => {
    const emis = interestEmisByLoan[String(loan._id)] || [];
    const interestPaid = emis.reduce((s, e) => {
      return s + (e.paymentHistory || []).reduce((ps, p) => ps + (p.amount || 0), 0);
    }, 0);
    // Principal repaid (e.g. a loan closed out via a lump-sum principal
    // payment) was missing here, same gap as the main analytics cards.
    const principalPaid = (loan.principalPayments || []).reduce((ps, p) => ps + (parseFloat(p.amount) || 0), 0);
    const totalCollected = interestPaid + principalPaid + (loan.processingFee || 0);
    const clientResponse = loan.status?.clientResponse || loan.clientResponse || "";
    return { ...loan, totalCollected, clientResponse };
  });

  // Analytics Summary — mirrors the Analytics page's cards (minus graphs) for
  // the exported report, reusing getAnalyticsStats/getProfitStats directly so
  // this can never drift from what the Analytics page itself shows.
  const profitIntervals = ["all", "weekly", "monthly", "3months", "6months", "yearly"];
  const [cardsData, ...profitResults] = await Promise.all([
    invokeInternal(getAnalyticsStats, { query: { paymentMode: "1" } }),
    ...profitIntervals.map((interval) => invokeInternal(getProfitStats, { query: { interval } })),
  ]);
  const profitByInterval = {};
  profitIntervals.forEach((interval, i) => {
    profitByInterval[interval] = profitResults[i];
  });

  const analyticsSummary = {
    cards: cardsData.cards,
    profitByInterval,
    expectedNextMonth: profitByInterval.all.expectedNextMonth,
  };

  return {
    monthlyLoans: enhancedMonthly,
    dailyLoans: enhancedDaily,
    weeklyLoans: enhancedWeekly,
    interestLoans: enhancedInterest,
    expenses,
    analyticsSummary,
    vehicleEmis,
    weeklyEmis,
    dailyEmis,
    interestEmis: allInterestEmis,
    userNameById,
  };
};

// The rest of what the Analytics page shows (Vehicle Status, Collection
// Efficiency, growth trend, expenses by month, Simple Stats, Return on
// Investment, Company Valuation, Book Growth, Partners), gathered for the
// "Analytics Summary" sheet of the emailed daily report ONLY (the manual Export
// button does not use it). Each piece reuses the card's own handler, so the
// numbers can never drift from what the page shows. Every piece is isolated:
// if one fails it is listed in `errors` and the rest (and the backup email
// itself) still go out.
const getAnalyticsSnapshotExtras = async () => {
  const extras = { errors: [] };
  const run = async (key, fn) => {
    try {
      extras[key] = await fn();
    } catch (err) {
      console.error(`Analytics snapshot: "${key}" failed:`, err.message);
      extras.errors.push(key);
      extras[key] = null;
    }
  };

  const [cy, cm] = getTodayIST().split("-").map(Number);
  const prevMonth = cm === 1 ? { year: cy - 1, month: 12 } : { year: cy, month: cm - 1 };

  // Light pieces together
  await Promise.all([
    run("collectionEfficiency", async () => {
      const [current, previous] = await Promise.all([
        invokeInternal(getMonthlyCollectionSummary, { query: { year: cy, month: cm } }),
        invokeInternal(getMonthlyCollectionSummary, { query: prevMonth }),
      ]);
      return { current, previous };
    }),
    run("trend", () => invokeInternal(getTrendStats, { query: { interval: "all" } })),
    run("expenseTrend", () => invokeInternal(getExpenseTrend, { query: { interval: "all" } })),
  ]);

  // Heavy pieces (each walks every loan) one after another, so the free-tier
  // server never holds several full copies of the loan book in memory at once
  await run("roi", () => invokeInternal(getBusinessROI, { query: {} }));
  await run("valuation", () => invokeInternal(getCompanyValuation, { query: {} }));
  await run("partners", () => invokeInternal(getPartners, { query: {} }));
  await run("bookGrowth", () => invokeInternal(getBookGrowth, { query: { interval: "all" } }));

  return extras;
};

const exportAllData = asyncHandler(async (req, res, next) => {
  const data = await getConsolidatedReportData();
  sendResponse(res, 200, "success", "Export data fetched successfully", null, data);
});

// JS equivalent of Mongo's $dateToString for the groupFormat patterns used
// below - deliberately UTC (no +05:30 offset) to match the existing
// Disbursements $dateToString calls in this function, which also default
// to UTC.
const formatDateUTC = (date, groupFormat) => {
  const Y = date.getUTCFullYear();
  const M = String(date.getUTCMonth() + 1).padStart(2, "0");
  const D = String(date.getUTCDate()).padStart(2, "0");
  const H = String(date.getUTCHours()).padStart(2, "0");
  if (groupFormat === "%Y-%m-%d %H:00") return `${Y}-${M}-${D} ${H}:00`;
  if (groupFormat === "%Y-%m-%d") return `${Y}-${M}-${D}`;
  return `${Y}-${M}`;
};

const getTrendStats = asyncHandler(async (req, res, next) => {
  try {
    const { range = "max", interval = "all", startDate: customStart, endDate: customEnd } = req.query;

    const now = normalizeToEndOfDay(new Date());
    let startDate = normalizeToMidnight(new Date());
    let endDate = new Date(now);

    // IST calendar Y/M/D of "today" - used below for month/year-relative
    // offsets. Native setMonth()/setFullYear() read+write date components in
    // the server process's OWN local timezone (UTC on Render), which can be
    // a different calendar day than IST for the same instant near month
    // boundaries, silently producing an off-by-one-month/year result. Doing
    // the arithmetic on IST's own Y/M/D numbers avoids that.
    const [istY, istM, istD] = getTodayIST().split("-").map(Number);

    let groupFormat = "%Y-%m"; // Default Monthly

    // Handle User's specific Filter Logic
    if (interval === "daily") {
      // "show today only" - startDate is already IST midnight of today
      groupFormat = "%Y-%m-%d %H:00"; // Hourly view for today
    } else if (interval === "weekly") {
      // "7 days trends" - pure day-count subtraction (no DST in India, so
      // 7*24h always lands on the same IST wall-clock time 7 days earlier)
      startDate = new Date(startDate.getTime() - 7 * 24 * 60 * 60 * 1000);
      groupFormat = "%Y-%m-%d";
    } else if (interval === "monthly") {
      // "past month trend only"
      startDate = normalizeToMidnight(new Date(Date.UTC(istY, istM - 1 - 1, istD)));
      groupFormat = "%Y-%m-%d";
    } else if (interval === "yearly") {
      // "same for year also"
      startDate = normalizeToMidnight(new Date(Date.UTC(istY - 1, istM - 1, istD)));
      groupFormat = "%Y-%m";
    } else if (interval === "custom" && customStart && customEnd) {
      startDate = normalizeToMidnight(new Date(customStart));
      endDate = normalizeToEndOfDay(new Date(customEnd));
      // Decide group format based on duration
      const diffDays = (endDate - startDate) / (1000 * 60 * 60 * 24);
      if (diffDays <= 2) groupFormat = "%Y-%m-%d %H:00";
      else if (diffDays <= 60) groupFormat = "%Y-%m-%d";
      else groupFormat = "%Y-%m";
    } else {
      // Default / Max view
      startDate = new Date(0); // All time
      groupFormat = "%Y-%m";
    }

    // 1. Collections - reads EMI/Loan data directly (utils/collectionEvents.js)
    // instead of the Payment collection, same rebuild as Collections page.
    // Bucketing intentionally uses UTC (no +05:30 offset) via formatDateUTC
    // to match the Disbursements $dateToString calls below, which also
    // don't specify a timezone - keeping both sides on the same clock so
    // the two lines on the trend chart stay aligned to the same buckets.
    const { getAllCollectionEvents } = require("../utils/collectionEvents");
    const allCollectionEvents = await getAllCollectionEvents({});
    const collectionMap = {};
    allCollectionEvents.forEach((e) => {
      const d = new Date(e.date);
      if (d < startDate || d > endDate) return;
      const key = formatDateUTC(d, groupFormat);
      collectionMap[key] = (collectionMap[key] || 0) + (e.totalAmount || 0);
    });

    // 1b. Processing fees. The "Total Collected" card counts every loan's
    // processing fee as collected, but the collection events above (same source
    // as the Collections page) deliberately leave it out - so the green line used
    // to end exactly the fees' total short of the card (Rs 8,29,050 on 2026-10-17).
    // Each fee is counted here on the loan's own disbursement date (the same date
    // fields, and so the same bucket, as that loan's disbursement below) so the
    // graph ends at the card's figure. Interest loans carry no processing fee.
    const addFees = async (Model, dateFields) => {
      const rows = await Model.find({ processingFee: { $gt: 0 } })
        .select("processingFee createdAt " + dateFields.join(" "))
        .lean();
      rows.forEach((row) => {
        const when = dateFields.map((f) => row[f]).find(Boolean) || row.createdAt;
        const d = new Date(when);
        if (!when || isNaN(d) || d < startDate || d > endDate) return;
        const key = formatDateUTC(d, groupFormat);
        collectionMap[key] = (collectionMap[key] || 0) + (row.processingFee || 0);
      });
    };
    await Promise.all([
      addFees(Loan, ["dateLoanDisbursed", "emiStartDate"]),
      addFees(WeeklyLoan, ["dateLoanDisbursed", "startDate"]),
      addFees(DailyLoan, ["dateLoanDisbursed", "startDate"]),
    ]);

    // 2. Disbursements
    const aggregateModelDisbursements = async (Model, amountField, dateFields) => {
      return Model.aggregate([
        {
          $project: {
            disbursements: {
              $cond: {
                if: { $and: [{ $isArray: "$disbursement" }, { $gt: [{ $size: "$disbursement" }, 0] }] },
                then: "$disbursement",
                else: [{ amount: { $ifNull: [`$${amountField}`, 0] }, date: { $ifNull: [...dateFields.map(f => `$${f}`), "$createdAt"] } }]
              }
            }
          }
        },
        { $unwind: "$disbursements" },
        { $match: { "disbursements.date": { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: { $dateToString: { format: groupFormat, date: "$disbursements.date" } },
            total: { $sum: "$disbursements.amount" }
          }
        }
      ]);
    };

    const disResults = await Promise.all([
      aggregateModelDisbursements(Loan, "principalAmount", ["dateLoanDisbursed", "emiStartDate"]),
      aggregateModelDisbursements(DailyLoan, "disbursementAmount", ["dateLoanDisbursed", "startDate"]),
      aggregateModelDisbursements(WeeklyLoan, "disbursementAmount", ["dateLoanDisbursed", "startDate"]),
      aggregateModelDisbursements(InterestLoan, "initialPrincipalAmount", ["startDate"]),
    ]);

    const disbursementMap = {};
    disResults.flat().forEach(item => {
      if (item._id) disbursementMap[item._id] = (disbursementMap[item._id] || 0) + item.total;
    });

    let allDates = [...new Set([...Object.keys(disbursementMap), ...Object.keys(collectionMap)])].sort();

    // 3. Profit per bucket (same definition as the Profit Overview card) - for the
    // profit line on the Total Growth Trend chart. A bucket that has profit but no
    // disbursement/collection (practically never) is folded into the next existing
    // point so the chart's points stay exactly what they were and the running
    // profit still ends at the true total.
    const profitMap = await profitTrendMap(startDate, endDate, groupFormat);
    const profitByPoint = {};
    Object.keys(profitMap).forEach((key) => {
      const target = allDates.includes(key) ? key : (allDates.find((d) => d >= key) || allDates[allDates.length - 1]);
      if (target !== undefined) profitByPoint[target] = (profitByPoint[target] || 0) + profitMap[key];
    });

    const trendData = [];
    let runningDisbursement = 0;
    let runningCollection = 0;
    let runningProfit = 0;

    // For today view or very short ranges, we might have few points.
    allDates.forEach(date => {
      const dVal = Math.round(disbursementMap[date] || 0);
      const cVal = Math.round(collectionMap[date] || 0);
      const pVal = Math.round(profitByPoint[date] || 0);
      runningDisbursement += dVal;
      runningCollection += cVal;
      runningProfit += pVal;

      trendData.push({
        date,
        disbursement: dVal,
        collection: cVal,
        profit: pVal,
        cumulativeDisbursement: runningDisbursement,
        cumulativeCollection: runningCollection,
        cumulativeProfit: runningProfit
      });
    });

    sendResponse(res, 200, "success", "Trend stats fetched successfully", null, trendData);
  } catch (error) {
    console.error("Error in getTrendStats:", error);
    next(error);
  }
});

// Converts a requested interval into a concrete date range + a Mongo
// $dateToString format for bucketing trend data. Mirrors the same
// interval semantics used by getTrendStats, extended with 3-month and
// 6-month options for the profit dashboard's dropdown.
const getProfitDateRange = (interval, customStart, customEnd) => {
  const now = normalizeToEndOfDay(new Date());
  let startDate = normalizeToMidnight(new Date());
  let endDate = new Date(now);
  let groupFormat = "%Y-%m";

  // See the matching comment in getTrendStats above - native
  // setMonth()/setFullYear() are server-local-timezone-dependent, so
  // month/year offsets are computed from IST's own Y/M/D instead.
  const [istY, istM, istD] = getTodayIST().split("-").map(Number);

  if (interval === "weekly") {
    startDate = new Date(startDate.getTime() - 7 * 24 * 60 * 60 * 1000);
    groupFormat = "%Y-%m-%d";
  } else if (interval === "monthly") {
    startDate = new Date(startDate.getTime() - 30 * 24 * 60 * 60 * 1000);
    groupFormat = "%Y-%m-%d";
  } else if (interval === "3months") {
    startDate = normalizeToMidnight(new Date(Date.UTC(istY, istM - 1 - 3, istD)));
    groupFormat = "%Y-%m-%d";
  } else if (interval === "6months") {
    startDate = normalizeToMidnight(new Date(Date.UTC(istY, istM - 1 - 6, istD)));
    groupFormat = "%Y-%m";
  } else if (interval === "yearly") {
    startDate = normalizeToMidnight(new Date(Date.UTC(istY - 1, istM - 1, istD)));
    groupFormat = "%Y-%m";
  } else if (interval === "thismonth") {
    // 1st of the current IST calendar month up to now (the Profit card's "This Month" - same as picking
    // that range by hand with Custom Range)
    startDate = normalizeToMidnight(new Date(Date.UTC(istY, istM - 1, 1)));
    groupFormat = "%Y-%m-%d";
  } else if (interval === "today") {
    // Today only (IST day) - startDate / endDate above are already today's start and end
    groupFormat = "%Y-%m-%d";
  } else if (interval === "custom" && customStart && customEnd) {
    startDate = normalizeToMidnight(new Date(customStart));
    endDate = normalizeToEndOfDay(new Date(customEnd));
    const diffDays = (endDate - startDate) / (1000 * 60 * 60 * 24);
    groupFormat = diffDays <= 60 ? "%Y-%m-%d" : "%Y-%m";
  } else {
    // "all" / default
    startDate = new Date(0);
    groupFormat = "%Y-%m";
  }

  return { startDate, endDate, groupFormat };
};

const sumTotal = (aggResult) => (aggResult[0] && aggResult[0].total) || 0;

const interestPortionExpr = {
  $multiply: [
    { $ifNull: ["$loan.principalAmount", 0] },
    { $divide: [{ $ifNull: ["$loan.annualInterestRate", 0] }, 100] },
  ],
};

// Vehicle sale gain / loss, recognised on the sale date: what the vehicle fetched
// minus the principal still unpaid on that loan at the sale (positive = gain,
// negative = loss). Karthik's rule (2026-11-04): once a vehicle is sold nothing
// stays "remaining", and the gap between the sale price and the balance is the
// outcome. Principal repaid so far = each genuinely-paid EMI's principal share,
// pro rata to what was actually paid (capped at one full EMI). Bulk-closed
// leftover EMIs (closedWithoutPayment) never count as repaid. The sale amount
// is soldDetails.totalAmount (falling back to sellAmount) - the same figure
// Total Collected and the loan ROI use.
const vehicleSaleGainPipeline = (startDate, endDate, groupId) => [
  { $match: { seizedStatus: "Sold", "soldDetails.soldDate": { $gte: startDate, $lte: endDate } } },
  {
    $lookup: {
      from: "emis",
      let: { loanId: "$_id" },
      pipeline: [
        { $match: { $expr: { $and: [{ $eq: ["$loanId", "$$loanId"] }, { $eq: ["$loanModel", "Loan"] }] }, amountPaid: { $gt: 0 }, closedWithoutPayment: { $ne: true } } },
        { $project: { amountPaid: 1, emiAmount: 1 } },
      ],
      as: "paidEmis",
    },
  },
  {
    $addFields: {
      principalRepaid: {
        $sum: {
          $map: {
            input: "$paidEmis",
            as: "e",
            in: {
              $multiply: [
                { $cond: [{ $gt: ["$$e.emiAmount", 0] }, { $min: [1, { $divide: ["$$e.amountPaid", "$$e.emiAmount"] }] }, 0] },
                { $divide: [{ $ifNull: ["$principalAmount", 0] }, { $max: [{ $ifNull: ["$tenureMonths", 1] }, 1] }] },
              ],
            },
          },
        },
      },
    },
  },
  {
    $addFields: {
      saleGain: {
        $subtract: [
          { $ifNull: ["$soldDetails.totalAmount", "$soldDetails.sellAmount", 0] },
          { $subtract: [{ $ifNull: ["$principalAmount", 0] }, "$principalRepaid"] },
        ],
      },
    },
  },
  { $group: { _id: groupId, total: { $sum: "$saleGain" } } },
];

// Profit per date bucket (the 10 profit components, bucketed by `groupFormat`).
// Shared by getProfitStats (Profit Trend chart) and getTrendStats (the profit
// line on the Total Growth Trend chart) so both always use the identical profit
// definition. Returns { "2026-09": 475000, ... }.
const profitTrendMap = async (startDate, endDate, groupFormat) => {
  const [
    vehicleEmiInterestTrend,
    vehicleProcessingFeeTrend,
    vehicleForeclosureTrend,
    vehicleOverdueTrend,
    weeklyProcessingFeeTrend,
    dailyProcessingFeeTrend,
    weeklyForeclosureTrend,
    dailyForeclosureTrend,
    interestEmiProfitTrend,
    vehicleSaleGainTrend,
  ] = await Promise.all([
    EMI.aggregate([
      { $match: { loanModel: "Loan", status: "Paid", closedWithoutPayment: { $ne: true }, paymentDate: { $gte: startDate, $lte: endDate } } },
      { $lookup: { from: "loans", localField: "loanId", foreignField: "_id", as: "loan" } },
      { $unwind: "$loan" },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$paymentDate" } }, total: { $sum: interestPortionExpr } } },
    ]),
    Loan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$dateLoanDisbursed" } }, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    Loan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      {
        $group: {
          _id: { $dateToString: { format: groupFormat, date: "$foreclosureDate" } },
          total: {
            $sum: {
              $add: [
                { $ifNull: ["$foreclosureChargeAmount", 0] },
                { $ifNull: ["$miscellaneousFee", 0] },
                { $ifNull: ["$odAmount", 0] },
              ],
            },
          },
        },
      },
    ]),
    EMI.aggregate([
      { $match: { loanModel: "Loan" } },
      { $unwind: "$overdue" },
      { $match: { "overdue.date": { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$overdue.date" } }, total: { $sum: "$overdue.amount" } } },
    ]),
    WeeklyLoan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$dateLoanDisbursed" } }, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    DailyLoan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$dateLoanDisbursed" } }, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    WeeklyLoan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$foreclosureDate" } }, total: { $sum: { $add: [{ $ifNull: ["$foreclosureChargeAmount", 0] }, { $ifNull: ["$miscellaneousFee", 0] }] } } } },
    ]),
    DailyLoan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$foreclosureDate" } }, total: { $sum: { $add: [{ $ifNull: ["$foreclosureChargeAmount", 0] }, { $ifNull: ["$miscellaneousFee", 0] }] } } } },
    ]),
    InterestEMI.aggregate([
      { $match: { status: "Paid", paymentDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: { $dateToString: { format: groupFormat, date: "$paymentDate" } }, total: { $sum: "$interestAmount" } } },
    ]),
    Loan.aggregate(vehicleSaleGainPipeline(startDate, endDate, { $dateToString: { format: groupFormat, date: "$soldDetails.soldDate" } })),
  ]);

  const trendMap = {};
  [
    vehicleEmiInterestTrend,
    vehicleProcessingFeeTrend,
    vehicleForeclosureTrend,
    vehicleOverdueTrend,
    weeklyProcessingFeeTrend,
    dailyProcessingFeeTrend,
    weeklyForeclosureTrend,
    dailyForeclosureTrend,
    interestEmiProfitTrend,
    vehicleSaleGainTrend,
  ].forEach((resultSet) => {
    resultSet.forEach((item) => {
      if (!item._id) return;
      trendMap[item._id] = (trendMap[item._id] || 0) + item.total;
    });
  });
  return trendMap;
};

const getProfitStats = asyncHandler(async (req, res, next) => {
  const { interval = "all", startDate: customStart, endDate: customEnd } = req.query;
  const { startDate, endDate, groupFormat } = getProfitDateRange(interval, customStart, customEnd);

  const trendMapPromise = profitTrendMap(startDate, endDate, groupFormat);

  const [
    // ---- Range totals (for the Total Profit card + breakdown table) ----
    vehicleEmiInterest,
    vehicleProcessingFee,
    vehicleForeclosure,
    vehicleOverdue,
    weeklyProcessingFee,
    dailyProcessingFee,
    weeklyForeclosure,
    dailyForeclosure,
    interestEmiProfit,
    vehicleSaleGain,

    // ---- Expected profit next month (range-independent) ----
    expectedVehicle,
    expectedInterestAgg,
  ] = await Promise.all([
    // Vehicle EMI interest portion of fully-paid EMIs. Excludes EMIs that
    // were bulk-closed (not genuinely paid) when a loan was foreclosed or
    // its vehicle sold - those would otherwise count months of interest
    // that were never actually collected in cash.
    EMI.aggregate([
      { $match: { loanModel: "Loan", status: "Paid", closedWithoutPayment: { $ne: true }, paymentDate: { $gte: startDate, $lte: endDate } } },
      { $lookup: { from: "loans", localField: "loanId", foreignField: "_id", as: "loan" } },
      { $unwind: "$loan" },
      { $group: { _id: null, total: { $sum: interestPortionExpr } } },
    ]),
    // Vehicle processing fees, recognised on disbursement date
    Loan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    // Vehicle foreclosure charge + misc fee + OD collected at foreclosure,
    // recognised on foreclosure date
    Loan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      {
        $group: {
          _id: null,
          total: {
            $sum: {
              $add: [
                { $ifNull: ["$foreclosureChargeAmount", 0] },
                { $ifNull: ["$miscellaneousFee", 0] },
                { $ifNull: ["$odAmount", 0] },
              ],
            },
          },
        },
      },
    ]),
    // Vehicle overdue amounts collected
    EMI.aggregate([
      { $match: { loanModel: "Loan" } },
      { $unwind: "$overdue" },
      { $match: { "overdue.date": { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: "$overdue.amount" } } },
    ]),
    // Weekly processing fees only
    WeeklyLoan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    // Daily processing fees only
    DailyLoan.aggregate([
      { $match: { dateLoanDisbursed: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$processingFee", 0] } } } },
    ]),
    // Weekly foreclosure charge + misc fee, recognised on foreclosure date -
    // OD deliberately excluded here too, same as Weekly/Daily's existing
    // "processing fee only" rule already excludes OD/overdue from profit.
    WeeklyLoan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: { $add: [{ $ifNull: ["$foreclosureChargeAmount", 0] }, { $ifNull: ["$miscellaneousFee", 0] }] } } } },
    ]),
    // Daily foreclosure charge + misc fee, same treatment as Weekly above
    DailyLoan.aggregate([
      { $match: { foreclosureDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: { $add: [{ $ifNull: ["$foreclosureChargeAmount", 0] }, { $ifNull: ["$miscellaneousFee", 0] }] } } } },
    ]),
    // Interest loans - full amount of fully-paid interest EMIs
    InterestEMI.aggregate([
      { $match: { status: "Paid", paymentDate: { $gte: startDate, $lte: endDate } } },
      { $group: { _id: null, total: { $sum: "$interestAmount" } } },
    ]),
    // Vehicle sale gain / loss (sale price minus the principal still unpaid), on the sale date
    Loan.aggregate(vehicleSaleGainPipeline(startDate, endDate, null)),

    // Expected profit next month - Vehicle: interest portion of every Active or For Seizing loan's EMI
    // (For Seizing counted since 2026-10-23, Karthik: the customer still owes; Seized is excluded)
    Loan.aggregate([
      { $match: { status: { $in: ["Active", "For Seizing"] } } },
      { $group: { _id: null, total: { $sum: { $multiply: ["$principalAmount", { $divide: [{ $ifNull: ["$annualInterestRate", 0] }, 100] }] } } } },
    ]),
    // Expected profit next month - Interest: earliest unpaid EMI per active interest loan
    InterestEMI.aggregate([
      { $match: { status: { $in: ["Pending", "Overdue"] } } },
      { $sort: { dueDate: 1 } },
      { $group: { _id: "$interestLoanId", nextAmount: { $first: "$interestAmount" } } },
      { $group: { _id: null, total: { $sum: "$nextAmount" } } },
    ]),
  ]);

  const breakdown = {
    monthly: Math.round(sumTotal(vehicleEmiInterest) + sumTotal(vehicleProcessingFee) + sumTotal(vehicleForeclosure) + sumTotal(vehicleOverdue) + sumTotal(vehicleSaleGain)),
    weekly: Math.round(sumTotal(weeklyProcessingFee) + sumTotal(weeklyForeclosure)),
    daily: Math.round(sumTotal(dailyProcessingFee) + sumTotal(dailyForeclosure)),
    interest: Math.round(sumTotal(interestEmiProfit)),
  };
  const totalProfit = breakdown.monthly + breakdown.weekly + breakdown.daily + breakdown.interest;

  const expectedNextMonth = {
    breakdown: {
      monthly: Math.round(sumTotal(expectedVehicle)),
      interest: Math.round(sumTotal(expectedInterestAgg)),
    },
  };
  expectedNextMonth.total = expectedNextMonth.breakdown.monthly + expectedNextMonth.breakdown.interest;

  // The date-bucketed profit (Profit Trend chart) comes from profitTrendMap above - the
  // same function the Total Growth Trend chart uses for its profit line.
  const trendMap = await trendMapPromise;

  const trend = Object.keys(trendMap)
    .sort()
    .map((date) => ({ date, profit: Math.round(trendMap[date]) }));

  sendResponse(res, 200, "success", "Profit stats fetched successfully", null, {
    totalProfit,
    breakdown,
    expectedNextMonth,
    trend,
  });
});

// Business-wide ROI (XIRR + absolute return) - on-demand only (heavy: walks
// every loan/EMI in the business), never part of the main stats calls.
// Karthik's explicit requirement (2026-08-05): start date is always the
// business's actual inception (earliest disbursement) - not adjustable.
// Only the END date (query param `endDate`, optional - default "all time"
// = now) is user-controlled, to answer "what would this have looked like
// if I checked as of [a past date]". Same methodology as the per-loan ROI
// card - see backend/utils/loanROI.js for the full write-up.
// Shared by getBusinessROI and getCompanyValuation - walks every loan
// across all 4 types and builds the combined cash-flow ledger as of a
// given date. Heavy (touches every loan/EMI), so both callers are
// on-demand-only endpoints, never part of the main stats calls.
const buildAllLoanFlowsFresh = async (asOfDate) => {
  const { vehicleLoanFlows, weeklyDailyLoanFlows, interestLoanFlows } = require("../utils/loanROI");

  const allHist = [];
  const allFuture = [];
  let allPending = 0;
  let earliestDate = null;
  const byType = {
    vehicle: { hist: [], future: [], pending: 0 },
    weekly: { hist: [], future: [], pending: 0 },
    daily: { hist: [], future: [], pending: 0 },
    interest: { hist: [], future: [], pending: 0 },
  };
  const addFlows = (type, { hist, future, pending }) => {
    allHist.push(...hist); allFuture.push(...future); allPending += pending; trackEarliest(hist);
    byType[type].hist.push(...hist); byType[type].future.push(...future); byType[type].pending += pending;
  };
  const trackEarliest = (flows) => {
    flows.forEach((f) => {
      if (!earliestDate || f.date < earliestDate) earliestDate = f.date;
    });
  };

  const [vehicleLoans, vehicleEmis, weeklyLoans, weeklyEmis, dailyLoans, dailyEmis, interestLoans, interestEmis] = await Promise.all([
    Loan.find({}).lean(),
    EMI.find({ loanModel: "Loan" }).lean(),
    WeeklyLoan.find({}).lean(),
    EMI.find({ loanModel: "WeeklyLoan" }).lean(),
    DailyLoan.find({}).lean(),
    EMI.find({ loanModel: "DailyLoan" }).lean(),
    InterestLoan.find({}).lean(),
    InterestEMI.find({}).lean(),
  ]);

  const groupBy = (arr, key) => {
    const map = {};
    arr.forEach((e) => {
      const k = String(e[key]);
      (map[k] = map[k] || []).push(e);
    });
    return map;
  };
  const vehicleEmisByLoan = groupBy(vehicleEmis, "loanId");
  const weeklyEmisByLoan = groupBy(weeklyEmis, "loanId");
  const dailyEmisByLoan = groupBy(dailyEmis, "loanId");
  const interestEmisByLoan = groupBy(interestEmis, "interestLoanId");

  for (const loan of vehicleLoans) {
    addFlows("vehicle", vehicleLoanFlows(loan, vehicleEmisByLoan[String(loan._id)] || [], asOfDate));
  }
  for (const loan of weeklyLoans) {
    addFlows("weekly", weeklyDailyLoanFlows(loan, weeklyEmisByLoan[String(loan._id)] || [], asOfDate));
  }
  for (const loan of dailyLoans) {
    addFlows("daily", weeklyDailyLoanFlows(loan, dailyEmisByLoan[String(loan._id)] || [], asOfDate));
  }
  for (const loan of interestLoans) {
    addFlows("interest", interestLoanFlows(loan, interestEmisByLoan[String(loan._id)] || [], asOfDate));
  }

  return { allHist, allFuture, allPending, earliestDate, byType };
};

// Profit Overview card, "Today" option only - tap a green per-type profit number: every item that makes it up.
// Read-only, same IST day window and same rules as getProfitStats (so the rows always add up to exactly the number
// that was tapped). type = monthly (Vehicle) | weekly | daily | interest.
const getProfitDetailsToday = asyncHandler(async (req, res, next) => {
  const ErrorHandler = require("../utils/ErrorHandler");
  const type = String(req.query.type || "");
  if (!["monthly", "weekly", "daily", "interest"].includes(type)) {
    return next(new ErrorHandler("Invalid loan type", 400));
  }
  // Normally TODAY. With ?date=YYYY-MM-DD it is that one day instead (the Profit card's Custom Range when the start
  // and end date are the same day) - same rules, same day boundaries as the card's own figure for that day.
  const dateParam = String(req.query.date || "");
  if (dateParam && (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam) || isNaN(new Date(dateParam)))) {
    return next(new ErrorHandler("Invalid date", 400));
  }
  const dayRef = dateParam ? new Date(dateParam) : new Date();
  const when = dateParam ? "that day" : "today";
  const startDate = normalizeToMidnight(dayRef);
  const endDate = normalizeToEndOfDay(dayRef);
  const inToday = { $gte: startDate, $lte: endDate };
  const rows = [];
  const loanInfo = async (Model, ids, fields) => {
    const docs = await Model.find({ _id: { $in: ids } }).select(fields).lean();
    return new Map(docs.map((d) => [String(d._id), d]));
  };

  if (type === "monthly" || type === "weekly" || type === "daily") {
    const Model = { monthly: Loan, weekly: WeeklyLoan, daily: DailyLoan }[type];

    // Processing fee on loans disbursed today
    const disbursed = await Model.find({ dateLoanDisbursed: inToday, processingFee: { $gt: 0 } }).select("loanNumber customerName processingFee").lean();
    disbursed.forEach((l) =>
      rows.push({ group: "Processing fees", loanId: String(l._id), loanNumber: l.loanNumber, customerName: l.customerName, detail: `Processing fee on the loan given ${when}`, amount: l.processingFee }),
    );

    // Foreclosure charge + misc fee (+ OD at foreclosure, Vehicle only) on loans foreclosed today
    const fore = await Model.find({ foreclosureDate: inToday }).select("loanNumber customerName foreclosureChargeAmount miscellaneousFee odAmount").lean();
    fore.forEach((l) => {
      const parts = [];
      if (l.foreclosureChargeAmount) parts.push(`charge ₹${Math.round(l.foreclosureChargeAmount).toLocaleString("en-IN")}`);
      if (l.miscellaneousFee) parts.push(`misc ₹${Math.round(l.miscellaneousFee).toLocaleString("en-IN")}`);
      if (type === "monthly" && l.odAmount) parts.push(`OD ₹${Math.round(l.odAmount).toLocaleString("en-IN")}`);
      const amount = (l.foreclosureChargeAmount || 0) + (l.miscellaneousFee || 0) + (type === "monthly" ? l.odAmount || 0 : 0);
      if (amount) rows.push({ group: "Foreclosure charges", loanId: String(l._id), loanNumber: l.loanNumber, customerName: l.customerName, detail: `Foreclosed ${when}: ${parts.join(" + ")}`, amount });
    });

    if (type === "monthly") {
      // Interest part of EMIs that became fully Paid today (not bulk-closed leftovers)
      const emis = await EMI.find({ loanModel: "Loan", status: "Paid", closedWithoutPayment: { $ne: true }, paymentDate: inToday }).select("loanId emiNumber").sort({ emiNumber: 1 }).lean();
      const loans = await loanInfo(Loan, emis.map((e) => e.loanId), "loanNumber customerName principalAmount annualInterestRate");
      emis.forEach((e) => {
        const l = loans.get(String(e.loanId));
        if (!l) return;
        const rate = l.annualInterestRate || 0;
        rows.push({
          group: `EMI interest (EMIs fully paid ${when})`,
          loanId: String(l._id),
          loanNumber: l.loanNumber,
          customerName: l.customerName,
          detail: `EMI ${e.emiNumber} · ₹${Math.round(l.principalAmount || 0).toLocaleString("en-IN")} × ${rate}%`,
          amount: (l.principalAmount || 0) * (rate / 100),
        });
      });

      // Overdue (OD) money collected today
      const odEmis = await EMI.find({ loanModel: "Loan", "overdue.date": inToday }).select("loanId emiNumber overdue").lean();
      const odLoans = await loanInfo(Loan, odEmis.map((e) => e.loanId), "loanNumber customerName");
      odEmis.forEach((e) => {
        const l = odLoans.get(String(e.loanId));
        (e.overdue || []).forEach((o) => {
          if (!l || !o.amount || !o.date || o.date < startDate || o.date > endDate) return;
          rows.push({ group: `Overdue (OD) collected ${when}`, loanId: String(l._id), loanNumber: l.loanNumber, customerName: l.customerName, detail: `EMI ${e.emiNumber} · ${o.mode || ""}`.trim(), amount: o.amount });
        });
      });

      // Vehicle sale gain / loss for vehicles sold today
      const sales = await Loan.aggregate(vehicleSaleGainPipeline(startDate, endDate, "$_id"));
      const saleLoans = await loanInfo(Loan, sales.map((s) => s._id), "loanNumber customerName");
      sales.forEach((s) => {
        const l = saleLoans.get(String(s._id));
        if (l) rows.push({ group: "Vehicle sale gain / loss", loanId: String(l._id), loanNumber: l.loanNumber, customerName: l.customerName, detail: "Sale price minus principal still unpaid", amount: s.total });
      });
    }
  } else {
    // Interest loans: the full interest of every interest EMI that became fully Paid today
    const emis = await InterestEMI.find({ status: "Paid", paymentDate: inToday }).select("interestLoanId emiNumber interestAmount").lean();
    const loans = await loanInfo(InterestLoan, emis.map((e) => e.interestLoanId), "loanNumber customerName");
    emis.forEach((e) => {
      const l = loans.get(String(e.interestLoanId));
      if (l) rows.push({ group: `Interest EMIs paid ${when}`, loanId: String(l._id), loanNumber: l.loanNumber, customerName: l.customerName, detail: `EMI ${e.emiNumber}`, amount: e.interestAmount || 0 });
    });
  }

  const order = [`EMI interest (EMIs fully paid ${when})`, "Processing fees", "Foreclosure charges", `Overdue (OD) collected ${when}`, "Vehicle sale gain / loss", `Interest EMIs paid ${when}`];
  rows.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || b.amount - a.amount);
  const total = Math.round(rows.reduce((s, r) => s + r.amount, 0));
  sendResponse(res, 200, "success", dateParam ? "Profit details fetched" : "Today's profit details fetched", null, { type, total, rows: rows.map((r) => ({ ...r, amount: Math.round(r.amount) })) });
});

// Kept for 45 seconds per "as of" day (see utils/shortCache.js) so ROI,
// Company Valuation and Partners - which all need this same ledger - don't each
// re-read the whole loan book. `cacheKey` is "now" for the live (today) view or
// the chosen end date for a historical ROI. The result is shared, so callers
// must only read it (computeROI does).
const buildAllLoanFlows = (asOfDate, cacheKey) =>
  require("../utils/shortCache").remember(`loanFlows:${cacheKey}`, () => buildAllLoanFlowsFresh(asOfDate));

const getBusinessROI = asyncHandler(async (req, res, next) => {
  const { endDate } = req.query;
  const asOfDate = endDate ? new Date(`${endDate}T23:59:59.999+05:30`) : new Date();

  const { computeROI } = require("../utils/loanROI");
  const { allHist, allFuture, allPending, earliestDate, byType } = await buildAllLoanFlows(asOfDate, endDate || "now");
  const roi = computeROI(allHist, allFuture, allPending, asOfDate);

  // Same four percentages as the combined figures, per loan type - shown as
  // small text beside each headline number on the ROI card.
  const roiByType = {};
  for (const [type, f] of Object.entries(byType)) {
    const r = computeROI(f.hist, f.future, f.pending, asOfDate);
    roiByType[type] = {
      realisticXirr: r.realisticXirr,
      liquidationXirr: r.liquidationXirr,
      absoluteReturnSoFar: r.absoluteReturnSoFar,
      absoluteReturnInclOutstanding: r.absoluteReturnInclOutstanding,
    };
  }

  sendResponse(res, 200, "success", "Business ROI calculated", null, {
    ...roi,
    byType: roiByType,
    asOfDate: asOfDate.toISOString(),
    inceptionDate: earliestDate ? earliestDate.toISOString() : null,
  });
});

// Company Valuation - on-demand only (same reason as getBusinessROI: walks
// every loan in the business). Methodology agreed with Karthik (2026-08-05,
// revised same day after a real-data test run): the business reinvests
// everything immediately, so there's no idle cash sitting outside the loan
// book at any point - which means a literal "cash on hand" residual
// (collected - disbursed - expenses) isn't meaningful on its own; it comes
// out deeply negative not because the business is in trouble, but because
// that gap is exactly the capital the founders have put in over time (no
// external debt, so there's no other source it could be).
//   Company Valuation = Outstanding Loan Book (principal + interest still
//     owed on every active loan, at full face value - same "no risk, no
//     discount" basis as the ROI card, deliberately consistent with it).
//
// "Our Investment" WAS a live residual (Disbursed + Expenses - Collected)
// until 2026-09-25. Karthik explained the business was shifting from
// actively injecting new capital to a fully self-funded model (only
// relending what gets collected) - under that shift, the live residual
// stops tracking "capital founders put in" and starts tracking "principal
// currently tied up in the book", which rises right alongside Company
// Valuation purely from recycled collections. Left unchanged, Growth
// Multiple would have mathematically decayed toward ~1x over time
// regardless of how well the business was actually compounding. Karthik
// discussed with his partners and they agreed to freeze "Our Investment"
// as a fixed constant, ₹1,55,00,000, as of 2026-09-25 - the point capital
// contributions genuinely stopped. Growth Multiple now shows how many
// times that fixed original stake has multiplied via real compounding.
// See memory growth_multiple_reassessment_pending.md for the full
// discussion this decision came out of.
//
// Cash on hand (added 2026-09-26): with Our Investment frozen, money
// collected but not yet relent (e.g. a foreclosure) left the loan book and
// was counted nowhere, so valuation dipped by the full amount collected.
// Karthik's rule: whatever is collected sits with the company as idle cash
// until lent out, and counts toward valuation either way. Using his fact
// "we put in 1.55cr in total, expenses included":
//   Cash on hand = Our Investment - (Disbursed + Expenses - Collected)
//   Company Valuation = Outstanding Loan Book + Cash on hand
// Fresh partner capital (2026-11-07): the 1.55cr became 1.65cr when Rs 10,00,000 from a 60-month credit line
// (EMI Rs 23,500) was put into the business by the partners in their existing share percentages, so stakes
// did not change. Every change to the agreed capital is kept in OUR_INVESTMENT_HISTORY (oldest first) so the
// card can always show what the figure was on which date; the LAST entry is the current Our Investment.
// To record a future change, append one entry - nothing else needs editing.
const OUR_INVESTMENT_HISTORY = [
  { date: "2026-09-25", amount: 15500000, note: "Agreed by the partners - capital contributions stopped" },
  { date: "2026-11-07", amount: 16500000, note: "Rs 10,00,000 added from the 60-month credit line, in the partners' existing share percentages" },
];
const OUR_INVESTMENT_FROZEN_AMOUNT = OUR_INVESTMENT_HISTORY[OUR_INVESTMENT_HISTORY.length - 1].amount;
const OUR_INVESTMENT_FROZEN_DATE = OUR_INVESTMENT_HISTORY[OUR_INVESTMENT_HISTORY.length - 1].date;

// Always "as of now" - no historical date picker (unlike ROI), since this
// is meant as a regular here-and-now check-in, not a historical lookback.
// Shared by the Company Valuation card and the Partners card.
const computeCompanyValuation = async () => {
  const asOfDate = new Date();

  const { computeROI } = require("../utils/loanROI");
  const [{ allHist, allFuture, allPending }, expenseAgg] = await Promise.all([
    buildAllLoanFlows(asOfDate, "now"),
    Expense.aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }]),
  ]);

  const roi = computeROI(allHist, allFuture, allPending, asOfDate);
  const totalExpenses = expenseAgg[0]?.total || 0;

  const outstandingLoanBook = roi.outstanding;
  const ourInvestment = OUR_INVESTMENT_FROZEN_AMOUNT;
  const cashOnHand =
    ourInvestment - (roi.disbursed + totalExpenses - roi.collectedSoFar);
  const companyValuation = outstandingLoanBook + cashOnHand;
  const growthMultiple = ourInvestment > 0 ? companyValuation / ourInvestment : null;

  return {
    companyValuation,
    outstandingLoanBook,
    cashOnHand,
    ourInvestment,
    ourInvestmentFrozenDate: OUR_INVESTMENT_FROZEN_DATE,
    ourInvestmentHistory: OUR_INVESTMENT_HISTORY,
    growthMultiple,
    totalCollected: roi.collectedSoFar,
    totalDisbursed: roi.disbursed,
    totalExpenses,
    asOfDate: asOfDate.toISOString(),
  };
};

const getCompanyValuation = asyncHandler(async (req, res, next) => {
  const data = await computeCompanyValuation();
  sendResponse(res, 200, "success", "Company valuation calculated", null, data);
});

// Analytics "Partners" card (Super Admin only): each partner's share % (from
// the latest dated snapshot in PartnerShareSnapshot - history is never
// overwritten), what that share of the frozen investment was, and what it is
// worth now at the live company valuation. Runs automatically when the card
// is viewed - no Calculate button.
const getPartners = asyncHandler(async (req, res, next) => {
  const PartnerShareSnapshot = require("../models/PartnerShareSnapshot");
  const [valuation, snapshot] = await Promise.all([
    computeCompanyValuation(),
    PartnerShareSnapshot.findOne({ effectiveFrom: { $lte: new Date() } })
      .sort({ effectiveFrom: -1, createdAt: -1 })
      .lean(),
  ]);

  const partners = (snapshot?.partners || [])
    .map((p) => {
      const investedAmount = Math.round((valuation.ourInvestment * p.percent) / 100);
      const currentValue = Math.round((valuation.companyValuation * p.percent) / 100);
      return {
        name: p.name,
        percent: p.percent,
        investedAmount,
        currentValue,
        gainAmount: currentValue - investedAmount,
        gainPercent: investedAmount > 0 ? ((currentValue - investedAmount) / investedAmount) * 100 : null,
      };
    })
    .sort((a, b) => b.percent - a.percent);

  sendResponse(res, 200, "success", "Partners calculated", null, {
    valuation: {
      companyValuation: valuation.companyValuation,
      ourInvestment: valuation.ourInvestment,
      growthMultiple: valuation.growthMultiple,
      asOfDate: valuation.asOfDate,
    },
    sharesEffectiveFrom: snapshot?.effectiveFrom || null,
    sharesReason: snapshot?.reason || "",
    partners,
  });
});

// Collection Efficiency: what counts as "paid" for one EMI. On a CLOSED loan an EMI that the card still
// counts (marked Paid, not a bulk-closed leftover, due on or before the settlement) was settled when the
// loan was closed - the customer cleared everything - so it counts as fully paid even when the EMI's own
// amountPaid is lower (balance cleared by the foreclosure/closing payment, e.g. loan 52 EMI 3 paid 3,400 of
// 5,400) or higher (a whole-loan payoff keyed against one EMI, e.g. D1 EMI 76 holding 25,000 - capped, and
// its leftover EMIs, marked Paid with nothing recorded, are filled instead, so the lump is spread over the
// months it covered). Open loans still use amountPaid exactly as before.
const emiPaidForCard = (loanIsClosed, due, amountPaid) => (loanIsClosed ? due || 0 : amountPaid || 0);

// Analytics "Collection efficiency" card (open to every role that can see
// Analytics): for a chosen calendar month (IST), per loan type, what was due
// vs how much of THOSE SPECIFIC EMIs has been paid - same idea as the
// dashboard's Today's Collections card, extended to a month. The dashboard
// drops every currently-Closed loan outright; for a past month that would
// wrongly erase loans that were open then and paid off normally since, so
// here a closed loan's EMI is only left out when it is a leftover from an
// early settlement (bulk-closed without payment, due after the settlement
// date, or never paid at all).
const getMonthlyCollectionSummary = asyncHandler(async (req, res, next) => {
  const ErrorHandler = require("../utils/ErrorHandler");
  const [cy, cm] = getTodayIST().split("-").map(Number);
  const year = parseInt(req.query.year, 10) || cy;
  const month = parseInt(req.query.month, 10) || cm;
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return next(new ErrorHandler("Invalid year or month", 400));
  }
  const pad = (n) => String(n).padStart(2, "0");
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  const range = {
    $gte: new Date(`${year}-${pad(month)}-01T00:00:00+05:30`),
    $lt: new Date(`${ny}-${pad(nm)}-01T00:00:00+05:30`),
  };

  const [emis, interestEmis, closedV, closedW, closedD, closedI] = await Promise.all([
    EMI.find({ dueDate: range }).select("loanId loanModel emiAmount amountPaid status closedWithoutPayment dueDate").lean(),
    InterestEMI.find({ dueDate: range }).select("interestLoanId interestAmount amountPaid status dueDate").lean(),
    Loan.find({ status: "Closed" }).select("foreclosureDate soldDetails.soldDate").lean(),
    WeeklyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    DailyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    InterestLoan.find({ status: "Closed" }).select("_id").lean(),
  ]);

  const settledOn = new Map();
  closedV.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || l.soldDetails?.soldDate || null));
  closedW.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedD.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedI.forEach((l) => settledOn.set(String(l._id), null));

  const isCounted = (e, loanId) => {
    if (!settledOn.has(loanId)) return true;
    if (e.status !== "Paid" || e.closedWithoutPayment) return false;
    const on = settledOn.get(loanId);
    return !(on && new Date(e.dueDate) > new Date(on));
  };

  const acc = {
    vehicle: { expected: 0, collected: 0 },
    weekly: { expected: 0, collected: 0 },
    daily: { expected: 0, collected: 0 },
    interest: { expected: 0, collected: 0 },
  };
  const modelToType = { Loan: "vehicle", WeeklyLoan: "weekly", DailyLoan: "daily" };
  for (const e of emis) {
    const type = modelToType[e.loanModel || "Loan"];
    if (!type || !isCounted(e, String(e.loanId))) continue;
    acc[type].expected += e.emiAmount || 0;
    acc[type].collected += emiPaidForCard(settledOn.has(String(e.loanId)), e.emiAmount, e.amountPaid);
  }
  for (const e of interestEmis) {
    if (!isCounted(e, String(e.interestLoanId))) continue;
    acc.interest.expected += e.interestAmount || 0;
    acc.interest.collected += emiPaidForCard(settledOn.has(String(e.interestLoanId)), e.interestAmount, e.amountPaid);
  }

  const finish = (a) => ({ expected: a.expected, collected: a.collected, short: Math.max(0, a.expected - a.collected) });
  const vehicle = finish(acc.vehicle), weekly = finish(acc.weekly), daily = finish(acc.daily), interest = finish(acc.interest);
  const total = {
    expected: vehicle.expected + weekly.expected + daily.expected + interest.expected,
    collected: vehicle.collected + weekly.collected + daily.collected + interest.collected,
    short: vehicle.short + weekly.short + daily.short + interest.short,
  };

  sendResponse(res, 200, "success", "Monthly collection summary fetched", null, {
    year, month, vehicle, weekly, daily, interest, total,
  });
});

// Collection Efficiency card - tap a red "Short" amount: which loans of that
// type make it up. Read-only, same month window and same closed-loan rule as
// getMonthlyCollectionSummary (so the numbers can never disagree with the card).
// Per loan: shortfall = what was due that month minus what has been paid
// against those EMIs so far (paid later still counts). Loans that paid ahead
// (more than was due) are folded into one "paid ahead" figure, because the
// card's Short for a type is the type's due minus its paid in total - so the
// listed shortfalls minus the paid-ahead amount add up exactly to that number.
const getMonthlyCollectionShortfall = asyncHandler(async (req, res, next) => {
  const ErrorHandler = require("../utils/ErrorHandler");
  const [cy, cm] = getTodayIST().split("-").map(Number);
  const year = parseInt(req.query.year, 10) || cy;
  const month = parseInt(req.query.month, 10) || cm;
  const type = String(req.query.type || "");
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return next(new ErrorHandler("Invalid year or month", 400));
  }
  if (!["vehicle", "weekly", "daily", "interest"].includes(type)) {
    return next(new ErrorHandler("Invalid loan type", 400));
  }
  const pad = (n) => String(n).padStart(2, "0");
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  const range = {
    $gte: new Date(`${year}-${pad(month)}-01T00:00:00+05:30`),
    $lt: new Date(`${ny}-${pad(nm)}-01T00:00:00+05:30`),
  };

  const [emis, interestEmis, closedV, closedW, closedD, closedI] = await Promise.all([
    type === "interest" ? [] : EMI.find({ dueDate: range }).select("loanId loanModel emiAmount amountPaid status closedWithoutPayment dueDate").lean(),
    type === "interest" ? InterestEMI.find({ dueDate: range }).select("interestLoanId interestAmount amountPaid status dueDate").lean() : [],
    Loan.find({ status: "Closed" }).select("foreclosureDate soldDetails.soldDate").lean(),
    WeeklyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    DailyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    InterestLoan.find({ status: "Closed" }).select("_id").lean(),
  ]);

  const settledOn = new Map();
  closedV.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || l.soldDetails?.soldDate || null));
  closedW.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedD.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedI.forEach((l) => settledOn.set(String(l._id), null));

  const isCounted = (e, loanId) => {
    if (!settledOn.has(loanId)) return true;
    if (e.status !== "Paid" || e.closedWithoutPayment) return false;
    const on = settledOn.get(loanId);
    return !(on && new Date(e.dueDate) > new Date(on));
  };

  const modelToType = { Loan: "vehicle", WeeklyLoan: "weekly", DailyLoan: "daily" };
  const perLoan = new Map();
  const add = (loanId, expected, collected) => {
    const cur = perLoan.get(loanId) || { expected: 0, collected: 0 };
    cur.expected += expected || 0;
    cur.collected += collected || 0;
    perLoan.set(loanId, cur);
  };
  for (const e of emis) {
    if (modelToType[e.loanModel || "Loan"] !== type || !isCounted(e, String(e.loanId))) continue;
    add(String(e.loanId), e.emiAmount, emiPaidForCard(settledOn.has(String(e.loanId)), e.emiAmount, e.amountPaid));
  }
  for (const e of interestEmis) {
    if (!isCounted(e, String(e.interestLoanId))) continue;
    add(String(e.interestLoanId), e.interestAmount, emiPaidForCard(settledOn.has(String(e.interestLoanId)), e.interestAmount, e.amountPaid));
  }

  const Model = { vehicle: Loan, weekly: WeeklyLoan, daily: DailyLoan, interest: InterestLoan }[type];
  const loans = await Model.find({ _id: { $in: [...perLoan.keys()] } }).select("loanNumber customerName").lean();
  const info = new Map(loans.map((l) => [String(l._id), l]));

  const rows = [];
  let paidAhead = 0;
  let netShort = 0;
  for (const [loanId, v] of perLoan) {
    const diff = v.expected - v.collected;
    netShort += diff;
    if (diff > 0) {
      const l = info.get(loanId);
      rows.push({ loanId, loanNumber: l?.loanNumber || "", customerName: l?.customerName || "", short: diff });
    } else if (diff < 0) {
      paidAhead += -diff;
    }
  }
  rows.sort((a, b) => b.short - a.short || String(a.loanNumber).localeCompare(String(b.loanNumber), undefined, { numeric: true }));

  sendResponse(res, 200, "success", "Monthly collection shortfall fetched", null, {
    year,
    month,
    type,
    rows,
    paidAhead,
    total: Math.max(0, netShort),
  });
});

// Analytics "Book growth" card (SUPER_ADMIN/ADMIN, on-demand): per period
// bucket and per loan type - money lent out, total collected (the
// Collections-tab events plus Vehicle/Weekly/Daily processing fees, so All
// Time equals the Analytics "Total Collected" card), and the principal-only
// part of that collected money. Principal part: Weekly/Daily EMIs are pure
// principal; a Vehicle EMI's principal share is (principal / tenure) /
// EMI; Interest loans only return principal through principalPayments;
// overdue money is never principal; a foreclosure or vehicle sale returns
// whatever principal was still outstanding on that loan (capped at what was
// actually paid), computed from the loan's own earlier payments.
const getBookGrowth = asyncHandler(async (req, res, next) => {
  const ErrorHandler = require("../utils/ErrorHandler");
  const { getAllCollectionEvents } = require("../utils/collectionEvents");
  const { interval = "6months", startDate, endDate } = req.query;

  const istDay = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const addDays = (s, n) => {
    const d = new Date(`${s}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const diffDays = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const [vLoans, wLoans, dLoans, iLoans, events] = await Promise.all([
    Loan.find({}).select("dateLoanDisbursed createdAt principalAmount tenureMonths monthlyEMI processingFee").lean(),
    WeeklyLoan.find({}).select("dateLoanDisbursed startDate disbursementAmount processingFee").lean(),
    DailyLoan.find({}).select("dateLoanDisbursed startDate disbursementAmount processingFee").lean(),
    InterestLoan.find({}).select("dateLoanDisbursed startDate createdAt initialPrincipalAmount").lean(),
    getAllCollectionEvents(),
  ]);

  const lentRows = [];
  const pushLent = (type, date, amount) => { if (date && amount) lentRows.push({ type, day: istDay(date), amount }); };
  vLoans.forEach((l) => pushLent("vehicle", l.dateLoanDisbursed || l.createdAt, l.principalAmount));
  wLoans.forEach((l) => pushLent("weekly", l.dateLoanDisbursed || l.startDate, l.disbursementAmount));
  dLoans.forEach((l) => pushLent("daily", l.dateLoanDisbursed || l.startDate, l.disbursementAmount));
  iLoans.forEach((l) => pushLent("interest", l.dateLoanDisbursed || l.startDate || l.createdAt, l.initialPrincipalAmount));

  const loanInfo = new Map();
  vLoans.forEach((l) => {
    const perMonthPrincipal = (l.principalAmount || 0) / (l.tenureMonths || 1);
    const ratio = l.monthlyEMI ? Math.min(1, perMonthPrincipal / l.monthlyEMI) : 0;
    loanInfo.set(String(l._id), { type: "vehicle", principal: l.principalAmount || 0, ratio });
  });
  wLoans.forEach((l) => loanInfo.set(String(l._id), { type: "weekly", principal: l.disbursementAmount || 0, ratio: 1 }));
  dLoans.forEach((l) => loanInfo.set(String(l._id), { type: "daily", principal: l.disbursementAmount || 0, ratio: 1 }));

  const modelToType = { Loan: "vehicle", WeeklyLoan: "weekly", DailyLoan: "daily", InterestLoan: "interest" };
  const cum = new Map();
  const collRows = [];
  events
    .filter((e) => e.date)
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .forEach((e) => {
      const type = modelToType[e.loanModel];
      if (!type) return;
      let principal = 0;
      if (type === "interest") {
        principal = e.paymentType === "Interest Loan Principal" ? e.totalAmount : 0;
      } else if (e.paymentType !== "Overdue") {
        const info = loanInfo.get(String(e.loanId));
        if (info) {
          const key = String(e.loanId);
          const remaining = Math.max(0, info.principal - (cum.get(key) || 0));
          const isSettlement = e.paymentType === "Foreclosure" || e.paymentType === "Vehicle Sale";
          principal = Math.min(remaining, isSettlement ? e.totalAmount : e.totalAmount * info.ratio);
          cum.set(key, (cum.get(key) || 0) + principal);
        }
      }
      collRows.push({ type, day: istDay(e.date), total: e.totalAmount || 0, principal });
    });

  // Processing fees are real money received, counted as collected on the
  // day each loan was disbursed - same as the Analytics "Total Collected"
  // card, so the two agree for All Time. Interest loans' fee field is never
  // used, so it is left out there too. Fees are never principal.
  const pushFee = (type, date, fee) => { if (date && fee) collRows.push({ type, day: istDay(date), total: fee, principal: 0 }); };
  vLoans.forEach((l) => pushFee("vehicle", l.dateLoanDisbursed || l.createdAt, l.processingFee));
  wLoans.forEach((l) => pushFee("weekly", l.dateLoanDisbursed || l.startDate, l.processingFee));
  dLoans.forEach((l) => pushFee("daily", l.dateLoanDisbursed || l.startDate, l.processingFee));

  const today = getTodayIST();
  const [ty, tm] = today.split("-").map(Number);
  let start, end = today, mode;
  const monthsBack = (n) => {
    const idx = ty * 12 + (tm - 1) - (n - 1);
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}-01`;
  };
  if (interval === "weekly") { start = addDays(today, -6); mode = "day"; }
  else if (interval === "monthly") { start = addDays(today, -29); mode = "week"; }
  else if (interval === "3months") { start = monthsBack(3); mode = "month"; }
  else if (interval === "6months") { start = monthsBack(6); mode = "month"; }
  else if (interval === "yearly") { start = monthsBack(12); mode = "month"; }
  else if (interval === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || "") || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || "")) {
      return next(new ErrorHandler("Custom range needs a valid start and end date", 400));
    }
    start = startDate; end = endDate;
    if (start > end) return next(new ErrorHandler("Start date must be before end date", 400));
  } else {
    const all = [...lentRows.map((r) => r.day), ...collRows.map((r) => r.day)].sort();
    start = all[0] || today;
    // A payment entered with a future date still counts in the Analytics
    // "Total Collected" card, so All Time runs to the latest dated entry.
    if (all.length && all[all.length - 1] > end) end = all[all.length - 1];
  }
  if (interval === "all" || interval === "custom") {
    const span = diffDays(start, end) + 1;
    mode = span <= 14 ? "day" : span <= 100 ? "week" : span <= 800 ? "month" : "year";
  }

  const buckets = [];
  const multiYear = start.slice(0, 4) !== end.slice(0, 4);
  if (mode === "day" || mode === "week") {
    const step = mode === "day" ? 1 : 7;
    for (let s = start; s <= end; s = addDays(s, step)) {
      const e = addDays(s, step - 1) > end ? end : addDays(s, step - 1);
      const [, m, d] = s.split("-").map(Number);
      buckets.push({ label: `${d} ${MON[m - 1]}`, start: s, end: e });
    }
  } else if (mode === "month") {
    let [y, m] = start.split("-").map(Number);
    const [ey, em] = end.split("-").map(Number);
    while (y < ey || (y === ey && m <= em)) {
      const first = `${y}-${String(m).padStart(2, "0")}-01`;
      const last = addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`, -1);
      buckets.push({
        label: multiYear ? `${MON[m - 1]} ${String(y).slice(2)}` : MON[m - 1],
        start: first < start ? start : first,
        end: last > end ? end : last,
      });
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
  } else {
    for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
      buckets.push({ label: String(y), start: `${y}-01-01` < start ? start : `${y}-01-01`, end: `${y}-12-31` > end ? end : `${y}-12-31` });
    }
  }

  const empty = () => ({ vehicle: 0, weekly: 0, daily: 0, interest: 0 });
  buckets.forEach((b) => { b.lent = empty(); b.collected = empty(); b.principal = empty(); });
  const find = (day) => buckets.find((b) => day >= b.start && day <= b.end);
  lentRows.forEach((r) => { const b = find(r.day); if (b) b.lent[r.type] += r.amount; });
  collRows.forEach((r) => {
    const b = find(r.day);
    if (b) { b.collected[r.type] += r.total; b.principal[r.type] += r.principal; }
  });
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
  buckets.forEach((b) => { b.lent = round(b.lent); b.collected = round(b.collected); b.principal = round(b.principal); });

  sendResponse(res, 200, "success", "Book growth calculated", null, {
    interval, startDate: start, endDate: end, granularity: mode, buckets,
  });
});

// Collection Efficiency graph: the same monthly "due vs paid" figures as
// getMonthlyCollectionSummary above (identical rules - same closed-loan
// handling), for every month in a range at once, so the card's graph needs one
// request instead of one per bar. ?months=3|6|12|all (default 6); the range
// always ends with the current month. "all" starts at the first month that has
// an EMI due.
const getMonthlyCollectionTrend = asyncHandler(async (req, res, next) => {
  const InterestEMI = require("../models/InterestEMI");
  const pad = (n) => String(n).padStart(2, "0");
  const monthKeyIST = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const [cy, cm] = getTodayIST().split("-").map(Number);
  const asIndex = (y, m) => y * 12 + (m - 1);
  const fromIndex = (i) => ({ year: Math.floor(i / 12), month: (i % 12) + 1 });
  const endIdx = asIndex(cy, cm);

  const wanted = String(req.query.months || "6");
  let startIdx;
  if (wanted === "all") {
    // Nothing before 2024 (the card's own year box starts there too) - this also keeps
    // a stray EMI with a nonsense due date from stretching the graph back decades.
    const floor = { dueDate: { $gte: new Date("2024-01-01T00:00:00+05:30") } };
    const [firstEmi, firstInterest] = await Promise.all([
      EMI.findOne(floor).sort({ dueDate: 1 }).select("dueDate").lean(),
      InterestEMI.findOne(floor).sort({ dueDate: 1 }).select("dueDate").lean(),
    ]);
    const firsts = [firstEmi, firstInterest].filter(Boolean).map((e) => monthKeyIST(e.dueDate));
    if (!firsts.length) {
      return sendResponse(res, 200, "success", "Monthly collection trend fetched", null, { months: [] });
    }
    const [fy, fm] = firsts.sort()[0].split("-").map(Number);
    startIdx = asIndex(fy, fm);
  } else {
    const n = Math.min(120, Math.max(1, parseInt(wanted, 10) || 6));
    startIdx = endIdx - (n - 1);
  }
  startIdx = Math.min(startIdx, endIdx);

  const first = fromIndex(startIdx);
  const after = fromIndex(endIdx + 1);
  const range = {
    $gte: new Date(`${first.year}-${pad(first.month)}-01T00:00:00+05:30`),
    $lt: new Date(`${after.year}-${pad(after.month)}-01T00:00:00+05:30`),
  };

  const [emis, interestEmis, closedV, closedW, closedD, closedI] = await Promise.all([
    EMI.find({ dueDate: range }).select("loanId loanModel emiAmount amountPaid status closedWithoutPayment dueDate").lean(),
    InterestEMI.find({ dueDate: range }).select("interestLoanId interestAmount amountPaid status dueDate").lean(),
    Loan.find({ status: "Closed" }).select("foreclosureDate soldDetails.soldDate").lean(),
    WeeklyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    DailyLoan.find({ status: "Closed" }).select("foreclosureDate").lean(),
    InterestLoan.find({ status: "Closed" }).select("_id").lean(),
  ]);

  // Same closed-loan rule as the single-month card (see getMonthlyCollectionSummary)
  const settledOn = new Map();
  closedV.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || l.soldDetails?.soldDate || null));
  closedW.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedD.forEach((l) => settledOn.set(String(l._id), l.foreclosureDate || null));
  closedI.forEach((l) => settledOn.set(String(l._id), null));
  const isCounted = (e, loanId) => {
    if (!settledOn.has(loanId)) return true;
    if (e.status !== "Paid" || e.closedWithoutPayment) return false;
    const on = settledOn.get(loanId);
    return !(on && new Date(e.dueDate) > new Date(on));
  };

  const byMonth = {};
  for (let i = startIdx; i <= endIdx; i++) {
    const { year, month } = fromIndex(i);
    byMonth[`${year}-${pad(month)}`] = {
      vehicle: { expected: 0, collected: 0 },
      weekly: { expected: 0, collected: 0 },
      daily: { expected: 0, collected: 0 },
      interest: { expected: 0, collected: 0 },
    };
  }
  const modelToType = { Loan: "vehicle", WeeklyLoan: "weekly", DailyLoan: "daily" };
  for (const e of emis) {
    const acc = byMonth[monthKeyIST(e.dueDate)];
    const type = modelToType[e.loanModel || "Loan"];
    if (!acc || !type || !isCounted(e, String(e.loanId))) continue;
    acc[type].expected += e.emiAmount || 0;
    acc[type].collected += emiPaidForCard(settledOn.has(String(e.loanId)), e.emiAmount, e.amountPaid);
  }
  for (const e of interestEmis) {
    const acc = byMonth[monthKeyIST(e.dueDate)];
    if (!acc || !isCounted(e, String(e.interestLoanId))) continue;
    acc.interest.expected += e.interestAmount || 0;
    acc.interest.collected += emiPaidForCard(settledOn.has(String(e.interestLoanId)), e.interestAmount, e.amountPaid);
  }

  const finish = (a) => ({ expected: a.expected, collected: a.collected, short: Math.max(0, a.expected - a.collected) });
  let months = Object.keys(byMonth).sort().map((key) => {
    const [year, month] = key.split("-").map(Number);
    const a = byMonth[key];
    const vehicle = finish(a.vehicle), weekly = finish(a.weekly), daily = finish(a.daily), interest = finish(a.interest);
    const total = {
      expected: vehicle.expected + weekly.expected + daily.expected + interest.expected,
      collected: vehicle.collected + weekly.collected + daily.collected + interest.collected,
      short: vehicle.short + weekly.short + daily.short + interest.short,
    };
    return { year, month, vehicle, weekly, daily, interest, total };
  });
  // "All time" should not begin with empty months before the first EMI due
  if (wanted === "all") {
    const firstWithDue = months.findIndex((m) => m.total.expected > 0);
    months = firstWithDue === -1 ? [] : months.slice(firstWithDue);
  }

  sendResponse(res, 200, "success", "Monthly collection trend fetched", null, { months });
});

// Expenses card bar graph: expenses per day (short ranges) or per month
// (longer ranges), over the same interval options as the Profit card.
// Every period in the range is returned, including zero-expense ones, so the
// graph needs no gap-filling. Buckets are IST calendar days/months.
const getExpenseTrend = asyncHandler(async (req, res, next) => {
  const { interval = "all", startDate: customStart, endDate: customEnd } = req.query;
  const { startDate, endDate } = getProfitDateRange(interval, customStart, customEnd);

  const diffDays = (endDate - startDate) / (1000 * 60 * 60 * 24);
  const daily =
    interval === "weekly" ||
    interval === "monthly" ||
    (interval === "custom" && diffDays <= 32);
  const format = daily ? "%Y-%m-%d" : "%Y-%m";

  const rows = await Expense.aggregate([
    { $match: { date: { $gte: startDate, $lte: endDate } } },
    {
      $group: {
        _id: { $dateToString: { format, date: "$date", timezone: "Asia/Kolkata" } },
        amount: { $sum: "$amount" },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  const byKey = new Map(rows.map((r) => [r._id, r.amount]));

  const istDay = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const firstKey = interval === "all" ? rows[0]?._id : istDay(startDate).slice(0, daily ? 10 : 7);
  const lastKey = istDay(endDate).slice(0, daily ? 10 : 7);

  const points = [];
  if (firstKey) {
    // Walk calendar days/months with UTC maths so server timezone never matters.
    const [y0, m0, d0 = 1] = firstKey.split("-").map(Number);
    const [y1, m1, d1 = 1] = lastKey.split("-").map(Number);
    const cur = new Date(Date.UTC(y0, m0 - 1, d0));
    const last = new Date(Date.UTC(y1, m1 - 1, d1));
    while (cur <= last) {
      const key = cur.toISOString().slice(0, daily ? 10 : 7);
      points.push({ key, amount: Math.round(byKey.get(key) || 0) });
      if (daily) cur.setUTCDate(cur.getUTCDate() + 1);
      else cur.setUTCMonth(cur.getUTCMonth() + 1);
    }
  }

  const total = points.reduce((sum, p) => sum + p.amount, 0);
  sendResponse(res, 200, "success", "Expense trend fetched", null, {
    interval,
    granularity: daily ? "day" : "month",
    total,
    points,
  });
});

// ---------------------------------------------------------------------------
// Monthly expected-vs-actual snapshots (model: MonthlyProfitSnapshot).
// Taken quietly, after the response has been sent, whenever the SUPER ADMIN
// opens Analytics. Nothing is captured for months before SNAPSHOT_START_MONTH
// - the expected figures for those dates were never recorded, and Karthik
// does not want guessed history in this table.
// ---------------------------------------------------------------------------
const SNAPSHOT_START_MONTH = "2026-11";
const SNAPSHOT_THROTTLE_MS = 10 * 60 * 1000; // at most one capture per 10 minutes

const nextMonthKey = (key) => {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const lastDayOfMonthKey = (key) => {
  const [y, m] = key.split("-").map(Number);
  return `${key}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

// Exact profit for a month (or month-to-date when endDay is given), using the
// Profit card's own calculation so the numbers always match it.
const computeMonthActual = async (monthKey, endDay) => {
  const data = await invokeInternal(getProfitStats, {
    query: { interval: "custom", startDate: `${monthKey}-01`, endDate: endDay || lastDayOfMonthKey(monthKey) },
  });
  return {
    data,
    actual: {
      total: data.totalProfit,
      vehicle: data.breakdown.monthly,
      weekly: data.breakdown.weekly,
      daily: data.breakdown.daily,
      interest: data.breakdown.interest,
    },
  };
};

// Re-calculates and freezes (finalized: true) every finished month that is not
// frozen yet, and adds a row (actual profit only) for any finished month that
// has none, between the earliest stored month and the current month.
const finalizePastMonths = async (currentMonth, now) => {
  const rows = await MonthlyProfitSnapshot.find({}).select("month actualProfit.finalized").lean();
  if (!rows.length) return;
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const earliest = rows.map((r) => r.month).sort()[0];
  for (let k = earliest; k < currentMonth; k = nextMonthKey(k)) {
    if (byMonth.get(k)?.actualProfit?.finalized) continue;
    const { actual } = await computeMonthActual(k);
    await MonthlyProfitSnapshot.updateOne(
      { month: k },
      { $set: { actualProfit: { ...actual, finalized: true, calculatedAt: now } }, $setOnInsert: { source: "snapshot" } },
      { upsert: true },
    );
  }
};

// statsData = the `data` of the /stats response the Super Admin just received
// (it already holds the Monthly EMI Expected card figures).
const recordMonthlySnapshot = async (
  statsData,
  { now = new Date(), startMonth = SNAPSHOT_START_MONTH, skipThrottle = false } = {},
) => {
  const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const month = today.slice(0, 7);
  if (month < startMonth) return { skipped: "before start month" };

  const cards = statsData?.cards;
  if (!cards || cards.totalMonthlyEmiExpected === undefined || !cards.monthlyEmiBreakdown) {
    return { skipped: "no stats" };
  }

  if (!skipThrottle) {
    const existing = await MonthlyProfitSnapshot.findOne({ month }).select("closing.capturedAt").lean();
    const last = existing?.closing?.capturedAt;
    if (last && now - new Date(last) < SNAPSHOT_THROTTLE_MS) return { skipped: "throttled" };
  }

  const { data: profit, actual } = await computeMonthActual(month, today);
  const breakdown = cards.monthlyEmiBreakdown;
  const snap = {
    capturedAt: now,
    expectedMonthlyEmi: {
      total: cards.totalMonthlyEmiExpected,
      vehicle: breakdown.monthly || 0,
      weekly: breakdown.weekly || 0,
      daily: breakdown.daily || 0,
      interest: breakdown.interest || 0,
    },
    expectedProfit: {
      total: profit.expectedNextMonth.total,
      vehicle: profit.expectedNextMonth.breakdown.monthly,
      interest: profit.expectedNextMonth.breakdown.interest,
    },
  };

  try {
    await MonthlyProfitSnapshot.updateOne({ month }, { $setOnInsert: { source: "snapshot" } }, { upsert: true });
  } catch (err) {
    if (err.code !== 11000) throw err; // another visit created it first - fine
  }
  // Opening is written only if it is still missing, so it can never be replaced.
  await MonthlyProfitSnapshot.updateOne({ month, opening: { $exists: false } }, { $set: { opening: snap } });
  await MonthlyProfitSnapshot.updateOne(
    { month },
    { $set: { closing: snap, actualProfit: { ...actual, finalized: false, calculatedAt: now } } },
  );

  await finalizePastMonths(month, now);
  return { captured: month };
};

// Route middleware for GET /api/analytics/stats: after the Super Admin's
// response has gone out, quietly record the monthly snapshot. A failure here is
// only logged - it can never affect the Analytics page.
const snapshotAfterStats = (req, res, next) => {
  if (req.user?.role !== "SUPER_ADMIN") return next();
  const originalJson = res.json.bind(res);
  res.json = (payload) => {
    const result = originalJson(payload);
    if (payload?.data?.cards) {
      setImmediate(() => {
        recordMonthlySnapshot(payload.data).catch((err) => console.error("Monthly snapshot failed:", err.message));
      });
    }
    return result;
  };
  next();
};

module.exports = {
  getProfitDetailsToday,
  computeMonthActual,
  recordMonthlySnapshot,
  snapshotAfterStats,
  SNAPSHOT_START_MONTH,
  getExpenseTrend,
  getMonthlyCollectionSummary,
  getMonthlyCollectionShortfall,
  getMonthlyCollectionTrend,
  getBookGrowth,
  getAnalyticsStats,
  getPaymentModeStats,
  exportAllData,
  getTrendStats,
  getProfitStats,
  getConsolidatedReportData,
  getAnalyticsSnapshotExtras,
  getCompanyValuation,
  getPartners,
  getBusinessROI,
};
