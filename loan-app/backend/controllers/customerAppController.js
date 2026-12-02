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
