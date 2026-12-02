const express = require("express")
const path = require("path")
const cookieParser = require("cookie-parser")
const cors = require("cors")
const mongoose = require("mongoose")
const helmet = require("helmet")
const hpp = require("hpp")

// Vercel serverless skips server.js — validate critical env vars here
const REQUIRED_ENV = ["MONGO_URI", "JWT_SECRET", "GOOGLE_GENAI_API_KEY"]
for (const key of REQUIRED_ENV) {
    if (!process.env[key]) {
        console.error(`WARNING: Missing env var "${key}" — affected endpoints will return 500`)
    }
}

const app = express()

// Trust Render proxy (1 hop) for rate limiting, secure cookies, IP detection
app.set("trust proxy", 1)

// Stripe webhook handler — require early for webhook route placement
const paymentController = require("./controllers/payment.controller")

// Security headers
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: false,
}))

// CORS — allow local dev, configured FRONTEND_URL, and Vercel deployment origins
const normalizeOrigin = (url) => (url ? url.trim().replace(/\/+$/, "") : "")
const ALLOWED_ORIGINS = new Set([
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    normalizeOrigin(process.env.FRONTEND_URL),
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "",
].filter(Boolean))

app.use(cors({
    origin(origin, callback) {
        if (!origin) return callback(null, true)
        const normalized = normalizeOrigin(origin)
        if (ALLOWED_ORIGINS.has(normalized) || (process.env.VERCEL && /^https:\/\/[a-zA-Z0-9-]+\.vercel\.app$/.test(normalized))) {
            return callback(null, true)
        }
        return callback(new Error("Not allowed by CORS"))
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
    maxAge: 86400,
}))

// Stripe webhook route — MUST be before express.json() for raw body
app.post("/api/payment/webhook", express.raw({ type: "application/json" }), paymentController.handleWebhook)

// Body parsing with size limits
app.use(express.json({ limit: "1mb" }))
app.use(express.urlencoded({ extended: true, limit: "1mb" }))
app.use(cookieParser())

const { ensureAdminUser } = require("./services/adminSeed.service")

// DB connection middleware — Vercel serverless cold-start fix
// On Render/local, server.js already connected; this is a ~0ms no-op
app.use(async (req, res, next) => {
    try {
        if (mongoose.connection.readyState !== 1) {
            await mongoose.connect(process.env.MONGO_URI, {
                serverSelectionTimeoutMS: 5000,
            })
        }
        await ensureAdminUser()
        next()
    } catch (err) {
        console.error("Database connection error in middleware:", err.message)
        res.status(500).json({
            success: false,
            error: {
                code: "DB_CONNECTION_ERROR",
                message: "Database connection failed. Please ensure MONGO_URI is set properly.",
            }
        })
    }
})

// Custom NoSQL injection sanitizer (compatible with Express 5)
const NOSQL_REGEX = /^\$|\./;
function sanitizeValue(val) {
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) return val.map(sanitizeValue);
    if (val && typeof val === 'object') {
        const clean = {};
        for (const key of Object.keys(val)) {
            if (!NOSQL_REGEX.test(key)) {
                clean[key] = sanitizeValue(val[key]);
            }
        }
        return clean;
    }
    return val;
}
app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object') req.body = sanitizeValue(req.body);
    if (req.params && typeof req.params === 'object') {
        try { req.params = sanitizeValue(req.params); } catch {}
    }
    next()
})

// Prevent HTTP parameter pollution
app.use(hpp({ whitelist: [] }))

// Request Logger
app.use((req, res, next) => {
    const dbState = mongoose.connection.readyState
    const states = ["disconnected", "connected", "connecting", "disconnecting"]
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url} - DB: ${states[dbState] || "unknown"}`)
    next()
})

app.get("/api/health", (req, res) => {
    res.json({ message: "ResuNova Backend is running successfully!" })
})

app.get("/api/diagnose", async (req, res) => {
    const results = {
        nodeVersion: process.version,
        hasGoogleKey: !!process.env.GOOGLE_GENAI_API_KEY,
        hasMongoUri: !!process.env.MONGO_URI,
        hasJwtSecret: !!process.env.JWT_SECRET,
        hasFrontendUrl: !!process.env.FRONTEND_URL,
        frontendUrl: process.env.FRONTEND_URL || "(not set)",
        mongoState: mongoose.connection.readyState,
    }
    if (!process.env.GOOGLE_GENAI_API_KEY) {
        return res.status(500).json({ success: false, results, error: "GOOGLE_GENAI_API_KEY is not set" })
    }
    try {
        const { GoogleGenAI } = require("@google/genai")
        const testAI = new GoogleGenAI({ apiKey: process.env.GOOGLE_GENAI_API_KEY })
        const r = await testAI.models.generateContent({
            model: "gemini-3.5-flash-lite",
            contents: "Reply with exactly: ok",
        })
        results.gemini = "working"
        results.geminiResponse = r?.text?.substring(0, 100)
    } catch (err) {
        results.gemini = "failed"
        results.geminiError = err.message
        results.geminiErrorName = err.name
    }
    res.json({ success: true, results })
})

/* require all the routes here */
const authRouter = require("./routes/auth.routes")
const interviewRouter = require("./routes/interview.routes")
const paymentRouter = require("./routes/payment.routes")
const entitlementRouter = require("./routes/entitlement.routes")
const adminRouter = require("./routes/admin.routes")
const errorHandler = require("./middlewares/error.middleware")
const { releaseExpiredReservations } = require("./services/entitlement.service")

/* using all the routes here */
app.use("/api/auth", authRouter)
app.use("/api/interview", interviewRouter)
app.use("/api/payment", paymentRouter)
app.use("/api/entitlements", entitlementRouter)
app.use("/api/admin", adminRouter)

// Catch-all for unmatched /api/* routes — returns JSON instead of Vercel 404
app.use("/api", (req, res) => {
    res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.path}` })
})

/* Serve frontend static files in production */
const frontendDist = path.join(__dirname, "../../Frontend/dist")
app.use(express.static(frontendDist))

/* Periodic cleanup of expired reservations (every 5 minutes) */
setInterval(() => {
    releaseExpiredReservations().catch(err => console.error("Reservation cleanup error:", err.message))
}, 5 * 60 * 1000).unref()

/* Global Error Handler */
app.use(errorHandler)

/* SPA fallback — catch-all for non-API GET requests */
app.use((req, res, next) => {
    if (req.method === "GET" && !req.path.startsWith("/api")) {
        res.sendFile(path.join(frontendDist, "index.html"))
    } else {
        next()
    }
})

module.exports = app
