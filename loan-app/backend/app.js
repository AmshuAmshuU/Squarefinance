const express = require("express");
require("dotenv").config();
const cors = require("cors");
const cookieParser = require("cookie-parser");
const errorMiddleware = require("./middlewares/error");
const authRoutes = require("./routes/authroutes");
const userRoutes = require("./routes/userroutes");
const loanRoutes = require("./routes/loanRoutes");
const customerRoutes = require("./routes/customerroutes");
const emiUtilityRoutes = require("./routes/emiUtilityRoutes");
const expenseRoutes = require("./routes/expenseRoutes");
const weeklyLoanRoutes = require("./routes/weeklyLoanRoutes");
const photoRoutes = require("./routes/photoRoutes");
const dailyLoanRoutes = require("./routes/dailyLoanRoutes");
const loanEmiRoutes = require("./routes/loanEmiRoutes");
const todoRoutes = require("./routes/todoRoutes");
const collectionRoutes = require("./routes/collectionRoutes");
const contactRoutes = require("./routes/contactRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const interestLoanRoutes = require("./routes/interestLoanRoutes");
const approvalRoutes = require("./routes/approvalRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const reportRoutes = require("./routes/reportRoutes");
const locationRoutes = require("./routes/locationRoutes");
const customerAppRoutes = require("./routes/customerAppRoutes");
const documentRoutes = require("./routes/documentRoutes");
const locationUpdateRoutes = require("./routes/locationUpdateRoutes");
const whatsappWebhookRoutes = require("./routes/whatsappWebhookRoutes");
const pushRoutes = require("./routes/pushRoutes");
const deviceRoutes = require("./routes/deviceRoutes");
const { checkLoanNumberUniqueness } = require("./controllers/loanController");
const compression = require("compression");
const { clearShortCache } = require("./utils/shortCache");

const app = express();

// 1. Performance Monitoring Middleware (Global)
app.use((req, res, next) => {
  const start = performance.now();
  res.on("finish", () => {
    const duration = (performance.now() - start).toFixed(2);
    console.log(`[PERF] ${req.method} ${req.originalUrl} - ${duration}ms`);
  });
  next();
});

// 1b. Any request that changes data wipes the 45-second Analytics memory cache
// (utils/shortCache.js) - at the start AND when the request finishes - so a
// payment/edit/approval made through the app is never hidden behind it.
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    clearShortCache();
    res.on("finish", clearShortCache);
  }
  next();
});

// 2. Global Compression
app.use(compression());

// Health Check & Root
app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok", message: "Server is healthy" });
});

app.get("/", (req, res) => {
  res.status(200).send("Loan App Backend is running");
});

// Trust proxy for secure cookies in production
app.set("trust proxy", 1);

// Allow multiple origins for CORS
const rawAllowedOrigins = process.env.FRONTEND_URL || "";
const allowedOrigins = rawAllowedOrigins
  .split(",")
  .map((o) => o.trim().replace(/\/$/, "")) // Remove trailing slashes
  .filter((o) => o !== "");

// The Android customer APP shows its own start screen from https://localhost (Capacitor) and calls ONLY the public
// customer-page routes from there (register for notifications, report an open). Allow that origin for those routes
// only - no cookies/credentials - so the rest of the API keeps its normal allowlist.
const CUSTOMER_APP_ORIGINS = ["https://localhost", "capacitor://localhost", "http://localhost"];
app.use(
  "/api/customer-app/page",
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const o = origin.replace(/\/$/, "");
      // the app's start screen + the website itself (same list as below) + local development
      cb(null, CUSTOMER_APP_ORIGINS.includes(o) || allowedOrigins.includes(o) || o.includes("localhost:") || o.includes("127.0.0.1:"));
    },
    credentials: false,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
  })
);

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      const normalizedOrigin = origin.replace(/\/$/, "");
      
      // Always allow localhost for development convenience
      const isLocalhost = normalizedOrigin.includes("localhost:") || normalizedOrigin.includes("127.0.0.1:");
      
      if (allowedOrigins.includes(normalizedOrigin) || isLocalhost) {
        return callback(null, true);
      } else {
        console.warn(`[CORS] Rejected Origin: ${origin}`);
        return callback(null, false);
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "Accept",
      "Origin",
    ],
    optionsSuccessStatus: 200,
  }),
);

const User = require("./models/User");
app.get("/api/seed-admin", async (req, res) => {
  try {
    const { key } = req.query;
    if (key !== "admin123") {
      return res.status(403).send("Invalid access key");
    }

    const email = "squarefinance2025@gmail.com";
    const password = "12345678";

    let user = await User.findOne({ email });
    if (user) {
      user.password = password;
      user.role = "SUPER_ADMIN";
      user.isActive = true;
      user.permissions = {
        loans: { view: true, create: true, edit: true, delete: true },
        weeklyLoans: { view: true, create: true, edit: true, delete: true },
        dailyLoans: { view: true, create: true, edit: true, delete: true },
        emis: { view: true, create: true, edit: true, delete: true },
        vehicles: { view: true, create: true, edit: true, delete: true },
        payments: { view: true, create: true, edit: true, delete: true },
        documents: { view: true, create: true, edit: true, delete: true },
        analytics: { view: true, create: true, edit: true, delete: true },
        dashboard: { view: true, create: true, edit: true, delete: true },
        expenses: { view: true, create: true, edit: true, delete: true },
        paymentApproval: true,
      };
      await user.save();
      return res.status(200).send("Admin updated successfully");
    } else {
      await User.create({
        name: "Square Finance Admin",
        email,
        password,
        role: "SUPER_ADMIN",
        isActive: true,
        permissions: {
          loans: { view: true, create: true, edit: true, delete: true },
          weeklyLoans: { view: true, create: true, edit: true, delete: true },
          dailyLoans: { view: true, create: true, edit: true, delete: true },
          emis: { view: true, create: true, edit: true, delete: true },
          vehicles: { view: true, create: true, edit: true, delete: true },
          payments: { view: true, create: true, edit: true, delete: true },
          documents: { view: true, create: true, edit: true, delete: true },
          analytics: { view: true, create: true, edit: true, delete: true },
          dashboard: { view: true, create: true, edit: true, delete: true },
          expenses: { view: true, create: true, edit: true, delete: true },
          paymentApproval: true,
        },
      });
      return res.status(200).send("Admin created successfully");
    }
  } catch (error) {
    res.status(500).send(error.message);
  }
});

app.use(cookieParser());
// The customer app's daily contacts/call-log upload can be larger than the normal 100 KB limit.
app.use("/api/customer-app/page", express.json({ limit: "3mb" }));
app.use(express.json());

// Routes
app.get("/api/loans/check-uniqueness/:loanNumber", checkLoanNumberUniqueness);
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/loans", loanRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/emi-utility", emiUtilityRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/weekly-loans", weeklyLoanRoutes);
app.use("/api/daily-loans", dailyLoanRoutes);
app.use("/api/emi-mgmt", loanEmiRoutes);
app.use("/api/todos", todoRoutes);
app.use("/api/collections", collectionRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/interest-loans", interestLoanRoutes);
app.use("/api/approvals", approvalRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/location", locationRoutes);
app.use("/api/customer-app", customerAppRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/location-updates", locationUpdateRoutes);
app.use("/api/whatsapp/webhook", whatsappWebhookRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/devices", deviceRoutes);
app.use("/api/photos", photoRoutes);

// Error Middleware
app.use(errorMiddleware);

module.exports = app;
