const Approval = require("../models/Approval");
const EMI = require("../models/EMI");
const InterestEMI = require("../models/InterestEMI");
const Loan = require("../models/Loan");
const WeeklyLoan = require("../models/WeeklyLoan");
const DailyLoan = require("../models/DailyLoan");
const InterestLoan = require("../models/InterestLoan");
const asyncHandler = require("../utils/asyncHandler");
const ErrorHandler = require("../utils/ErrorHandler");
const sendResponse = require("../utils/response");
const { addMonths } = require("date-fns");
const { sendNotification } = require("./notificationController");
const { syncEmiPayments } = require("../utils/syncEmiPayments");
const Expense = require("../models/Expense");
const LoanDraft = require("../models/LoanDraft");
const { APPROVAL_VALID_HOURS } = require("../utils/rateApproval");
const photoStore = require("../utils/cloudinaryPhotos");
const { normalizeHouseLocation } = require("../utils/houseLocation");
const { applyForSeizing } = require("../utils/seizingNotice");
const { saveNote: savePhotoNote, MODELS: PHOTO_MODELS } = require("./photoController");
const { createExpenseRecord, updateExpenseRecord } = require("../utils/expenseActions");

// Invokes an existing asyncHandler-wrapped route handler internally (no real
// HTTP request/response) so its exact logic can be reused without
// duplicating it. Same pattern as analyticsController.js's invokeInternal.
// Captures the `data` field the handler would normally send via
// sendResponse(). `req.user` here must be the currently-approving Super
// Admin (never the original requester) - passing it through is what makes
// the reused handler take its own direct-apply path instead of re-raising
// another approval request.
const invokeInternal = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { status: () => res, json: (payload) => resolve(payload.data) };
    handler(req, res, (err) => reject(err));
  });

// Mirrors loanController.js's calculateEMI (flat interest) so approved
// LOAN_EDIT changes can recompute monthlyEMI/totalInterestAmount the same way.
const calculateEMI = (principal, roi, tenureMonths) => {
  const p = parseFloat(principal);
  const r = parseFloat(roi);
  const n = parseInt(tenureMonths);
  if (!p || !n) return 0;
  const monthlyInterest = p * (r / 100);
  const monthlyPrincipal = p / n;
  return Math.ceil(monthlyPrincipal + monthlyInterest);
};

// List all pending approvals (Super Admin only)
const getPendingApprovals = asyncHandler(async (req, res, next) => {
  const approvals = await Approval.find({ status: "Pending" })
    .populate("requestedBy", "name")
    .sort({ createdAt: -1 });

  // Photo requests show the proposed (and current) picture on the approval card.
  const withPreviews = await Promise.all(
    approvals.map(async (a) => {
      if (a.requestType === "DOCUMENT_CHANGE") {
        const o = a.toObject();
        const d = o.requestedData || {};
        if (d.pendingPublicId) d.newPhotoUrl = photoStore.docFullUrl(d.pendingPublicId, d.pendingVersion);
        const loanDoc = await PHOTO_MODELS.Loan.findById(a.targetId).select("vehicleDocuments").lean();
        const cur = loanDoc?.vehicleDocuments?.[d.docKey];
        if (cur?.publicId) d.currentPhotoUrl = photoStore.docFullUrl(cur.publicId, cur.version);
        o.requestedData = d;
        return o;
      }
      if (a.requestType !== "PHOTO_CHANGE") return a;
      const o = a.toObject();
      const d = o.requestedData || {};
      if (d.pendingPublicId) d.newPhotoUrl = photoStore.fullUrl(d.pendingPublicId, d.pendingVersion);
      const Model = PHOTO_MODELS[a.targetModel];
      const loanDoc = Model ? await Model.findById(a.targetId).select("customerPhoto").lean() : null;
      if (loanDoc?.customerPhoto?.publicId) {
        d.currentPhotoUrl = photoStore.fullUrl(loanDoc.customerPhoto.publicId, loanDoc.customerPhoto.version);
      }
      o.requestedData = d;
      return o;
    }),
  );

  sendResponse(res, 200, "success", "Pending approvals fetched", null, withPreviews);
});

// Process an approval request
const processApproval = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { status, remarks } = req.body; // status: "Approved" or "Rejected"

  if (!["Approved", "Rejected"].includes(status)) {
    return next(new ErrorHandler("Invalid status provided", 400));
  }

  const approval = await Approval.findById(id);
  if (!approval) {
    return next(new ErrorHandler("Approval request not found", 404));
  }

  if (approval.status !== "Pending") {
    return next(new ErrorHandler("Approval request already processed", 400));
  }

  approval.status = status;
  approval.remarks = remarks;
  approval.processedBy = req.user._id;
  approval.processedAt = Date.now();

  if (status === "Approved") {
    const { targetId, targetModel, requestedData, requestType } = approval;
    const Payment = require("../models/Payment");

    if (requestType === "EMI_PAYMENT") {
      const emi = await EMI.findById(targetId);
      if (emi) {
        const { remarks, dateGroups, overdue } = requestedData;

        if (dateGroups && Array.isArray(dateGroups)) {
          emi.paymentHistory = [];
          for (const group of dateGroups) {
            if (group.date && group.payments) {
              for (const p of group.payments) {
                const amount = parseFloat(p.amount);
                if (amount > 0) {
                  emi.paymentHistory.push({
                    amount,
                    mode: p.mode || "Online",
                    chequeNumber: p.chequeNumber || "",
                    date: new Date(group.date),
                    addedBy: approval.requestedBy,
                  });
                }
              }
            }
          }
        }

        if (overdue !== undefined && Array.isArray(overdue)) {
          emi.overdue = overdue;
        }

        // Rebuild this EMI's Payment records from scratch, matching its
        // (now-finalized) paymentHistory/overdue exactly - see
        // syncEmiPayments.js for why this replaced the old per-entry
        // dedup approach (it never removed a superseded Payment record on
        // edit, causing duplicates).
        let pType = "Monthly";
        if (emi.loanModel === "DailyLoan") pType = "Daily";
        else if (emi.loanModel === "WeeklyLoan") pType = "Weekly";
        await syncEmiPayments({
          emi,
          loanId: emi.loanId,
          loanModel: emi.loanModel || "Loan",
          emiPaymentType: pType,
          collectedBy: approval.requestedBy,
          remarks,
        });

        const newAmountPaid = emi.paymentHistory.reduce((acc, curr) => acc + curr.amount, 0);
        emi.amountPaid = newAmountPaid;
        emi.paymentMode = [...new Set(emi.paymentHistory.map(ph => ph.mode))].filter(Boolean).join(", ");

        if (emi.amountPaid >= emi.emiAmount) {
          emi.status = "Paid";
          emi.paymentDate = emi.paymentHistory.length > 0 ? emi.paymentHistory[emi.paymentHistory.length - 1].date : new Date();
        } else if (emi.amountPaid > 0) {
          emi.status = "Partially Paid";
        } else {
          emi.status = "Pending";
        }

        emi.remarks = remarks;
        emi.approvedBy = req.user._id;
        emi.approvedAt = Date.now();
        // timestamps:false — updatedBy/updatedAt already correctly reflect the
        // staff member's original submission (set when they submitted for
        // approval); approvedBy/approvedAt are the separate, correct place to
        // record this approval action, so updatedAt must not be bumped here.
        await emi.save({ timestamps: false });

        // Sync WeeklyLoan/DailyLoan counters after approval, derived from
        // actual EMI records (ground truth) - not just totalCollected.
        if (emi.loanModel === "WeeklyLoan" || emi.loanModel === "DailyLoan") {
          const LoanModel = emi.loanModel === "WeeklyLoan" ? WeeklyLoan : DailyLoan;
          const allEmis = await EMI.find({ loanId: emi.loanId, loanModel: emi.loanModel });
          const totalEmiCollected = allEmis.reduce((acc, e) => {
            const emiPaid = (e.paymentHistory || []).reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
            const emiOd = (e.overdue || []).reduce((s, ov) => s + (parseFloat(ov.amount) || 0), 0);
            return acc + emiPaid + emiOd;
          }, 0);
          const paidEmisCount = allEmis.filter((e) => e.status === "Paid").length;
          const isAllPaid = allEmis.length > 0 && allEmis.every((e) => e.status === "Paid");
          const parentLoan = await LoanModel.findById(emi.loanId);
          if (parentLoan) {
            const processingFee = parentLoan.processingFee || 0;
            parentLoan.totalCollected = Math.ceil(totalEmiCollected + processingFee);
            parentLoan.paidEmis = paidEmisCount;
            parentLoan.remainingEmis = Math.max(0, (parentLoan.totalEmis || 0) - paidEmisCount);
            const emiAmountForType = parentLoan.emiAmount || 0;
            parentLoan.remainingPrincipalAmount = Math.max(
              0,
              Math.ceil((parentLoan.disbursementAmount || 0) - emiAmountForType * paidEmisCount)
            );

            const shouldClose = isAllPaid && parentLoan.remainingPrincipalAmount === 0;
            if (shouldClose) {
              parentLoan.status = "Closed";
            } else if (parentLoan.status === "Closed" && !shouldClose) {
              parentLoan.status = "Active";
            }
            await parentLoan.save();
          }
        } else if (emi.loanModel === "Loan" || !emi.loanModel) {
          // Sync the parent Vehicle Loan the same way customercontroller.js's
          // direct-save updateEMI path already does - this branch was missing
          // entirely, so a Vehicle EMI payment applied via the approval
          // workflow (as opposed to a direct Super Admin edit) marked the EMI
          // "Paid" but never closed the loan even when every EMI was Paid.
          const allEmis = await EMI.find({ loanId: emi.loanId, loanModel: "Loan" });
          const isAllPaid = allEmis.length > 0 && allEmis.every((e) => e.status === "Paid");
          const isAnyPaid = allEmis.some((e) => e.status === "Paid" || e.status === "Partially Paid");

          const parentLoan = await Loan.findById(emi.loanId);
          if (parentLoan) {
            if (isAllPaid) {
              parentLoan.paymentStatus = "Paid";
              parentLoan.status = "Closed";
            } else if (isAnyPaid) {
              parentLoan.paymentStatus = "Partially Paid";
              if (parentLoan.status === "Closed") {
                parentLoan.status = "Active";
              }
            } else {
              parentLoan.paymentStatus = "Pending";
              if (parentLoan.status === "Closed") {
                parentLoan.status = "Active";
              }
            }
            const totalOdAmount = allEmis.reduce((acc, currentEmi) => {
              if (Array.isArray(currentEmi.overdue)) {
                return acc + currentEmi.overdue.reduce((oAcc, ov) => oAcc + (parseFloat(ov.amount) || 0), 0);
              }
              return acc + (parseFloat(currentEmi.overdue) || 0);
            }, 0);
            parentLoan.odAmount = totalOdAmount;

            await parentLoan.save();
          }
        }
      }
    } else if (requestType === "INTEREST_PAYMENT") {
      const emi = await InterestEMI.findById(targetId);
      if (emi) {
        const { remarks, dateGroups, overdue } = requestedData;

        if (dateGroups && Array.isArray(dateGroups)) {
          emi.paymentHistory = [];
          for (const group of dateGroups) {
            if (group.date && group.payments) {
              for (const p of group.payments) {
                const amount = parseFloat(p.amount);
                if (amount > 0) {
                  emi.paymentHistory.push({
                    amount,
                    mode: p.mode || "Online",
                    chequeNumber: p.chequeNumber || "",
                    date: new Date(group.date),
                    addedBy: approval.requestedBy,
                  });
                }
              }
            }
          }
        }

        if (overdue !== undefined && Array.isArray(overdue)) {
          emi.overdue = overdue;
        }

        // Rebuild this EMI's Payment records from scratch - see
        // syncEmiPayments.js for why this replaced the old per-entry
        // dedup approach (it never removed a superseded Payment record on
        // edit, causing duplicates - this is what happened to loan M4).
        await syncEmiPayments({
          emi,
          loanId: emi.interestLoanId,
          loanModel: "InterestLoan",
          emiPaymentType: "Interest",
          collectedBy: approval.requestedBy,
          remarks,
        });

        const newAmountPaid = emi.paymentHistory.reduce((acc, curr) => acc + curr.amount, 0);
        emi.paymentMode = [...new Set(emi.paymentHistory.map(ph => ph.mode))].filter(Boolean).join(", ");
        emi.amountPaid = newAmountPaid;

        if (emi.amountPaid >= emi.interestAmount) {
          emi.status = "Paid";
          emi.paymentDate = emi.paymentHistory.length > 0 ? emi.paymentHistory[emi.paymentHistory.length - 1].date : new Date();
        } else if (emi.amountPaid > 0) {
          emi.status = "Partially Paid";
        } else {
          emi.status = "Pending";
        }
        
        emi.remarks = remarks;
        emi.approvedBy = req.user._id;
        emi.approvedAt = Date.now();
        // timestamps:false — same reasoning as the EMI_PAYMENT branch above:
        // don't let this approval save overwrite the staff member's original
        // updatedAt with the approval time.
        await emi.save({ timestamps: false });

        // This branch was missing the schedule-advancement logic that the
        // direct-save payInterestEMI path already has, so an interest
        // payment approved here (as opposed to recorded directly by a
        // Super Admin) would never generate the loan's next EMI row.
        const { ensureInterestScheduleCurrent } = require("./interestLoanController");
        await ensureInterestScheduleCurrent(emi.interestLoanId);
      }
    } else if (requestType === "FORECLOSURE" && (targetModel === "WeeklyLoan" || targetModel === "DailyLoan")) {
      // Reuse forecloseWeeklyLoan/forecloseDailyLoan directly (invoked
      // internally, no real HTTP round-trip) instead of re-deriving the
      // same close-out logic a second time here - same reasoning as the
      // LOAN_EDIT branch below. req.user must be the currently-approving
      // Super Admin (guaranteed by this route's authorizeRoles gate) so
      // the handler takes its direct-apply branch instead of raising
      // another approval request.
      const { forecloseWeeklyLoan } = require("./weeklyLoanController");
      const { forecloseDailyLoan } = require("./dailyLoanController");
      const handler = targetModel === "WeeklyLoan" ? forecloseWeeklyLoan : forecloseDailyLoan;
      await invokeInternal(handler, {
        params: { id: targetId },
        body: requestedData,
        user: req.user,
      });
    } else if (requestType === "FORECLOSURE") {
      const loan = await Loan.findById(targetId);
      if (loan) {
        const { remainingPrincipal, totalAmount, paymentBreakdown, paymentDate, remarks, paymentMode, chequeNumber, foreclosureChargePercent, foreclosureChargeAmount, od, miscellaneousFee } = requestedData;
        const pDate = paymentDate ? new Date(paymentDate) : new Date();

        loan.status = "Closed";
        loan.paymentStatus = "Closed";
        loan.remarks = remarks || `Foreclosed on ${pDate.toLocaleDateString()}`;
        loan.foreclosedBy = approval.requestedBy;
        loan.foreclosureDate = pDate;
        loan.foreclosureAmount = totalAmount;
        loan.foreclosureChargePercent = foreclosureChargePercent || 0;
        loan.foreclosureChargeAmount = foreclosureChargeAmount || 0;
        loan.odAmount = od || 0;
        loan.miscellaneousFee = miscellaneousFee || 0;
        loan.remainingPrincipal = 0;
        // Mode from what was chosen per payment row, not the screen's default top-level value (see utils/foreclosureMode.js)
        const recordedMode = require("../utils/foreclosureMode").foreclosureModeFromBreakdown(paymentBreakdown, paymentMode, chequeNumber);
        loan.foreclosurePaymentMode = recordedMode.paymentMode; // not paymentMode: that is how the loan was originally paid out
        
        loan.approvedBy = req.user._id;
        loan.approvedAt = Date.now();
        await loan.save();

        // Close out any remaining (not-yet-paid) EMIs so the schedule
        // displays cleanly, flagged so profit calculation never treats
        // these as genuinely collected interest (see EMI.js schema comment).
        await EMI.updateMany(
          { loanId: loan._id, status: { $ne: "Paid" } },
          { $set: { status: "Paid", paymentDate: pDate, closedWithoutPayment: true } },
          { timestamps: false },
        );

        if (paymentBreakdown && Array.isArray(paymentBreakdown)) {
          for (const p of paymentBreakdown) {
            await Payment.create({
              loanId: loan._id,
              loanModel: loan.loanModel || "Loan",
              amount: parseFloat(p.amount),
              mode: p.mode,
              paymentDate: pDate,
              paymentType: "Foreclosure",
              status: "Success",
              remarks: `Foreclosure Split-Payment (${p.mode}) Approved`,
              collectedBy: approval.requestedBy,
            });
          }
        }
      }
    } else if (requestType === "VEHICLE_SOLD") {
      const loan = await Loan.findById(targetId);
      if (loan) {
        const { seizedStatus, soldDetails } = requestedData;
        const finalSoldDetails = {
          ...soldDetails,
          soldDate: soldDetails.soldDate || new Date(),
          soldBy: approval.requestedBy,
        };

        loan.seizedStatus = seizedStatus;
        loan.status = "Closed";
        loan.soldDetails = finalSoldDetails;
        loan.approvedBy = req.user._id;
        loan.approvedAt = Date.now();
        await loan.save();

        // Close out any remaining (not-yet-paid) EMIs so the schedule
        // displays cleanly, flagged so profit calculation never treats
        // these as genuinely collected interest (see EMI.js schema comment).
        await EMI.updateMany(
          { loanId: loan._id, status: { $ne: "Paid" } },
          { $set: { status: "Paid", paymentDate: finalSoldDetails.soldDate, closedWithoutPayment: true } },
          { timestamps: false },
        );

        await Payment.create({
          loanId: loan._id,
          loanModel: "Loan",
          amount: parseFloat(soldDetails.sellAmount),
          totalAmount: parseFloat(soldDetails.sellAmount),
          mode: soldDetails.paymentMode || "Online",
          paymentDate: finalSoldDetails.soldDate,
          paymentType: "Vehicle Sale",
          status: "Success",
          remarks: `Vehicle sold for loan ${loan.loanNumber} (approved)`,
          collectedBy: approval.requestedBy,
        });
      }
    } else if (requestType === "LOAN_EDIT" && requestedData?.statusChange) {
      // A status change asked for from the dashboard follow-up pill
      const { applyStatusChange } = require("../utils/loanStatusChange");
      const done = await applyStatusChange(targetId, requestedData.statusChange.to, approval.requestedBy);
      if (!done) return next(new ErrorHandler("This loan no longer exists, so the status can't be changed", 404));
    } else if (requestType === "LOAN_EDIT") {
      // Apply the approved changes to the loan document
      const { newValues } = approval.requestedData || {};
      if (newValues && targetModel) {
        if (targetModel === "Loan") {
          // Vehicle/Monthly loans submit a nested payload (customerDetails,
          // loanTerms, vehicleInformation, status) - the same shape used by
          // the direct-edit endpoint (loanController.updateLoan). This must
          // be flattened onto the flat schema fields the same way that
          // endpoint does it, otherwise Mongoose tries to cast whole nested
          // objects onto flat fields (e.g. the "status" object onto the
          // plain string "status" field), which throws a CastError.
          const loan = await Loan.findById(targetId);
          if (loan) {
            const { customerDetails, loanTerms, vehicleInformation, status: statusObj } = newValues;
            const foreclosureDetails = statusObj?.foreclosureDetails;

            const currentPrincipal = loanTerms?.principalAmount !== undefined ? loanTerms.principalAmount : loan.principalAmount;
            const currentRoi = loanTerms?.annualInterestRate !== undefined ? loanTerms.annualInterestRate : loan.annualInterestRate;
            const currentTenure = loanTerms?.tenureMonths !== undefined ? loanTerms.tenureMonths : loan.tenureMonths;

            const monthlyEMI = calculateEMI(currentPrincipal, currentRoi, currentTenure);
            const calculatedTotalInterest = Math.ceil(
              parseFloat(currentPrincipal) * (parseFloat(currentRoi) / 100) * parseInt(currentTenure)
            );

            const extractIdValue = (val) => (val && typeof val === "object" ? val._id || val : val);

            // Same RTO-section change detection as the direct-edit path
            // (loanController.js updateLoan), so "Last Updated By" only
            // moves when this section was actually touched.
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

            const updateData = {
              ...(customerDetails && {
                customerName: customerDetails.customerName,
                address: customerDetails.address,
                houseLocation: normalizeHouseLocation(customerDetails.houseLocation),
                ownRent: customerDetails.ownRent,
                mobileNumbers: customerDetails.mobileNumbers,
                panNumber: customerDetails.panNumber,
                aadharNumber: customerDetails.aadharNumber,
                guarantorName: customerDetails.guarantorName,
                guarantorMobileNumbers: customerDetails.guarantorMobileNumbers,
              }),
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
                rtoWorkUpdatedBy: approval.requestedBy,
                rtoWorkUpdatedAt: new Date(),
              }),
              status:
                statusObj?.status ||
                (foreclosureDetails?.foreclosureDate
                  ? "Closed"
                  : statusObj?.isSeized || loan.isSeized
                    ? "Seized"
                    : loan.status),
              paymentStatus: statusObj?.paymentStatus || loan.paymentStatus,
              // Mirrors loanController.js updateLoan's isSeized/seizedStatus
              // derivation - see comment there for why this can't just echo
              // statusObj.isSeized back.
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
              clientResponse: statusObj?.clientResponse !== undefined ? statusObj.clientResponse : loan.clientResponse,
              nextFollowUpDate: statusObj?.nextFollowUpDate !== undefined ? (statusObj.nextFollowUpDate || null) : loan.nextFollowUpDate,
              foreclosedBy: extractIdValue(foreclosureDetails?.foreclosedBy) || loan.foreclosedBy,
              foreclosureDate: foreclosureDetails?.foreclosureDate || loan.foreclosureDate,
              foreclosureAmount:
                foreclosureDetails?.foreclosureAmount !== undefined && foreclosureDetails?.foreclosureAmount !== ""
                  ? foreclosureDetails.foreclosureAmount
                  : loan.foreclosureAmount,
              monthlyEMI,
              totalInterestAmount: calculatedTotalInterest,
              updatedBy: req.user._id,
            };

            await Loan.findByIdAndUpdate(targetId, updateData, { runValidators: true });

            // Synchronize the EMI schedule, same as the direct-edit path.
            // This also covers the case where the loan has zero EMIs yet
            // (e.g. it was created before principal/rate/tenure were filled
            // in) - the "Tenure Increase" branch below generates the full
            // schedule from scratch in that case.
            if (loanTerms || customerDetails || (statusObj && statusObj.status)) {
              const emis = await EMI.find({ loanId: targetId, loanModel: "Loan" }).sort({ emiNumber: 1 });
              const oldTenure = emis.length;
              const newTenure = parseInt(currentTenure);
              const newEmiStartDate = loanTerms?.emiStartDate
                ? new Date(loanTerms.emiStartDate)
                : new Date(updateData.emiStartDate || loan.emiStartDate);
              const finalCustomerName = updateData.customerName || loan.customerName;
              const finalLoanNumber = updateData.loanNumber || loan.loanNumber;

              // 1. Update existing EMIs
              const updatePromises = emis.map((emi, index) => {
                const emiNum = index + 1;
                const updates = {};
                let hasChanges = false;

                if (emi.customerName !== finalCustomerName) {
                  updates.customerName = finalCustomerName;
                  hasChanges = true;
                }
                if (emi.loanNumber !== finalLoanNumber) {
                  updates.loanNumber = finalLoanNumber;
                  hasChanges = true;
                }
                if (emi.status !== "Paid" && emi.emiAmount !== monthlyEMI) {
                  updates.emiAmount = monthlyEMI;
                  hasChanges = true;
                }
                const newDueDate = addMonths(new Date(newEmiStartDate), emiNum - 1);
                if (!emi.dueDate || new Date(emi.dueDate).getTime() !== new Date(newDueDate).getTime()) {
                  updates.dueDate = newDueDate;
                  hasChanges = true;
                }

                // timestamps:false - schedule sync after an approved loan
                // edit, not an actual payment, so it shouldn't bump "Last
                // Updated" (updatedAt) on the EMI.
                return hasChanges ? EMI.findByIdAndUpdate(emi._id, updates, { timestamps: false }) : null;
              });
              await Promise.all(updatePromises.filter((p) => p !== null));

              // 2. Handle Tenure Increase (also covers generating the
              // schedule for the first time, when oldTenure is 0)
              if (newTenure > oldTenure) {
                const extraEmis = [];
                for (let i = oldTenure + 1; i <= newTenure; i++) {
                  extraEmis.push({
                    loanId: targetId,
                    loanModel: "Loan",
                    loanNumber: finalLoanNumber,
                    customerName: finalCustomerName,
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
                await EMI.deleteMany({
                  loanId: targetId,
                  loanModel: "Loan",
                  emiNumber: { $gt: newTenure },
                  status: "Pending",
                });
              }
            }
          }
        } else if (targetModel === "InterestLoan") {
          // InterestLoan submits an already-flat payload like Weekly/Daily,
          // but a blind $set of safeValues (the old generic branch below)
          // left remainingPrincipalAmount stale and never auto-closed the
          // loan - approving an employee's principal-payment edit would
          // update principalPayments but not the derived totals. Mirrors
          // the same recompute-and-maybe-auto-close logic now used by the
          // direct-edit path in interestLoanController.updateInterestLoan.
          const loan = await InterestLoan.findById(targetId);
          if (loan) {
            const directFields = [
              "loanNumber", "customerName", "address", "ownRent", "mobileNumbers",
              "guarantorName", "guarantorMobileNumbers", "panNumber", "aadharNumber",
              "pledgedItemDetails", "interestRate", "processingFeeRate", "processingFee",
              "startDate", "emiStartDate", "paymentMode", "remarks", "clientResponse",
              "status",
            ];
            for (const field of directFields) {
              if (newValues[field] !== undefined) loan[field] = newValues[field];
            }
            if (newValues.houseLocation !== undefined) {
              loan.houseLocation = normalizeHouseLocation(newValues.houseLocation) || undefined;
            }
            if (newValues.nextFollowUpDate !== undefined) {
              loan.nextFollowUpDate = newValues.nextFollowUpDate ? new Date(newValues.nextFollowUpDate) : null;
            }
            // Same attribution fix as interestLoanController.updateInterestLoan's
            // direct-edit path: preserve existing entries (and their original
            // addedBy) untouched, only stamp NEW entries - here with
            // approval.requestedBy (the employee who submitted the edit),
            // matching the PRINCIPAL_PAYMENT branch below.
            const existingPrincipalPayments = loan.principalPayments || [];
            const oldPrincipalPaymentsCount = existingPrincipalPayments.length;
            if (newValues.disbursement !== undefined) loan.disbursement = newValues.disbursement;
            if (newValues.principalPayments !== undefined) {
              const newEntries = newValues.principalPayments.slice(oldPrincipalPaymentsCount).map((p) => ({
                amount: p.amount,
                paymentMode: p.paymentMode || "Online",
                paymentDate: p.paymentDate || new Date(),
                remarks: p.remarks,
                addedBy: approval.requestedBy,
              }));
              loan.principalPayments = [...existingPrincipalPayments, ...newEntries];
            }

            if (newValues.disbursement !== undefined || newValues.principalPayments !== undefined) {
              const disbursementArr = Array.isArray(loan.disbursement) ? loan.disbursement : [];
              const initialP = disbursementArr.length > 0
                ? disbursementArr.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0)
                : (loan.initialPrincipalAmount || 0);
              const paidP = (loan.principalPayments || []).reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
              loan.initialPrincipalAmount = initialP;
              loan.remainingPrincipalAmount = Math.max(0, initialP - paidP);
              if (loan.remainingPrincipalAmount <= 0) loan.status = "Closed";
            }

            loan.approvedBy = req.user._id;
            loan.approvedAt = Date.now();
            await loan.save();

            // Same Collections-visibility fix as the direct-edit path:
            // paymentType "Interest Loan Principal" (distinct from "Monthly",
            // which already means "Vehicle loan EMI" in Collections) so it
            // shows as a collection with zero profit impact (Interest-loan
            // profit only ever comes from InterestEMI.interestAmount, never
            // Payment records).
            const newlyAddedPayments = (loan.principalPayments || []).slice(oldPrincipalPaymentsCount);
            if (newlyAddedPayments.length > 0) {
              await Payment.create(
                newlyAddedPayments.map((p) => ({
                  loanId: loan._id,
                  loanModel: "InterestLoan",
                  amount: parseFloat(p.amount) || 0,
                  totalAmount: parseFloat(p.amount) || 0,
                  mode: p.paymentMode || "Online",
                  paymentDate: p.paymentDate || new Date(),
                  paymentType: "Interest Loan Principal",
                  status: "Success",
                  remarks: p.remarks || "Principal Payment Approved",
                  collectedBy: approval.requestedBy,
                }))
              );
            }

            const pendingEmis = await InterestEMI.find({
              interestLoanId: loan._id,
              status: { $in: ["Pending", "Partially Paid"] },
            });
            for (const emi of pendingEmis) {
              const newInterestAmount = Math.ceil(loan.remainingPrincipalAmount * (loan.interestRate / 100));
              emi.interestAmount = newInterestAmount;
              if (emi.amountPaid >= emi.interestAmount) emi.status = "Paid";
              else if (emi.amountPaid > 0) emi.status = "Partially Paid";
              else emi.status = "Pending";
              await emi.save();
            }
          }
        } else if (targetModel === "WeeklyLoan" || targetModel === "DailyLoan") {
          // WeeklyLoan / DailyLoan submit an already-flat payload, so this
          // used to be a direct $set of the raw values. That skipped every
          // derived recalculation the direct-edit endpoint does on the same
          // fields (processing fee, EMI amount, totalCollected, and the
          // full EMI schedule sync when amount/tenure/dates change) - so an
          // approved employee edit could silently leave the EMI schedule
          // and totalCollected stale even though the loan's own summary
          // fields looked updated. Reusing the direct-edit handler itself
          // (instead of re-deriving all of that a second time here) keeps
          // this permanently in sync with it. req.user must be the
          // currently-approving Super Admin (guaranteed by this route's
          // authorizeRoles("SUPER_ADMIN") gate) so the handler takes its
          // direct-apply branch instead of raising another approval.
          const { updateWeeklyLoan } = require("./weeklyLoanController");
          const { updateDailyLoan } = require("./dailyLoanController");
          const handler = targetModel === "WeeklyLoan" ? updateWeeklyLoan : updateDailyLoan;
          await invokeInternal(handler, {
            params: { id: targetId },
            body: newValues,
            user: req.user,
          });
        }
      }
    } else if (requestType === "RATE_APPROVAL") {
      // Unlocks the saved Add Loan draft for this exact rate for 24 hours.
      const draft = await LoanDraft.findById(targetId);
      if (!draft || draft.status === "Completed") {
        return next(new ErrorHandler("This draft no longer exists, so the rate can't be approved", 404));
      }
      const approvedAt = new Date();
      draft.status = "Approved";
      draft.approvedBy = req.user._id;
      draft.approvedAt = approvedAt;
      draft.expiresAt = new Date(approvedAt.getTime() + APPROVAL_VALID_HOURS * 60 * 60 * 1000);
      await draft.save();
    } else if (requestType === "PHOTO_CHANGE") {
      const PhotoModel = PHOTO_MODELS[targetModel];
      const loanDoc = PhotoModel ? await PhotoModel.findById(targetId).select("customerPhoto") : null;
      if (!loanDoc) {
        await photoStore.destroyAsset(requestedData.pendingPublicId);
        return next(new ErrorHandler("This loan no longer exists, so the photo change can't be applied", 404));
      }
      if (requestedData.action === "delete") {
        await photoStore.destroyAsset(loanDoc.customerPhoto?.publicId);
        await savePhotoNote(PhotoModel, targetId, null);
      } else {
        const moved = await photoStore.renameAsset(requestedData.pendingPublicId, photoStore.finalPublicId(targetModel, targetId));
        await savePhotoNote(PhotoModel, targetId, {
          publicId: moved.public_id,
          version: moved.version,
          bytes: moved.bytes,
          uploadedBy: approval.requestedBy,
          uploadedAt: new Date(),
        });
      }
    } else if (requestType === "DOCUMENT_CHANGE") {
      const { saveNote: saveDocNote } = require("./documentController");
      const key = requestedData.docKey;
      const loanDoc = await PHOTO_MODELS.Loan.findById(targetId).select("vehicleDocuments").lean();
      if (!loanDoc) {
        await photoStore.destroyAsset(requestedData.pendingPublicId);
        return next(new ErrorHandler("This loan no longer exists, so the document change can't be applied", 404));
      }
      if (requestedData.action === "delete") {
        await photoStore.destroyAsset(loanDoc.vehicleDocuments?.[key]?.publicId);
        await saveDocNote(targetId, key, null);
      } else {
        const moved = await photoStore.renameAsset(requestedData.pendingPublicId, photoStore.docPublicId(targetId, key));
        await saveDocNote(targetId, key, {
          publicId: moved.public_id,
          version: moved.version,
          bytes: moved.bytes,
          uploadedBy: approval.requestedBy,
          uploadedAt: new Date(),
        });
      }
    } else if (requestType === "FOR_SEIZING") {
      // The customer notice was already sent (and saved on the loan) when the
      // request was made - approving just flags the vehicle For Seizing.
      const loan = await Loan.findById(targetId);
      if (!loan) {
        return next(new ErrorHandler("This loan no longer exists, so it can't be marked For Seizing", 404));
      }
      if (!loan.isSeized) await applyForSeizing(loan, req.user._id);
    } else if (requestType === "EXPENSE_ADD") {
      await createExpenseRecord(requestedData.fields, approval.requestedBy);
    } else if (requestType === "EXPENSE_EDIT") {
      const expense = await Expense.findById(targetId);
      if (!expense) {
        return next(new ErrorHandler("This expense no longer exists, so the edit can't be applied", 404));
      }
      await updateExpenseRecord(expense, requestedData.fields);
    } else if (requestType === "EXPENSE_DELETE") {
      await Expense.deleteOne({ _id: targetId });
    } else if (requestType === "PRINCIPAL_PAYMENT") {
      const loan = await InterestLoan.findById(targetId);
      if (loan) {
        const { amount, paymentMode, paymentDate, remarks } = requestedData;
        const pAmount = parseFloat(amount);

        const pDate = paymentDate ? new Date(paymentDate) : new Date();

        loan.principalPayments.push({
          amount: pAmount,
          paymentMode: paymentMode || "Online",
          paymentDate: pDate,
          remarks,
          addedBy: approval.requestedBy,
        });

        // Add to collections
        await Payment.create({
          loanId: loan._id,
          loanModel: "InterestLoan",
          amount: pAmount,
          mode: paymentMode || "Online",
          paymentDate: pDate,
          paymentType: "Interest Loan Principal", // Distinct from "Monthly" (Vehicle loan EMI) so Collections doesn't conflate the two
          status: "Success",
          remarks: remarks || "Principal Payment Approved",
          collectedBy: approval.requestedBy,
        });

        loan.remainingPrincipalAmount -= pAmount;
        if (loan.remainingPrincipalAmount <= 0) {
          loan.status = "Closed";
          loan.remainingPrincipalAmount = 0;
        }

        loan.approvedBy = req.user._id;
        loan.approvedAt = Date.now();
        await loan.save();

        // Recalculate future EMIs
        const pendingEmis = await InterestEMI.find({
          interestLoanId: loan._id,
          status: { $in: ["Pending", "Partially Paid"] },
        });

        for (const emi of pendingEmis) {
          const newInterestAmount = Math.ceil(
            loan.remainingPrincipalAmount * (loan.interestRate / 100)
          );
          emi.interestAmount = newInterestAmount;
          if (emi.amountPaid >= emi.interestAmount) emi.status = "Paid";
          else if (emi.amountPaid > 0) emi.status = "Partially Paid";
          else emi.status = "Pending";
          await emi.save();
        }
      }
    }
  } else {
    // If rejected, revert status back for all loan/EMI types
    const { targetId, targetModel, requestType } = approval;

    if (requestType === "RATE_APPROVAL") {
      await LoanDraft.updateOne(
        { _id: targetId, status: { $ne: "Completed" } },
        { status: "Rejected", rejectedBy: req.user._id, rejectedAt: new Date(), rejectRemarks: remarks || "" },
      );
    } else if (requestType === "PHOTO_CHANGE") {
      if (approval.requestedData?.action === "set") {
        await photoStore.destroyAsset(approval.requestedData.pendingPublicId);
      }
    } else if (requestType === "DOCUMENT_CHANGE") {
      if (approval.requestedData?.action === "set") {
        await photoStore.destroyAsset(approval.requestedData.pendingPublicId);
      }
    } else if (targetModel === "EMI") {
      // Revert EMI - determine previous status from amountPaid
      const emi = await EMI.findById(targetId);
      if (emi) {
        let revertStatus = "Pending";
        if (emi.amountPaid > 0 && emi.amountPaid < emi.emiAmount) {
          revertStatus = "Partially Paid";
        } else if (emi.amountPaid >= emi.emiAmount) {
          revertStatus = "Paid";
        }
        await EMI.findByIdAndUpdate(targetId, { status: revertStatus });
      }
    } else if (targetModel === "InterestEMI") {
      const emi = await InterestEMI.findById(targetId);
      if (emi) {
        let revertStatus = "Pending";
        if (emi.amountPaid > 0 && emi.amountPaid < emi.interestAmount) {
          revertStatus = "Partially Paid";
        } else if (emi.amountPaid >= emi.interestAmount) {
          revertStatus = "Paid";
        }
        await InterestEMI.findByIdAndUpdate(targetId, { status: revertStatus });
      }
    } else if (targetModel === "Loan") {
      if (requestType === "FORECLOSURE") {
        await Loan.findByIdAndUpdate(targetId, { status: "Active" });
      }
    } else if (targetModel === "WeeklyLoan") {
      if (requestType === "FORECLOSURE") {
        await WeeklyLoan.findByIdAndUpdate(targetId, { status: "Active" });
      }
    } else if (targetModel === "DailyLoan") {
      if (requestType === "FORECLOSURE") {
        await DailyLoan.findByIdAndUpdate(targetId, { status: "Active" });
      }
    } else if (targetModel === "InterestLoan") {
      if (requestType === "FORECLOSURE") {
        await InterestLoan.findByIdAndUpdate(targetId, { status: "Active" });
      }
    }
  }

  await approval.save();

  let totalApprovedAmount = parseFloat(approval.requestedData.amount) || parseFloat(approval.requestedData.totalAmount) || parseFloat(approval.requestedData.addedAmount) || 0;

  if (totalApprovedAmount === 0 && approval.requestedData) {
    const { dateGroups, overdue } = approval.requestedData;
    if (dateGroups && Array.isArray(dateGroups)) {
      dateGroups.forEach(group => {
        if (group.payments && Array.isArray(group.payments)) {
          group.payments.forEach(p => {
            totalApprovedAmount += parseFloat(p.amount) || 0;
          });
        }
      });
    }
    if (overdue && Array.isArray(overdue)) {
      overdue.forEach(ov => {
        totalApprovedAmount += parseFloat(ov.amount) || 0;
      });
    }
  }

  if (approval.requestType === "PHOTO_CHANGE") {
    const what = approval.requestedData.action === "delete" ? "delete the photo of" : "change the photo of";
    await sendNotification({
      recipientId: approval.requestedBy,
      senderId: req.user._id,
      type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
      title: `Customer Photo ${status}`,
      message: `Your request to ${what} loan ${approval.loanNumber} (${approval.customerName}) was ${status.toLowerCase()} by ${req.user.name}.`,
      data: { loanNumber: approval.loanNumber, customerName: approval.customerName, employeeName: req.user.name, approvalId: approval._id },
    });
    const { notifyApprovalCountChange: notifyPhotoCount } = require("./notificationController");
    await notifyPhotoCount();
    return sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
  }

  if (approval.requestType === "DOCUMENT_CHANGE") {
    const d = approval.requestedData || {};
    const what = d.action === "delete" ? `delete ${d.docLabel} of` : `change ${d.docLabel} of`;
    await sendNotification({
      recipientId: approval.requestedBy,
      senderId: req.user._id,
      type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
      title: `Vehicle Document ${status}`,
      message: `Your request to ${what} loan ${approval.loanNumber} (${approval.customerName}) was ${status.toLowerCase()} by ${req.user.name}.`,
      data: { loanNumber: approval.loanNumber, customerName: approval.customerName, employeeName: req.user.name, approvalId: approval._id },
    });
    const { notifyApprovalCountChange: notifyDocCount } = require("./notificationController");
    await notifyDocCount();
    return sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
  }

  if (approval.requestType === "FOR_SEIZING") {
    await sendNotification({
      recipientId: approval.requestedBy,
      senderId: req.user._id,
      type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
      title: `For Seizing ${status}`,
      message: `Your request to mark loan ${approval.loanNumber} (${approval.customerName}) For Seizing was ${status.toLowerCase()} by ${req.user.name}.`,
      data: { loanNumber: approval.loanNumber, customerName: approval.customerName, employeeName: req.user.name, approvalId: approval._id },
    });
    const { notifyApprovalCountChange: notifySeizeCount } = require("./notificationController");
    await notifySeizeCount();
    return sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
  }

  if (approval.requestType === "RATE_APPROVAL") {
    const rate = approval.requestedData.requestedRate;
    await sendNotification({
      recipientId: approval.requestedBy,
      senderId: req.user._id,
      type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
      title: `Interest Rate ${status}`,
      message:
        status === "Approved"
          ? `Interest rate ${rate}% for the new loan ${approval.loanNumber} (${approval.customerName}) was approved by ${req.user.name}. Open it from the drafts on the Add Loan page within ${APPROVAL_VALID_HOURS} hours to finish creating it.`
          : `Interest rate ${rate}% for the new loan ${approval.loanNumber} (${approval.customerName}) was rejected by ${req.user.name}${remarks ? `: ${remarks}` : "."}`,
      data: {
        loanNumber: approval.loanNumber,
        customerName: approval.customerName,
        employeeName: req.user.name,
        approvalId: approval._id,
      },
    });
    const { notifyApprovalCountChange: notifyRateCount } = require("./notificationController");
    await notifyRateCount();
    return sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
  }

  // Expense requests get their own wording - the payment message below
  // would read "Payment of Rs X for loan OFFICE" for an office expense.
  if (approval.requestType.startsWith("EXPENSE_")) {
    const verb = { EXPENSE_ADD: "add", EXPENSE_EDIT: "edit", EXPENSE_DELETE: "delete" }[approval.requestType];
    await sendNotification({
      recipientId: approval.requestedBy,
      senderId: req.user._id,
      type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
      title: `Expense Request ${status}`,
      message: `Your request to ${verb} an expense was ${status.toLowerCase()} by ${req.user.name}: ${approval.requestedData.summary.replace(/^(add|edit|delete) /, "")}`,
      data: {
        loanNumber: approval.loanNumber,
        customerName: approval.customerName,
        employeeName: req.user.name,
        approvalId: approval._id,
      },
    });
    const { notifyApprovalCountChange: notifyCount } = require("./notificationController");
    await notifyCount();
    return sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
  }

  // Notify the employee who requested it
  await sendNotification({
    recipientId: approval.requestedBy,
    senderId: req.user._id,
    type: status === "Approved" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
    title: `Payment Request ${status}`,
    message: `Payment of ₹${totalApprovedAmount} for loan ${approval.loanNumber} (${approval.customerName}) has been ${status.toLowerCase()} by ${req.user.name}.`,
    data: {
      loanNumber: approval.loanNumber,
      customerName: approval.customerName,
      amount: totalApprovedAmount,
      employeeName: req.user.name,
      loanId: approval.targetId,
      loanType: approval.targetModel,
      approvalId: approval._id
    }
  });

  const { notifyApprovalCountChange } = require("./notificationController");
  await notifyApprovalCountChange();

  sendResponse(res, 200, "success", `Request ${status} successfully`, null, approval);
});

module.exports = {
  getPendingApprovals,
  processApproval,
};
