// Staff-side only for now: hands the permanent customer-app link of a loan to
// the loan page (the customer page itself comes in a later step).
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const ErrorHandler = require("../utils/ErrorHandler");
const { MODELS } = require("../utils/customerLocation");
const { buildCustomerAppLink } = require("../utils/customerApp");
const CustomerDevice = require("../models/CustomerDevice");
const CustomerLocation = require("../models/CustomerLocation");
const fcm = require("../utils/fcm");

const getCustomerAppLink = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  const entry = MODELS.find((m) => m.name === loanModel);
  if (!entry) return next(new ErrorHandler("Invalid loan type", 400));

  const loan = await entry.Model.findById(loanId).select({ customerToken: 1, mobileNumbers: 1, customerAppOpens: { $slice: -1 } });
  if (!loan) return next(new ErrorHandler("Loan not found", 404));
  if (!loan.customerToken) {
    return next(new ErrorHandler("This loan has no customer link yet", 404));
  }
  const devices = await CustomerDevice.find({ loanModel, loanId: loan._id }).sort({ lastSeenAt: -1 }).select("deviceModel appVersion lastSeenAt createdAt").lean();
  sendResponse(res, 200, "success", "Customer link", null, {
    // phones with the customer APP installed and registered for notifications
    appDevices: devices.map((d) => ({ model: d.deviceModel, appVersion: d.appVersion, lastSeenAt: d.lastSeenAt, since: d.createdAt })),
    canSendTest: req.user.role === "SUPER_ADMIN",
    link: buildCustomerAppLink(loan.customerToken),
    // numbers on file, for the "Send on WhatsApp" button on the loan page
    mobileNumbers: (loan.mobileNumbers || []).filter(Boolean),
    // last time the customer opened the app, and whether the phone shared its location
    lastOpen: loan.customerAppOpens?.length
      ? { at: loan.customerAppOpens[0].at, hasLocation: typeof loan.customerAppOpens[0].lat === "number" }
      : null,
  });
});

module.exports = { getCustomerAppLink };

// ---------------------------------------------------------------------------
// PUBLIC (no login): what a customer sees on their own page. Everything here is
// a hand-picked whitelist - customer name, loan number, vehicle number (vehicle loans only),
// photo, and the EMI table WITHOUT any amounts. Nothing else may be added
// without Karthik's say-so. Read-only: opening the page changes nothing.
// ---------------------------------------------------------------------------
const EMI = require("../models/EMI");
const InterestEMI = require("../models/InterestEMI");
const { listPhotoUrl, docFullUrl, isConfigured } = require("../utils/cloudinaryPhotos");
const { DOCS } = require("./documentController");

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16}$/;
const OFFICE_PHONE = "9900900007";

const istDay = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD
const dayNumber = (ymd) => { const [y, m, d] = ymd.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

// Start of the period an EMI pays for, the way the staff Pending Payments list counts days.
// Monthly (Vehicle, Interest): one calendar month before the due date (day clamped to the month's length).
const periodStart = (ymd, loanModel) => {
  if (loanModel === "DailyLoan") return ymd;
  const [y, m, d] = ymd.split("-").map(Number);
  if (loanModel === "WeeklyLoan") return new Date((dayNumber(ymd) - 7) * 86400000).toISOString().slice(0, 10);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const dim = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  return `${py}-${String(pm).padStart(2, "0")}-${String(Math.min(d, dim)).padStart(2, "0")}`;
};

// One EMI row for the customer: state + dates + days overdue, never an amount.
const toRow = (emi, todayYmd) => {
  const due = istDay(emi.dueDate);
  const row = { no: emi.emiNumber, dueDate: due, state: "upcoming", paidDate: null, daysPending: 0 };
  if (emi.status === "Paid") {
    row.state = "paid";
    row.paidDate = emi.paymentDate ? istDay(emi.paymentDate) : null;
    return row;
  }
  if (emi.status === "Waiting for Approval") { row.state = "waiting"; return row; }
  const part = (emi.amountPaid || 0) > 0;
  const days = dayNumber(todayYmd) - dayNumber(due);
  if (days > 0) { row.state = part ? "part_overdue" : "overdue"; row.daysPending = days; }
  else if (days === 0) row.state = part ? "part" : "due_today";
  else row.state = part ? "part" : "upcoming";
  return row;
};

// Daily and Interest loans can have a very long list: show the last 3 paid, every
// EMI that is due / overdue / part paid / waiting, and the next 3 upcoming.
const shorten = (rows) => {
  const paid = rows.filter((r) => r.state === "paid");
  const upcoming = rows.filter((r) => r.state === "upcoming");
  const active = rows.filter((r) => r.state !== "paid" && r.state !== "upcoming");
  return [...paid.slice(-3), ...active, ...upcoming.slice(0, 3)].sort((a, b) => a.no - b.no);
};

const getCustomerPage = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  res.set("Cache-Control", "no-store");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));

  let loan = null, loanModel = null;
  for (const { Model, name } of MODELS) {
    loan = await Model.findOne({ customerToken: token }).select("loanNumber customerName vehicleNumber tenureMonths status customerPhoto vehicleDocuments").lean();
    if (loan) { loanModel = name; break; }
  }
  if (!loan) return next(new ErrorHandler("This link is not valid", 404));

  const out = {
    officePhone: OFFICE_PHONE,
    customerName: loan.customerName || null,
    loanNumber: loan.loanNumber,
    vehicleNumber: loanModel === "Loan" ? loan.vehicleNumber || null : null,
    tenureMonths: loanModel === "Loan" ? loan.tenureMonths || null : null,
    photoUrl: listPhotoUrl(loan.customerPhoto),
    loanType: loanModel, // Loan / WeeklyLoan / DailyLoan / InterestLoan
    closed: loan.status === "Closed",
    // The five vehicle papers (vehicle loans only): the picture's address when one has been uploaded AND approved
    // (a change still waiting for approval is not here), otherwise null = "not available". Addresses are signed,
    // so only ones we hand out work.
    documents:
      loanModel === "Loan"
        ? DOCS.map(({ key, label }) => {
            const note = loan.vehicleDocuments?.[key];
            return { key, label, url: note?.publicId && isConfigured() ? docFullUrl(note.publicId, note.version) : null };
          })
        : null,
    emis: [],
    paidCount: 0,
    totalCount: 0,
    pending: null,
  };
  // Closed loans show only "Loan Closed": no table at all.
  if (out.closed) return sendResponse(res, 200, "success", "Customer page", null, out);

  const todayYmd = istDay(new Date());
  let emiDocs;
  if (loanModel === "InterestLoan") {
    emiDocs = await InterestEMI.find({ interestLoanId: loan._id }).select("emiNumber dueDate status paymentDate amountPaid").sort({ emiNumber: 1 }).lean();
  } else {
    emiDocs = await EMI.find({ loanId: loan._id, loanModel }).select("emiNumber dueDate status paymentDate amountPaid").sort({ emiNumber: 1 }).lean();
  }
  let rows = emiDocs.map((e) => toRow(e, todayYmd));
  out.totalCount = rows.length;
  out.paidCount = rows.filter((r) => r.state === "paid").length;
  // "N days pending" strip: EXACTLY the staff Pending Payments list's day count. There, the count for the
  // earliest unpaid EMI that has fallen due starts one MONTH before its due date (Vehicle and Interest
  // loans), 7 days before (Weekly) or on the due date (Daily) - the start of the period that EMI pays for.
  const pendingNow = emiDocs
    .filter((e) => ["Pending", "Partially Paid", "Overdue"].includes(e.status) && istDay(e.dueDate) <= todayYmd)
    .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
  if (pendingNow.length) {
    const startYmd = periodStart(istDay(pendingNow[0].dueDate), loanModel);
    const dayCount = dayNumber(todayYmd) - dayNumber(startYmd);
    if (dayCount >= 1) out.pending = { count: pendingNow.length, oldestNo: pendingNow[0].emiNumber, oldestDays: dayCount };
  }
  if (loanModel === "DailyLoan" || loanModel === "InterestLoan") rows = shorten(rows);
  out.emis = rows;
  sendResponse(res, 200, "success", "Customer page", null, out);
});

module.exports.getCustomerPage = getCustomerPage;

// ---------------------------------------------------------------------------
// PUBLIC: the customer's phone reports "the app was just opened" (with its
// location when the phone allows it). Keeps the last 30 opens per loan and
// refreshes the loan's "Customer location" - but NEVER alerts staff (Karthik:
// with 200+ customers, a buzz on every open would be too much). Opens within
// 2 minutes of each other count as one.
// ---------------------------------------------------------------------------
const OPEN_WINDOW_MS = 2 * 60 * 1000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

const recordAppOpen = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));
  const { lat, lng, accuracy } = req.body || {};
  const hasLocation = isNum(lat) && isNum(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

  for (const { Model } of MODELS) {
    const loan = await Model.findOne({ customerToken: token }).select({ status: 1, customerAppOpens: { $slice: -1 } }).lean();
    if (!loan) continue;
    // Closed loans are not followed any more
    if (loan.status === "Closed") return sendResponse(res, 200, "success", "ok", null, { recorded: false });

    const last = loan.customerAppOpens?.[0];
    const now = new Date();
    const set = {};
    if (hasLocation) { set.lastLocationLat = lat; set.lastLocationLng = lng; set.lastLocationAt = now; }

    if (last && now - new Date(last.at) < OPEN_WINDOW_MS) {
      // Same visit: only fill in the location if the first report had none
      if (hasLocation && typeof last.lat !== "number") {
        const count = (await Model.findById(loan._id).select("customerAppOpens").lean()).customerAppOpens.length;
        const fill = { ...set, [`customerAppOpens.${count - 1}.lat`]: lat, [`customerAppOpens.${count - 1}.lng`]: lng };
        if (isNum(accuracy)) fill[`customerAppOpens.${count - 1}.accuracy`] = Math.round(accuracy);
        await Model.updateOne({ _id: loan._id }, { $set: fill }, { timestamps: false });
      }
      return sendResponse(res, 200, "success", "ok", null, { recorded: false });
    }

    const entry = { at: now };
    if (hasLocation) { entry.lat = lat; entry.lng = lng; if (isNum(accuracy)) entry.accuracy = Math.round(accuracy); }
    await Model.updateOne(
      { _id: loan._id },
      { $push: { customerAppOpens: { $each: [entry], $slice: -30 } }, ...(hasLocation ? { $set: set } : {}) },
      { timestamps: false }
    );
    return sendResponse(res, 200, "success", "ok", null, { recorded: true });
  }
  return next(new ErrorHandler("This link is not valid", 404));
});

// Staff: the last 30 app opens of one loan, newest first.
const getAppOpens = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  const entry = MODELS.find((m) => m.name === loanModel);
  if (!entry) return next(new ErrorHandler("Invalid loan type", 400));
  const loan = await entry.Model.findById(loanId).select("customerAppOpens").lean();
  if (!loan) return next(new ErrorHandler("Loan not found", 404));
  sendResponse(res, 200, "success", "App opens", null, { items: [...(loan.customerAppOpens || [])].reverse() });
});

module.exports.recordAppOpen = recordAppOpen;
module.exports.getAppOpens = getAppOpens;

// ---------------------------------------------------------------------------
// PUBLIC: the customer APP (Android) registers its notification ID for the loan behind its permanent link.
// Keeps the newest 3 phones per loan. Opening the app again just refreshes "last seen".
// ---------------------------------------------------------------------------
const MAX_DEVICES_PER_LOAN = 3;
const registerDevice = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));
  const fcmToken = String(req.body?.fcmToken || "").trim();
  if (fcmToken.length < 20 || fcmToken.length > 4096) return next(new ErrorHandler("Invalid notification ID", 400));
  const clip = (v) => String(v || "").slice(0, 80);

  for (const { Model, name } of MODELS) {
    const loan = await Model.findOne({ customerToken: token }).select("_id").lean();
    if (!loan) continue;
    await CustomerDevice.findOneAndUpdate(
      { fcmToken },
      { $set: { loanModel: name, loanId: loan._id, appVersion: clip(req.body?.appVersion), deviceModel: clip(req.body?.deviceModel), lastSeenAt: new Date() } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    const extra = await CustomerDevice.find({ loanModel: name, loanId: loan._id }).sort({ lastSeenAt: -1 }).skip(MAX_DEVICES_PER_LOAN).select("_id").lean();
    if (extra.length) await CustomerDevice.deleteMany({ _id: { $in: extra.map((d) => d._id) } });
    return sendResponse(res, 200, "success", "Registered", null, { registered: true });
  }
  return next(new ErrorHandler("This link is not valid", 404));
});

// SUPER ADMIN: send a test notification to every app phone of one loan (used while setting up a phone).
const sendTestNotification = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!MODELS.find((m) => m.name === loanModel)) return next(new ErrorHandler("Invalid loan type", 400));
  const devices = await CustomerDevice.find({ loanModel, loanId }).lean();
  if (!devices.length) return next(new ErrorHandler("No phone with the customer app is registered for this loan yet", 400));
  if (!fcm.isConfigured()) return next(new ErrorHandler("Notifications are not set up on the server yet", 503));
  const r = await fcm.sendToTokens(devices.map((d) => d.fcmToken), {
    title: "Square Finance",
    body: "Test notification from the Square Finance office.",
    data: { kind: "test" },
  });
  if (r.deadTokens.length) await CustomerDevice.deleteMany({ fcmToken: { $in: r.deadTokens } });
  sendResponse(res, 200, "success", r.sent ? `Sent to ${r.sent} phone${r.sent === 1 ? "" : "s"}` : "Could not reach the phone", null, r);
});

module.exports.registerDevice = registerDevice;
module.exports.sendTestNotification = sendTestNotification;

// ---------------------------------------------------------------------------
// PUBLIC: the customer APP reports where the phone is (every 30 min by itself, on "Locate now", or at start).
// Never alerts staff. Updates the loan's "Customer location" when there are coordinates.
// ---------------------------------------------------------------------------
const SOURCES = ["interval", "locate", "start"];
const reportLocation = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));
  const b = req.body || {};
  const has = isNum(b.lat) && isNum(b.lng) && Math.abs(b.lat) <= 90 && Math.abs(b.lng) <= 180;
  const clip = (v, n = 40) => (v == null ? undefined : String(v).slice(0, n));

  for (const { Model, name } of MODELS) {
    const loan = await Model.findOne({ customerToken: token }).select("_id status").lean();
    if (!loan) continue;
    const fixAt = isNum(b.fixTime) ? new Date(b.fixTime) : undefined;
    await CustomerLocation.create({
      loanModel: name,
      loanId: loan._id,
      lat: has ? b.lat : undefined,
      lng: has ? b.lng : undefined,
      accuracy: isNum(b.accuracy) ? Math.round(b.accuracy) : undefined,
      fixAt: fixAt && !isNaN(fixAt) ? fixAt : undefined,
      source: SOURCES.includes(b.source) ? b.source : "interval",
      requestId: clip(b.requestId, 64),
      battery: isNum(b.battery) ? Math.round(b.battery) : undefined,
      charging: typeof b.charging === "boolean" ? b.charging : undefined,
      permission: clip(b.permission, 20),
      locationOn: typeof b.locationOn === "boolean" ? b.locationOn : undefined,
      appVersion: clip(b.appVersion, 20),
      deviceModel: clip(b.deviceModel, 60),
    });
    if (has) {
      await Model.updateOne({ _id: loan._id }, { $set: { lastLocationLat: b.lat, lastLocationLng: b.lng, lastLocationAt: new Date() } }, { timestamps: false });
    }
    return sendResponse(res, 200, "success", "ok", null, { saved: true });
  }
  return next(new ErrorHandler("This link is not valid", 404));
});

// STAFF: the phone's recent location reports, newest first (default 48 = about a day at every 30 min).
const getPhoneLocations = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!MODELS.find((m) => m.name === loanModel)) return next(new ErrorHandler("Invalid loan type", 400));
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 48));
  const filter = { loanModel, loanId };
  if (req.query.since) {
    const since = new Date(req.query.since);
    if (!isNaN(since)) filter.receivedAt = { $gt: since };
  }
  const items = await CustomerLocation.find(filter).sort({ receivedAt: -1 }).limit(limit).select("-__v -loanModel -loanId").lean();
  sendResponse(res, 200, "success", "Phone locations", null, { items });
});

// STAFF (any role): "Locate now" - a silent signal that wakes the app on the phone so it reports at once.
const locateNow = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!MODELS.find((m) => m.name === loanModel)) return next(new ErrorHandler("Invalid loan type", 400));
  const devices = await CustomerDevice.find({ loanModel, loanId }).lean();
  if (!devices.length) return next(new ErrorHandler("No phone with the customer app is registered for this loan yet", 400));
  if (!fcm.isConfigured()) return next(new ErrorHandler("Notifications are not set up on the server yet", 503));
  const requestId = require("crypto").randomBytes(8).toString("hex");
  const requestedAt = new Date();
  const r = await fcm.sendDataToTokens(devices.map((d) => d.fcmToken), { type: "locate", requestId });
  if (r.deadTokens.length) await CustomerDevice.deleteMany({ fcmToken: { $in: r.deadTokens } });
  console.log(`[Locate now] ${req.user?.name || req.user?._id} asked ${loanModel} ${loanId} (${r.sent} phone(s))`);
  sendResponse(res, 200, "success", r.sent ? "Asked the phone for its location" : "Could not reach the phone", null, { ...r, requestId, requestedAt });
});

module.exports.reportLocation = reportLocation;
module.exports.getPhoneLocations = getPhoneLocations;
module.exports.locateNow = locateNow;
