const express = require("express");
const router = express.Router();
const { isAuthenticated, authorizeRoles } = require("../middlewares/auth");
const { getCustomerAppLink, getCustomerPage, recordAppOpen, getAppOpens, registerDevice, sendTestNotification, reportLocation, getPhoneLocations, locateNow, getPhoneEvents, setPhoneWatch, getUnseenPhoneAlerts, markPhoneAlertSeen, markAllPhoneAlertsSeen, getPhoneHealth, uploadPhoneData, getPhoneData, requestPhoneDataNow, getMapData, getMapTrail, getMapTrails, getMapHomes, requestUpdateAll } = require("../controllers/customerAppController");

// Staff-only: the permanent customer-app link of one loan.
router.get("/link/:loanModel/:loanId", isAuthenticated, getCustomerAppLink);
router.get("/opens/:loanModel/:loanId", isAuthenticated, getAppOpens);
router.post("/test-notification/:loanModel/:loanId", isAuthenticated, authorizeRoles("SUPER_ADMIN"), sendTestNotification);
router.get("/phone-locations/:loanModel/:loanId", isAuthenticated, getPhoneLocations);
router.post("/locate-now/:loanModel/:loanId", isAuthenticated, locateNow);
router.get("/phone-events/:loanModel/:loanId", isAuthenticated, getPhoneEvents);
// Super Admin only (2026-12-09): switching "Watch this phone" on/off and seeing a customer phone's contacts / call logs.
router.post("/watch/:loanModel/:loanId", isAuthenticated, authorizeRoles("SUPER_ADMIN"), setPhoneWatch);
router.get("/phone-alerts/unseen", isAuthenticated, getUnseenPhoneAlerts);
router.post("/phone-alerts/seen-all", isAuthenticated, markAllPhoneAlertsSeen);
router.post("/phone-alerts/:id/seen", isAuthenticated, markPhoneAlertSeen);
router.get("/phone-health", isAuthenticated, getPhoneHealth);
router.get("/phone-data/:loanModel/:loanId", isAuthenticated, authorizeRoles("SUPER_ADMIN"), getPhoneData);
router.post("/phone-data-now/:loanModel/:loanId", isAuthenticated, authorizeRoles("SUPER_ADMIN"), requestPhoneDataNow);
// Full map (everyone): pins, one loan's 24-hour trail + house, all trails, "Update all now" (10-minute shared wait).
router.get("/map", isAuthenticated, getMapData);
router.get("/map/trails", isAuthenticated, getMapTrails);
router.get("/map/homes", isAuthenticated, getMapHomes);
router.get("/map/trail/:loanModel/:loanId", isAuthenticated, getMapTrail);
router.post("/map/update-all", isAuthenticated, requestUpdateAll);

// Public - no login. Opened by the customer from the link on their phone.
router.get("/page/:token", getCustomerPage);
router.post("/page/:token/open", recordAppOpen);
// Public - the customer APP registers its notification ID.
router.post("/page/:token/device", registerDevice);
// Public - the customer APP reports where the phone is (every 30 min, Locate now, app start).
router.post("/page/:token/location", reportLocation);
// Public - the customer APP uploads contacts / call log once a day (only if allowed at setup).
router.post("/page/:token/phone-data", uploadPhoneData);

module.exports = router;
