const { Router } = require("express")
const authMiddleware = require("../middlewares/auth.middleware")
const paymentController = require("../controllers/payment.controller")

const paymentRouter = Router()

paymentRouter.get("/config", paymentController.getPaymentConfigController)
paymentRouter.get("/history", authMiddleware.authUser, paymentController.getMyPaymentsController)
paymentRouter.post("/create-order", authMiddleware.authUser, paymentController.createOrderController)
paymentRouter.post("/verify", authMiddleware.authUser, paymentController.verifyRazorpayPaymentController)
paymentRouter.post("/create-checkout", authMiddleware.authUser, paymentController.createCheckoutSession)
paymentRouter.post("/verify-stripe-session", authMiddleware.authUser, paymentController.verifyStripeSessionController)
paymentRouter.post("/create-portal", authMiddleware.authUser, paymentController.createPortalSession)
paymentRouter.get("/plan", authMiddleware.authUser, paymentController.getPlanStatus)

module.exports = paymentRouter
