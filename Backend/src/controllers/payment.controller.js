const crypto = require("crypto")
const Razorpay = require("razorpay")
const Stripe = require("stripe")
const { z } = require("zod")
const userModel = require("../models/user.model")
const paymentModel = require("../models/payment.model")
const { isActivePro, getFreeUsageStatus } = require("../services/entitlement.service")
const {
    getPaymentConfig,
    isRazorpayConfigured,
    isStripeConfigured,
    isConfiguredSecret,
} = require("../services/paymentConfig.service")

let _razorpay = null
function getRazorpay() {
    if (!_razorpay) {
        if (!isRazorpayConfigured()) {
            const err = new Error("Razorpay is not configured on this server")
            err.statusCode = 503
            throw err
        }
        _razorpay = new Razorpay({
            key_id: process.env.RAZORPAY_KEY_ID.trim(),
            key_secret: process.env.RAZORPAY_KEY_SECRET.trim(),
        })
    }
    return _razorpay
}

let _stripe = null
function getStripe() {
    if (!_stripe) {
        if (!isConfiguredSecret(process.env.STRIPE_SECRET_KEY)) {
            const err = new Error("Stripe is not configured on this server")
            err.statusCode = 503
            throw err
        }
        _stripe = Stripe(process.env.STRIPE_SECRET_KEY.trim())
    }
    return _stripe
}

function getFrontendOrigin(req) {
    const raw = process.env.FRONTEND_URL || req.headers.origin || "http://localhost:8080"
    return raw.replace(/\/+$/, "")
}

function verifyHmacSignature(payload, secret, providedSignature) {
    if (!payload || !secret || typeof providedSignature !== "string" || !providedSignature) {
        return false
    }
    const expected = crypto
        .createHmac("sha256", secret)
        .update(payload)
        .digest("hex")
    const expectedBuf = Buffer.from(expected, "utf8")
    const providedBuf = Buffer.from(providedSignature.trim(), "utf8")
    if (expectedBuf.length !== providedBuf.length) {
        return false
    }
    return crypto.timingSafeEqual(expectedBuf, providedBuf)
}

function serializeUserSummary(user) {
    return {
        id: user._id,
        username: user.username,
        email: user.email,
        role: user.role || "user",
        plan: user.plan,
        subscriptionStatus: user.subscriptionStatus,
        proExpiresAt: user.proExpiresAt || null,
        reportsUsedThisMonth: user.reportsUsedThisMonth,
        createdAt: user.createdAt,
    }
}

async function activateProPlan(userId, { durationDays, stripeSubscriptionId = null, clearExpiry = false }) {
    const now = new Date()
    const expiresAt = clearExpiry
        ? null
        : new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000)

    const update = {
        plan: "pro",
        subscriptionStatus: "active",
        proExpiresAt: expiresAt,
        reportsUsedThisMonth: 0,
    }
    if (stripeSubscriptionId) {
        update.stripeSubscriptionId = stripeSubscriptionId
    }

    const updatedUser = await userModel.findByIdAndUpdate(userId, update, {
        new: true,
        select: "-password",
    })
    if (!updatedUser) {
        return null
    }

    let entitlements = null
    try {
        entitlements = await getFreeUsageStatus(updatedUser._id)
    } catch { }

    return {
        user: serializeUserSummary(updatedUser),
        entitlements,
        expiresAt,
    }
}

const verifyRazorpaySchema = z.object({
    razorpay_order_id: z.string().trim().min(1, "Order ID is required"),
    razorpay_payment_id: z.string().trim().min(1, "Payment ID is required"),
    razorpay_signature: z.string().trim().min(1, "Payment signature is required"),
})

/**
 * GET /api/payment/config
 * Public payment gateway configuration (never exposes secrets).
 */
function getPaymentConfigController(req, res) {
    res.status(200).json({ success: true, config: getPaymentConfig() })
}

/**
 * GET /api/payment/history
 * Returns the authenticated user's payment transactions.
 */
async function getMyPaymentsController(req, res, next) {
    try {
        const payments = await paymentModel
            .find({ user: req.user.id })
            .select("-signature")
            .sort({ createdAt: -1 })
            .limit(10)
            .lean()

        res.status(200).json({ success: true, payments })
    } catch (error) {
        console.error("Get payment history error:", error.message)
        next(error)
    }
}

/**
 * POST /api/payment/create-order
 * Creates a Razorpay Order for instant Pro plan activation.
 */
async function createOrderController(req, res) {
    try {
        if (!isRazorpayConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Payment gateway is not configured on this server. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in environment variables.",
            })
        }

        const user = await userModel.findById(req.user.id).select("username email role plan subscriptionStatus proExpiresAt")
        if (!user) {
            return res.status(401).json({ success: false, message: "User not found" })
        }

        if (isActivePro(user)) {
            return res.status(400).json({
                success: false,
                message: "You already have an active Pro subscription.",
            })
        }

        const config = getPaymentConfig()
        const amountInPaise = Math.round(config.amount * 100)
        const receipt = `rn_${user._id.toString().slice(-10)}_${Date.now().toString(36)}`

        const order = await getRazorpay().orders.create({
            amount: amountInPaise,
            currency: config.currency,
            receipt,
            notes: {
                userId: user._id.toString(),
                plan: "pro",
                durationDays: String(config.durationDays),
            },
        })

        await paymentModel.create({
            user: user._id,
            provider: "razorpay",
            plan: "pro",
            amount: config.amount,
            currency: config.currency,
            orderId: order.id,
            status: "CREATED",
        })

        res.status(201).json({
            success: true,
            keyId: config.razorpayKeyId,
            order: {
                id: order.id,
                amount: order.amount,
                currency: order.currency,
            },
            durationDays: config.durationDays,
            prefill: {
                name: user.username,
                email: user.email,
            },
        })
    } catch (error) {
        console.error("Razorpay create-order error:", error.message)
        const statusCode = error.statusCode || 500
        res.status(statusCode).json({
            success: false,
            message: error.error?.description || error.message || "Failed to initialize payment order",
        })
    }
}

/**
 * POST /api/payment/verify
 * Verifies a completed Razorpay payment signature + status and immediately activates Pro.
 */
async function verifyRazorpayPaymentController(req, res) {
    try {
        if (!isRazorpayConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Payment gateway is not configured on this server.",
            })
        }

        const parsed = verifyRazorpaySchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0].message,
            })
        }

        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data
        const paymentRecord = await paymentModel.findOne({
            orderId: razorpay_order_id,
            user: req.user.id,
            provider: "razorpay",
        })

        if (!paymentRecord) {
            return res.status(404).json({
                success: false,
                message: "Payment order not found for this account.",
            })
        }

        const config = getPaymentConfig()

        // Idempotent handling if webhook already activated Pro for this order
        if (paymentRecord.status === "PAID") {
            const user = await userModel.findById(req.user.id).select("-password")
            let entitlements = null
            try {
                entitlements = await getFreeUsageStatus(req.user.id)
            } catch { }

            if (user && !isActivePro(user)) {
                const activated = await activateProPlan(req.user.id, { durationDays: config.durationDays })
                return res.status(200).json({
                    success: true,
                    alreadyVerified: true,
                    message: "Payment verified! Your Pro plan is now active.",
                    user: activated?.user,
                    entitlements: activated?.entitlements,
                })
            }

            return res.status(200).json({
                success: true,
                alreadyVerified: true,
                message: "Payment verified! Your Pro plan is now active.",
                user: user ? serializeUserSummary(user) : null,
                entitlements,
            })
        }

        // Verify cryptographic HMAC-SHA256 signature
        const isSignatureValid = verifyHmacSignature(
            `${razorpay_order_id}|${razorpay_payment_id}`,
            process.env.RAZORPAY_KEY_SECRET.trim(),
            razorpay_signature
        )

        if (!isSignatureValid) {
            await paymentModel.updateOne(
                { _id: paymentRecord._id, status: "CREATED" },
                { $set: { status: "FAILED", failureReason: "Signature verification failed" } }
            )
            return res.status(400).json({
                success: false,
                message: "Payment verification failed: invalid signature.",
            })
        }

        // Cross-check live payment details directly with Razorpay API
        const rzp = getRazorpay()
        let rzpPayment = await rzp.payments.fetch(razorpay_payment_id)
        const expectedAmountPaise = Math.round(paymentRecord.amount * 100)

        if (
            rzpPayment.order_id !== razorpay_order_id ||
            Number(rzpPayment.amount) !== expectedAmountPaise ||
            String(rzpPayment.currency).toUpperCase() !== paymentRecord.currency
        ) {
            await paymentModel.updateOne(
                { _id: paymentRecord._id, status: "CREATED" },
                { $set: { status: "FAILED", failureReason: "Order amount or currency mismatch" } }
            )
            return res.status(400).json({
                success: false,
                message: "Payment verification failed: transaction details do not match order.",
            })
        }

        if (rzpPayment.status === "authorized") {
            rzpPayment = await rzp.payments.capture(
                razorpay_payment_id,
                expectedAmountPaise,
                paymentRecord.currency
            )
        }

        if (rzpPayment.status !== "captured") {
            await paymentModel.updateOne(
                { _id: paymentRecord._id, status: "CREATED" },
                { $set: { status: "FAILED", failureReason: `Unexpected payment status: ${rzpPayment.status}` } }
            )
            return res.status(400).json({
                success: false,
                message: `Payment is not completed (status: ${rzpPayment.status}).`,
            })
        }

        const now = new Date()
        const expiresAt = new Date(now.getTime() + config.durationDays * 24 * 60 * 60 * 1000)

        const updatedPayment = await paymentModel.findOneAndUpdate(
            { _id: paymentRecord._id, status: { $ne: "PAID" } },
            {
                $set: {
                    status: "PAID",
                    paymentId: razorpay_payment_id,
                    signature: razorpay_signature,
                    paidAt: now,
                    expiresAt,
                    failureReason: null,
                },
            },
            { new: true }
        )

        const activated = await activateProPlan(req.user.id, { durationDays: config.durationDays })
        if (!activated) {
            return res.status(404).json({ success: false, message: "User account not found." })
        }

        res.status(200).json({
            success: true,
            message: "Payment successful! Your Pro plan is now active.",
            user: activated.user,
            entitlements: activated.entitlements,
            payment: updatedPayment ? {
                _id: updatedPayment._id,
                orderId: updatedPayment.orderId,
                paymentId: updatedPayment.paymentId,
                amount: updatedPayment.amount,
                currency: updatedPayment.currency,
                status: updatedPayment.status,
                paidAt: updatedPayment.paidAt,
                expiresAt: updatedPayment.expiresAt,
            } : null,
        })
    } catch (error) {
        console.error("Razorpay verify error:", error.message)
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.error?.description || error.message || "Failed to verify payment",
        })
    }
}

/**
 * POST /api/payment/create-checkout
 * Creates a Stripe Checkout Session for the Pro plan (when Stripe is configured).
 */
async function createCheckoutSession(req, res) {
    try {
        if (!isStripeConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Stripe checkout is not configured on this server.",
            })
        }

        const user = await userModel.findById(req.user.id)
        if (!user) {
            return res.status(401).json({ success: false, message: "User not found" })
        }

        if (isActivePro(user)) {
            return res.status(400).json({
                success: false,
                message: "You already have an active Pro subscription.",
            })
        }

        let customerId = user.stripeCustomerId
        if (!customerId) {
            const customer = await getStripe().customers.create({
                email: user.email,
                metadata: { userId: user._id.toString() },
            })
            customerId = customer.id
            await userModel.findByIdAndUpdate(user._id, { stripeCustomerId: customerId })
        }

        const origin = getFrontendOrigin(req)
        const session = await getStripe().checkout.sessions.create({
            customer: customerId,
            mode: "subscription",
            payment_method_types: ["card"],
            line_items: [
                {
                    price: process.env.STRIPE_PRO_PRICE_ID.trim(),
                    quantity: 1,
                },
            ],
            success_url: `${origin}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/payment/cancel`,
            metadata: { userId: user._id.toString() },
            allow_promotion_codes: true,
        })

        const config = getPaymentConfig()
        await paymentModel.create({
            user: user._id,
            provider: "stripe",
            plan: "pro",
            amount: config.amount,
            currency: config.currency,
            orderId: session.id,
            status: "CREATED",
        })

        res.status(200).json({ success: true, url: session.url })
    } catch (error) {
        console.error("Stripe checkout error:", error.message)
        res.status(error.statusCode || 500).json({
            success: false,
            message: "Failed to create checkout session",
        })
    }
}

/**
 * POST /api/payment/verify-stripe-session
 * Verifies a Stripe Checkout Session immediately on redirect to /payment/success.
 */
async function verifyStripeSessionController(req, res) {
    try {
        if (!isStripeConfigured()) {
            return res.status(503).json({ success: false, message: "Stripe is not configured." })
        }

        const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : ""
        if (!sessionId) {
            return res.status(400).json({ success: false, message: "Session ID is required" })
        }

        const session = await getStripe().checkout.sessions.retrieve(sessionId)
        if (session.metadata?.userId !== req.user.id) {
            return res.status(403).json({ success: false, message: "Session does not belong to this account" })
        }

        if (session.payment_status !== "paid") {
            return res.status(400).json({
                success: false,
                message: `Payment is not completed yet (status: ${session.payment_status}).`,
            })
        }

        const config = getPaymentConfig()
        await paymentModel.findOneAndUpdate(
            { orderId: session.id },
            {
                $set: {
                    user: req.user.id,
                    provider: "stripe",
                    plan: "pro",
                    amount: session.amount_total ? Math.round(session.amount_total / 100) : config.amount,
                    currency: (session.currency || config.currency).toUpperCase(),
                    paymentId: typeof session.payment_intent === "string" ? session.payment_intent : session.subscription || session.id,
                    status: "PAID",
                    paidAt: new Date(),
                    expiresAt: null,
                },
            },
            { upsert: true, new: true }
        )

        const activated = await activateProPlan(req.user.id, {
            durationDays: config.durationDays,
            stripeSubscriptionId: typeof session.subscription === "string" ? session.subscription : null,
            clearExpiry: true,
        })

        res.status(200).json({
            success: true,
            message: "Payment verified! Your Pro plan is now active.",
            user: activated?.user || null,
            entitlements: activated?.entitlements || null,
        })
    } catch (error) {
        console.error("Verify Stripe session error:", error.message)
        res.status(error.statusCode || 500).json({
            success: false,
            message: "Failed to verify Stripe checkout session",
        })
    }
}

/**
 * POST /api/payment/create-portal
 * Creates a Stripe Customer Portal session for managing recurring Stripe billing.
 */
async function createPortalSession(req, res) {
    try {
        if (!isStripeConfigured()) {
            return res.status(400).json({ success: false, message: "Billing portal is only available for Stripe subscriptions." })
        }

        const user = await userModel.findById(req.user.id)
        if (!user || !user.stripeCustomerId) {
            return res.status(400).json({ success: false, message: "No billing account found" })
        }

        const origin = getFrontendOrigin(req)
        const session = await getStripe().billingPortal.sessions.create({
            customer: user.stripeCustomerId,
            return_url: `${origin}/profile`,
        })

        res.status(200).json({ success: true, url: session.url })
    } catch (error) {
        console.error("Portal error:", error.message)
        res.status(500).json({ success: false, message: "Failed to create billing portal" })
    }
}

/**
 * POST /api/payment/webhook
 * Handles Razorpay and Stripe webhook events (expects raw JSON body).
 */
async function handleWebhook(req, res) {
    // 1. Razorpay webhook
    const razorpaySig = req.headers["x-razorpay-signature"]
    if (razorpaySig) {
        if (!isConfiguredSecret(process.env.RAZORPAY_WEBHOOK_SECRET)) {
            return res.status(500).json({ success: false, message: "RAZORPAY_WEBHOOK_SECRET is not configured" })
        }

        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body)
        if (!verifyHmacSignature(rawBody, process.env.RAZORPAY_WEBHOOK_SECRET.trim(), razorpaySig)) {
            console.error("Razorpay webhook signature verification failed")
            return res.status(400).json({ success: false, message: "Invalid signature" })
        }

        try {
            const event = JSON.parse(rawBody)
            const eventType = event.event
            const config = getPaymentConfig()

            if (eventType === "payment.captured" || eventType === "order.paid") {
                const paymentEntity = event.payload?.payment?.entity
                const orderId = paymentEntity?.order_id || event.payload?.order?.entity?.id
                const paymentId = paymentEntity?.id || null

                if (orderId) {
                    const paymentRecord = await paymentModel.findOne({ orderId, provider: "razorpay" })
                    if (paymentRecord && paymentRecord.status !== "PAID") {
                        const now = new Date()
                        const expiresAt = new Date(now.getTime() + config.durationDays * 24 * 60 * 60 * 1000)

                        await paymentModel.updateOne(
                            { _id: paymentRecord._id, status: { $ne: "PAID" } },
                            {
                                $set: {
                                    status: "PAID",
                                    paymentId,
                                    paidAt: now,
                                    expiresAt,
                                    failureReason: null,
                                },
                            }
                        )
                        await activateProPlan(paymentRecord.user, { durationDays: config.durationDays })
                    }
                }
            } else if (eventType === "payment.failed") {
                const paymentEntity = event.payload?.payment?.entity
                const orderId = paymentEntity?.order_id
                if (orderId) {
                    await paymentModel.updateOne(
                        { orderId, provider: "razorpay", status: "CREATED" },
                        {
                            $set: {
                                status: "FAILED",
                                paymentId: paymentEntity?.id || null,
                                failureReason: paymentEntity?.error_description || "Payment failed",
                            },
                        }
                    )
                }
            }

            return res.json({ received: true })
        } catch (error) {
            console.error("Razorpay webhook handler error:", error.message)
            return res.status(500).json({ success: false, message: "Webhook processing failed" })
        }
    }

    // 2. Stripe webhook
    const sig = req.headers["stripe-signature"]
    if (!sig) {
        return res.status(400).json({ success: false, message: "Missing webhook signature" })
    }

    let event
    try {
        event = getStripe().webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET)
    } catch (err) {
        console.error("Stripe webhook signature verification failed:", err.message)
        return res.status(400).json({ success: false, message: "Invalid signature" })
    }

    try {
        switch (event.type) {
            case "checkout.session.completed": {
                const session = event.data.object
                const userId = session.metadata?.userId
                if (userId) {
                    await paymentModel.findOneAndUpdate(
                        { orderId: session.id },
                        {
                            $set: {
                                user: userId,
                                provider: "stripe",
                                plan: "pro",
                                amount: session.amount_total ? Math.round(session.amount_total / 100) : getPaymentConfig().amount,
                                currency: (session.currency || "INR").toUpperCase(),
                                paymentId: typeof session.payment_intent === "string" ? session.payment_intent : session.subscription || session.id,
                                status: "PAID",
                                paidAt: new Date(),
                                expiresAt: null,
                            },
                        },
                        { upsert: true }
                    )
                    await activateProPlan(userId, {
                        durationDays: getPaymentConfig().durationDays,
                        stripeSubscriptionId: session.subscription,
                        clearExpiry: true,
                    })
                }
                break
            }

            case "customer.subscription.updated": {
                const subscription = event.data.object
                const status = subscription.status
                const customerId = subscription.customer
                const user = await userModel.findOne({ stripeCustomerId: customerId })
                if (user) {
                    await userModel.findByIdAndUpdate(user._id, {
                        subscriptionStatus: status,
                        stripeSubscriptionId: subscription.id,
                        plan: status === "active" || status === "trialing" ? "pro" : "starter",
                        proExpiresAt: null,
                    })
                }
                break
            }

            case "customer.subscription.deleted": {
                const subscription = event.data.object
                const customerId = subscription.customer
                const user = await userModel.findOne({ stripeCustomerId: customerId })
                if (user) {
                    await userModel.findByIdAndUpdate(user._id, {
                        plan: "starter",
                        subscriptionStatus: "canceled",
                        stripeSubscriptionId: null,
                    })
                }
                break
            }

            case "invoice.payment_failed": {
                const invoice = event.data.object
                const customerId = invoice.customer
                const user = await userModel.findOne({ stripeCustomerId: customerId })
                if (user) {
                    await userModel.findByIdAndUpdate(user._id, { subscriptionStatus: "past_due" })
                }
                break
            }
        }

        res.json({ received: true })
    } catch (error) {
        console.error("Stripe webhook handler error:", error.message)
        res.status(500).json({ success: false, message: "Webhook processing failed" })
    }
}

/**
 * GET /api/payment/plan
 * Returns the current user's plan information.
 */
async function getPlanStatus(req, res) {
    try {
        const user = await userModel.findById(req.user.id).select("role plan stripeCustomerId subscriptionStatus proExpiresAt reportsUsedThisMonth lastReportReset")
        if (!user) {
            return res.status(401).json({ success: false, message: "User not found" })
        }

        res.status(200).json({
            success: true,
            plan: user.plan,
            subscriptionStatus: user.subscriptionStatus,
            isPro: isActivePro(user),
            proExpiresAt: user.proExpiresAt || null,
            hasBillingAccount: !!user.stripeCustomerId,
            reportsUsedThisMonth: user.reportsUsedThisMonth,
        })
    } catch (error) {
        console.error("Plan status error:", error.message)
        res.status(500).json({ success: false, message: "Failed to fetch plan status" })
    }
}

module.exports = {
    getPaymentConfigController,
    getMyPaymentsController,
    createOrderController,
    verifyRazorpayPaymentController,
    createCheckoutSession,
    verifyStripeSessionController,
    createPortalSession,
    handleWebhook,
    getPlanStatus,
}
