const DEFAULT_PRO_PRICE_INR = 1
const DEFAULT_PRO_DURATION_DAYS = 30

function isConfiguredSecret(value) {
    if (typeof value !== "string") return false
    const trimmed = value.trim()
    if (!trimmed) return false
    const lower = trimmed.toLowerCase()
    return !lower.includes("placeholder") && !lower.startsWith("your_")
}

function isRazorpayConfigured() {
    return (
        isConfiguredSecret(process.env.RAZORPAY_KEY_ID) &&
        isConfiguredSecret(process.env.RAZORPAY_KEY_SECRET)
    )
}

function isStripeConfigured() {
    return (
        isConfiguredSecret(process.env.STRIPE_SECRET_KEY) &&
        isConfiguredSecret(process.env.STRIPE_PRO_PRICE_ID)
    )
}

/**
 * Returns the active payment gateway configuration.
 * Values are environment-driven so pricing and gateway keys can change without a code deploy.
 */
function getPaymentConfig() {
    const parsedAmount = Number(process.env.PRO_PRICE_INR)
    const parsedDuration = Number(process.env.PRO_PLAN_DURATION_DAYS)

    const razorpayReady = isRazorpayConfigured()
    const stripeReady = isStripeConfigured()
    const provider = razorpayReady ? "razorpay" : stripeReady ? "stripe" : "razorpay"

    return {
        provider,
        configured: razorpayReady || stripeReady,
        amount: Number.isFinite(parsedAmount) && parsedAmount > 0
            ? parsedAmount
            : DEFAULT_PRO_PRICE_INR,
        currency: "INR",
        durationDays: Number.isFinite(parsedDuration) && parsedDuration > 0
            ? Math.round(parsedDuration)
            : DEFAULT_PRO_DURATION_DAYS,
        razorpayKeyId: razorpayReady ? process.env.RAZORPAY_KEY_ID.trim() : null,
        appName: "ResuNova",
    }
}

module.exports = {
    getPaymentConfig,
    isConfiguredSecret,
    isRazorpayConfigured,
    isStripeConfigured,
    DEFAULT_PRO_PRICE_INR,
    DEFAULT_PRO_DURATION_DAYS,
}
