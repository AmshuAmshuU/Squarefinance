const express = require("express");
const router = express.Router();
const { isAuthenticated, authorizeRoles } = require("../middlewares/auth");
const { receiveDoc, getDocuments, setDocument, deleteDocument, getHousePhoto, uploadTempHouse } = require("../controllers/documentController");

// Vehicle papers of a vehicle loan (see controllers/documentController.js).
router.use(isAuthenticated);
router.use(authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"));

// House photo taken while a loan is being created (must come before the /:loanId routes)
router.post("/temp/house", receiveDoc, uploadTempHouse);

router.get("/:loanId", getDocuments);
router.get("/:loanId/house", getHousePhoto);
router.post("/:loanId/:key", receiveDoc, setDocument);
router.delete("/:loanId/:key", deleteDocument);

module.exports = router;
