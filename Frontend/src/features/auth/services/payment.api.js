import axios from "axios"

const api = axios.create({
    baseURL: import.meta.env.VITE_API_BASE_URL || "",
    withCredentials: true,
})

export async function getPaymentConfig() {
    const response = await api.get("/api/payment/config")
    return response.data
}

export async function getPaymentHistory() {
    const response = await api.get("/api/payment/history")
    return response.data
}

export async function createPaymentOrder() {
    const response = await api.post("/api/payment/create-order")
    return response.data
}

export async function verifyRazorpayPayment(payload) {
    const response = await api.post("/api/payment/verify", payload)
    return response.data
}

export async function createCheckoutSession() {
    const response = await api.post("/api/payment/create-checkout")
    return response.data
}

export async function verifyStripeSession(sessionId) {
    const response = await api.post("/api/payment/verify-stripe-session", { sessionId })
    return response.data
}

export async function createPortalSession() {
    const response = await api.post("/api/payment/create-portal")
    return response.data
}

export async function getPlanStatus() {
    const response = await api.get("/api/payment/plan")
    return response.data
}
