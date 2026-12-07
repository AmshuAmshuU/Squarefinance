const express = require("express");
const router = express.Router();
const { isAuthenticated, authorizeRoles } = require("../middlewares/auth");
const { getCustomerAppLink, getCustomerPage, recordAppOpen, getAppOpens, registerDevice, sendTestNotification } = require("../controllers/customerAppController");

// Staff-only: the permanent customer-app link of one loan.
router.get("/link/:loanModel/:loanId", isAuthenticated, getCustomerAppLink);
router.get("/opens/:loanModel/:loanId", isAuthenticated, getAppOpens);
router.post("/test-notification/:loanModel/:loanId", isAuthenticated, authorizeRoles("SUPER_ADMIN"), sendTestNotification);

// Public - no login. Opened by the customer from the link on their phone.
router.get("/page/:token", getCustomerPage);
router.post("/page/:token/open", recordAppOpen);
// Public - the customer APP registers its notification ID.
router.post("/page/:token/device", registerDevice);

module.exports = router;
