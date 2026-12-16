// Staff-side only for now: hands the permanent customer-app link of a loan to
// the loan page (the customer page itself comes in a later step).
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const ErrorHandler = require("../utils/ErrorHandler");
const { MODELS } = require("../utils/customerLocation");
const { buildCustomerAppLink } = require("../utils/customerApp");
const CustomerDevice = require("../models/CustomerDevice");
const CustomerLocation = require("../models/CustomerLocation");
const PhoneState = require("../models/PhoneState");
const PhoneEvent = require("../models/PhoneEvent");
const PhoneWatch = require("../models/PhoneWatch");
const PhoneData = require("../models/PhoneData");
const phoneMonitor = require("../utils/phoneMonitor");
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
    watch: await PhoneWatch.findOne({ loanModel, loanId: loan._id }).select("on reason changedBy changedAt").lean(),
    // contacts / call logs are for Super Admin only - other roles are not even told they exist
    phoneData: req.user.role !== "SUPER_ADMIN" ? null : await PhoneData.findOne({ loanModel, loanId: loan._id }).select("-_id contactsAt callsAt").lean().then((d) => (d ? { contactsAt: d.contactsAt || null, callsAt: d.callsAt || null } : null)),
    phoneState: await PhoneState.findOne({ loanModel, loanId: loan._id }).select("-_id lastReportAt locationOn permission carrier simCount battery appVersion silent uninstalled bootAt").lean(),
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

    // Opens without a position are not kept (Karthik, 2026-12-07): the last known location matters, not the open itself.
    if (!hasLocation) return sendResponse(res, 200, "success", "ok", null, { recorded: false });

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
    const loan = await Model.findOne({ customerToken: token }).select("_id status").lean();
    if (!loan) continue;
    await CustomerDevice.findOneAndUpdate(
      { fcmToken },
      { $set: { loanModel: name, loanId: loan._id, appVersion: clip(req.body?.appVersion), deviceModel: clip(req.body?.deviceModel), lastSeenAt: new Date() } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    const extra = await CustomerDevice.find({ loanModel: name, loanId: loan._id }).sort({ lastSeenAt: -1 }).skip(MAX_DEVICES_PER_LOAN).select("_id").lean();
    if (extra.length) await CustomerDevice.deleteMany({ _id: { $in: extra.map((d) => d._id) } });
    await phoneMonitor.onRegistered(name, loan._id);
    phoneMonitor.maybeSweep();
    return sendResponse(res, 200, "success", "Registered", null, { registered: true, settings: await phoneMonitor.settingsFor(name, loan._id, loan.status) });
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
// PUBLIC: the customer APP reports where the phone is (by itself every 6 hours, or every 30 min for "For Seizing" and
// watched loans; also on "Locate now" and at start).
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
    const sim = b.sim && typeof b.sim === "object" ? b.sim : null;
    const bootAt = isNum(b.bootAt) ? new Date(b.bootAt) : null;
    await phoneMonitor.applyReport(name, loan._id, {
      locationOn: typeof b.locationOn === "boolean" ? b.locationOn : undefined,
      permission: clip(b.permission, 20),
      simSig: sim ? clip(sim.sig, 120) || "" : null,
      simCount: sim && isNum(sim.count) ? sim.count : undefined,
      carrier: sim ? clip(sim.carrier, 40) : undefined,
      bootAt: bootAt && !isNaN(bootAt) ? bootAt : null,
      battery: isNum(b.battery) ? Math.round(b.battery) : undefined,
      appVersion: clip(b.appVersion, 20),
      deviceModel: clip(b.deviceModel, 60),
    });
    phoneMonitor.maybeSweep();
    const settings = await phoneMonitor.settingsFor(name, loan._id, loan.status);
    // Reports without a position are not kept in the location list, except a "Locate now" answer
    // (so staff see WHY there is no position); the reason also shows in the phone events.
    if (!has && b.source !== "locate") return sendResponse(res, 200, "success", "ok", null, { saved: false, settings });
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
    return sendResponse(res, 200, "success", "ok", null, { saved: true, settings });
  }
  return next(new ErrorHandler("This link is not valid", 404));
});

// STAFF: the phone's recent location reports, newest first (default 48 = about a day on close watch).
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

// ---------------------------------------------------------------------------
// STAFF: phone events, "Watch this phone", red alerts and the Device Health page (Stage 5).
// ---------------------------------------------------------------------------
const validLoan = (loanModel, loanId) => MODELS.some((m) => m.name === loanModel) && require("mongoose").Types.ObjectId.isValid(loanId);

// The quiet history behind the "Phone events" button (90 days).
const getPhoneEvents = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!validLoan(loanModel, loanId)) return next(new ErrorHandler("Invalid loan", 400));
  const items = await PhoneEvent.find({ loanModel, loanId }).sort({ at: -1 }).limit(200).select("type detail by alert at").lean();
  sendResponse(res, 200, "success", "Phone events", null, { items: items.map((e) => ({ ...e, label: phoneMonitor.LABEL[e.type] || e.type })) });
});

// Switch "Watch this phone" on/off (anyone). Reason required to switch on.
const setPhoneWatch = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!validLoan(loanModel, loanId)) return next(new ErrorHandler("Invalid loan", 400));
  const on = req.body?.on === true;
  const reason = String(req.body?.reason || "").trim().slice(0, 200);
  if (on && !reason) return next(new ErrorHandler("Please write why this phone is being watched", 400));
  const w = await PhoneWatch.findOneAndUpdate(
    { loanModel, loanId },
    { $set: { on, reason: on ? reason : "", changedBy: req.user.name, changedAt: new Date() } },
    { upsert: true, new: true }
  ).lean();
  await phoneMonitor.recordEvent({ loanModel, loanId, type: on ? "watch_on" : "watch_off", detail: on ? reason : null, by: req.user.name, forceAlert: false });
  if (on) phoneMonitor.wakeLoan(loanModel, loanId); // switch the phone to the 30-minute rate now, not at its next report
  sendResponse(res, 200, "success", on ? "Watching this phone" : "Stopped watching this phone", null, { watch: w });
});

const BANNER_WINDOW_MS = 48 * 60 * 60 * 1000;
const unseenAlerts = (userId) => ({ alert: true, "seenBy.user": { $ne: userId } });

// Red banner + sidebar count: alerting phone events this person has not marked seen.
const getUnseenPhoneAlerts = asyncHandler(async (req, res) => {
  phoneMonitor.maybeSweep();
  const f = unseenAlerts(req.user._id);
  const [count, items] = await Promise.all([
    PhoneEvent.countDocuments(f),
    PhoneEvent.find({ ...f, at: { $gte: new Date(Date.now() - BANNER_WINDOW_MS) } }).sort({ at: -1 }).limit(10).select("loanModel loanId loanNumber customerName type detail at").lean(),
  ]);
  sendResponse(res, 200, "success", "Unseen phone alerts", null, { count, items: items.map((e) => ({ ...e, label: phoneMonitor.LABEL[e.type] || e.type })) });
});

const stampSeen = (req) => ({ $push: { seenBy: { user: req.user._id, userName: req.user.name, at: new Date() } } });
const markPhoneAlertSeen = asyncHandler(async (req, res, next) => {
  if (!require("mongoose").Types.ObjectId.isValid(req.params.id)) return next(new ErrorHandler("Invalid id", 400));
  await PhoneEvent.updateOne({ _id: req.params.id, alert: true, "seenBy.user": { $ne: req.user._id } }, stampSeen(req));
  sendResponse(res, 200, "success", "Marked seen", null, null);
});
const markAllPhoneAlertsSeen = asyncHandler(async (req, res) => {
  await PhoneEvent.updateMany(unseenAlerts(req.user._id), stampSeen(req));
  sendResponse(res, 200, "success", "All marked seen", null, null);
});

// Device Health page: every loan with the customer app, watched ones first, with a simple status.
const getPhoneHealth = asyncHandler(async (req, res) => {
  phoneMonitor.maybeSweep();
  const [states, watches, devices] = await Promise.all([
    PhoneState.find({}).lean(),
    PhoneWatch.find({ on: true }).lean(),
    CustomerDevice.find({}).select("loanModel loanId deviceModel appVersion lastSeenAt").lean(),
  ]);
  const key = (m, id) => `${m}:${id}`;
  const all = new Map();
  for (const d of devices) all.set(key(d.loanModel, d.loanId), { loanModel: d.loanModel, loanId: d.loanId });
  for (const s of states) all.set(key(s.loanModel, s.loanId), { loanModel: s.loanModel, loanId: s.loanId });
  const stateBy = new Map(states.map((s) => [key(s.loanModel, s.loanId), s]));
  const watchBy = new Map(watches.map((w) => [key(w.loanModel, w.loanId), w]));
  const rows = [];
  const closedLoanIds = [];
  for (const { loanModel, loanId } of all.values()) {
    const entry = MODELS.find((m) => m.name === loanModel);
    const loan = entry ? await entry.Model.findById(loanId).select("loanNumber customerName status vehicleNumber").lean() : null;
    if (!loan) continue;
    // Closed loans are left off this page altogether, problem or not (their phone details stay on the loan's own page)
    if (loan.status === "Closed") {
      closedLoanIds.push(String(loanId));
      continue;
    }
    const st = stateBy.get(key(loanModel, loanId)) || {};
    const w = watchBy.get(key(loanModel, loanId));
    const status = st.uninstalled ? "uninstalled" : st.silent ? "silent" : st.locationOn === false ? "location_off" : st.permission && st.permission !== "always" ? "permission" : st.lastReportAt ? "ok" : "no_report";
    rows.push({
      loanModel, loanId, loanNumber: loan.loanNumber, customerName: loan.customerName, vehicleNumber: loan.vehicleNumber || null, loanStatus: loan.status,
      watched: !!w, watchReason: w?.reason || "", status,
      lastReportAt: st.lastReportAt || null, battery: st.battery ?? null, carrier: st.carrier || null, appVersion: st.appVersion || null,
    });
  }
  const rank = { uninstalled: 0, silent: 1, location_off: 2, permission: 3, no_report: 4, ok: 5 };
  rows.sort((a, b) => (b.watched - a.watched) || (rank[a.status] - rank[b.status]) || String(a.loanNumber).localeCompare(String(b.loanNumber), undefined, { numeric: true }));
  // This person's unseen red alerts that belong to closed loans (the page leaves them out of its count)
  const closedAlerts = closedLoanIds.length ? await PhoneEvent.find({ ...unseenAlerts(req.user._id), loanId: { $in: closedLoanIds } }).select("_id").lean() : [];
  sendResponse(res, 200, "success", "Phone health", null, { closedAlertIds: closedAlerts.map((a) => String(a._id)), rows, silentAfterHours: Math.round((Number(process.env.PHONE_SILENT_HOURS) || 72)), reportEveryMinutes: phoneMonitor.NORMAL_INTERVAL_MIN, closeWatchMinutes: phoneMonitor.REPORT_INTERVAL_MIN, closedLoanIds });
});

module.exports.getPhoneEvents = getPhoneEvents;
module.exports.setPhoneWatch = setPhoneWatch;
module.exports.getUnseenPhoneAlerts = getUnseenPhoneAlerts;
module.exports.markPhoneAlertSeen = markPhoneAlertSeen;
module.exports.markAllPhoneAlertsSeen = markAllPhoneAlertsSeen;
module.exports.getPhoneHealth = getPhoneHealth;

// ---------------------------------------------------------------------------
// Contacts and call logs (Stage 6). PUBLIC upload from the customer app once a day (about 8 pm), only from
// phones where these permissions were allowed at setup. Each upload REPLACES the previous one.
// ---------------------------------------------------------------------------
const MAX_CONTACTS = 5000;
const MAX_CALLS = 200;
const CALL_TYPES = ["incoming", "outgoing", "missed", "rejected", "blocked", "other"];
const cleanStr = (v, n) => (v == null ? "" : String(v).slice(0, n));

const uploadPhoneData = asyncHandler(async (req, res, next) => {
  const token = String(req.params.token || "");
  if (!TOKEN_SHAPE.test(token)) return next(new ErrorHandler("This link is not valid", 404));
  const b = req.body || {};
  const set = {};
  if (Array.isArray(b.contacts)) {
    set.contacts = b.contacts.slice(0, MAX_CONTACTS).map((c) => ({
      name: cleanStr(c?.name, 80),
      numbers: (Array.isArray(c?.numbers) ? c.numbers : []).slice(0, 6).map((x) => cleanStr(x, 30)).filter(Boolean),
    })).filter((c) => c.name || c.numbers.length);
    set.contactsAt = new Date();
  }
  if (Array.isArray(b.calls)) {
    set.calls = b.calls.slice(0, MAX_CALLS).map((c) => ({
      number: cleanStr(c?.number, 30),
      name: cleanStr(c?.name, 80),
      type: CALL_TYPES.includes(c?.type) ? c.type : "other",
      at: isNum(c?.at) ? new Date(c.at) : undefined,
      duration: isNum(c?.duration) ? Math.max(0, Math.round(c.duration)) : 0,
    }));
    set.callsAt = new Date();
  }
  if (!Object.keys(set).length) return sendResponse(res, 200, "success", "Nothing to save", null, { saved: false });

  for (const { Model, name } of MODELS) {
    const loan = await Model.findOne({ customerToken: token }).select("_id").lean();
    if (!loan) continue;
    await PhoneData.updateOne({ loanModel: name, loanId: loan._id }, { $set: set }, { upsert: true });
    return sendResponse(res, 200, "success", "Saved", null, { saved: true, contacts: set.contacts?.length, calls: set.calls?.length });
  }
  return next(new ErrorHandler("This link is not valid", 404));
});

// STAFF: open the contacts or the call log of a loan's phone (on demand from the loan page).
const getPhoneData = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!validLoan(loanModel, loanId)) return next(new ErrorHandler("Invalid loan", 400));
  const part = req.query.part === "calls" ? "calls" : "contacts";
  const d = await PhoneData.findOne({ loanModel, loanId }).select(part === "calls" ? "calls callsAt" : "contacts contactsAt").lean();
  sendResponse(res, 200, "success", part, null, {
    items: d?.[part] || [],
    updatedAt: d?.[part === "calls" ? "callsAt" : "contactsAt"] || null,
  });
});

// STAFF (any role): "Update now" - a silent signal that makes the phone upload its contacts and calls at once.
const requestPhoneDataNow = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!validLoan(loanModel, loanId)) return next(new ErrorHandler("Invalid loan", 400));
  const devices = await CustomerDevice.find({ loanModel, loanId }).lean();
  if (!devices.length) return next(new ErrorHandler("No phone with the customer app is registered for this loan", 400));
  if (!fcm.isConfigured()) return next(new ErrorHandler("Notifications are not set up on the server yet", 503));
  const requestedAt = new Date();
  const r = await fcm.sendDataToTokens(devices.map((d) => d.fcmToken), { type: "phone-data" });
  if (r.deadTokens.length) await CustomerDevice.deleteMany({ fcmToken: { $in: r.deadTokens } });
  sendResponse(res, 200, "success", r.sent ? "Asked the phone to update" : "Could not reach the phone", null, { ...r, requestedAt });
});

module.exports.requestPhoneDataNow = requestPhoneDataNow;
module.exports.uploadPhoneData = uploadPhoneData;
module.exports.getPhoneData = getPhoneData;

// ---------------------------------------------------------------------------
// STAFF (everyone): the "Full map" (Stage 7). The latest position of every customer-app phone whose loan is Active or
// For Seizing (Seized and Closed loans are left out), the last 24 hours' trail + house of one loan, and
// "Update all now" (a Locate-now to every such phone at once, at most once every 10 minutes for the whole office).
// Read-only except the shared cooldown row; nothing here changes how phones report or how other screens work.
// ---------------------------------------------------------------------------
const MapUpdateLock = require("../models/MapUpdateLock");
const { houseCoords } = require("../utils/houseCoords");
const MAP_STATUSES = ["Active", "For Seizing"];
const UPDATE_ALL_WAIT_MS = 10 * 60 * 1000;
const FRESH_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// When the phone actually got the position (the app sends the fix time); never later than when it arrived.
const posTime = (l) => {
  const r = new Date(l.receivedAt);
  const f = l.fixAt ? new Date(l.fixAt) : null;
  return f && !isNaN(f) && f <= r ? f : r;
};
const round5 = (v) => Math.round(v * 1e5) / 1e5;

// Every loan with the customer app (a registered phone or a phone record) that is Active / For Seizing.
async function mapLoans() {
  const [devices, states, watches] = await Promise.all([
    CustomerDevice.find({}).select("loanModel loanId").lean(),
    PhoneState.find({}).select("loanModel loanId uninstalled").lean(),
    PhoneWatch.find({ on: true }).select("loanModel loanId").lean(),
  ]);
  const key = (m, id) => `${m}:${id}`;
  const ids = new Map(); // model -> Set of ids
  for (const d of [...devices, ...states]) {
    if (!ids.has(d.loanModel)) ids.set(d.loanModel, new Set());
    ids.get(d.loanModel).add(String(d.loanId));
  }
  const stateBy = new Map(states.map((s) => [key(s.loanModel, s.loanId), s]));
  const watched = new Set(watches.map((w) => key(w.loanModel, w.loanId)));
  const rows = [];
  for (const { Model, name } of MODELS) {
    const list = ids.get(name);
    if (!list || !list.size) continue;
    const loans = await Model.find({ _id: { $in: [...list] }, status: { $in: MAP_STATUSES } })
      .select("loanNumber customerName vehicleNumber status mobileNumbers").lean();
    for (const l of loans) {
      const k = key(name, l._id);
      rows.push({
        loanModel: name, loanId: l._id, loanNumber: l.loanNumber, customerName: l.customerName,
        vehicleNumber: name === "Loan" ? l.vehicleNumber || null : null, status: l.status,
        mobileNumbers: (l.mobileNumbers || []).filter(Boolean).slice(0, 3),
        watched: watched.has(k), uninstalled: !!stateBy.get(k)?.uninstalled,
      });
    }
  }
  return rows;
}

const updateAllInfo = async () => {
  const lock = await MapUpdateLock.findById("updateAll").lean();
  const nextAt = lock?.at ? new Date(new Date(lock.at).getTime() + UPDATE_ALL_WAIT_MS) : null;
  return { lastAt: lock?.at || null, lastBy: lock?.by || null, nextAt: nextAt && nextAt > new Date() ? nextAt : null, waitMinutes: UPDATE_ALL_WAIT_MS / 60000 };
};

// GET /map            -> all pins (latest position of each phone)
// GET /map?since=ISO  -> only positions that arrived after "since" (cheap check while "Update all now" runs)
const getMapData = asyncHandler(async (req, res) => {
  const now = new Date();
  const since = req.query.since ? new Date(req.query.since) : null;
  if (since && !isNaN(since)) {
    const locs = await CustomerLocation.find({ receivedAt: { $gt: since }, lat: { $exists: true } })
      .sort({ receivedAt: 1 }).limit(2000).select("loanModel loanId lat lng fixAt receivedAt").lean();
    const latest = new Map();
    for (const l of locs) latest.set(`${l.loanModel}:${l.loanId}`, { loanModel: l.loanModel, loanId: l.loanId, lat: l.lat, lng: l.lng, at: posTime(l) });
    return sendResponse(res, 200, "success", "New positions", null, { positions: [...latest.values()], serverTime: now });
  }
  const rows = await mapLoans();
  const pins = [];
  for (let i = 0; i < rows.length; i += 20) {
    const part = rows.slice(i, i + 20);
    const found = await Promise.all(part.map((r) =>
      CustomerLocation.findOne({ loanModel: r.loanModel, loanId: r.loanId, lat: { $exists: true } })
        .sort({ receivedAt: -1 }).select("lat lng fixAt receivedAt").lean()));
    part.forEach((r, j) => { if (found[j]) pins.push({ ...r, lat: found[j].lat, lng: found[j].lng, at: posTime(found[j]) }); });
  }
  sendResponse(res, 200, "success", "Full map", null, { pins, updateAll: await updateAllInfo(), serverTime: now });
});

// GET /map/trail/:loanModel/:loanId -> the last 24 hours of positions (oldest first) + the house, if saved.
const getMapTrail = asyncHandler(async (req, res, next) => {
  const { loanModel, loanId } = req.params;
  if (!validLoan(loanModel, loanId)) return next(new ErrorHandler("Invalid loan", 400));
  const entry = MODELS.find((m) => m.name === loanModel);
  const [pts, loan] = await Promise.all([
    CustomerLocation.find({ loanModel, loanId, lat: { $exists: true }, receivedAt: { $gte: new Date(Date.now() - DAY_MS) } })
      .sort({ receivedAt: 1 }).limit(150).select("lat lng fixAt receivedAt").lean(),
    entry.Model.findById(loanId).select("houseLocation").lean(),
  ]);
  const home = loan?.houseLocation?.link ? await houseCoords(loan.houseLocation.link) : null;
  sendResponse(res, 200, "success", "Trail", null, { points: pts.map((p) => ({ lat: p.lat, lng: p.lng, at: posTime(p) })), home });
});

// GET /map/trails -> faint trails of every phone (last 24 hours), only when someone switches "Trails: all" on.
const getMapTrails = asyncHandler(async (req, res) => {
  const pts = await CustomerLocation.find({ receivedAt: { $gte: new Date(Date.now() - DAY_MS) }, lat: { $exists: true } })
    .sort({ receivedAt: 1 }).limit(20000).select("loanModel loanId lat lng").lean();
  const trails = {};
  for (const p of pts) {
    const k = `${p.loanModel}:${p.loanId}`;
    if (!trails[k]) trails[k] = [];
    trails[k].push([round5(p.lat), round5(p.lng)]);
  }
  sendResponse(res, 200, "success", "Trails", null, { trails });
});

// GET /map/homes -> every Active / For Seizing loan (all 4 types) with a saved HOUSE location, whether or not the
// customer has the app ("Homes" button on the Full map). Short Google links are resolved once and remembered.
const getMapHomes = asyncHandler(async (req, res) => {
  const watches = await PhoneWatch.find({ on: true }).select("loanModel loanId").lean();
  const watched = new Set(watches.map((w) => `${w.loanModel}:${w.loanId}`));
  const loans = [];
  for (const { Model, name } of MODELS) {
    const found = await Model.find({ status: { $in: MAP_STATUSES }, "houseLocation.link": { $exists: true, $ne: "" } })
      .select("loanNumber customerName vehicleNumber status mobileNumbers houseLocation.link").lean();
    found.forEach((l) => loans.push({ name, l }));
  }
  const homes = [];
  for (let i = 0; i < loans.length; i += 5) {
    const part = loans.slice(i, i + 5);
    const coords = await Promise.all(part.map(({ l }) => houseCoords(l.houseLocation.link).catch(() => null)));
    part.forEach(({ name, l }, j) => {
      if (!coords[j]) return;
      homes.push({
        loanModel: name, loanId: l._id, loanNumber: l.loanNumber, customerName: l.customerName,
        vehicleNumber: name === "Loan" ? l.vehicleNumber || null : null, status: l.status,
        mobileNumbers: (l.mobileNumbers || []).filter(Boolean).slice(0, 3),
        watched: watched.has(`${name}:${l._id}`), lat: coords[j].lat, lng: coords[j].lng,
      });
    });
  }
  sendResponse(res, 200, "success", "Homes", null, { homes, saved: loans.length });
});

// POST /map/update-all -> wake every map phone once (like Locate now). Shared 10-minute wait for the whole office;
// phones that reported in the last 5 minutes and uninstalled apps are skipped.
const requestUpdateAll = asyncHandler(async (req, res, next) => {
  if (!fcm.isConfigured()) return next(new ErrorHandler("Notifications are not set up on the server yet", 503));
  const now = new Date();
  const by = req.user?.name || "Someone";
  let lock = await MapUpdateLock.findOneAndUpdate({ _id: "updateAll", at: { $lte: new Date(now.getTime() - UPDATE_ALL_WAIT_MS) } }, { $set: { at: now, by } }, { new: true }).lean();
  if (!lock) {
    try {
      lock = (await MapUpdateLock.create({ _id: "updateAll", at: now, by })).toObject();
    } catch (e) {
      if (e.code !== 11000) throw e;
      const info = await updateAllInfo();
      const t = (d) => new Date(d).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
      return next(new ErrorHandler(`Update all was used at ${t(info.lastAt)} by ${info.lastBy}. It can be used again from ${t(info.nextAt || now)}.`, 429));
    }
  }
  const rows = (await mapLoans()).filter((r) => !r.uninstalled);
  const fresh = new Set((await CustomerLocation.distinct("loanId", { receivedAt: { $gt: new Date(now.getTime() - FRESH_MS) }, lat: { $exists: true } })).map(String));
  const target = rows.filter((r) => !fresh.has(String(r.loanId)));
  const devices = target.length ? await CustomerDevice.find({ loanId: { $in: target.map((r) => r.loanId) } }).select("fcmToken").lean() : [];
  const tokens = devices.map((d) => d.fcmToken);
  const requestId = require("crypto").randomBytes(8).toString("hex");
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < tokens.length; i += 500) {
    const r = await fcm.sendDataToTokens(tokens.slice(i, i + 500), { type: "locate", requestId });
    sent += r.sent;
    failed += r.failed;
    if (r.deadTokens.length) await CustomerDevice.deleteMany({ fcmToken: { $in: r.deadTokens } });
  }
  await MapUpdateLock.updateOne({ _id: "updateAll" }, { $set: { asked: target.length, skipped: rows.length - target.length } });
  console.log(`[Update all] ${by}: ${target.length} loan(s) asked (${sent} phone(s) reached, ${failed} failed), ${rows.length - target.length} skipped as fresh`);
  sendResponse(res, 200, "success", target.length ? `Asked ${target.length} phone${target.length === 1 ? "" : "s"} for their location` : "All phones reported in the last 5 minutes", null, {
    asked: target.length, reached: sent, skippedFresh: rows.length - target.length, requestedAt: now, updateAll: await updateAllInfo(),
  });
});

module.exports.getMapData = getMapData;
module.exports.getMapTrail = getMapTrail;
module.exports.getMapTrails = getMapTrails;
module.exports.getMapHomes = getMapHomes;
module.exports.requestUpdateAll = requestUpdateAll;
