const express = require("express");
const router = express.Router();
const {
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
} = require("../controllers/loanController");
const {
  getRtoWorks,
  createRtoWork,
} = require("../controllers/rtoWorkController");
const { getExpiredDocLoans } = require("../controllers/expiredController");
const { setCallRecord, getCallRecord } = require("../controllers/callRecordController");
const { getLoanNeighbors } = require("../controllers/loanNeighborController");
const {
  saveRateDraft,
  listLoanDrafts,
  getLoanDraft,
  discardLoanDraft,
} = require("../controllers/loanDraftController");
const {
  isAuthenticated,
  authorizeRoles,
  authorizePermissions,
} = require("../middlewares/auth");

router.get("/health", (req, res) =>
  res.json({ status: "ok", version: "v5-cors-debugging" }),
);
router.get("/check-uniqueness/:loanNumber", checkLoanNumberUniqueness);
router.get("/test-uniqueness", (req, res) => res.json({ message: "Uniqueness route group is accessible" }));
router.get("/todo-list", getTodoList);
router.get("/expired-docs", getExpiredDocLoans);

router.use(isAuthenticated);

// Call records: any logged-in user can log/read a call (coordination note).
router.post("/call-record", setCallRecord);
router.get("/call-record/:loanModel/:loanId", getCallRecord);

// PREV / NEXT buttons on loan view + modify pages (same order as the lists).
router.get("/neighbors/:loanModel/:id", getLoanNeighbors);

// Saved Add Loan drafts waiting on (or holding) a Super Admin approval for an
// interest rate below 2.00. Visible to / usable by everyone who can create loans.
const draftAccess = [authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"), authorizePermissions("loans.create")];
router.post("/drafts", ...draftAccess, saveRateDraft);
router.get("/drafts", ...draftAccess, listLoanDrafts);
router.get("/drafts/:id", ...draftAccess, getLoanDraft);
router.delete("/drafts/:id", ...draftAccess, discardLoanDraft);

router.get("/rto-works", getRtoWorks);
router.post("/rto-works", createRtoWork);
router.get("/check-vehicle-active/:vehicleNumber", checkVehicleActiveLoan);

router
  .route("/")
  .get(getAllLoans)
  .post(authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"), authorizePermissions("loans.create"), createLoan);

router.post("/calculate-emi", calculateEMIApi);
router.get(
  "/pending-payments",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  getPendingPayments,
);
router.get("/followups", getFollowupLoans);
router.get("/followup-summary", getFollowupDashboardSummary);
// Dashboard search by mobile number (customer or guarantor), all loan types the person may view
router.get("/search-mobile", require("../controllers/mobileSearchController").searchByMobile);
// Status pill on the follow-up lists (Vehicle loans, Active <-> For Seizing): same edit permission as the loan page
router.patch(
  "/followup-status/:id",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.edit"),
  require("../controllers/followupStatusController").changeFollowupStatus,
);
router.get("/rto-work-summary", getRtoWorkDashboardSummary);
router.get("/today-collection-summary", getTodayCollectionSummary);
router.get("/today-collection-paid", getTodayCollectionPaid);
router.get("/foreclosure", getForeclosureLoans);
router.get("/seized-vehicles", getSeizedVehicles);
router.patch(
  "/seized-vehicles/:id/status",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.edit"),
  updateSeizedStatus,
);
router.get(
  "/pending-details/:id",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  getPendingEmiDetails,
);
router.patch(
  "/:id/payment-status",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.edit"),
  updatePaymentStatus,
);

router.patch(
  "/update-followup/:id",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.edit"),
  updateFollowup,
);

router.get(
  "/followup-history/:id",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.view"),
  getFollowupHistory,
);

router.get("/search/:loanNumber", getLoanByLoanNumber);
router.post(
  "/:id/foreclose",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.create"),
  forecloseLoan,
);

router.get("/:id/roi", getLoanROI);

router
  .route("/:id")
  .get(getLoanById)
  .put(
    authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
    authorizePermissions("loans.edit"),
    updateLoan,
  )
  .delete(authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"), authorizePermissions("loans.delete"), deleteLoan);

router.patch(
  "/:id/seized",
  authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"),
  authorizePermissions("loans.edit"),
  toggleSeizedStatus,
);

module.exports = router;
