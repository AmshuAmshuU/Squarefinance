const express = require("express");
const router = express.Router();
const { isAuthenticated, authorizeRoles } = require("../middlewares/auth");
const { receiveDoc, getDocuments, setDocument, deleteDocument } = require("../controllers/documentController");

// Vehicle papers of a vehicle loan (see controllers/documentController.js).
router.use(isAuthenticated);
router.use(authorizeRoles("SUPER_ADMIN", "ADMIN", "EMPLOYEE"));

router.get("/:loanId", getDocuments);
router.post("/:loanId/:key", receiveDoc, setDocument);
router.delete("/:loanId/:key", deleteDocument);

module.exports = router;
