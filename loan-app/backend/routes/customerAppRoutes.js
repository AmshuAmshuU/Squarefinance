const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../middlewares/auth");
const { getCustomerAppLink, getCustomerPage } = require("../controllers/customerAppController");

// Staff-only: the permanent customer-app link of one loan.
router.get("/link/:loanModel/:loanId", isAuthenticated, getCustomerAppLink);

// Public - no login. Opened by the customer from the link on their phone.
router.get("/page/:token", getCustomerPage);

module.exports = router;
