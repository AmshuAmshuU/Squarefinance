const mongoose = require("mongoose");
const Loan = require("../models/Loan");
const EMI = require("../models/EMI");
const SeizedVehicle = require("../models/SeizedVehicle");
const ClosedLoan = require("../models/ClosedLoan");
const Followup = require("../models/Followup");
const DailyLoan = require("../models/DailyLoan");
const WeeklyLoan = require("../models/WeeklyLoan");
const Payment = require("../models/Payment");
const InterestLoan = require("../models/InterestLoan");
const ErrorHandler = require("../utils/ErrorHandler");
const { addMonths } = require("date-fns");
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const { formatLoanResponse } = require("../utils/loanFormatter");
const { attachCallRecords } = require("../utils/callRecords");
const { generateLocationToken } = require("../utils/customerLocation");
const { generateCustomerToken } = require("../utils/customerApp");
const { normalizeHouseLocation } = require("../utils/houseLocation");
const { buildSeizingNotice, applyForSeizing } = require("../utils/seizingNotice");
const { tenureOverExpr, VEHICLE_STATUSES, istTodayStart } = require("../utils/tenureOver");
const { notifyAdmins } = require("./notificationController");
const LoanDraft = require("../models/LoanDraft");
const { adoptTempPhoto, removeLoanPhoto } = require("./photoController");
const { removeLoanDocuments, adoptTempHousePhoto } = require("./documentController");
const { listPhotoUrl } = require("../utils/cloudinaryPhotos");
const { closeDraftWithLoan } = require("./loanDraftController");
const { needsRateApproval, MIN_FREE_RATE } = require("../utils/rateApproval");
const { getTodayIST, normalizeToMidnight, normalizeToEndOfDay } = require("../utils/dateUtils");

const extractId = (val) => {
  if (!val) return null;
  if (typeof val === "object" && val._id) return val._id;
  if (typeof val === "string" && mongoose.Types.ObjectId.isValid(val))
    return val;
  return null;
};

const calculateEMI = (principal, roi, tenureMonths) => {
  const p = parseFloat(principal);
  const r = parseFloat(roi);
  const n = parseInt(tenureMonths);
  if (!p || !n) return 0;

  // Flat Interest Calculation: EMI = (Principal / Tenure) + (Principal * Rate / 100)
  const monthlyInterest = p * (r / 100);
  const monthlyPrincipal = p / n;
  const emi = monthlyPrincipal + monthlyInterest;

  return Math.ceil(emi);
};

const calculateEMIApi = asyncHandler(async (req, res, next) => {
  const { principalAmount, annualInterestRate, tenureMonths } = req.body;

  if (!principalAmount || !annualInterestRate || !tenureMonths) {
    return next(
      new ErrorHandler("Please provide principal, rate and tenure", 400),
    );
  }

  const emi = calculateEMI(principalAmount, annualInterestRate, tenureMonths);

  sendResponse(res, 200, "success", "EMI calculated successfully", null, {
    emi,
  });
});
// create loan
const createLoan = asyncHandler(async (req, res, next) => {
  const {
    customerDetails,
    loanTerms,
    vehicleInformation,
    status: statusObj,
  } = req.body;

  if (!loanTerms?.loanNumber) {
    return next(new ErrorHandler("Loan number is required", 400));
  }

  const existingLoan = await Promise.all([
    Loan.findOne({ loanNumber: loanTerms.loanNumber }),
    WeeklyLoan.findOne({ loanNumber: loanTerms.loanNumber }),
    DailyLoan.findOne({ loanNumber: loanTerms.loanNumber }),
  ]);

  if (existingLoan.some((loan) => loan !== null)) {
    return next(new ErrorHandler("Loan number already exists", 400));
  }

  if (vehicleInformation?.vehicleNumber) {
    const activeVehicleLoan = await Loan.findOne({
      vehicleNumber: vehicleInformation.vehicleNumber.toUpperCase(),
      status: { $ne: "Closed" },
    });
    if (activeVehicleLoan) {
      return next(
        new ErrorHandler(
          `This vehicle already has an active loan: ${activeVehicleLoan.loanNumber} (${activeVehicleLoan.status})`,
          400,
        ),
      );
    }
  }

  const p = parseFloat(loanTerms?.principalAmount) || 0;
  const r = parseFloat(loanTerms?.annualInterestRate) || 0;
  const t = parseInt(loanTerms?.tenureMonths) || 0;

  let monthlyEMI = 0;
  if (p > 0 && r >= 0 && t > 0) {
    monthlyEMI = calculateEMI(p, r, t);
  } else if (p > 0 && r === 0 && t > 0) {
    monthlyEMI = Math.ceil(p / t);
  }

  const calculatedTotalInterest = Math.ceil(p * (r / 100) * t);

  // Interest rate below 2.00: only with a Super Admin's approval, which is
  // given on a saved draft of this form (see loanDraftController). Super
  // Admin is never asked. The approval is for that exact rate, works once and
  // lasts 24 hours from the moment it was approved.
  const { draftId } = req.body;
  let claimedDraftId = null;
  if (req.user.role !== "SUPER_ADMIN" && needsRateApproval(r)) {
    const claimed =
      draftId && mongoose.Types.ObjectId.isValid(draftId)
        ? await LoanDraft.findOneAndUpdate(
            { _id: draftId, status: "Approved", expiresAt: { $gt: new Date() }, requestedRate: r },
            { status: "Completed", completedBy: req.user._id, completedAt: new Date() },
            { new: true },
          )
        : null;
    if (!claimed) {
      return next(
        new ErrorHandler(
          `An interest rate below ${MIN_FREE_RATE.toFixed(2)} needs Super Admin approval. Request approval for this rate first, or use a saved draft whose approval is still valid for exactly this rate.`,
          403,
        ),
      );
    }
    claimedDraftId = claimed._id;
  }

  const loan = await Loan.create({
    locationToken: generateLocationToken(),
    customerToken: generateCustomerToken(),
    // customerDetails
    customerName: customerDetails.customerName,
    address: customerDetails.address,
    houseLocation: normalizeHouseLocation(customerDetails.houseLocation) || undefined,
    ownRent: customerDetails.ownRent,
    mobileNumbers: customerDetails.mobileNumbers,
    panNumber: customerDetails.panNumber,
    aadharNumber: customerDetails.aadharNumber,
    guarantorName: customerDetails.guarantorName,
    guarantorMobileNumbers: customerDetails.guarantorMobileNumbers,

    // loanTerms
    loanNumber: loanTerms.loanNumber,
    principalAmount: loanTerms.disbursement?.length > 0
      ? loanTerms.disbursement.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0)
      : parseFloat(loanTerms?.principalAmount) || 0,
    processingFeeRate: parseFloat(loanTerms?.processingFeeRate) || 0,
    processingFee: Math.ceil(parseFloat(loanTerms?.processingFee)) || 0,
    tenureMonths: parseInt(loanTerms?.tenureMonths) || 0,
    annualInterestRate: parseFloat(loanTerms?.annualInterestRate) || 0,
    dateLoanDisbursed: loanTerms.dateLoanDisbursed,
    emiStartDate: loanTerms.emiStartDate,
    emiEndDate: loanTerms.emiEndDate,
    monthlyEMI,
    totalInterestAmount: calculatedTotalInterest,
    paymentMode: loanTerms.paymentMode || "Online",
    chequeNumber: loanTerms.chequeNumber,
    disbursement: loanTerms.disbursement || [],

    // vehicleInformation
    vehicleNumber: vehicleInformation?.vehicleNumber,
    chassisNumber: vehicleInformation?.chassisNumber,
    engineNumber: vehicleInformation?.engineNumber,
    modelYear: vehicleInformation?.modelYear,
    typeOfVehicle: vehicleInformation?.typeOfVehicle,
    ywBoard: vehicleInformation?.ywBoard,
    dealerName: vehicleInformation?.dealerName,
    dealerNumber: vehicleInformation?.dealerNumber,
    fcDate: vehicleInformation?.fcDate,
    insuranceDate: vehicleInformation?.insuranceDate,
    rtoWorkPending: vehicleInformation?.rtoWorkPending,
    hpEntry: vehicleInformation?.hpEntry || "Not done",

    // status
    status: statusObj?.status || "Active",
    paymentStatus: statusObj?.paymentStatus || "Pending",
    docChecklist: statusObj?.docChecklist,
    remarks: statusObj?.remarks,
    clientResponse: statusObj?.clientResponse,
    nextFollowUpDate: statusObj?.nextFollowUpDate,
    createdBy: req.user._id,
  }).catch(async (err) => {
    // Loan wasn't created - give the approval back so it can be used again.
    if (claimedDraftId) {
      await LoanDraft.updateOne(
        { _id: claimedDraftId },
        { status: "Approved", $unset: { completedBy: 1, completedAt: 1 } },
      );
    }
    throw err;
  });

  // Record which draft this loan came from (and who finished it).
  if (claimedDraftId) {
    await LoanDraft.updateOne({ _id: claimedDraftId }, { loanId: loan._id });
  } else if (draftId) {
    await closeDraftWithLoan(draftId, req.user, loan);
  }

  // Attach the customer photo taken while filling in the form (if any)
  await adoptTempPhoto(req.body.photoTempId, "Loan", loan, req.user);
  await adoptTempHousePhoto(customerDetails?.housePhotoTemp?.token, loan, req.user);

  // Generate EMIs
  const emis = [];
  const baseDate = loan.emiStartDate || loan.dateLoanDisbursed;
  if (baseDate) {
    let currentEmiDate = new Date(baseDate);

    for (let i = 1; i <= t; i++) {
      emis.push({
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        customerName: loan.customerName,
        emiNumber: i,
        dueDate: addMonths(new Date(currentEmiDate), i - 1),
        emiAmount: monthlyEMI,
        status: "Pending",
        overdue: [],
      });
    }
  }

  if (emis.length > 0) {
    await EMI.insertMany(emis);
  }

  // Create Payment record for processing fee if applicable
  if (loan.processingFee && parseFloat(loan.processingFee) > 0) {
    try {
      await Payment.create({
        loanId: loan._id,
        loanModel: "Loan",
        amount: parseFloat(loan.processingFee),
        mode: "CASH", // Default to CASH for processing fee
        paymentDate: loan.dateLoanDisbursed || new Date(),
        paymentType: "Processing Fee",
        status: "Success",
        remarks: "Loan Processing Fee",
        collectedBy: req.user._id,
      });
    } catch (err) {
      console.error("Error creating processing fee payment record:", err);
      // We don't want to fail the whole loan creation if just the payment record fails,
      // but in a production app we might want more robust handling.
    }
  }

  sendResponse(
    res,
    201,
    "success",
    "Loan created and EMIs generated successfully",
    null,
    formatLoanResponse(loan),
  );
});

const getAllLoans = asyncHandler(async (req, res, next) => {
  const startTotal = performance.now();
  const {
    loanNumber,
    customerName,
    mobileNumber,
    vehicleNumber,
    tenureMonths,
    status,
  } = req.query;
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 25; // Increased to 25 for standardized pagination
  const skip = (page - 1) * limit;

  const query = {};

  if (loanNumber) query.loanNumber = { $regex: loanNumber, $options: "i" };
  if (customerName)
    query.customerName = { $regex: customerName, $options: "i" };
  if (vehicleNumber)
    query.vehicleNumber = { $regex: vehicleNumber, $options: "i" };
  if (mobileNumber) {
    query.$or = [
      { mobileNumbers: { $regex: mobileNumber, $options: "i" } },
      { guarantorMobileNumbers: { $regex: mobileNumber, $options: "i" } },
    ];
  }
  if (tenureMonths) query.tenureMonths = tenureMonths;
  if (status) {
    const statusLower = status.toLowerCase();
    if (statusLower === "seized" || statusLower === "for seizing") {
      // Now that status is kept in sync with the two seizing sub-stages
      // (see toggleSeizedStatus/updateSeizedStatus), filter on the literal
      // status value so "Seized" and "For Seizing" return distinct results
      // instead of both matching every isSeized loan.
      query.status = { $regex: new RegExp(`^${status}$`, "i") };
    } else if (statusLower === "active") {
      query.status = { $regex: /^active$/i };
      query.isSeized = { $ne: true };
    } else {
      query.status = { $regex: new RegExp(`^${status}$`, "i") };
    }
  }

  // Handle Expired Loans filter
  if (req.query.isExpired === "true") {
    query.status = { $regex: /^active$/i };
    query.emiEndDate = { $lt: new Date() };
  }

  // 1. Performance: Count documents (Fast)
  const countStart = performance.now();
  const total = await Loan.countDocuments(query);
  const countTime = (performance.now() - countStart).toFixed(2);

  // Check if we need extended data for export
  const forExport = req.query.forExport === "true";

  let loans;
  const dbStart = performance.now();
  let sortConfig = { createdAt: -1 };
  let collationConfig = null;

  if (loanNumber) {
    sortConfig = { loanNumber: 1 };
    collationConfig = { locale: "en", numericOrdering: true };
  }

  if (forExport) {
    // Advanced aggregation for export with repayment stats
    const pipeline = [
      { $match: query },
      { $sort: sortConfig },
      {
        $lookup: {
          from: "emis",
          localField: "_id",
          foreignField: "loanId",
          as: "emis",
        },
      },
      {
        $addFields: {
          repaymentStats: {
            totalCollected: {
              $add: [
                { $sum: { $ifNull: ["$emis.amountPaid", [0]] } },
                {
                  $reduce: {
                    input: "$emis",
                    initialValue: 0,
                    in: {
                      $add: [
                        "$$value",
                        { $sum: { $ifNull: ["$$this.overdue.amount", [0]] } },
                      ],
                    },
                  },
                },
                { $ifNull: ["$processingFee", 0] },
              ],
            },
            overdueAmount: {
              $reduce: {
                input: "$emis",
                initialValue: 0,
                in: {
                  $add: [
                    "$$value",
                    { $sum: { $ifNull: ["$$this.overdue.amount", [0]] } },
                  ],
                },
              },
            },
            paidEmisCount: {
              $size: {
                $filter: {
                  input: "$emis",
                  as: "emi",
                  cond: { $eq: ["$$emi.status", "Paid"] },
                },
              },
            },
            remainingTenure: {
              $size: {
                $filter: {
                  input: "$emis",
                  as: "emi",
                  cond: { $ne: ["$$emi.status", "Paid"] },
                },
              },
            },
            nextEmiDueDate: {
              $min: {
                $map: {
                  input: {
                    $filter: {
                      input: "$emis",
                      as: "emi",
                      cond: { $ne: ["$$emi.status", "Paid"] },
                    },
                  },
                  as: "f",
                  in: "$$f.dueDate",
                },
              },
            },
          },
        },
      },
      {
        $addFields: {
          "repaymentStats.remainingPrincipal": {
            $multiply: [
              {
                $divide: [
                  { $ifNull: ["$principalAmount", 0] },
                  {
                    $cond: [{ $gt: ["$tenureMonths", 0] }, "$tenureMonths", 1],
                  },
                ],
              },
              "$repaymentStats.remainingTenure",
            ],
          },
        },
      },
      { $project: { emis: 0 } },
    ];

    if (collationConfig) {
      loans = await Loan.aggregate(pipeline).collation(collationConfig);
    } else {
      loans = await Loan.aggregate(pipeline);
    }
  } else {
    const findQuery = Loan.find(query)
      .select(
        "loanNumber customerName mobileNumbers guarantorName guarantorMobileNumbers monthlyEMI tenureMonths status isSeized clientResponse nextFollowUpDate createdBy updatedBy createdAt principalAmount vehicleNumber chassisNumber engineNumber typeOfVehicle modelYear ywBoard dealerName dealerNumber hpEntry fcDate insuranceDate rtoWorkPending annualInterestRate processingFee emiStartDate emiEndDate customerPhoto houseLocation.link",
      )
      .sort(sortConfig)
      .skip(skip)
      .limit(limit)
      .lean();

    if (collationConfig) {
      loans = await findQuery.collation(collationConfig);
    } else {
      loans = await findQuery;
    }
  }
  const dbTime = (performance.now() - dbStart).toFixed(2);

  // 2. Performance: Serialization & Formatting
  const serStart = performance.now();
  // Red circled T: tenure over but EMIs still unpaid. Vehicle loans have no remaining-EMIs
  // counter, so check the EMI records - only for this page's loans whose last EMI date has passed.
  const tenureCandidates = loans.filter(
    (l) => VEHICLE_STATUSES.includes(l.status) && l.emiEndDate && new Date(l.emiEndDate) < istTodayStart(),
  );
  const tenureOverIds = new Set();
  if (tenureCandidates.length > 0) {
    const unpaid = await EMI.aggregate([
      { $match: { loanId: { $in: tenureCandidates.map((l) => l._id) }, status: { $ne: "Paid" } } },
      { $group: { _id: "$loanId" } },
    ]);
    unpaid.forEach((u) => tenureOverIds.add(String(u._id)));
  }

  const formattedLoans = loans.map((loan) => {
    // RESTORE NESTED STRUCTURE: Frontend expects these specific paths
    return {
      _id: loan._id,
      tenureOver: tenureOverIds.has(String(loan._id)),
      customerDetails: {
        customerName: loan.customerName,
        address: loan.address,
        ownRent: loan.ownRent,
        mobileNumbers: loan.mobileNumbers || [],
        // Only a yes/no for the list's pin - the map link itself is not sent here
        hasHouseLocation: !!(loan.houseLocation && loan.houseLocation.link),
        panNumber: loan.panNumber,
        aadharNumber: loan.aadharNumber,
        guarantorName: loan.guarantorName,
        guarantorMobileNumbers: loan.guarantorMobileNumbers || [],
      },
      loanTerms: {
        loanNumber: loan.loanNumber,
        principalAmount: loan.principalAmount,
        annualInterestRate: loan.annualInterestRate,
        processingFee: loan.processingFee,
        tenureType: loan.tenureType,
        tenureMonths: loan.tenureMonths,
        emiStartDate: loan.emiStartDate,
        emiEndDate: loan.emiEndDate,
        monthlyEMI: loan.monthlyEMI,
      },
      vehicleInformation: {
        vehicleNumber: loan.vehicleNumber,
        chassisNumber: loan.chassisNumber,
        engineNumber: loan.engineNumber,
        typeOfVehicle: loan.typeOfVehicle,
        modelYear: loan.modelYear,
        ywBoard: loan.ywBoard,
        dealerName: loan.dealerName,
        dealerNumber: loan.dealerNumber,
        hpEntry: loan.hpEntry,
        fcDate: loan.fcDate,
        insuranceDate: loan.insuranceDate,
        rtoWorkPending: loan.rtoWorkPending,
      },
      status: {
        status: loan.status,
        isSeized: loan.isSeized,
        clientResponse: loan.clientResponse,
        nextFollowUpDate: loan.nextFollowUpDate,
        docChecklist: loan.docChecklist,
        remarks: loan.remarks,
      },
      createdAt: loan.createdAt,
      repaymentStats: loan.repaymentStats || null,
      photoThumbUrl: listPhotoUrl(loan.customerPhoto),
    };
  });

  const responseData = {
    loans: formattedLoans,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    performance: {
      dbTime: `${dbTime}ms`,
      countTime: `${countTime}ms`,
      totalTime: `${(performance.now() - startTotal).toFixed(2)}ms`,
    },
  };

  const serTime = (performance.now() - serStart).toFixed(2);
  const totalTime = (performance.now() - startTotal).toFixed(2);

  console.log(
    `[PERF] getAllLoans - DB: ${dbTime}ms, Ser: ${serTime}ms, Total: ${totalTime}ms, Size: ${JSON.stringify(responseData).length} bytes`,
  );

  // Use the standard sendResponse utility to ensure status: "success" wrapper
  sendResponse(
    res,
    200,
    "success",
    "Loans fetched successfully",
    null,
    responseData,
  );
});

const populateLoanDetails = (query) => {
  return query
    .populate("createdBy", "name")
    .populate("foreclosedBy", "name")
    .populate("updatedBy", "name")
    .populate("approvedBy", "name")
    .populate("rtoWorkUpdatedBy", "name")
    .populate("soldDetails.soldBy", "name")
    .populate("seizedDetails")
    .populate("closureDetails")
    .populate("followupHistory");
};

const getLoanByLoanNumber = asyncHandler(async (req, res, next) => {
  const loan = await populateLoanDetails(
    Loan.findOne({ loanNumber: req.params.loanNumber }),
  );

  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Calculate remaining principal accurately including partial payments
  const emisData = await EMI.find({ loanId: loan._id }).sort({ emiNumber: 1 });
  const Approval = require("../models/Approval");

  const emis = await Promise.all(
    emisData.map(async (emi) => {
      const pendingApproval = await Approval.findOne({
        targetId: emi._id,
        status: "Pending",
      });
      const emiObj = emi.toObject();
      if (pendingApproval) {
        emiObj.pendingApproval = pendingApproval.requestedData;
      }
      return emiObj;
    })
  );

  let remainingTenureCount = 0;

  if (emis && emis.length > 0) {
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

  const principalPerMonth =
    (loan.principalAmount || 0) / (loan.tenureMonths || 1);
  // A loan properly closed via the Foreclose flow (has foreclosureAmount
  // recorded) is fully settled - show 0 rather than the EMI-derived figure,
  // which reflects EMIs that were never individually collected because the
  // loan was paid off in one lump sum. Loans closed WITHOUT foreclosureAmount
  // (legacy/manual closures) still fall through to the recovery logic below.
  const remainingPrincipalAmount =
    loan.status?.toLowerCase() === "closed" && loan.foreclosureAmount
      ? 0
      : Math.ceil(remainingTenureCount * principalPerMonth);

  const formattedLoan = formatLoanResponse(loan);
  formattedLoan.loanTerms.remainingPrincipalAmount = remainingPrincipalAmount;

  // Aggressive recovery logic for foreclosureDetails for older loans
  if (
    loan.status?.toLowerCase() === "closed" &&
    remainingPrincipalAmount > 0 && // Only recover if it wasn't a standard 'Full Pay'
    !loan.foreclosureAmount && // Trigger if 0, null, or undefined
    !loan.soldDetails?.sellAmount // Don't trigger if it's a sold vehicle
  ) {
    // 1. Search for explicit foreclosure/settlement EMI (using both ID and loanNumber)
    const foreclosureEmi = await EMI.findOne({
      $or: [{ loanId: loan._id }, { loanNumber: loan.loanNumber }],
      $or: [
        { paymentMode: { $regex: /foreclosure|settlement|closed/i } },
        { remarks: { $regex: /foreclosure|settlement|closed|final/i } },
      ],
    }).sort({ createdAt: -1 });

    // 2. Fallback to the absolute last paid EMI
    const targetEmi =
      foreclosureEmi ||
      (await EMI.findOne({
        $or: [{ loanId: loan._id }, { loanNumber: loan.loanNumber }],
        status: "Paid",
      }).sort({ dueDate: -1, createdAt: -1 }));

    if (targetEmi) {
      if (!formattedLoan.status.foreclosureDetails) {
        formattedLoan.status.foreclosureDetails = {};
      }

      if (targetEmi.remarks) {
        // Updated regex to prioritize currency symbols/terms and exclude date-like patterns
        const amtMatch =
          targetEmi.remarks.match(
            /(?:Amount|Settlement|₹|Rs\.?)\s*([\d,.]+)/i,
          ) ||
          targetEmi.remarks.match(/[₹]\s*([\d,.]+)/) ||
          targetEmi.remarks.match(/(?<![\/\d])\b([\d,.]+)(?!\s*[\/\d])/); // Avoid numbers surrounded by slashes (dates)
        if (amtMatch) {
          formattedLoan.status.foreclosureDetails.foreclosureAmount =
            parseFloat(amtMatch[1].replace(/,/g, ""));
        }
      }

      if (!formattedLoan.status.foreclosureDetails.foreclosureAmount) {
        formattedLoan.status.foreclosureDetails.foreclosureAmount =
          targetEmi.amountPaid || targetEmi.emiAmount;
      }

      formattedLoan.status.foreclosureDetails.foreclosureDate =
        targetEmi.paymentDate || targetEmi.createdAt;
    }

    // Final fallback for amount: check loan's own remarks
    if (
      !formattedLoan.status.foreclosureDetails?.foreclosureAmount &&
      loan.remarks
    ) {
      const loanAmtMatch =
        loan.remarks.match(/(?:Amount|Settlement|₹|Rs\.?)\s*([\d,.]+)/i) ||
        loan.remarks.match(/[₹]\s*([\d,.]+)/) ||
        loan.remarks.match(/(?<![\/\d])\b([\d,.]+)(?!\s*[\/\d])/);
      if (loanAmtMatch) {
        if (!formattedLoan.status.foreclosureDetails)
          formattedLoan.status.foreclosureDetails = {};
        formattedLoan.status.foreclosureDetails.foreclosureAmount = parseFloat(
          loanAmtMatch[1].replace(/,/g, ""),
        );
      }
    }

    // Processed By Fallback: Use creator if specific's processor is unknown
    if (
      !formattedLoan.status.foreclosureDetails?.foreclosedBy &&
      !loan.foreclosedBy
    ) {
      if (!formattedLoan.status.foreclosureDetails)
        formattedLoan.status.foreclosureDetails = {};
      formattedLoan.status.foreclosureDetails.foreclosedBy =
        loan.createdBy?.name || "System";
    }

    // Ensure we ALWAYS have a date for closed loans (using updatedAt as absolute fallback)
    if (!formattedLoan.status.foreclosureDetails?.foreclosureDate) {
      if (!formattedLoan.status.foreclosureDetails)
        formattedLoan.status.foreclosureDetails = {};
      formattedLoan.status.foreclosureDetails.foreclosureDate =
        loan.foreclosureDate || loan.updatedAt;
    }
  }

  sendResponse(res, 200, "success", "Loan found", null, formattedLoan);
});

const getLoanById = asyncHandler(async (req, res, next) => {
  if (
    !mongoose.Types.ObjectId.isValid(req.params.id) ||
    req.params.id === "undefined"
  ) {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }
  const loan = await populateLoanDetails(Loan.findById(req.params.id));
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Calculate remaining principal accurately including partial payments
  const emisData = await EMI.find({ loanId: loan._id }).sort({ emiNumber: 1 });
  const Approval = require("../models/Approval");

  const emis = await Promise.all(
    emisData.map(async (emi) => {
      const pendingApproval = await Approval.findOne({
        targetId: emi._id,
        status: "Pending",
      });
      const emiObj = emi.toObject();
      if (pendingApproval) {
        emiObj.pendingApproval = pendingApproval.requestedData;
      }
      return emiObj;
    })
  );

  let remainingTenureCount = 0;

  if (emis && emis.length > 0) {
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

  const principalPerMonth =
    (loan.principalAmount || 0) / (loan.tenureMonths || 1);
  // A loan properly closed via the Foreclose flow (has foreclosureAmount
  // recorded) is fully settled - show 0 rather than the EMI-derived figure,
  // which reflects EMIs that were never individually collected because the
  // loan was paid off in one lump sum. Loans closed WITHOUT foreclosureAmount
  // (legacy/manual closures) still fall through to the recovery logic below.
  const remainingPrincipalAmount =
    loan.status?.toLowerCase() === "closed" && loan.foreclosureAmount
      ? 0
      : Math.ceil(remainingTenureCount * principalPerMonth);

  const formattedLoan = formatLoanResponse(loan);
  formattedLoan.loanTerms.remainingPrincipalAmount = remainingPrincipalAmount;

  // Aggressive recovery logic for foreclosureDetails for older loans
  if (
    loan.status?.toLowerCase() === "closed" &&
    remainingPrincipalAmount > 0 && // Only recover if it wasn't a standard 'Full Pay'
    !loan.foreclosureAmount && // Trigger if 0, null, or undefined
    !loan.soldDetails?.sellAmount // Don't trigger if it's a sold vehicle
  ) {
    // 1. Search for explicit foreclosure/settlement EMI
    const foreclosureEmi = await EMI.findOne({
      $or: [{ loanId: loan._id }, { loanNumber: loan.loanNumber }],
      $or: [
        { paymentMode: { $regex: /foreclosure|settlement|closed/i } },
        { remarks: { $regex: /foreclosure|settlement|closed|final/i } },
      ],
    }).sort({ createdAt: -1 });

    // 2. Fallback to the absolute last paid EMI
    const targetEmi =
      foreclosureEmi ||
      (await EMI.findOne({
        $or: [{ loanId: loan._id }, { loanNumber: loan.loanNumber }],
        status: "Paid",
      }).sort({ dueDate: -1, createdAt: -1 }));

    if (targetEmi) {
      if (!formattedLoan.status.foreclosureDetails) {
        formattedLoan.status.foreclosureDetails = {};
      }

      if (targetEmi.remarks) {
        // Updated regex to prioritize currency symbols/terms and exclude date-like patterns
        const amtMatch =
          targetEmi.remarks.match(
            /(?:Amount|Settlement|₹|Rs\.?)\s*([\d,.]+)/i,
          ) ||
          targetEmi.remarks.match(/[₹]\s*([\d,.]+)/) ||
          targetEmi.remarks.match(/(?<![\/\d])\b([\d,.]+)(?!\s*[\/\d])/); // Avoid numbers surrounded by slashes (dates)
        if (amtMatch) {
          formattedLoan.status.foreclosureDetails.foreclosureAmount =
            parseFloat(amtMatch[1].replace(/,/g, ""));
        }
      }

      if (!formattedLoan.status.foreclosureDetails.foreclosureAmount) {
        formattedLoan.status.foreclosureDetails.foreclosureAmount =
          targetEmi.amountPaid || targetEmi.emiAmount;
      }

      formattedLoan.status.foreclosureDetails.foreclosureDate =
        targetEmi.paymentDate || targetEmi.createdAt;
    }

    // Final fallback for amount: check loan's own remarks
    if (
      !formattedLoan.status.foreclosureDetails?.foreclosureAmount &&
      loan.remarks
    ) {
      const loanAmtMatch =
        loan.remarks.match(/(?:Amount|Settlement|₹|Rs\.?)\s*([\d,.]+)/i) ||
        loan.remarks.match(/[₹]\s*([\d,.]+)/) ||
        loan.remarks.match(/(?<![\/\d])\b([\d,.]+)(?!\s*[\/\d])/);
      if (loanAmtMatch) {
        if (!formattedLoan.status.foreclosureDetails)
          formattedLoan.status.foreclosureDetails = {};
        formattedLoan.status.foreclosureDetails.foreclosureAmount = parseFloat(
          loanAmtMatch[1].replace(/,/g, ""),
        );
      }
    }

    // Processed By Fallback: Use creator if specific's processor is unknown
    if (
      !formattedLoan.status.foreclosureDetails?.foreclosedBy &&
      !loan.foreclosedBy
    ) {
      if (!formattedLoan.status.foreclosureDetails)
        formattedLoan.status.foreclosureDetails = {};
      formattedLoan.status.foreclosureDetails.foreclosedBy =
        loan.createdBy?.name || "System";
    }

    // Ensure we ALWAYS have a date for closed loans (using updatedAt as absolute fallback)
    if (!formattedLoan.status.foreclosureDetails?.foreclosureDate) {
      if (!formattedLoan.status.foreclosureDetails)
        formattedLoan.status.foreclosureDetails = {};
      formattedLoan.status.foreclosureDetails.foreclosureDate =
        loan.foreclosureDate || loan.updatedAt;
    }
  }

  sendResponse(res, 200, "success", "Loan found", null, formattedLoan);
});

// ROI (XIRR + absolute return) for a single loan - on-demand only, not
// part of the main loan fetch, since it isn't needed until the ROI card
// at the bottom of the loan page is actually viewed.
const getLoanROI = asyncHandler(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }
  const loan = await Loan.findById(req.params.id).lean();
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }
  const emis = await EMI.find({ loanId: loan._id, loanModel: "Loan" }).lean();
  const { vehicleLoanFlows, computeROI, originalXirr } = require("../utils/loanROI");
  const { hist, future, pending } = vehicleLoanFlows(loan, emis);
  const roi = computeROI(hist, future, pending);
  roi.originalXirr = originalXirr(loan, emis, "principalAmount"); // shown in brackets beside the Realistic XIRR

  sendResponse(res, 200, "success", "Loan ROI calculated", null, roi);
});

const updateLoan = asyncHandler(async (req, res, next) => {
  if (
    !mongoose.Types.ObjectId.isValid(req.params.id) ||
    req.params.id === "undefined"
  ) {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }
  let loan = await Loan.findById(req.params.id);
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Moving a loan INTO "For Seizing" needs the customer notice (WhatsApp +
  // SMS popup) to have been sent first - for everyone, Super Admin included.
  // Later saves while it already is For Seizing don't need a new one.
  const movingToForSeizing =
    req.body?.status?.status === "For Seizing" && loan.status !== "For Seizing";
  const seizingNotice = movingToForSeizing
    ? buildSeizingNotice(req.body.seizingNotice, req.user)
    : null;

  // If employee, create approval request instead of saving directly
  const isSuperAdmin = req.user.role === "SUPER_ADMIN";
  if (!isSuperAdmin) {
    const { computeLoanDiff } = require("../utils/loanDiff");
    const Approval = require("../models/Approval");
    const { notifyAdmins } = require("./notificationController");

    // The notice has already gone out, so it is recorded on the loan now
    // even though the status change itself still waits for approval.
    if (seizingNotice) loan.seizingNotices = [...(loan.seizingNotices || []), seizingNotice];

    // Save clientResponse and nextFollowUpDate directly — for vehicle loans these are inside status object
    const statusObj = req.body.status || {};
    const newClientResponse = statusObj.clientResponse !== undefined ? statusObj.clientResponse : req.body.clientResponse;
    const newNextFollowUpDate = statusObj.nextFollowUpDate !== undefined ? statusObj.nextFollowUpDate : req.body.nextFollowUpDate;
    if (newClientResponse !== undefined) loan.clientResponse = newClientResponse;
    if (newNextFollowUpDate !== undefined) loan.nextFollowUpDate = newNextFollowUpDate ? new Date(newNextFollowUpDate) : null;
    loan.updatedBy = req.user._id;
    await loan.save();

    // Flatten customerDetails for diff comparison. Uses vehicleInformation
    // (not vehicleDetails - that key doesn't exist in the payload at all,
    // which silently made every RTO-only change look like "no changes",
    // since none of the RTO fields ever made it into flatBody below).
    // ...req.body.status last so its own "status" key (the plain
    // Active/Closed/Seized/Pending string) wins over the earlier
    // ...req.body spread, which would otherwise leave flatBody.status
    // holding the whole nested status object instead of the string
    // computeLoanDiff expects to compare against loan.status.
    // Reject anything that is not a Google Maps link before it goes for approval.
    normalizeHouseLocation(req.body.customerDetails?.houseLocation);
    const flatBody = { ...req.body, ...req.body.customerDetails, ...req.body.loanTerms, ...req.body.vehicleInformation, ...req.body.status };
    const changes = computeLoanDiff(loan, flatBody);

    if (changes.length === 0) {
      return sendResponse(res, 200, "success", "No changes detected", null, loan);
    }

    await Approval.create({
      requestType: "LOAN_EDIT",
      targetId: loan._id,
      targetModel: "Loan",
      loanNumber: loan.loanNumber,
      customerName: loan.customerName || "—",
      requestedBy: req.user._id,
      requestedData: { changes, newValues: req.body, ...(seizingNotice && { seizingNotice }) },
      status: "Pending",
    });

    await notifyAdmins({
      senderId: req.user._id,
      type: "LOAN_EDIT_REQUEST",
      title: "Loan Edit Approval Request",
      message: `Employee ${req.user.name} requested changes to loan ${loan.loanNumber} (${loan.customerName || "—"}). ${changes.length} field(s) changed.`,
      data: { loanNumber: loan.loanNumber, changes },
    });

    return sendResponse(res, 200, "success", "Changes submitted for approval", null, loan);
  }

  const {
    customerDetails,
    loanTerms,
    vehicleInformation,
    status: statusObj,
    clientResponse: topLevelClientResponse,
    nextFollowUpDate: topLevelNextFollowUpDate,
  } = req.body;

  // Global Loan Number Uniqueness Check
  if (loanTerms?.loanNumber && loanTerms.loanNumber !== loan.loanNumber) {
    const existingLoanWithNumber = await Promise.all([
      Loan.findOne({ loanNumber: loanTerms.loanNumber }),
      WeeklyLoan.findOne({ loanNumber: loanTerms.loanNumber }),
      DailyLoan.findOne({ loanNumber: loanTerms.loanNumber }),
    ]);

    if (existingLoanWithNumber.some((l) => l !== null)) {
      return next(new ErrorHandler("Loan number already exists", 400));
    }
  }

  // Vehicle Active-Loan Uniqueness Check - only when the vehicle number is
  // actually being changed to a different one; re-saving the loan's own
  // unchanged vehicle number must never trip this against itself.
  if (
    vehicleInformation?.vehicleNumber &&
    vehicleInformation.vehicleNumber !== loan.vehicleNumber
  ) {
    const activeVehicleLoan = await Loan.findOne({
      vehicleNumber: vehicleInformation.vehicleNumber.toUpperCase(),
      status: { $ne: "Closed" },
      _id: { $ne: loan._id },
    });
    if (activeVehicleLoan) {
      return next(
        new ErrorHandler(
          `This vehicle already has an active loan: ${activeVehicleLoan.loanNumber} (${activeVehicleLoan.status})`,
          400,
        ),
      );
    }
  }

  // Support nested foreclosureDetails in status object
  const foreclosureDetails = statusObj?.foreclosureDetails;

  const currentPrincipal =
    loanTerms?.principalAmount !== undefined
      ? loanTerms.principalAmount
      : loan.principalAmount;
  const currentRoi =
    loanTerms?.annualInterestRate !== undefined
      ? loanTerms.annualInterestRate
      : loan.annualInterestRate;
  const currentTenure =
    loanTerms?.tenureMonths !== undefined
      ? loanTerms.tenureMonths
      : loan.tenureMonths;

  const monthlyEMI = calculateEMI(currentPrincipal, currentRoi, currentTenure);
  const calculatedTotalInterest = Math.ceil(
    parseFloat(currentPrincipal) *
      (parseFloat(currentRoi) / 100) *
      parseInt(currentTenure),
  );

  // Detect a genuine change anywhere in the RTO Work section (not just the
  // brand-new fields, but also the existing HP Entry/checklist that now
  // live inside it) so "Last Updated By" only moves when this section
  // itself was actually touched - not on every unrelated loan edit.
  let rtoWorkChanged = false;
  if (vehicleInformation) {
    const newRtoWork = Array.isArray(vehicleInformation.rtoWorkPending)
      ? vehicleInformation.rtoWorkPending
      : loan.rtoWorkPending || [];
    const oldRtoWork = loan.rtoWorkPending || [];
    const rtoWorkListChanged =
      newRtoWork.length !== oldRtoWork.length ||
      newRtoWork.some((w, i) => w !== oldRtoWork[i]);

    const toDateKey = (d) => (d ? new Date(d).toISOString().split("T")[0] : "");

    rtoWorkChanged =
      rtoWorkListChanged ||
      (vehicleInformation.hpEntry !== undefined && vehicleInformation.hpEntry !== loan.hpEntry) ||
      (vehicleInformation.rtoWorkStatus !== undefined && vehicleInformation.rtoWorkStatus !== loan.rtoWorkStatus) ||
      (vehicleInformation.rtoDocsSubmittedDate !== undefined &&
        toDateKey(vehicleInformation.rtoDocsSubmittedDate) !== toDateKey(loan.rtoDocsSubmittedDate)) ||
      (vehicleInformation.rtoCompletedDate !== undefined &&
        toDateKey(vehicleInformation.rtoCompletedDate) !== toDateKey(loan.rtoCompletedDate)) ||
      (vehicleInformation.rtoNotes !== undefined && vehicleInformation.rtoNotes !== (loan.rtoNotes || ""));
  }

  // Computed once so both `status` and the `seizedDate` stamp below agree -
  // previously only updateSeizedStatus's dedicated "Seized" button stamped
  // seizedDate, so a loan marked Seized directly from this general edit
  // form (e.g. loan 30) never got a seize date, leaving the Seized
  // Vehicles list unable to show "days since seized" for it (reported by
  // Karthik 2026-10-01).
  const derivedStatus =
    statusObj?.status ||
    (foreclosureDetails?.foreclosureDate
      ? "Closed"
      : statusObj?.isSeized || loan.isSeized
        ? "Seized"
        : "Active");

  const updateData = {
    // Flatten customerDetails
    ...(customerDetails && {
      customerName: customerDetails.customerName,
      address: customerDetails.address,
      // undefined = not sent (leave as is), null = removed, object = new value
      houseLocation: normalizeHouseLocation(customerDetails.houseLocation),
      ownRent: customerDetails.ownRent,
      mobileNumbers: customerDetails.mobileNumbers,
      panNumber: customerDetails.panNumber,
      aadharNumber: customerDetails.aadharNumber,
      guarantorName: customerDetails.guarantorName,
      guarantorMobileNumbers: customerDetails.guarantorMobileNumbers,
    }),
    // Flatten loanTerms
    ...(loanTerms && {
      loanNumber: loanTerms.loanNumber,
      principalAmount: loanTerms.disbursement?.length > 0 
        ? loanTerms.disbursement.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0)
        : loanTerms.principalAmount,
      processingFeeRate: loanTerms.processingFeeRate,
      processingFee: loanTerms.processingFee,
      tenureMonths: loanTerms.tenureMonths,
      annualInterestRate: loanTerms.annualInterestRate,
      dateLoanDisbursed: loanTerms.dateLoanDisbursed,
      emiStartDate: loanTerms.emiStartDate,
      emiEndDate: loanTerms.emiEndDate,
      paymentMode: loanTerms.paymentMode,
      chequeNumber: loanTerms.chequeNumber,
      disbursement: loanTerms.disbursement || loan.disbursement,
    }),
    // Flatten vehicleInformation
    ...(vehicleInformation && {
      vehicleNumber: vehicleInformation.vehicleNumber,
      chassisNumber: vehicleInformation.chassisNumber,
      engineNumber: vehicleInformation.engineNumber,
      modelYear: vehicleInformation.modelYear,
      typeOfVehicle: vehicleInformation.typeOfVehicle,
      ywBoard: vehicleInformation.ywBoard,
      dealerName: vehicleInformation.dealerName,
      dealerNumber: vehicleInformation.dealerNumber,
      fcDate: vehicleInformation.fcDate,
      insuranceDate: vehicleInformation.insuranceDate,
      rtoWorkPending: vehicleInformation.rtoWorkPending,
      hpEntry: vehicleInformation.hpEntry || loan.hpEntry,
      rtoWorkStatus: vehicleInformation.rtoWorkStatus || loan.rtoWorkStatus,
      rtoDocsSubmittedDate:
        vehicleInformation.rtoDocsSubmittedDate !== undefined
          ? vehicleInformation.rtoDocsSubmittedDate || null
          : loan.rtoDocsSubmittedDate,
      rtoCompletedDate:
        vehicleInformation.rtoCompletedDate !== undefined
          ? vehicleInformation.rtoCompletedDate || null
          : loan.rtoCompletedDate,
      rtoNotes:
        vehicleInformation.rtoNotes !== undefined
          ? vehicleInformation.rtoNotes
          : loan.rtoNotes,
    }),
    ...(rtoWorkChanged && {
      rtoWorkUpdatedBy: req.user._id,
      rtoWorkUpdatedAt: new Date(),
    }),
    // Automatic Status Derivation
    status: derivedStatus,
    // Stamp the seize date the first time a loan becomes Seized through
    // this general edit path, same as updateSeizedStatus's dedicated
    // button already does - only when it doesn't already have one, so a
    // later unrelated edit (e.g. a phone number change) while the loan
    // stays Seized never resets the "days since seized" count back to 0.
    seizedDate:
      derivedStatus === "Seized" ? loan.seizedDate || new Date() : loan.seizedDate,

    paymentStatus: statusObj?.paymentStatus || loan.paymentStatus,
    // isSeized/seizedStatus derived from the Status dropdown itself, not
    // trusted as a raw echoed field - the dropdown only ever sends
    // status.status ("Active"/"Closed"/"Seized"/"Pending"), never a
    // deliberately-updated isSeized flag, so echoing statusObj.isSeized
    // back just replayed whatever stale value the form loaded with. This
    // is what let a direct "Seized" edit here never show up in the
    // isSeized-filtered Seized Vehicles sidebar list. A vehicle already
    // Sold is a terminal state (see updateSeizedStatus) and must never be
    // re-derived from this general edit path.
    isSeized:
      loan.seizedStatus === "Sold"
        ? loan.isSeized
        : statusObj?.status !== undefined
          ? statusObj.status === "Seized" || statusObj.status === "For Seizing"
          : statusObj?.isSeized !== undefined
            ? statusObj.isSeized
            : loan.isSeized,
    seizedStatus:
      loan.seizedStatus === "Sold"
        ? loan.seizedStatus
        : statusObj?.status === "Seized" || statusObj?.status === "For Seizing"
          ? statusObj.status
          : loan.seizedStatus,
    docChecklist: statusObj?.docChecklist || loan.docChecklist,
    remarks: statusObj?.remarks || loan.remarks,
    clientResponse:
      statusObj?.clientResponse !== undefined
        ? statusObj.clientResponse
        : topLevelClientResponse !== undefined
          ? topLevelClientResponse
          : loan.clientResponse,
    nextFollowUpDate:
      statusObj?.nextFollowUpDate !== undefined
        ? statusObj.nextFollowUpDate || null
        : topLevelNextFollowUpDate !== undefined
          ? topLevelNextFollowUpDate || null
          : loan.nextFollowUpDate,

    // Flatten foreclosureDetails with sanitization
    foreclosedBy:
      extractId(foreclosureDetails?.foreclosedBy) || loan.foreclosedBy,
    foreclosureDate:
      foreclosureDetails?.foreclosureDate || loan.foreclosureDate,
    foreclosureAmount:
      foreclosureDetails?.foreclosureAmount !== undefined &&
      foreclosureDetails?.foreclosureAmount !== ""
        ? foreclosureDetails.foreclosureAmount
        : loan.foreclosureAmount,

    monthlyEMI,
    totalInterestAmount: calculatedTotalInterest,
    updatedBy: req.user._id,
  };

  loan = await Loan.findByIdAndUpdate(req.params.id, updateData, {
    new: true,
    runValidators: true,
  });

  if (seizingNotice) {
    loan = await Loan.findByIdAndUpdate(
      loan._id,
      { $push: { seizingNotices: seizingNotice } },
      { new: true, timestamps: false },
    );
  }

  // Handle SeizedVehicle, ClosedLoan, and Followup records after update
  if (updateData.status === "Seized" || updateData.isSeized) {
    await SeizedVehicle.findOneAndUpdate(
      { loanId: loan._id },
      {
        loanId: loan._id,
        loanModel: "Loan",
        seizedDate: loan.seizedDate || new Date(),
        status: loan.seizedStatus || "For Seizing",
        remarks: `Auto-created/updated via Loan sync. ${loan.remarks || ""}`,
        createdBy: req.user._id,
      },
      { upsert: true, new: true },
    );
  }

  if (
    updateData.status === "Closed" &&
    (updateData.foreclosureDate || loan.foreclosureDate)
  ) {
    await ClosedLoan.findOneAndUpdate(
      { loanId: loan._id },
      {
        loanId: loan._id,
        loanModel: "Loan",
        closureType: loan.soldDetails?.sellAmount ? "Sold" : "Foreclosure",
        closureDate: loan.foreclosureDate || new Date(),
        amount: loan.foreclosureAmount || 0,
        processedBy: loan.foreclosedBy || req.user._id,
        soldDetails: loan.soldDetails,
        remarks: `Auto-created/updated via Loan sync. ${loan.remarks || ""}`,
      },
      { upsert: true, new: true },
    );
  }

  if (
    topLevelClientResponse ||
    topLevelNextFollowUpDate ||
    statusObj?.clientResponse
  ) {
    await Followup.create({
      loanId: loan._id,
      loanModel: "Loan",
      loanType: "Monthly",
      followupDate: new Date(),
      clientResponse:
        topLevelClientResponse ||
        statusObj?.clientResponse ||
        loan.clientResponse,
      remarks: loan.remarks,
      nextFollowupDate: topLevelNextFollowUpDate || statusObj?.nextFollowUpDate,
      followedUpBy: req.user._id,
    });
  }

  // Refetch to include virtuals
  loan = await populateLoanDetails(Loan.findById(loan._id));

  // Synchronize EMIs if relevant terms changed
  if (loanTerms || customerDetails || (statusObj && statusObj.status)) {
    const emis = await EMI.find({ loanId: loan._id }).sort({ emiNumber: 1 });
    const oldTenure = emis.length;
    const newTenure = parseInt(currentTenure);
    const newEmiStartDate = loanTerms?.emiStartDate
      ? new Date(loanTerms.emiStartDate)
      : new Date(loan.emiStartDate);

    // 1. Update existing EMIs
    const updatePromises = emis.map((emi, index) => {
      const emiNum = index + 1;
      const updates = {};
      let hasChanges = false;

      // Update denormalized info only if different
      if (emi.customerName !== loan.customerName) {
        updates.customerName = loan.customerName;
        hasChanges = true;
      }
      if (emi.loanNumber !== loan.loanNumber) {
        updates.loanNumber = loan.loanNumber;
        hasChanges = true;
      }

      // Update EMI amount for pending/partially paid EMIs
      if (emi.status !== "Paid") {
        if (emi.emiAmount !== monthlyEMI) {
          updates.emiAmount = monthlyEMI;
          hasChanges = true;
        }
      }

      // Update due dates based on new emiStartDate
      const newDueDate = addMonths(new Date(newEmiStartDate), emiNum - 1);
      if (
        !emi.dueDate ||
        new Date(emi.dueDate).getTime() !== new Date(newDueDate).getTime()
      ) {
        updates.dueDate = newDueDate;
        hasChanges = true;
      }

      if (hasChanges) {
        // Note: updatedBy is intentionally NOT set here, and timestamps:false
        // stops Mongoose auto-bumping updatedAt too. This is a schedule sync
        // (dates/amounts recalculated after a loan edit), not an actual
        // payment - the "Last Updated" column (name AND date) should only
        // reflect real payment activity, stamped separately in the payment
        // recording flow (customercontroller.js / approvalController.js).
        return EMI.findByIdAndUpdate(emi._id, updates, { timestamps: false });
      }

      return null;
    });

    await Promise.all(updatePromises.filter((p) => p !== null));

    // 2. Handle Tenure Increase
    if (newTenure > oldTenure) {
      const extraEmis = [];
      for (let i = oldTenure + 1; i <= newTenure; i++) {
        extraEmis.push({
          loanId: loan._id,
          loanNumber: loan.loanNumber,
          customerName: loan.customerName,
          emiNumber: i,
          dueDate: addMonths(new Date(newEmiStartDate), i - 1),
          emiAmount: monthlyEMI,
          status: "Pending",
        });
      }
      if (extraEmis.length > 0) {
        await EMI.insertMany(extraEmis);
      }
    }
    // 3. Handle Tenure Decrease
    else if (newTenure < oldTenure) {
      // Remove extra EMIs only if they are Pending
      await EMI.deleteMany({
        loanId: loan._id,
        emiNumber: { $gt: newTenure },
        status: "Pending",
      });
    }
  }

  sendResponse(
    res,
    200,
    "success",
    "Loan updated and EMIs synchronized successfully",
    null,
    formatLoanResponse(loan),
  );
});

const toggleSeizedStatus = asyncHandler(async (req, res, next) => {
  if (
    !mongoose.Types.ObjectId.isValid(req.params.id) ||
    req.params.id === "undefined"
  ) {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }
  const loan = await Loan.findById(req.params.id);
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  if (!loan.isSeized) {
    // Marking For Seizing: the customer must have been sent the notice first
    // (the popup sends it along), for everyone including the Super Admin.
    // Anyone else's request waits for Super Admin approval - the notice has
    // already gone out, so it is saved on the loan straight away.
    const notice = buildSeizingNotice(req.body?.notice, req.user);

    if (req.user.role === "SUPER_ADMIN") {
      await applyForSeizing(loan, req.user._id, notice);
    } else {
      const Approval = require("../models/Approval");
      const alreadyAsked = await Approval.findOne({
        requestType: "FOR_SEIZING",
        targetId: loan._id,
        status: "Pending",
      });
      if (alreadyAsked) {
        return next(new ErrorHandler("A request to mark this vehicle For Seizing is already waiting for approval", 400));
      }

      await Loan.updateOne({ _id: loan._id }, { $push: { seizingNotices: notice } }, { timestamps: false });
      await Approval.create({
        requestType: "FOR_SEIZING",
        targetId: loan._id,
        targetModel: "Loan",
        loanNumber: loan.loanNumber,
        customerName: loan.customerName || "—",
        requestedBy: req.user._id,
        requestedData: { notice, summary: "Mark vehicle For Seizing" },
        status: "Pending",
      });
      await notifyAdmins({
        senderId: req.user._id,
        type: "LOAN_EDIT_REQUEST",
        title: "For Seizing Approval Request",
        message: `${req.user.name} sent the seizing notice and asked to mark loan ${loan.loanNumber} (${loan.customerName || "—"}) For Seizing.`,
        data: { loanNumber: loan.loanNumber },
      });
      return sendResponse(res, 200, "success", "Seizing notice recorded. The request was sent to the Super Admin for approval", null, formatLoanResponse(loan));
    }
  } else {
    // Un-seizing: revert to Active.
    loan.isSeized = false;
    loan.status = "Active";
    loan.seizedDate = undefined;
    loan.seizedStatus = undefined;
    await loan.save();
    // Could also delete the SeizedVehicle record; it is marked Re-activate instead.
    await SeizedVehicle.findOneAndUpdate(
      { loanId: loan._id },
      { status: "Re-activate", remarks: "Status toggled back to Active" },
    );
  }

  sendResponse(
    res,
    200,
    "success",
    `Loan ${loan.isSeized ? "seized" : "unseized"} successfully`,
    null,
    formatLoanResponse(loan),
  );
});
// export all values
const getPendingPayments = asyncHandler(async (req, res, next) => {
  const {
    customerName,
    loanNumber,
    vehicleNumber,
    mobileNumber,
    status,
    nextFollowUpDate,
    loanType: queryLoanType,
  } = req.query;
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 25;
  const skip = (page - 1) * limit;

  let query = { status: { $ne: "Closed" } };

  if (customerName) {
    query.customerName = { $regex: customerName, $options: "i" };
  }
  if (loanNumber) {
    query.loanNumber = { $regex: loanNumber, $options: "i" };
  }
  if (vehicleNumber) {
    query.vehicleNumber = { $regex: vehicleNumber, $options: "i" };
  }
  if (nextFollowUpDate) {
    const start = normalizeToMidnight(new Date(nextFollowUpDate));
    const end = normalizeToEndOfDay(new Date(nextFollowUpDate));
    query.nextFollowUpDate = { $gte: start, $lte: end };
  }

  const now = normalizeToEndOfDay(new Date());

  const getPipeline = (modelName, loanType) => {
    let matchQuery = { ...query };

    if (mobileNumber) {
      matchQuery.$or = [
        { mobileNumbers: { $regex: mobileNumber, $options: "i" } },
        { guarantorMobileNumbers: { $regex: mobileNumber, $options: "i" } },
      ];
    }

    const emiColl = modelName === "InterestLoan" ? "interestemis" : "emis";
    const emiForeignField = modelName === "InterestLoan" ? "interestLoanId" : "loanId";

    let pipeline = [
      { $match: matchQuery },
      {
        $lookup: {
          from: emiColl,
          localField: "_id",
          foreignField: emiForeignField,
          as: "emis",
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "updatedBy",
          foreignField: "_id",
          as: "updatedByInfo",
        },
      },
      {
        $addFields: {
          updatedBy: { $arrayElemAt: ["$updatedByInfo", 0] },
          pendingEmisList: {
            $filter: {
              input: "$emis",
              as: "emi",
              cond: {
                $and: [
                  { $ne: ["$$emi.status", "Paid"] },
                  // Only an EMI whose due date has arrived is pending. A part payment made ahead on an EMI that
                  // is not due yet (customer paid a little extra towards next month - loan 194, Nov 2026) leaves
                  // nothing due, so it must not put the loan on this list.
                  { $lte: ["$$emi.dueDate", now] },
                  status === "Pending"
                    ? { $in: ["$$emi.status", ["Pending", "Overdue"]] }
                    : status
                      ? { $eq: ["$$emi.status", status] }
                      : {
                          $in: [
                            "$$emi.status",
                            ["Pending", "Partially Paid", "Overdue"],
                          ],
                        },
                ],
              },
            },
          },
        },
      },
      {
        $match: {
          $expr: { $gt: [{ $size: "$pendingEmisList" }, 0] },
        },
      },
      {
        $project: {
          loanId: "$_id",
          loanNumber: 1,
          customerName: 1,
          guarantorName: modelName === "Loan" ? 1 : { $literal: "—" },
          status: 1,
          mobileNumbers: 1,
          guarantorMobileNumbers: 1,
          vehicleNumber: 1,
          model: 1,
          principalAmount: {
            $ifNull: [
              "$principalAmount",
              { $ifNull: ["$disbursementAmount", "$initialPrincipalAmount"] },
            ],
          },
          unpaidMonths: { $size: "$pendingEmisList" },
          // Weekly/Daily/Vehicle only: tenure finished but EMIs still unpaid (red circled T)
          tenureOver:
            modelName === "Loan"
              ? tenureOverExpr({ $size: "$pendingEmisList" }, VEHICLE_STATUSES)
              : ["WeeklyLoan", "DailyLoan"].includes(modelName)
                ? tenureOverExpr({ $size: "$pendingEmisList" })
                : { $literal: false },
          // Amber circled F: the loan is under "For Seizing" (only Vehicle loans can be)
          forSeizing: { $eq: ["$status", "For Seizing"] },
          // The loan's regular EMI: monthlyEMI (Vehicle), emiAmount (Weekly/
          // Daily), else the earliest pending EMI's own amount / interest (Interest
          // loans have no fixed EMI on the loan itself).
          loanEmiAmount: {
            $ifNull: [
              "$monthlyEMI",
              {
                $ifNull: [
                  "$emiAmount",
                  {
                    $ifNull: [
                      { $arrayElemAt: ["$pendingEmisList.emiAmount", 0] },
                      { $arrayElemAt: ["$pendingEmisList.interestAmount", 0] },
                    ],
                  },
                ],
              },
            ],
          },
          totalDueAmount: {
            $reduce: {
              input: "$pendingEmisList",
              initialValue: 0,
              in: {
                $add: [
                  "$$value",
                  {
                    $subtract: [
                      { $toDouble: { $ifNull: ["$$this.emiAmount", { $ifNull: ["$$this.interestAmount", 0] }] } },
                      { $toDouble: { $ifNull: ["$$this.amountPaid", 0] } },
                    ],
                  },
                ],
              },
            },
          },
          penalOverdue: {
            $reduce: {
              input: "$emis",
              initialValue: 0,
              in: {
                $add: [
                  "$$value",
                  { $sum: { $ifNull: ["$$this.overdue.amount", [0]] } },
                ],
              },
            },
          },
          earliestDueDate: { $min: "$pendingEmisList.dueDate" },
          earliestEmiId: {
            $let: {
              vars: {
                overdueEmi: { $arrayElemAt: ["$pendingEmisList", 0] },
              },
              in: { $toString: "$$overdueEmi._id" },
            },
          },
          clientResponse: 1,
          nextFollowUpDate: 1,
          updatedBy: { _id: 1, name: 1 },
          updatedAt: 1,
          paymentStatus: 1,
          customerPhoto: 1,
          loanModel: { $literal: modelName },
          loanType: { $literal: loanType },
        },
      },
    ];
    pipeline.push({
      $sort: loanNumber ? { loanNumber: 1 } : { createdAt: -1 }
    });
    return pipeline;
  };

  const getResultsWithCollation = async (model, pipeline) => {
    if (loanNumber) {
      return await model.aggregate(pipeline).collation({ locale: "en", numericOrdering: true });
    }
    return await model.aggregate(pipeline);
  };

  const promises = [];
  if (!queryLoanType || queryLoanType.toLowerCase() === "monthly") {
    promises.push(getResultsWithCollation(Loan, getPipeline("Loan", "Monthly")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "daily") {
    promises.push(getResultsWithCollation(DailyLoan, getPipeline("DailyLoan", "Daily")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "weekly") {
    promises.push(getResultsWithCollation(WeeklyLoan, getPipeline("WeeklyLoan", "Weekly")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "interest") {
    promises.push(getResultsWithCollation(InterestLoan, getPipeline("InterestLoan", "Interest")));
  } else {
    promises.push(Promise.resolve([]));
  }

  const [monthlyResult, dailyResult, weeklyResult, interestResult] =
    await Promise.all(promises);

  let allResults = [...monthlyResult, ...dailyResult, ...weeklyResult, ...interestResult].sort(
    (a, b) => {
      if (loanNumber) {
        // Numeric sort by loanNumber
        return a.loanNumber.localeCompare(b.loanNumber, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (!a.earliestDueDate) return 1;
      if (!b.earliestDueDate) return -1;
      return new Date(a.earliestDueDate) - new Date(b.earliestDueDate);
    },
  );

  const total = allResults.length;
  // Only this page's rows get a signed thumbnail address (customerPhoto itself
  // stays on the server) - same photoThumbUrl the loan lists use.
  const paginatedResults = allResults.slice(skip, skip + limit).map(({ customerPhoto, ...row }) => ({
    ...row,
    photoThumbUrl: listPhotoUrl(customerPhoto),
  }));

  sendResponse(
    res,
    200,
    "success",
    "Pending payments fetched successfully",
    null,
    {
      payments: paginatedResults,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    },
  );
});

const getPendingEmiDetails = asyncHandler(async (req, res, next) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id) || id === "undefined") {
    return next(new ErrorHandler("Invalid EMI ID provided", 400));
  }

  // First get the loanId for this EMI
  const currentEmi = await EMI.findById(id);
  if (!currentEmi) {
    return next(new ErrorHandler(`EMI details not found for ID: ${id}`, 404));
  }

  const now = normalizeToEndOfDay(new Date());

  // Determine which collection to join with
  let fromCollection = "loans";
  if (currentEmi.loanModel === "DailyLoan") fromCollection = "dailyloans";
  if (currentEmi.loanModel === "WeeklyLoan") fromCollection = "weeklyloans";

  const emiDetails = await EMI.aggregate([
    {
      $match: {
        loanId: new mongoose.Types.ObjectId(currentEmi.loanId),
        status: { $ne: "Paid" },
        // Relax the dueDate check only for the specific EMI being viewed (a part payment ahead on an EMI
        // that is not due yet is not "pending" - same rule as the Pending Payments list)
        $or: [
          { dueDate: { $lte: now } },
          { _id: new mongoose.Types.ObjectId(id) },
        ],
      },
    },
    { $sort: { dueDate: 1 } },
    {
      $lookup: {
        from: "payments",
        localField: "_id",
        foreignField: "emiId",
        as: "paymentRecords",
      },
    },
    {
      $lookup: {
        from: fromCollection,
        localField: "loanId",
        foreignField: "_id",
        as: "loan",
      },
    },
    { $unwind: "$loan" },
    {
      $lookup: {
        from: "users",
        localField: "loan.updatedBy",
        foreignField: "_id",
        as: "updatedUserInfo",
      },
    },
    {
      $unwind: {
        path: "$updatedUserInfo",
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $project: {
        _id: 1,
        loanId: "$loan._id",
        loanModel: { $literal: currentEmi.loanModel || "Loan" },
        loanNumber: "$loan.loanNumber",
        customerName: "$loan.customerName",
        mobileNumbers: {
          $ifNull: [
            "$loan.mobileNumbers",
            {
              $cond: [
                { $ifNull: ["$loan.mobileNumber", false] },
                ["$loan.mobileNumber"],
                [],
              ],
            },
          ],
        },
        address: "$loan.address",
        guarantorName: { $ifNull: ["$loan.guarantorName", "—"] },
        guarantorMobileNumbers: {
          $ifNull: ["$loan.guarantorMobileNumbers", []],
        },
        vehicleNumber: "$loan.vehicleNumber",
        model: "$loan.model",
        engineNumber: "$loan.engineNumber",
        chassisNumber: "$loan.chassisNumber",
        principalAmount: "$loan.principalAmount",
        monthlyEMI: { $ifNull: ["$loan.monthlyEMI", "$emiAmount"] },
        emiAmount: "$emiAmount",
        amountPaid: "$amountPaid",
        status: "$status",
        dueDate: "$dueDate",
        overdue: "$overdue",
        remarks: "$remarks",
        paymentHistory: "$paymentHistory",
        clientResponse: "$loan.clientResponse",
        nextFollowUpDate: "$loan.nextFollowUpDate",
        updatedAt: "$loan.updatedAt",
        updatedBy: { $ifNull: ["$updatedUserInfo.name", "$loan.updatedBy"] },
        emiNumber: 1,
        paymentRecords: 1,
      },
    },
  ]);

  if (!emiDetails || emiDetails.length === 0) {
    return next(new ErrorHandler(`EMI details not found for ID: ${id}`, 404));
  }

  sendResponse(
    res,
    200,
    "success",
    "EMI details fetched successfully",
    null,
    emiDetails,
  );
});

const updatePaymentStatus = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { paymentStatus } = req.body;

  if (!mongoose.Types.ObjectId.isValid(id) || id === "undefined") {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }

  const loan = await Loan.findByIdAndUpdate(
    id,
    { paymentStatus },
    { new: true, runValidators: true },
  );

  if (!loan) {
    return next(new ErrorResponse("Loan not found", 404));
  }

  sendResponse(
    res,
    200,
    "success",
    "Payment status updated successfully",
    null,
    formatLoanResponse(loan),
  );
});

const getFollowupLoans = asyncHandler(async (req, res, next) => {
  const {
    customerName,
    loanNumber,
    vehicleNumber,
    mobileNumber,
    nextFollowUpDate,
    startDate,
    endDate,
    loanType: queryLoanType,
  } = req.query;
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 25;
  const skip = (page - 1) * limit;

  // Filter for nextFollowUpDate
  let dateFilter = {};
  if (startDate && endDate) {
    const start = normalizeToMidnight(new Date(startDate));
    const end = normalizeToEndOfDay(new Date(endDate));
    dateFilter = { nextFollowUpDate: { $gte: start, $lte: end } };
  } else {
    const dateToFilter = nextFollowUpDate || getTodayIST();
    const start = normalizeToMidnight(new Date(dateToFilter));
    const end = normalizeToEndOfDay(new Date(dateToFilter));
    dateFilter = { nextFollowUpDate: { $gte: start, $lte: end } };
  }

  // Common filters
  let commonQuery = { ...dateFilter, status: { $ne: "Closed" } };
  if (customerName)
    commonQuery.customerName = { $regex: customerName, $options: "i" };
  if (loanNumber)
    commonQuery.loanNumber = { $regex: loanNumber, $options: "i" };
  if (vehicleNumber)
    commonQuery.vehicleNumber = { $regex: vehicleNumber, $options: "i" };

  // Helper function for aggregation pipeline
  const getPipeline = (modelName, loanType, mobileField) => {
    let pipeline = [{ $match: commonQuery }];

    if (mobileNumber) {
      if (modelName === "Loan") {
        pipeline[0].$match.$or = [
          { mobileNumbers: { $regex: mobileNumber, $options: "i" } },
          { guarantorMobileNumbers: { $regex: mobileNumber, $options: "i" } },
        ];
      } else {
        pipeline[0].$match.mobileNumber = {
          $regex: mobileNumber,
          $options: "i",
        };
      }
    }

    const emiCollection = modelName === "InterestLoan" ? "interestemis" : "emis";
    const emiLocalField = modelName === "InterestLoan" ? "interestLoanId" : "loanId";
    const emiAmountField = modelName === "InterestLoan" ? "interestAmount" : "emiAmount";

    pipeline.push(
      {
        $lookup: {
          from: emiCollection,
          localField: "_id",
          foreignField: emiLocalField,
          as: "emis",
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "updatedBy",
          foreignField: "_id",
          as: "updatedByInfo",
        },
      },
      {
        $addFields: {
          updatedBy: { $arrayElemAt: ["$updatedByInfo", 0] },
        },
      },
      {
        $addFields: {
          pendingEmisList: {
            $filter: {
              input: "$emis",
              as: "emi",
              cond: { $ne: ["$$emi.status", "Paid"] },
            },
          },
        },
      },
      {
        $project: {
          loanId: "$_id",
          loanNumber: 1,
          customerName: 1,
          guarantorName: modelName === "Loan" ? 1 : { $literal: "—" },
          status: 1,
          mobileNumbers: 1,
          guarantorMobileNumbers: 1,
          vehicleNumber: 1,
          model: 1,
          loanType: { $literal: loanType },
          loanModel: { $literal: modelName },
          unpaidMonths: { $size: "$pendingEmisList" },
          totalDueAmount: {
            $reduce: {
              input: "$pendingEmisList",
              initialValue: 0,
              in: {
                $add: [
                  "$$value",
                  {
                    $subtract: [
                      { $toDouble: "$$this.emiAmount" },
                      { $toDouble: { $ifNull: ["$$this.amountPaid", 0] } },
                    ],
                  },
                ],
              },
            },
          },
          earliestEmiId: {
            $let: {
              vars: {
                firstPending: {
                  $arrayElemAt: [
                    {
                      $sortArray: {
                        input: "$pendingEmisList",
                        sortBy: { dueDate: 1 },
                      },
                    },
                    0,
                  ],
                },
              },
              in: { $toString: { $ifNull: ["$$firstPending._id", null] } },
            },
          },
          earliestDueDate: {
            $let: {
              vars: {
                sortedEmis: {
                  $sortArray: {
                    input: "$pendingEmisList",
                    sortBy: { dueDate: 1 },
                  },
                },
              },
              in: { $arrayElemAt: ["$$sortedEmis.dueDate", 0] },
            },
          },
          clientResponse: 1,
          nextFollowUpDate: 1,
          updatedBy: {
            _id: 1,
            name: 1,
          },
          updatedAt: 1,
        },
      },
    );
    pipeline.push({
      $sort: loanNumber ? { loanNumber: 1 } : { createdAt: -1 }
    });

    return pipeline;
  };

  const getResultsWithCollation = async (model, pipeline) => {
    if (loanNumber) {
      return await model.aggregate(pipeline).collation({ locale: "en", numericOrdering: true });
    }
    return await model.aggregate(pipeline);
  };

  // Run aggregations for models based on loanType filter
  const promises = [];

  if (!queryLoanType || queryLoanType.toLowerCase() === "monthly") {
    promises.push(getResultsWithCollation(Loan, getPipeline("Loan", "Monthly")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "daily") {
    promises.push(getResultsWithCollation(DailyLoan, getPipeline("DailyLoan", "Daily")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "weekly") {
    promises.push(getResultsWithCollation(WeeklyLoan, getPipeline("WeeklyLoan", "Weekly")));
  } else {
    promises.push(Promise.resolve([]));
  }

  if (!queryLoanType || queryLoanType.toLowerCase() === "interest") {
    promises.push(getResultsWithCollation(InterestLoan, getPipeline("InterestLoan", "Interest")));
  } else {
    promises.push(Promise.resolve([]));
  }

  const [monthlyFollowups, dailyFollowups, weeklyFollowups, interestFollowups] =
    await Promise.all(promises);

  // Combine and sort
  let allFollowups = [
    ...monthlyFollowups,
    ...dailyFollowups,
    ...weeklyFollowups,
    ...interestFollowups,
  ].sort((a, b) => {
    if (loanNumber) {
      // Numeric sort by loanNumber
      return a.loanNumber.localeCompare(b.loanNumber, undefined, { numeric: true, sensitivity: 'base' });
    }
    // Sort by earliestDueDate ascending
    if (!a.earliestDueDate) return 1;
    if (!b.earliestDueDate) return -1;
    return new Date(a.earliestDueDate) - new Date(b.earliestDueDate);
  });

  const total = allFollowups.length;
  const paginatedFollowups = await attachCallRecords(allFollowups.slice(skip, skip + limit));

  sendResponse(
    res,
    200,
    "success",
    "Follow-up loans fetched successfully",
    null,
    {
      payments: paginatedFollowups,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    },
  );
});

// Dashboard "Followup Accountability" card. Two buckets, across all 4 loan
// types (status "Active" or "For Seizing" - excludes Closed, Seized, Pending,
// and Waiting for Approval). "For Seizing" (2026-10-19, Karthik) only means the
// vehicle is being looked for on the streets - the customer still has to be
// followed up. Once it is actually Seized the vehicle is with us and no more
// follow-up is needed, so Seized stays out:
//   today - nextFollowUpDate falls on today's calendar date
//   stale - loan currently has a genuinely due/unpaid EMI (same definition
//           getPendingPayments uses) AND nextFollowUpDate is missing or in
//           the past. This is the "staff hasn't followed up" list - once
//           someone sets the date to today or later, the loan drops out
//           automatically since it's computed live, not stored.
const getFollowupDashboardSummary = asyncHandler(async (req, res, next) => {
  const InterestEMI = require("../models/InterestEMI");

  const todayStart = normalizeToMidnight(new Date());
  const todayEnd = normalizeToEndOfDay(new Date());
  const now = new Date();

  const modelConfigs = [
    { Model: Loan, loanType: "Vehicle", emiCollection: "emis", emiForeignField: "loanId", amountField: "emiAmount" },
    { Model: WeeklyLoan, loanType: "Weekly", emiCollection: "emis", emiForeignField: "loanId", amountField: "emiAmount" },
    { Model: DailyLoan, loanType: "Daily", emiCollection: "emis", emiForeignField: "loanId", amountField: "emiAmount" },
    { Model: InterestLoan, loanType: "Interest", emiCollection: "interestemis", emiForeignField: "interestLoanId", amountField: "interestAmount" },
  ];

  // Same "pending" definition already used for hasPendingEmi below - not yet
  // Paid, and its due date has arrived (Partially Paid included). A
  // future-scheduled EMI that simply hasn't come due yet doesn't count, even
  // when the customer already paid part of it ahead of time (loan 194, Nov
  // 2026: a small extra payment towards next month's EMI wrongly put the loan
  // in "old followups" with nothing actually due).
  const pendingEmiCond = {
    $and: [
      { $ne: ["$$emi.status", "Paid"] },
      { $lte: ["$$emi.dueDate", now] },
    ],
  };

  // Whether the loan has an unpaid EMI whose own due date is today, IST
  // calendar day - Karthik's 2026-09-21 report: a loan due today with no
  // explicit nextFollowUpDate was landing in "stale" (isStaleFollowup only
  // checked for null/past nextFollowUpDate, and isFollowupToday only ever
  // looked at nextFollowUpDate, never the EMI's own due date at all) -
  // today's own due-today loans belong in "today", same as a loan with an
  // explicit hard-set followup date for today (that part already worked
  // correctly and is unchanged below).
  const emiDueTodayCond = {
    $and: [
      { $ne: ["$$emi.status", "Paid"] },
      { $gte: ["$$emi.dueDate", todayStart] },
      { $lte: ["$$emi.dueDate", todayEnd] },
    ],
  };
  const hasEmiDueTodayExpr = {
    $gt: [
      { $size: { $filter: { input: "$emis", as: "emi", cond: emiDueTodayCond } } },
      0,
    ],
  };

  const results = await Promise.all(
    modelConfigs.map(async ({ Model, loanType, emiCollection, emiForeignField, amountField }) => {
      const pendingEmisExpr = {
        $map: {
          input: { $filter: { input: "$emis", as: "emi", cond: pendingEmiCond } },
          as: "emi",
          in: {
            amount: { $subtract: [{ $ifNull: [`$$emi.${amountField}`, 0] }, { $ifNull: ["$$emi.amountPaid", 0] }] },
            dueDate: "$$emi.dueDate",
          },
        },
      };

      // Outstanding amount of every unpaid EMI whose own due date is today
      // (IST). Shown amber as "Today" in the Pending column - this includes
      // an EMI due later today that isn't "pending" yet by the clock, which
      // pendingEmisExpr above deliberately leaves out.
      const dueTodayEmisExpr = {
        $map: {
          input: { $filter: { input: "$emis", as: "emi", cond: emiDueTodayCond } },
          as: "emi",
          in: {
            amount: { $subtract: [{ $ifNull: [`$$emi.${amountField}`, 0] }, { $ifNull: ["$$emi.amountPaid", 0] }] },
          },
        },
      };

      // Red circled T - Weekly/Daily/Vehicle loans whose tenure is over but still have unpaid EMIs
      const unpaidEmiCount = { $size: { $filter: { input: "$emis", as: "e", cond: { $ne: ["$$e.status", "Paid"] } } } };
      const tenureOverField =
        loanType === "Vehicle"
          ? tenureOverExpr(unpaidEmiCount, VEHICLE_STATUSES)
          : loanType === "Weekly" || loanType === "Daily"
            ? tenureOverExpr(unpaidEmiCount)
            : { $literal: false };

      const pipeline = [
        { $match: { status: { $in: ["Active", "For Seizing"] } } },
        {
          $lookup: {
            from: emiCollection,
            localField: "_id",
            foreignField: emiForeignField,
            as: "emis",
          },
        },
        {
          $addFields: {
            hasPendingEmi: {
              $gt: [
                {
                  $size: {
                    $filter: {
                      input: "$emis",
                      as: "emi",
                      cond: pendingEmiCond,
                    },
                  },
                },
                0,
              ],
            },
            isFollowupToday: {
              $or: [
                // Staff's own hard-set followup date for today - unchanged,
                // already worked correctly.
                {
                  $and: [
                    { $ne: ["$nextFollowUpDate", null] },
                    { $gte: ["$nextFollowUpDate", todayStart] },
                    { $lte: ["$nextFollowUpDate", todayEnd] },
                  ],
                },
                // An EMI is due today and nobody deliberately deferred this
                // loan to a future followup date - a due-today loan with no
                // followup date set, or one that's already in the past,
                // still belongs in "today" (today IS the actionable day).
                // Only a followup date explicitly pushed into the future
                // postpones it out of both lists.
                {
                  $and: [
                    hasEmiDueTodayExpr,
                    { $not: [{ $gt: ["$nextFollowUpDate", todayEnd] }] },
                  ],
                },
              ],
            },
            isStaleFollowup: {
              $and: [
                {
                  $or: [
                    { $eq: ["$nextFollowUpDate", null] },
                    { $lt: ["$nextFollowUpDate", todayStart] },
                  ],
                },
                // Excluded here so a due-today loan is only ever counted in
                // "today" above, never double-counted into "stale" too.
                { $not: [hasEmiDueTodayExpr] },
              ],
            },
            pendingEmis: pendingEmisExpr,
            dueTodayEmis: dueTodayEmisExpr,
            tenureOver: tenureOverField,
            // Amber circled F: the loan is under "For Seizing" (only Vehicle loans can be)
            forSeizing: { $eq: ["$status", "For Seizing"] },
            // Display-only helper for the Pending column: everything the customer owes right now -
            // every not-fully-paid EMI due today or earlier, minus part-payments (Karthik, 2026-10-27:
            // today's EMI counts too, so the number staff quote on a call includes it).
            totalDueNow: {
              $reduce: {
                input: {
                  $filter: {
                    input: "$emis",
                    as: "emi",
                    cond: { $and: [{ $ne: ["$$emi.status", "Paid"] }, { $lte: ["$$emi.dueDate", todayEnd] }] },
                  },
                },
                initialValue: 0,
                in: {
                  $add: [
                    "$$value",
                    {
                      $max: [
                        0,
                        { $subtract: [{ $ifNull: [`$$this.${amountField}`, 0] }, { $ifNull: ["$$this.amountPaid", 0] }] },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
        {
          $facet: {
            today: [
              { $match: { isFollowupToday: true } },
              {
                $project: {
                  _id: 1,
                  loanNumber: 1,
                  customerName: 1,
                  mobileNumbers: 1,
                  nextFollowUpDate: 1,
                  clientResponse: 1,
                  pendingEmis: 1,
                  dueTodayEmis: 1,
                  tenureOver: 1,
                  forSeizing: 1,
                  status: 1,
                  totalDueNow: 1,
                  customerPhoto: 1,
                  // vehicle number is shown under the name on the dashboard (Vehicle loans only - the other
                  // three loan types have no such field)
                  ...(loanType === "Vehicle" && { vehicleNumber: 1 }),
                },
              },
            ],
            stale: [
              { $match: { hasPendingEmi: true, isStaleFollowup: true } },
              {
                $project: {
                  _id: 1,
                  loanNumber: 1,
                  customerName: 1,
                  mobileNumbers: 1,
                  nextFollowUpDate: 1,
                  clientResponse: 1,
                  pendingEmis: 1,
                  tenureOver: 1,
                  forSeizing: 1,
                  status: 1,
                  totalDueNow: 1,
                  customerPhoto: 1,
                  // vehicle number is shown under the name on the dashboard (Vehicle loans only - the other
                  // three loan types have no such field)
                  ...(loanType === "Vehicle" && { vehicleNumber: 1 }),
                },
              },
            ],
          },
        },
      ];

      const [result] = await Model.aggregate(pipeline);

      // Longest-pending = earliest due date among the loan's own pending
      // EMIs - the single most-overdue item, not a sum across all of them.
      //
      // An EMI that is due TODAY is reported separately as dueTodayAmount
      // (shown amber, "Today") instead of as a red pending amount: a real
      // pending amount is only one from an EARLIER day (or a part-paid EMI of
      // another day). If a loan has both, the older red one still wins on the
      // card.
      const isDueToday = (d) => {
        const t = new Date(d);
        return t >= todayStart && t <= todayEnd;
      };
      const attachPendingSummary = (item) => {
        const { pendingEmis, dueTodayEmis, customerPhoto, ...rest } = item;
        const sorted = [...(pendingEmis || [])]
          .filter((e) => !isDueToday(e.dueDate))
          .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
        const longest = sorted[0];
        const dueTodayAmount = (dueTodayEmis || []).reduce((sum, e) => sum + Math.max(0, e.amount), 0);
        return {
          ...rest,
          photoThumbUrl: listPhotoUrl(customerPhoto),
          pendingAmount: longest ? Math.max(0, longest.amount) : 0,
          pendingDueDate: longest ? longest.dueDate : null,
          dueTodayAmount,
        };
      };
      const attachType = (list) => (list || []).map((l) => ({ ...attachPendingSummary(l), loanType }));
      // Within each loan type the list runs in loan-number order (1, 2, ... 10 / W1, W2, ... W10 / M5 (G), M6 (G)),
      // so staff can split the calling by number ranges. The types themselves stay Vehicle, Weekly, Daily, Interest.
      const byLoanNumber = (x, y) =>
        String(x.loanNumber).trim().localeCompare(String(y.loanNumber).trim(), undefined, { numeric: true, sensitivity: "base" });
      return {
        today: attachType(result?.today).sort(byLoanNumber),
        stale: attachType(result?.stale).sort(byLoanNumber),
      };
    }),
  );

  const today = await attachCallRecords(results.flatMap((r) => r.today));
  const stale = await attachCallRecords(results.flatMap((r) => r.stale));

  // Loans whose status change is still waiting for approval show "Waiting" on their status pill
  const { pendingStatusRequests } = require("../utils/loanStatusChange");
  const waiting = new Set(
    (await pendingStatusRequests(require("../models/Approval"), [...today, ...stale].map((i) => i._id))).map((a) => String(a.targetId)),
  );
  [...today, ...stale].forEach((i) => {
    i.statusPending = waiting.has(String(i._id));
  });

  sendResponse(res, 200, "success", "Followup dashboard summary fetched successfully", null, {
    today: { count: today.length, items: today },
    stale: { count: stale.length, items: stale },
  });
});

// Dashboard "RTO Work Accountability" card. Vehicle loans only - RTO work
// doesn't apply to Weekly/Daily/Interest. "No work" and "Completed" loans
// are deliberately excluded - only Applied/Yet to apply need surfacing for
// Super Admin to keep an eye on. Scoped to status: "Active", same
// convention as the Followup Accountability card above - a Closed/Seized
// loan's RTO status isn't something anyone needs to act on anymore.
const getRtoWorkDashboardSummary = asyncHandler(async (req, res, next) => {
  const projection =
    "loanNumber customerName vehicleNumber mobileNumbers rtoWorkPending rtoNotes";

  const [applied, yetToApply] = await Promise.all([
    Loan.find({ status: "Active", rtoWorkStatus: "Applied" })
      .select(projection)
      .lean(),
    Loan.find({ status: "Active", rtoWorkStatus: "Yet to apply" })
      .select(projection)
      .lean(),
  ]);

  sendResponse(res, 200, "success", "RTO work dashboard summary fetched successfully", null, {
    applied: { count: applied.length, items: applied },
    yetToApply: { count: yetToApply.length, items: yetToApply },
  });
});

// Dashboard card: for each loan type, what's due today (dueDate = today)
// vs how much of THOSE SPECIFIC EMIs has actually been paid. Deliberately
// not "collected today" in calendar terms - that's a different number,
// already covered by the Collections tab. Always reflects right now, same
// as the Followup/RTO cards it sits beside - no caching, no snapshot.
const getTodayCollectionSummary = asyncHandler(async (req, res, next) => {
  const InterestEMI = require("../models/InterestEMI");

  // Anchored explicitly to IST regardless of what timezone the server
  // process itself runs in - Render defaults to UTC, ~5.5 hours behind
  // IST, so a plain setHours(0,0,0,0) "midnight" silently used the wrong
  // day boundary in production even though it looked correct testing
  // locally on an IST machine (found 2026-08-18). Same +05:30 anchoring
  // already used for date-range filtering in utils/collectionEvents.js.
  const istDateStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const startOfToday = new Date(`${istDateStr}T00:00:00+05:30`);
  const startOfTomorrow = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);
  const todayRange = { $gte: startOfToday, $lt: startOfTomorrow };

  // A closed loan (foreclosed, sold, or fully paid off) has nothing left to
  // "expect" today, even if one of its EMIs still carries a dueDate that
  // falls today (e.g. foreclosure bulk-closes the remaining schedule without
  // moving dueDate - see loanController.js forecloseLoan). Exclude every
  // closed loan's EMIs from both expected and collected, for every type.
  const getClosedLoanIds = async (Model) => {
    const closed = await Model.find({ status: "Closed" }, "_id").lean();
    return closed.map((l) => l._id);
  };

  const [closedLoanIds, closedWeeklyIds, closedDailyIds, closedInterestIds] = await Promise.all([
    getClosedLoanIds(Loan),
    getClosedLoanIds(WeeklyLoan),
    getClosedLoanIds(DailyLoan),
    getClosedLoanIds(InterestLoan),
  ]);

  const sumDueToday = async (Model, match, amountField, excludeLoanIds, loanIdField = "loanId") => {
    const result = await Model.aggregate([
      {
        $match: {
          dueDate: todayRange,
          ...match,
          [loanIdField]: { $nin: excludeLoanIds },
        },
      },
      {
        $group: {
          _id: null,
          expected: { $sum: `$${amountField}` },
          collected: { $sum: { $ifNull: ["$amountPaid", 0] } },
        },
      },
    ]);
    const expected = result[0]?.expected || 0;
    const collected = result[0]?.collected || 0;
    return { expected, collected, short: Math.max(0, expected - collected) };
  };

  const [vehicle, weekly, daily, interest] = await Promise.all([
    sumDueToday(EMI, { loanModel: "Loan" }, "emiAmount", closedLoanIds),
    sumDueToday(EMI, { loanModel: "WeeklyLoan" }, "emiAmount", closedWeeklyIds),
    sumDueToday(EMI, { loanModel: "DailyLoan" }, "emiAmount", closedDailyIds),
    sumDueToday(InterestEMI, {}, "interestAmount", closedInterestIds, "interestLoanId"),
  ]);

  const total = {
    expected: vehicle.expected + weekly.expected + daily.expected + interest.expected,
    collected: vehicle.collected + weekly.collected + daily.collected + interest.collected,
    short: vehicle.short + weekly.short + daily.short + interest.short,
  };

  sendResponse(res, 200, "success", "Today's collection summary fetched successfully", null, {
    vehicle, weekly, daily, interest, total,
  });
});

// Dashboard "Today's Collections" card - tap a green Paid amount: which loans make it up. Read-only, same
// day window and same closed-loan exclusion as getTodayCollectionSummary above, so the rows always add up
// to exactly the amount that was tapped (Paid = what has been paid against the EMIs due today).
const getTodayCollectionPaid = asyncHandler(async (req, res, next) => {
  const InterestEMI = require("../models/InterestEMI");
  const type = String(req.query.type || "");
  if (!["vehicle", "weekly", "daily", "interest"].includes(type)) {
    return next(new ErrorHandler("Invalid loan type", 400));
  }

  const istDateStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const startOfToday = new Date(`${istDateStr}T00:00:00+05:30`);
  const startOfTomorrow = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);
  const todayRange = { $gte: startOfToday, $lt: startOfTomorrow };

  const Model = { vehicle: Loan, weekly: WeeklyLoan, daily: DailyLoan, interest: InterestLoan }[type];
  const closedIds = (await Model.find({ status: "Closed" }, "_id").lean()).map((l) => l._id);

  const isInterest = type === "interest";
  const EmiModel = isInterest ? InterestEMI : EMI;
  const loanIdField = isInterest ? "interestLoanId" : "loanId";
  const match = {
    dueDate: todayRange,
    amountPaid: { $gt: 0 },
    [loanIdField]: { $nin: closedIds },
  };
  if (!isInterest) match.loanModel = { vehicle: "Loan", weekly: "WeeklyLoan", daily: "DailyLoan" }[type];

  const grouped = await EmiModel.aggregate([
    { $match: match },
    { $group: { _id: "$" + loanIdField, paid: { $sum: "$amountPaid" } } },
  ]);

  const loans = await Model.find({ _id: { $in: grouped.map((g) => g._id) } }).select("loanNumber customerName").lean();
  const info = new Map(loans.map((l) => [String(l._id), l]));
  const rows = grouped
    .map((g) => ({
      loanId: String(g._id),
      loanNumber: info.get(String(g._id))?.loanNumber || "",
      customerName: info.get(String(g._id))?.customerName || "",
      paid: g.paid,
    }))
    .sort((a, b) => b.paid - a.paid || String(a.loanNumber).localeCompare(String(b.loanNumber), undefined, { numeric: true }));

  sendResponse(res, 200, "success", "Today's paid amounts fetched successfully", null, {
    type,
    rows,
    total: rows.reduce((sum, r) => sum + r.paid, 0),
  });
});

const updateFollowup = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { loanModel, clientResponse, nextFollowUpDate } = req.body;

  let Model;
  if (loanModel === "Loan") Model = Loan;
  else if (loanModel === "DailyLoan") Model = DailyLoan;
  else if (loanModel === "WeeklyLoan") Model = WeeklyLoan;
  else if (loanModel === "InterestLoan") Model = InterestLoan;
  else {
    return next(new ErrorHandler("Invalid loan model provided", 400));
  }

  const loan = await Model.findById(id);
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Update the loan document
  loan.clientResponse =
    clientResponse !== undefined ? clientResponse : loan.clientResponse;
  loan.nextFollowUpDate =
    nextFollowUpDate !== undefined
      ? nextFollowUpDate
        ? new Date(nextFollowUpDate)
        : null
      : loan.nextFollowUpDate;

  loan.updatedBy = req.user?._id;
  await loan.save();

  // Create follow-up history record
  if (clientResponse || nextFollowUpDate !== undefined) {
    const loanType =
      loanModel === "Loan" ? "Monthly" : loanModel.replace("Loan", "");

    await Followup.create({
      loanId: loan._id,
      loanModel,
      loanType,
      followupDate: new Date(),
      clientResponse: clientResponse || loan.clientResponse,
      nextFollowupDate: loan.nextFollowUpDate,
      followedUpBy: req.user?._id,
    });
  }

  sendResponse(
    res,
    200,
    "success",
    "Follow-up updated successfully",
    null,
    loan,
  );
});

const getFollowupHistory = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const history = await Followup.find({ loanId: id })
    .sort({ followupDate: -1 })
    .populate("followedUpBy", "name email");

  sendResponse(
    res,
    200,
    "success",
    "Follow-up history fetched successfully",
    null,
    history,
  );
});

const getForeclosureLoans = asyncHandler(async (req, res, next) => {
  const { loanNumber, customerName, mobileNumber, vehicleNumber } = req.query;
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 25;
  const skip = (page - 1) * limit;

  const query = {};
  if (loanNumber) query.loanNumber = { $regex: loanNumber, $options: "i" };
  if (customerName)
    query.customerName = { $regex: customerName, $options: "i" };
  if (vehicleNumber)
    query.vehicleNumber = { $regex: vehicleNumber, $options: "i" };
  if (mobileNumber) {
    query.$or = [
      { mobileNumbers: { $regex: mobileNumber, $options: "i" } },
      { guarantorMobileNumbers: { $regex: mobileNumber, $options: "i" } },
    ];
  }

  const result = await Loan.aggregate([
    { $match: query },
    {
      $lookup: {
        from: "emis",
        localField: "_id",
        foreignField: "loanId",
        as: "emis",
      },
    },
    {
      $project: {
        loanId: "$_id",
        loanNumber: 1,
        customerName: 1,
        mobileNumbers: 1,
        principalAmount: 1,
        tenureMonths: 1,
        monthlyEMI: 1,
        status: 1,
        paidEmis: {
          $size: {
            $filter: {
              input: "$emis",
              as: "e",
              cond: { $eq: ["$$e.status", "Paid"] },
            },
          },
        },
        totalPaidAmount: { $sum: "$emis.amountPaid" },
        clientResponse: 1,
      },
    },
    {
      $addFields: {
        remainingPrincipal: {
          $max: [
            0,
            {
              $subtract: [
                "$principalAmount",
                {
                  $multiply: [
                    "$paidEmis",
                    {
                      $divide: [
                        { $toDouble: "$principalAmount" },
                        { $toInt: "$tenureMonths" },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    },
    {
      $addFields: {
        foreclosureAmount: "$remainingPrincipal",
      },
    },
    { $sort: { loanNumber: 1 } },
    {
      $facet: {
        loans: [{ $skip: skip }, { $limit: limit }],
        totalCount: [{ $count: "count" }],
      },
    },
  ]);

  const loans = result[0].loans;
  const total = result[0].totalCount[0]?.count || 0;

  sendResponse(
    res,
    200,
    "success",
    "Foreclosure loans fetched successfully",
    null,
    {
      loans,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    },
  );
});

const forecloseLoan = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const {
    remainingPrincipal,
    totalAmount,
    paymentBreakdown, // Array of { mode, amount }
    paymentDate,
    remarks,
    paymentMode,
    chequeNumber,
    foreclosureChargePercent,
    foreclosureChargeAmount,
    od,
    miscellaneousFee,
  } = req.body;

  const loan = await Loan.findById(id);
  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Check for Payment Approval Authority
  const isSuperAdmin = req.user.role === "SUPER_ADMIN";
  const hasApprovalAuthority = req.user.permissions?.paymentApproval;

  if (!isSuperAdmin && !hasApprovalAuthority) {
    const Approval = require("../models/Approval");
    const existingApproval = await Approval.findOne({
      targetId: loan._id,
      status: "Pending",
    });

    if (existingApproval) {
      return next(new ErrorHandler("This foreclosure is already waiting for approval", 400));
    }

    await Approval.create({
      requestType: "FORECLOSURE",
      targetId: loan._id,
      targetModel: "Loan",
      loanNumber: loan.loanNumber,
      customerName: loan.customerName || "Customer",
      requestedData: { ...req.body, loanId: loan._id },
      requestedBy: req.user._id,
      status: "Pending",
    });

    // Notify Admins
    const { notifyApprovalCountChange, notifyAdmins } = require("./notificationController");
    await notifyAdmins({
      senderId: req.user._id,
      type: "PAYMENT_REQUEST",
      title: "New Foreclosure Approval Request",
      message: `Employee ${req.user.name} requested approval for Foreclosure of ₹${req.body.totalAmount || 0} for loan ${loan.loanNumber} (${loan.customerName}).`,
      data: {
        loanNumber: loan.loanNumber,
        customerName: loan.customerName,
        amount: req.body.totalAmount || 0,
        employeeName: req.user.name,
        loanId: loan._id,
        loanType: "Loan",
        targetId: loan._id,
      },
    });

    // Notify count change for real-time badge updates
    await notifyApprovalCountChange();

    loan.status = "Waiting for Approval";
    loan.updatedBy = req.user._id;
    await loan.save();

    return sendResponse(res, 200, "success", "Foreclosure submitted for approval", null, loan);
  }

  if (loan.status === "Closed") {
    return next(new ErrorHandler("the loan has been closed already", 400));
  }

  // 0. Amount Validation
  const totalReceived = (paymentBreakdown || []).reduce(
    (acc, curr) => acc + parseFloat(curr.amount || 0),
    0,
  );

  if (totalReceived < parseFloat(totalAmount) - 0.1) {
    return next(
      new ErrorHandler(
        `Received total (₹${totalReceived}) is less than total foreclosure amount (₹${totalAmount})`,
        400,
      ),
    );
  }

  const pDate = paymentDate ? new Date(paymentDate) : new Date();

  // The mode shown on Collections comes from what was actually chosen per payment row (see utils/foreclosureMode.js)
  const recordedMode = require("../utils/foreclosureMode").foreclosureModeFromBreakdown(paymentBreakdown, paymentMode, chequeNumber);

  // 1. Update Loan status to Closed
  const updatedLoan = await Loan.findByIdAndUpdate(
    id,
    {
      status: "Closed",
      paymentStatus: "Closed",
      remarks: remarks || `Foreclosed on ${pDate.toLocaleDateString()}`,
      foreclosedBy: req.user?._id,
      foreclosureDate: pDate,
      foreclosureAmount: totalAmount,
      foreclosureChargePercent: foreclosureChargePercent || 0,
      foreclosureChargeAmount: foreclosureChargeAmount || 0,
      odAmount: od || 0,
      miscellaneousFee: miscellaneousFee || 0,
      remainingPrincipal: 0,
      foreclosurePaymentMode: recordedMode.paymentMode, // not paymentMode: that is how the loan was originally paid out
    },
    { new: true },
  )
    .populate("createdBy", "name")
    .populate("foreclosedBy", "name")
    .populate("updatedBy", "name");

  // 1b. Close out any remaining (not-yet-paid) EMIs so the schedule displays
  // cleanly - but flagged as closedWithoutPayment so the profit calculation
  // never counts these as genuinely collected interest. Uses {timestamps:false}
  // for the same reason schedule-sync elsewhere does: this isn't a real
  // payment, so it must not touch updatedAt/appear as "Last Updated".
  await EMI.updateMany(
    { loanId: id, status: { $ne: "Paid" } },
    { $set: { status: "Paid", paymentDate: pDate, closedWithoutPayment: true } },
    { timestamps: false },
  );

  // 2. Create Payment Records for each mode in breakdown
  let targetEmiId = null;
  const firstJustPaidEmi = await EMI.findOne({
    loanId: id,
    status: "Paid",
    paymentDate: pDate,
  }).sort({ emiNumber: 1 });

  if (firstJustPaidEmi) {
    targetEmiId = firstJustPaidEmi._id;
  } else {
    // Fallback: Get the absolute last EMI for this loan if no pending ones were found to mark as paid
    const lastEmi = await EMI.findOne({ loanId: id }).sort({ emiNumber: -1 });
    if (lastEmi) targetEmiId = lastEmi._id;
  }

  const Payment = require("../models/Payment");
  const paymentRecords = (paymentBreakdown || []).map((p) => ({
    emiId: targetEmiId,
    loanId: id,
    loanModel: loan.loanModel || "Loan",
    amount: parseFloat(p.amount),
    totalAmount: parseFloat(p.amount),
    mode: p.mode,
    paymentDate: pDate,
    paymentType: "Foreclosure",
    status: "Success",
    remarks: `Foreclosure Split-Payment (${p.mode}) for Loan ${loan.loanNumber}`,
    collectedBy: req.user._id,
  }));

  if (paymentRecords.length > 0) {
    await Payment.insertMany(paymentRecords);
  }

  sendResponse(res, 200, "success", "Loan foreclosed successfully", null, {
    loan: formatLoanResponse(updatedLoan),
  });
});

const getSeizedVehicles = asyncHandler(async (req, res, next) => {
  const { loanNumber, customerName, vehicleNumber, mobileNumber } = req.query;
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 25;
  const skip = (page - 1) * limit;

  // Filters on the loan's own status field - the one source of truth every
  // other code path (foreclosure, vehicle sale, a manual status edit,
  // Re-activate) reliably updates - rather than the separately-maintained
  // isSeized flag, which foreclosure/sale never reset and could leave a
  // loan stuck showing here long after it left Seized/For Seizing (loan
  // 135, reported by Karthik 2026-10-01: closed via foreclosure, still
  // showed up here since isSeized never got cleared).
  const query = { status: { $in: ["Seized", "For Seizing"] } };

  if (loanNumber) query.loanNumber = { $regex: loanNumber, $options: "i" };
  if (customerName)
    query.customerName = { $regex: customerName, $options: "i" };
  if (vehicleNumber)
    query.vehicleNumber = { $regex: vehicleNumber, $options: "i" };
  if (mobileNumber) {
    query.$or = [
      { mobileNumbers: { $regex: mobileNumber, $options: "i" } },
      { guarantorMobileNumbers: { $regex: mobileNumber, $options: "i" } },
    ];
  }

  const result = await Loan.aggregate([
    { $match: query },
    {
      $lookup: {
        from: "emis",
        localField: "_id",
        foreignField: "loanId",
        as: "emis",
      },
    },
    {
      // The Seized Vehicles record: its seizedDate is stamped the moment the
      // loan is flagged For Seizing (until it later moves on to Seized).
      $lookup: {
        from: "seizedvehicles",
        localField: "_id",
        foreignField: "loanId",
        as: "seizedRecords",
      },
    },
    {
      $addFields: {
        pendingEmisList: {
          $filter: {
            input: "$emis",
            as: "emi",
            cond: { $ne: ["$$emi.status", "Paid"] },
          },
        },
      },
    },
    {
      $project: {
        loanNumber: 1,
        customerName: 1,
        mobileNumbers: 1,
        vehicleNumber: 1,
        seizedDate: 1,
        seizedStatus: 1,
        hpEntry: 1,
        modelYear: 1,
        tenureOver: tenureOverExpr({ $size: "$pendingEmisList" }, VEHICLE_STATUSES),
        // Since when the loan has been "For Seizing" (null for loans flagged
        // before this was recorded, or not currently For Seizing)
        forSeizingDate: {
          $cond: [
            { $eq: ["$seizedStatus", "For Seizing"] },
            { $max: "$seizedRecords.seizedDate" },
            null,
          ],
        },
        updatedAt: 1,
        createdAt: 1,
        unpaidMonths: { $size: "$pendingEmisList" },
        totalDueAmount: {
          $reduce: {
            input: "$pendingEmisList",
            initialValue: 0,
            in: {
              $add: [
                "$$value",
                {
                  $subtract: [
                    "$$this.emiAmount",
                    { $ifNull: ["$$this.amountPaid", 0] },
                  ],
                },
              ],
            },
          },
        },
        clientResponse: 1,
      },
    },
    { $sort: { seizedDate: -1, updatedAt: -1 } },
    {
      $facet: {
        vehicles: [{ $skip: skip }, { $limit: limit }],
        totalCount: [{ $count: "count" }],
      },
    },
  ]);

  const vehicles = result[0].vehicles;
  const total = result[0].totalCount[0]?.count || 0;

  sendResponse(
    res,
    200,
    "success",
    "Seized vehicles fetched successfully",
    null,
    {
      vehicles,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    },
  );
});

const updateSeizedStatus = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { seizedStatus, soldDetails } = req.body;

  if (!mongoose.Types.ObjectId.isValid(id) || id === "undefined") {
    return next(new ErrorHandler("Invalid Loan ID provided", 400));
  }

  const validStatuses = ["For Seizing", "Seized", "Sold", "Re-activate"];
  if (!validStatuses.includes(seizedStatus)) {
    return next(new ErrorHandler("Invalid seized status", 400));
  }

  const existingLoan = await Loan.findById(id);
  if (!existingLoan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Once status is 'Sold', it cannot be changed back
  if (existingLoan.seizedStatus === "Sold") {
    return next(
      new ErrorHandler(
        "This vehicle has already been sold and the status cannot be changed.",
        400,
      ),
    );
  }

  // Marking a vehicle Sold moves real money and closes the loan, same as a
  // Foreclosure - so it needs the same approval-workflow gate. The other
  // seizedStatus transitions (For Seizing/Seized/Re-activate) are just
  // administrative labels, not financial events, so they stay direct.
  if (seizedStatus === "Sold") {
    const isSuperAdmin = req.user.role === "SUPER_ADMIN";
    const hasApprovalAuthority = req.user.permissions?.paymentApproval;

    if (!soldDetails || !soldDetails.sellAmount) {
      return next(new ErrorHandler("Please provide sale details", 400));
    }

    if (!isSuperAdmin && !hasApprovalAuthority) {
      const Approval = require("../models/Approval");
      const existingApproval = await Approval.findOne({
        targetId: existingLoan._id,
        status: "Pending",
      });

      if (existingApproval) {
        return next(new ErrorHandler("This sale is already waiting for approval", 400));
      }

      await Approval.create({
        requestType: "VEHICLE_SOLD",
        targetId: existingLoan._id,
        targetModel: "Loan",
        loanNumber: existingLoan.loanNumber,
        customerName: existingLoan.customerName || "Customer",
        requestedData: {
          seizedStatus,
          soldDetails,
          loanId: existingLoan._id,
          // Top-level totalAmount/paymentMode so the Approvals page's
          // existing generic row rendering (same fallback Foreclosure
          // relies on) shows the sale amount correctly without needing
          // any dedicated UI for this request type.
          totalAmount: soldDetails.sellAmount,
          paymentMode: soldDetails.paymentMode || "Online",
        },
        requestedBy: req.user._id,
        status: "Pending",
      });

      const { notifyApprovalCountChange, notifyAdmins } = require("./notificationController");
      await notifyAdmins({
        senderId: req.user._id,
        type: "PAYMENT_REQUEST",
        title: "New Vehicle Sold Approval Request",
        message: `Employee ${req.user.name} requested approval for selling the vehicle on loan ${existingLoan.loanNumber} (${existingLoan.customerName}) for ₹${soldDetails.sellAmount}.`,
        data: {
          loanNumber: existingLoan.loanNumber,
          customerName: existingLoan.customerName,
          amount: soldDetails.sellAmount,
          employeeName: req.user.name,
          loanId: existingLoan._id,
          loanType: "Loan",
          targetId: existingLoan._id,
        },
      });

      await notifyApprovalCountChange();

      return sendResponse(res, 200, "success", "Vehicle sale submitted for approval", null, existingLoan);
    }
  }

  const updateData = { seizedStatus };

  // Keep the loan's main status field in sync with seizedStatus for the
  // two seizing sub-stages - otherwise the loan's own status badge stays
  // stuck wherever toggleSeizedStatus first left it ("For Seizing") even
  // after the vehicle is actually physically seized.
  if (seizedStatus === "Seized") {
    // If status is changed to 'Seized', set the seizedDate to start countdown
    updateData.seizedDate = new Date();
    updateData.status = "Seized";
  } else if (seizedStatus === "For Seizing") {
    updateData.status = "For Seizing";
  }

  // If Sold: record sale details and close the loan
  if (seizedStatus === "Sold") {
    if (!soldDetails || !soldDetails.sellAmount) {
      return next(new ErrorHandler("Please provide sale details", 400));
    }
    updateData.status = "Closed";
    updateData.soldDetails = {
      ...soldDetails,
      soldDate: soldDetails.soldDate || new Date(),
      soldBy: req.user._id,
    };
  }

  // If Re-activate: un-seize the loan and revert to Active
  if (seizedStatus === "Re-activate") {
    updateData.isSeized = false;
    updateData.status = "Active";
    updateData.seizedDate = undefined;
    updateData.soldDetails = undefined;
  }

  const loan = await Loan.findByIdAndUpdate(
    id,
    { $set: updateData },
    { new: true, runValidators: false },
  );

  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Record the sale as a real Payment so it shows up in Collections, same
  // as Foreclosure does - previously only saved inside soldDetails, which
  // made it visible on the loan itself but invisible everywhere money
  // collected is normally tracked.
  if (seizedStatus === "Sold") {
    const Payment = require("../models/Payment");
    await Payment.create({
      loanId: loan._id,
      loanModel: "Loan",
      amount: parseFloat(soldDetails.sellAmount),
      totalAmount: parseFloat(soldDetails.sellAmount),
      mode: soldDetails.paymentMode || "Online",
      paymentDate: updateData.soldDetails.soldDate,
      paymentType: "Vehicle Sale",
      status: "Success",
      remarks: `Vehicle sold for loan ${loan.loanNumber}`,
      collectedBy: req.user._id,
    });

    // Close out any remaining (not-yet-paid) EMIs so the schedule displays
    // cleanly, flagged so profit calculation never treats these as
    // genuinely collected interest (see EMI.js schema comment).
    await EMI.updateMany(
      { loanId: loan._id, status: { $ne: "Paid" } },
      { $set: { status: "Paid", paymentDate: updateData.soldDetails.soldDate, closedWithoutPayment: true } },
      { timestamps: false },
    );
  }

  sendResponse(
    res,
    200,
    "success",
    `Seized status updated to ${seizedStatus}`,
    null,
    {
      _id: loan._id,
      seizedStatus: loan.seizedStatus,
      status: loan.status,
      seizedDate: loan.seizedDate,
    },
  );
});

// @desc    Get consolidated to-do list
// @route   GET /api/loans/todo-list
// @access  Private
const getTodoList = asyncHandler(async (req, res, next) => {
  const today = normalizeToEndOfDay(new Date()); // Include everything until end of today

  const [followups, hpEntries, rtoWorks] = await Promise.all([
    // 1. Follow-ups (Loans with nextFollowUpDate <= today and status Active)
    Loan.find({
      status: "Active",
      nextFollowUpDate: { $lte: today },
    })
      .select("loanNumber customerName mobileNumbers nextFollowUpDate")
      .lean(),

    // 2. HP Entry Applications
    Loan.find({
      status: "Active",
      hpEntry: "Applied",
    })
      .select("loanNumber customerName vehicleNumber hpEntry")
      .lean(),

    // 3. RTO Work Pending
    Loan.find({
      status: "Active",
      rtoWorkPending: { $exists: true, $not: { $size: 0 } },
    })
      .select("loanNumber customerName vehicleNumber rtoWorkPending")
      .lean(),
  ]);

  sendResponse(res, 200, "success", "To-do list fetched successfully", null, {
    followups,
    hpEntries,
    rtoWorks,
  });
});

const deleteLoan = asyncHandler(async (req, res, next) => {
  const loan = await Loan.findById(req.params.id);

  if (!loan) {
    return next(new ErrorHandler("Loan not found", 404));
  }

  // Delete associated records
  await Promise.all([
    EMI.deleteMany({ loanId: loan._id, loanModel: "Loan" }),
    Payment.deleteMany({ loanId: loan._id, loanModel: "Loan" }),
    SeizedVehicle.deleteMany({ loanId: loan._id, loanModel: "Loan" }),
    ClosedLoan.deleteMany({ loanId: loan._id, loanModel: "Loan" }),
    Followup.deleteMany({ loanId: loan._id, loanModel: "Loan" }),
  ]);

  await loan.deleteOne();
  await removeLoanPhoto(loan);
  await removeLoanDocuments(loan);

  sendResponse(
    res,
    200,
    "success",
    "Loan and all associated records deleted successfully",
  );
});

// export all values
const checkLoanNumberUniqueness = asyncHandler(async (req, res, next) => {
  const { loanNumber } = req.params;

  if (!loanNumber) {
    return next(new ErrorHandler("Please provide a loan number", 400));
  }

  const existingLoan = await Promise.all([
    Loan.findOne({ loanNumber: loanNumber.toUpperCase() }),
    WeeklyLoan.findOne({ loanNumber: loanNumber.toUpperCase() }),
    DailyLoan.findOne({ loanNumber: loanNumber.toUpperCase() }),
  ]);

  const exists = existingLoan.some((loan) => loan !== null);

  if (exists) {
    return next(new ErrorHandler("Loan number already exists", 400));
  }

  sendResponse(res, 200, "success", "Loan number is available", null, {
    available: true,
  });
});

// A vehicle can only carry one open (non-Closed) loan at a time - Seized
// and Pending both count as "still open" here, same as Active, since the
// vehicle isn't actually free until its loan is Closed (sold/foreclosed/
// paid off). Re-loans on a vehicle whose previous loan is already Closed
// are a normal, allowed business practice.
const checkVehicleActiveLoan = asyncHandler(async (req, res, next) => {
  const { vehicleNumber } = req.params;

  if (!vehicleNumber) {
    return next(new ErrorHandler("Please provide a vehicle number", 400));
  }

  const activeLoan = await Loan.findOne({
    vehicleNumber: vehicleNumber.toUpperCase(),
    status: { $ne: "Closed" },
  });

  if (activeLoan) {
    return next(
      new ErrorHandler(
        `This vehicle already has an active loan: ${activeLoan.loanNumber} (${activeLoan.status})`,
        400,
      ),
    );
  }

  sendResponse(res, 200, "success", "Vehicle number is available", null, {
    available: true,
  });
});

module.exports = {
  createLoan,
  getAllLoans,
  getLoanByLoanNumber,
  getLoanById,
  getLoanROI,
  updateLoan,
  toggleSeizedStatus,
  calculateEMIApi,
  getPendingPayments,
  getFollowupLoans,
  getFollowupDashboardSummary,
  getRtoWorkDashboardSummary,
  getTodayCollectionSummary,
  getTodayCollectionPaid,
  getPendingEmiDetails,
  updatePaymentStatus,
  getForeclosureLoans,
  forecloseLoan,
  getSeizedVehicles,
  updateSeizedStatus,
  updateFollowup,
  getFollowupHistory,
  getTodoList,
  deleteLoan,
  checkLoanNumberUniqueness,
  checkVehicleActiveLoan,
};
