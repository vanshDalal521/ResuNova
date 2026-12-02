const mongoose = require("mongoose")

const paymentSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "users",
        required: true,
        index: true,
    },
    provider: {
        type: String,
        enum: ["razorpay", "stripe"],
        required: true,
    },
    plan: {
        type: String,
        enum: ["pro"],
        default: "pro",
    },
    amount: {
        type: Number,
        required: true,
        min: 1,
    },
    currency: {
        type: String,
        default: "INR",
        uppercase: true,
        trim: true,
    },
    orderId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
    },
    paymentId: {
        type: String,
        default: null,
        trim: true,
    },
    signature: {
        type: String,
        default: null,
    },
    status: {
        type: String,
        enum: ["CREATED", "PAID", "FAILED"],
        default: "CREATED",
        index: true,
    },
    paidAt: {
        type: Date,
        default: null,
    },
    expiresAt: {
        type: Date,
        default: null,
    },
    failureReason: {
        type: String,
        default: null,
        maxlength: 300,
    },
}, { timestamps: true })

paymentSchema.index({ user: 1, status: 1, createdAt: -1 })
paymentSchema.index({ paymentId: 1 }, { sparse: true })

const paymentModel = mongoose.model("Payment", paymentSchema)

module.exports = paymentModel
