const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../middlewares/auth");
const { getCustomerAppLink } = require("../controllers/customerAppController");

// Staff-only: the permanent customer-app link of one loan.
router.get("/link/:loanModel/:loanId", isAuthenticated, getCustomerAppLink);

module.exports = router;
