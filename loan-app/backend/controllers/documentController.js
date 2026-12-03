const mongoose = require("mongoose");
const multer = require("multer");
const Loan = require("../models/Loan");
const Approval = require("../models/Approval");
const User = require("../models/User");
const asyncHandler = require("../utils/asyncHandler");
const ErrorHandler = require("../utils/ErrorHandler");
const sendResponse = require("../utils/response");
const store = require("../utils/cloudinaryPhotos");

// Vehicle papers of a VEHICLE loan: RC front, RC back, Permit, FC, Insurance - one picture each.
// Same rules as the customer photo, but stricter (Karthik, 2026-12-03): EVERYONE except Super Admin
// needs Super Admin approval for adding, changing or deleting a paper. Pictures are private in
// Cloudinary (signed addresses); the loan only keeps a tiny note per picture.
const DOCS = [
  { key: "rcFront", label: "RC Front" },
  { key: "rcBack", label: "RC Back" },
  { key: "permit", label: "Permit" },
  { key: "fc", label: "FC" },
  { key: "insurance", label: "Insurance" },
];
const KEYS = DOCS.map((d) => d.key);
// The house photo (inside the House location card) is stored like a sixth paper and follows the same
// approval rules, but it is not one of the five papers customers see.
const HOUSE_KEY = "housePhoto";
const ALL_KEYS = [...KEYS, HOUSE_KEY];
const labelOf = (key) => (key === HOUSE_KEY ? "House Photo" : DOCS.find((d) => d.key === key)?.label || key);

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: store.MAX_DOC_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) return cb(null, true);
    cb(new ErrorHandler("Only JPEG, PNG or WebP pictures are accepted", 400));
  },
});
const receiveDoc = (req, res, next) =>
  memoryUpload.single("doc")(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return next(new ErrorHandler(`Picture is too big - it must be under ${Math.round(store.MAX_DOC_BYTES / 1024)} KB`, 400));
    next(err instanceof ErrorHandler ? err : new ErrorHandler(err.message || "Could not read the picture", 400));
  });

const canEdit = (user) => user.role === "SUPER_ADMIN" || user.permissions?.loans?.edit === true;
const checkReady = (next) => {
  if (!store.isConfigured()) { next(new ErrorHandler("Picture storage is not set up on the server yet", 503)); return false; }
  return true;
};
const checkKey = (key, next) => {
  if (!ALL_KEYS.includes(key)) { next(new ErrorHandler("Unknown document", 400)); return false; }
  return true;
};
const urlsFor = (note) => (note?.publicId ? { thumbUrl: store.docThumbUrl(note.publicId, note.version), fullUrl: store.docFullUrl(note.publicId, note.version) } : {});

const notifySuperAdmins = async (req, title, message, data) => {
  const { sendNotification, notifyApprovalCountChange } = require("./notificationController");
  const admins = await User.find({ role: "SUPER_ADMIN", _id: { $ne: req.user._id } });
  for (const a of admins) {
    await sendNotification({ recipientId: a._id, senderId: req.user._id, type: "PAYMENT_REQUEST", title, message, data });
  }
  await notifyApprovalCountChange();
};

// Writes (or clears) one slot's note without touching "last updated".
const saveNote = (loanId, key, note) =>
  Loan.updateOne({ _id: loanId }, note ? { $set: { [`vehicleDocuments.${key}`]: note } } : { $unset: { [`vehicleDocuments.${key}`]: 1 } }, { timestamps: false });

const pendingFor = (loanId, key) =>
  Approval.findOne({ requestType: "DOCUMENT_CHANGE", targetId: loanId, status: "Pending", "requestedData.docKey": key }).populate("requestedBy", "name");

const loadLoan = async (loanId, next) => {
  if (!mongoose.Types.ObjectId.isValid(loanId)) { next(new ErrorHandler("Invalid loan", 400)); return null; }
  const loan = await Loan.findById(loanId).select("loanNumber customerName vehicleDocuments").lean();
  if (!loan) { next(new ErrorHandler("Loan not found", 404)); return null; }
  return loan;
};

// ---------------------------------------------------------------- GET all five slots
const getDocuments = asyncHandler(async (req, res, next) => {
  const loan = await loadLoan(req.params.loanId, next);
  if (!loan) return;
  const pendings = await Approval.find({ requestType: "DOCUMENT_CHANGE", targetId: loan._id, status: "Pending" }).populate("requestedBy", "name").lean();
  const docs = DOCS.map(({ key, label }) => {
    const note = loan.vehicleDocuments?.[key];
    const p = pendings.find((x) => x.requestedData?.docKey === key);
    return {
      key,
      label,
      hasDoc: !!note?.publicId,
      ...urlsFor(note),
      uploadedAt: note?.uploadedAt || null,
      pending: p ? { action: p.requestedData?.action, requestedByName: p.requestedBy?.name || null, requestedAt: p.createdAt } : null,
    };
  });
  sendResponse(res, 200, "success", "Documents fetched", null, { docs, canChange: canEdit(req.user), isSuperAdmin: req.user.role === "SUPER_ADMIN" });
});

// ---------------------------------------------------------------- SET / replace one slot
const setDocument = asyncHandler(async (req, res, next) => {
  const { loanId, key } = req.params;
  if (!checkKey(key, next) || !checkReady(next)) return;
  if (!req.file) return next(new ErrorHandler("Please choose a picture", 400));
  if (!canEdit(req.user)) return next(new ErrorHandler("You do not have permission to change documents", 403));
  const loan = await loadLoan(loanId, next);
  if (!loan) return;

  if (req.user.role === "SUPER_ADMIN") {
    const up = await store.uploadBuffer(req.file.buffer, store.docPublicId(loan._id, key));
    await saveNote(loan._id, key, { publicId: up.public_id, version: up.version, bytes: up.bytes, uploadedBy: req.user._id, uploadedAt: new Date() });
    return sendResponse(res, 200, "success", `${labelOf(key)} saved`, null, { applied: true });
  }

  if (await pendingFor(loan._id, key)) return next(new ErrorHandler(`A change to ${labelOf(key)} is already waiting for approval`, 400));
  const up = await store.uploadBuffer(req.file.buffer, store.pendingDocPublicId(loan._id, key, store.newToken()));
  const had = !!loan.vehicleDocuments?.[key]?.publicId;
  await Approval.create({
    requestType: "DOCUMENT_CHANGE",
    targetId: loan._id,
    targetModel: "Loan",
    loanNumber: loan.loanNumber,
    customerName: loan.customerName || "—",
    requestedBy: req.user._id,
    requestedData: {
      action: "set",
      docKey: key,
      docLabel: labelOf(key),
      pendingPublicId: up.public_id,
      pendingVersion: up.version,
      pendingBytes: up.bytes,
      changes: [{ label: labelOf(key), oldValue: had ? "Current picture" : "No picture", newValue: "New picture (preview below)" }],
    },
  });
  await notifySuperAdmins(req, "Vehicle Document Approval Request", `${req.user.name} wants to ${had ? "change" : "add"} ${labelOf(key)} of Vehicle loan ${loan.loanNumber} (${loan.customerName || "—"}).`, { loanNumber: loan.loanNumber, customerName: loan.customerName, employeeName: req.user.name });
  sendResponse(res, 200, "success", `${labelOf(key)} sent to Super Admin for approval`, null, { applied: false, pendingApproval: true });
});

// ---------------------------------------------------------------- DELETE one slot
const deleteDocument = asyncHandler(async (req, res, next) => {
  const { loanId, key } = req.params;
  if (!checkKey(key, next) || !checkReady(next)) return;
  if (!canEdit(req.user)) return next(new ErrorHandler("You do not have permission to delete documents", 403));
  const loan = await loadLoan(loanId, next);
  if (!loan) return;
  const note = loan.vehicleDocuments?.[key];
  if (!note?.publicId) return next(new ErrorHandler(`There is no ${labelOf(key)} picture to delete`, 400));

  if (req.user.role === "SUPER_ADMIN") {
    await store.destroyAsset(note.publicId);
    await saveNote(loan._id, key, null);
    return sendResponse(res, 200, "success", `${labelOf(key)} deleted`, null, { applied: true });
  }

  if (await pendingFor(loan._id, key)) return next(new ErrorHandler(`A change to ${labelOf(key)} is already waiting for approval`, 400));
  await Approval.create({
    requestType: "DOCUMENT_CHANGE",
    targetId: loan._id,
    targetModel: "Loan",
    loanNumber: loan.loanNumber,
    customerName: loan.customerName || "—",
    requestedBy: req.user._id,
    requestedData: { action: "delete", docKey: key, docLabel: labelOf(key), changes: [{ label: labelOf(key), oldValue: "Current picture", newValue: "Delete the picture" }] },
  });
  await notifySuperAdmins(req, "Vehicle Document Approval Request", `${req.user.name} wants to delete ${labelOf(key)} of Vehicle loan ${loan.loanNumber} (${loan.customerName || "—"}).`, { loanNumber: loan.loanNumber, customerName: loan.customerName, employeeName: req.user.name });
  sendResponse(res, 200, "success", "Delete request sent to Super Admin for approval", null, { applied: false, pendingApproval: true });
});

// ---------------------------------------------------------------- house photo
const getHousePhoto = asyncHandler(async (req, res, next) => {
  const loan = await loadLoan(req.params.loanId, next);
  if (!loan) return;
  const note = loan.vehicleDocuments?.[HOUSE_KEY];
  const p = await pendingFor(loan._id, HOUSE_KEY);
  sendResponse(res, 200, "success", "House photo fetched", null, {
    hasPhoto: !!note?.publicId,
    ...urlsFor(note),
    uploadedAt: note?.uploadedAt || null,
    pending: p ? { action: p.requestedData?.action, requestedByName: p.requestedBy?.name || null, requestedAt: p.createdAt } : null,
    canChange: canEdit(req.user),
    isSuperAdmin: req.user.role === "SUPER_ADMIN",
  });
});

// Picture taken while the loan is still being created (the loan has no id yet): stored as a temp file,
// attached to the loan when it is created (adoptTempHousePhoto) - creating a loan needs no approval.
const uploadTempHouse = asyncHandler(async (req, res, next) => {
  if (!checkReady(next)) return;
  if (!req.file) return next(new ErrorHandler("Please choose a picture", 400));
  if (!(req.user.role === "SUPER_ADMIN" || req.user.permissions?.loans?.create === true)) return next(new ErrorHandler("You do not have permission to create loans", 403));
  const token = store.newToken();
  const up = await store.uploadBuffer(req.file.buffer, store.tempPublicId(token));
  sendResponse(res, 200, "success", "Picture uploaded", null, { token, version: up.version, thumbUrl: store.docThumbUrl(up.public_id, up.version) });
});

// ---------------------------------------------------------------- hooks used by other controllers
// Attaches the temp house photo from the Add Loan form to the freshly created loan. Never throws.
const adoptTempHousePhoto = async (token, loan, user) => {
  if (!token || !store.isValidToken(token) || !store.isConfigured()) return;
  try {
    const moved = await store.renameAsset(store.tempPublicId(token), store.docPublicId(loan._id, HOUSE_KEY));
    await saveNote(loan._id, HOUSE_KEY, { publicId: moved.public_id, version: moved.version, bytes: moved.bytes, uploadedBy: user?._id, uploadedAt: new Date() });
  } catch (err) {
    console.error("Could not attach the house photo to the new loan:", err.message || err);
  }
};

// Removes every document picture of a deleted vehicle loan from Cloudinary (frees space).
const removeLoanDocuments = async (loan) => {
  const docs = loan?.vehicleDocuments;
  if (!docs) return;
  for (const key of ALL_KEYS) if (docs[key]?.publicId) await store.destroyAsset(docs[key].publicId);
};

module.exports = { receiveDoc, getDocuments, setDocument, deleteDocument, getHousePhoto, uploadTempHouse, adoptTempHousePhoto, removeLoanDocuments, saveNote, DOCS, KEYS, labelOf };
