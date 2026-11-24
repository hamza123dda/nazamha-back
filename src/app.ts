import "dotenv/config";
import { auditRequest } from "./middleware/auditLog";
import { sharedRateStore } from "./services/sharedRateStore";
import { validateEnv } from "./config/validateEnv";
validateEnv(); // fail-fast if required env vars are missing
import express from "express";import helmet from "helmet";
import cors from "cors";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import cookieParser from "cookie-parser";
import http from "http";
import path from "path";

// ── Global process-level safety net ──────────────────────────────────────────
// Catches any Promise rejection that was not caught by a .catch() or try/catch.
// We log it and let the process manager (PM2 / Railway) restart if needed.
process.on("unhandledRejection", (reason: unknown) => {
  console.error("[process] unhandledRejection:", reason);
});

process.on("warning", (warning: any) => {
  if (warning?.name === "DeprecationWarning" && (warning?.code === "DEP0169" || warning?.message?.includes("url.parse"))) {
    return;
  }
  console.warn(`[${warning.name}] ${warning.message}`);
});

// Catches synchronous throws that escaped all try/catch blocks.
// We log, then exit so the process manager can restart cleanly.
process.on("uncaughtException", (err: Error) => {
  console.error("[process] uncaughtException:", err);
  if (!process.env.VERCEL) {
    process.exit(1);
  }
});

import { csrfProtection, csrfTokenHandler } from "./middleware/csrf";
import { connectDB, disconnectDB } from "./config/db";
import { connectRedis, getRedisClient } from "./config/redis";
import { scheduleAutoAbsent } from "./workers/autoAbsent";
import mongoose from "mongoose";
import { scheduleRecurringGeneration } from "./utils/recurringCron";
import { buildLocalDate, getTodayInTimezone, getDayOfWeekInTimezone } from "./utils/timezoneUtils";
import { errorHandler, notFound } from "./middleware/errorHandler";

import authRoutes from "./routes/auth";
import teachersRoutes from "./routes/teachers";
import studentsRoutes from "./routes/students";
import groupsRoutes from "./routes/groups";
import gradesRoutes from "./routes/grades";
import attendanceRoutes from "./routes/attendance";
import billsRoutes from "./routes/bills";
import plansRoutes from "./routes/plans";
import subTeachersRoutes from "./routes/subTeachers";
import systemSettingsRoutes from "./routes/systemSettings";
import billTemplatesRoutes from "./routes/billTemplates";
import subscriptionsRoutes from "./routes/subscriptions";
import dashboardRoutes from "./routes/dashboard";
import booksRoutes from "./routes/books";
import adminsRoutes from "./routes/admins";
import salariesRoutes from "./routes/salaries";
import teacherExpensesRoutes from "./routes/teacherExpenses";
import whatsappRoutes from "./routes/whatsapp";
import questionBanksRoutes from "./routes/questionBanks";
import questionsRoutes from "./routes/questions";
import examsRoutes from "./routes/exams";
import publicRoutes from "./routes/public";
import centersRoutes from "./routes/centers";
import polarRoutes from "./routes/polar";

const app = express();
app.set("trust proxy", 1);

// Security
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
const DEFAULT_ALLOWED_ORIGINS = [
  "https://www.alshariyaa.com",
  "https://alshariyaa.com",
  "https://nazamha-frontend.vercel.app",
  "http://localhost:3000",
  "http://localhost:5000",
];

const rawAllowedOrigins = [
  ...DEFAULT_ALLOWED_ORIGINS,
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(",") : []),
]
  .map(o => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const isOriginAllowed = (origin?: string): boolean => {
  if (!origin) return true;
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  if (rawAllowedOrigins.includes(cleanOrigin)) return true;
  if (/^https:\/\/(www\.)?alshariyaa\.com$/.test(cleanOrigin)) return true;
  if (/^https:\/\/nazamha-frontend(-[a-z0-9-]+)?\.vercel\.app$/.test(cleanOrigin)) return true;
  return false;
};

const corsOptions: cors.CorsOptions = {
  origin: (origin, cb) => cb(null, isOriginAllowed(origin)),
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-csrf-token",
    "X-Requested-With",
    "Accept",
    "Origin",
    "idempotency-key",
  ],
  exposedHeaders: ["x-csrf-token"],
  optionsSuccessStatus: 200,
};
app.use(cors(corsOptions));
app.options("*", cors(corsOptions) as any);

// Serverless DB connection middleware
let dbConnecting: Promise<void> | null = null;
const ensureDBConnected = async () => {
  if (mongoose.connection.readyState === 1) return;
  if (!dbConnecting) {
    dbConnecting = connectDB()
      .then(() => {
        dbConnecting = null;
      })
      .catch((err) => {
        dbConnecting = null;
        console.error("Failed to connect to DB:", err);
        throw err;
      });
  }
  await dbConnecting;
};

app.use(async (req, res, next) => {
  if (req.method === "OPTIONS" || req.path === "/" || req.path === "/api/health") return next();
  try {
    await ensureDBConnected();
    next();
  } catch (err: any) {
    res.status(503).json({
      error: "Database connection failed",
      message: process.env.NODE_ENV === "production" ? "Unable to connect to database" : err.message,
    });
  }
});
app.use(rateLimit({ store: sharedRateStore("global"), windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === "production" ? 2000 : 5000, message: "طلبات كثيرة جداً، حاول بعد قليل" }));

// Auth-specific rate limits — applied to exact paths before routes are mounted
app.use("/api/auth/login", rateLimit({ store: sharedRateStore("teacher-login"), windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === "production" ? 50 : 100, message: "محاولات كثيرة جداً، حاول بعد 15 دقيقة", skipSuccessfulRequests: true }));
app.use("/api/auth/admin-login", rateLimit({ store: sharedRateStore("admin-login"), windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === "production" ? 20 : 100, message: "محاولات كثيرة جداً، حاول بعد 15 دقيقة", skipSuccessfulRequests: true }));
app.use("/api/auth/center-login", rateLimit({ store: sharedRateStore("center-login"), windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === "production" ? 20 : 100, message: "محاولات كثيرة جداً، حاول بعد 15 دقيقة", skipSuccessfulRequests: true }));
app.use("/api/auth/staff-login", rateLimit({ store: sharedRateStore("staff-login"), windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === "production" ? 20 : 100, message: "محاولات كثيرة جداً، حاول بعد 15 دقيقة", skipSuccessfulRequests: true }));
app.use("/api/polar/webhook", rateLimit({ store: sharedRateStore("polar-webhook"), windowMs: 15 * 60 * 1000, max: 1000, message: "طلبات كثيرة جداً" }));
app.use("/api/polar/checkout-status", rateLimit({ store: sharedRateStore("polar-status"), windowMs: 15 * 60 * 1000, max: 300, message: "طلبات كثيرة جداً" }));
app.use("/api/polar/activate", rateLimit({ store: sharedRateStore("polar-activate"), windowMs: 15 * 60 * 1000, max: 50, message: "محاولات كثيرة جداً" }));


// Logging & parsing
morgan.token("url", req => ((req as express.Request).originalUrl || req.url || "").replace(/([?&](?:token|card|qr|qr_text)=)[^&]*/gi, "$1[redacted]"));
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use("/api/polar/webhook", express.raw({ type: "application/json" }));
app.use((req, res, next) => {
  if (req.headers["content-type"]?.startsWith("multipart/")) return next();
  express.json({ limit: "20mb" })(req, res, next);
});
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));
app.use(cookieParser());
app.get("/api/csrf-token", csrfTokenHandler);
app.use(csrfProtection);

// Root
app.get("/", (_req, res) => res.json({ message: "Nazamha API is running 🚀" }));

// Routes
app.use(auditRequest);
app.use("/api/auth", authRoutes);
app.use("/api/teachers", teachersRoutes);
app.use("/api/students", studentsRoutes);
app.use("/api/groups", groupsRoutes);
app.use("/api/grades", gradesRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/bills", billsRoutes);
app.use("/api/plans", plansRoutes);
app.use("/api/sub-teachers", subTeachersRoutes);
app.use("/api/settings", systemSettingsRoutes);
app.use("/api/bill-templates", billTemplatesRoutes);
app.use("/api/subscriptions", subscriptionsRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/books", booksRoutes);
app.use("/api/admins", adminsRoutes);
app.use("/api/salaries", salariesRoutes);
app.use("/api/teacher-expenses", teacherExpensesRoutes);
app.use("/api/whatsapp", whatsappRoutes);
app.use("/api/question-banks", questionBanksRoutes);
app.use("/api/questions", questionsRoutes);
app.use("/api/exams", examsRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/centers", centersRoutes);
app.use("/api/polar", polarRoutes);

app.get("/api/ready", async (_req, res) => {
  const database = mongoose.connection.readyState === 1;
  const sharedCounters = !process.env.REDIS_URL || (await getRedisClient())?.status === "ready";
  const ready = database && sharedCounters;
  res.status(ready ? 200 : 503).json({ ready, database, sharedCounters });
});
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
// Separate scheduler authentication; never expose this through teacher permissions.
import {attendanceJob} from "./controllers/attendanceJobController";
import {asyncHandler as attendanceJobHandler} from "./middleware/asyncHandler";
app.get("/api/jobs/attendance",attendanceJobHandler(attendanceJob));

// Error handling
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Socket inactivity timeout; business writes are protected separately.
// Prevents hung requests from holding connections open indefinitely
// when MongoDB is slow or an external service stalls.
const REQUEST_TIMEOUT_MS = 30_000;


// Cron: auto-mark absent for sessions that ended 1 hour ago with no attendance recorded

if (!process.env.VERCEL) {
  connectDB()
  .then(() => {
    // Pre-warm Redis connection (fire-and-forget — unavailability is non-fatal)
    connectRedis().catch((err) => console.warn("[startup] Redis pre-warm failed:", err.message));

    const server = http.createServer(app);
    // Hard timeout on the HTTP server: closes the socket after 30 s.
    // Individual route handlers should resolve well before this.
    server.setTimeout(REQUEST_TIMEOUT_MS);
    server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
    const stopAbsent = process.env.RUN_WORKERS !== "false" ? scheduleAutoAbsent() : () => {};
    const stopRecurring = process.env.RUN_WORKERS !== "false" ? scheduleRecurringGeneration() : () => {};

    let stopping = false;
    const shutdown = async (signal: string) => {
      if (stopping) return;
      stopping = true;
      console.log(`[${signal}] Shutting down gracefully...`);
      try {
        await Promise.all([
          stopAbsent(), stopRecurring(),
          new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        ]);
        await disconnectDB();
        process.exit(0);
      } catch (error) {
        console.error("[shutdown] failed", error);
        if (!process.env.VERCEL) {
    process.exit(1);
  }
      }
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  })
  .catch((err) => { console.error("Failed to connect to DB:", err); process.exit(1); });
} else {
  ensureDBConnected().catch((err) => console.warn("[vercel] DB warm-up failed:", err.message));
}

export default app;
