const DEFAULT_PRO_PRICE_INR = 1
const DEFAULT_PRO_DURATION_DAYS = 30

/**
 * Returns the manual UPI payment configuration.
 * Values are environment-driven so pricing can change without a code deploy.
 */
function getManualPaymentConfig() {
    const parsedAmount = Number(process.env.PRO_PRICE_INR)
    const parsedDuration = Number(process.env.PRO_PLAN_DURATION_DAYS)

    return {
        amount: Number.isFinite(parsedAmount) && parsedAmount > 0
            ? parsedAmount
            : DEFAULT_PRO_PRICE_INR,
        currency: "INR",
        durationDays: Number.isFinite(parsedDuration) && parsedDuration > 0
            ? Math.round(parsedDuration)
            : DEFAULT_PRO_DURATION_DAYS,
        upiId: process.env.UPI_ID || "9253395564@ibl",
        payeeName: process.env.UPI_PAYEE_NAME || "ResuNova",
        qrImageUrl: "/payment/upi-scanner.png",
    }
}

module.exports = {
    getManualPaymentConfig,
    DEFAULT_PRO_PRICE_INR,
    DEFAULT_PRO_DURATION_DAYS,
}
