import { useCallback, useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router'
import {
  AlertCircle, ArrowLeft, BadgeCheck, Check, CheckCircle2, CreditCard, Crown,
  Loader2, Lock, Receipt, ShieldCheck, Sparkles, Zap,
} from 'lucide-react'
import toast from 'react-hot-toast'
import Navbar from '../../../components/Navbar'
import { useAuth } from '../../auth/hooks/useAuth'
import {
  createCheckoutSession,
  createPaymentOrder,
  getPaymentConfig,
  getPaymentHistory,
  verifyRazorpayPayment,
} from '../../auth/services/payment.api'
import '../style/upgrade.scss'

const BENEFITS = [
  'Unlimited AI interview analyses',
  'Behavioral interview questions & STAR guides',
  'Complete 7-day preparation roadmap',
  'Priority support and PDF resume exports',
]

let razorpayScriptPromise = null
function loadRazorpayScript() {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(true)
  }
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve) => {
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.async = true
      script.onload = () => resolve(true)
      script.onerror = () => {
        razorpayScriptPromise = null
        resolve(false)
      }
      document.body.appendChild(script)
    })
  }
  return razorpayScriptPromise
}

function formatAmount(amount, currency = 'INR') {
  if (amount == null) return '₹1'
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount)
  } catch {
    return `${currency} ${amount}`
  }
}

function formatDate(value) {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function Upgrade() {
  const navigate = useNavigate()
  const { user, setUser, setEntitlements, refreshUser } = useAuth()

  const [config, setConfig] = useState(null)
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [processing, setProcessing] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [errorBanner, setErrorBanner] = useState('')

  const [nowMs] = useState(() => Date.now())

  const loadData = useCallback(async ({ silent = false, showSpinner = false } = {}) => {
    try {
      if (showSpinner) setLoading(true)
      const [configRes, historyRes] = await Promise.all([
        getPaymentConfig(),
        getPaymentHistory(),
      ])
      setConfig(configRes.config)
      setHistory(historyRes.payments || [])
    } catch (err) {
      if (!silent) {
        toast.error(err.response?.data?.message || 'Failed to load payment details')
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all([getPaymentConfig(), getPaymentHistory()])
      .then(([configRes, historyRes]) => {
        if (cancelled) return
        setConfig(configRes.config)
        setHistory(historyRes.payments || [])
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Failed to load payment details')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  const isPro = Boolean(
    user && (
      user.role === 'admin' || (
        user.plan === 'pro'
        && user.subscriptionStatus === 'active'
        && (!user.proExpiresAt || new Date(user.proExpiresAt).getTime() > nowMs)
      )
    )
  )
  const amountLabel = formatAmount(config?.amount ?? 1, config?.currency || 'INR')

  const handlePayNow = async () => {
    if (!config?.configured) {
      toast.error('Payment gateway is not configured on the server yet.')
      return
    }

    setErrorBanner('')
    setProcessing(true)

    try {
      if (config.provider === 'stripe') {
        const data = await createCheckoutSession()
        if (data?.url) {
          window.location.href = data.url
          return
        }
        throw new Error('Could not initialize Stripe checkout session')
      }

      const scriptLoaded = await loadRazorpayScript()
      if (!scriptLoaded || !window.Razorpay) {
        throw new Error('Could not load Razorpay checkout. Check your network connection and try again.')
      }

      const orderRes = await createPaymentOrder()
      const { keyId, order, prefill } = orderRes

      const options = {
        key: keyId,
        amount: order.amount,
        currency: order.currency,
        name: config.appName || 'ResuNova',
        description: `Pro Plan (${config.durationDays || 30} days)`,
        order_id: order.id,
        prefill: {
          name: prefill?.name || user?.username || '',
          email: prefill?.email || user?.email || '',
        },
        notes: {
          plan: 'pro',
        },
        theme: {
          color: '#2a3a8a',
        },
        modal: {
          ondismiss: () => {
            setProcessing(false)
          },
        },
        handler: async (response) => {
          setVerifying(true)
          try {
            const verified = await verifyRazorpayPayment(response)
            if (verified?.user && setUser) setUser(verified.user)
            if (verified?.entitlements && setEntitlements) setEntitlements(verified.entitlements)
            await refreshUser()
            toast.success('Payment successful! Your Pro plan is now active.')
            navigate('/payment/success')
          } catch (verifyErr) {
            const msg = verifyErr.response?.data?.message || 'Payment verification failed. Contact support if amount was debited.'
            setErrorBanner(msg)
            toast.error(msg)
            await loadData({ silent: true })
          } finally {
            setVerifying(false)
            setProcessing(false)
          }
        },
      }

      const rzp = new window.Razorpay(options)
      rzp.on('payment.failed', (failureResponse) => {
        const reason = failureResponse?.error?.description || 'Payment failed or was cancelled.'
        setErrorBanner(reason)
        toast.error(reason)
        setProcessing(false)
        loadData({ silent: true })
      })
      rzp.open()
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Failed to start payment'
      setErrorBanner(msg)
      toast.error(msg)
      setProcessing(false)
    }
  }

  return (
    <div className="upgrade-page">
      <Navbar />

      <main className="upgrade-main">
        <div className="upgrade-container">
          <button className="upgrade-back" onClick={() => navigate('/dashboard')}>
            <ArrowLeft size={17} aria-hidden="true" />
            Back to Dashboard
          </button>

          <motion.header
            className="upgrade-header"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45 }}
          >
            <div className="upgrade-eyebrow">
              <Sparkles size={13} aria-hidden="true" />
              ResuNova Pro
            </div>
            <h1>Upgrade to Pro</h1>
            <p>
              Complete your secure checkout to unlock unlimited interview analyses,
              behavioral frameworks, and your 7-day preparation roadmap immediately.
            </p>
          </motion.header>

          {loading ? (
            <div className="upgrade-loading">
              <Loader2 className="upgrade-spin" size={22} aria-hidden="true" />
              Loading checkout details…
            </div>
          ) : isPro ? (
            <motion.section
              className="upgrade-card upgrade-success"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
            >
              <div className="upgrade-success__icon">
                <BadgeCheck size={42} aria-hidden="true" />
              </div>
              <h2>{user?.role === 'admin' ? 'Admin access is active' : 'Your Pro plan is active'}</h2>
              <p>
                {user?.role === 'admin'
                  ? 'Admins automatically receive every Pro feature and unlimited analyses.'
                  : user?.proExpiresAt
                    ? `Your Pro subscription is active until ${formatDate(user.proExpiresAt)}.`
                    : 'You have full access to every Pro feature.'}
              </p>
              <div className="upgrade-success__actions">
                <button className="upgrade-btn upgrade-btn--primary" onClick={() => navigate('/dashboard')}>
                  <Crown size={17} aria-hidden="true" />
                  Start using Pro
                </button>
                {user?.role !== 'admin' && (
                  <button className="upgrade-btn upgrade-btn--ghost" onClick={() => navigate('/profile')}>
                    View account
                  </button>
                )}
              </div>
            </motion.section>
          ) : (
            <>
              {errorBanner && (
                <div className="upgrade-alert" role="alert">
                  <AlertCircle size={19} aria-hidden="true" />
                  <div>
                    <strong>Payment could not be completed</strong>
                    <p>{errorBanner}</p>
                  </div>
                </div>
              )}

              {!config?.configured && (
                <div className="upgrade-alert" role="status">
                  <AlertCircle size={19} aria-hidden="true" />
                  <div>
                    <strong>Payment gateway not configured</strong>
                    <p>
                      Add <code>RAZORPAY_KEY_ID</code> and <code>RAZORPAY_KEY_SECRET</code> to your server
                      environment variables (local <code>Backend/.env</code> and Vercel Environment Variables) to accept live or test payments.
                    </p>
                  </div>
                </div>
              )}

              <div className="upgrade-grid">
                <motion.section
                  className="upgrade-card upgrade-pay-card"
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.05 }}
                >
                  <div className="upgrade-card__heading">
                    <div className="upgrade-card__icon"><Crown size={19} aria-hidden="true" /></div>
                    <div>
                      <h2>Pro Membership</h2>
                      <p>Everything you need for high-stakes interviews.</p>
                    </div>
                  </div>

                  <div className="upgrade-price-row">
                    <div>
                      <span>One-time activation</span>
                      <strong>{amountLabel}</strong>
                    </div>
                    <span className="upgrade-duration">{config?.durationDays || 30} days access</span>
                  </div>

                  <div className="upgrade-methods">
                    <span>Accepted via {config?.provider === 'stripe' ? 'Stripe' : 'Razorpay'}</span>
                    <p>
                      {config?.provider === 'stripe'
                        ? 'Credit & Debit Cards'
                        : 'UPI (GPay, PhonePe, Paytm), Cards, Netbanking & Wallets'}
                    </p>
                  </div>

                  <ul className="upgrade-benefits">
                    {BENEFITS.map((benefit) => (
                      <li key={benefit}>
                        <Check size={15} aria-hidden="true" />
                        {benefit}
                      </li>
                    ))}
                  </ul>
                </motion.section>

                <motion.section
                  className="upgrade-card upgrade-form-card"
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.12 }}
                >
                  <div className="upgrade-card__heading">
                    <div className="upgrade-card__icon"><CreditCard size={19} aria-hidden="true" /></div>
                    <div>
                      <h2>Instant Checkout</h2>
                      <p>No manual verification — Pro activates as soon as payment succeeds.</p>
                    </div>
                  </div>

                  <div className="upgrade-checkout-summary">
                    <div>
                      <span>Plan</span>
                      <strong>ResuNova Pro</strong>
                    </div>
                    <div>
                      <span>Validity</span>
                      <strong>{config?.durationDays || 30} days</strong>
                    </div>
                    <div>
                      <span>Total due</span>
                      <strong>{amountLabel}</strong>
                    </div>
                  </div>

                  <button
                    className="upgrade-btn upgrade-btn--primary upgrade-btn--full"
                    type="button"
                    onClick={handlePayNow}
                    disabled={processing || verifying || !config?.configured}
                  >
                    {verifying ? (
                      <>
                        <Loader2 className="upgrade-spin" size={17} aria-hidden="true" />
                        Verifying payment…
                      </>
                    ) : processing ? (
                      <>
                        <Loader2 className="upgrade-spin" size={17} aria-hidden="true" />
                        Opening payment gateway…
                      </>
                    ) : (
                      <>
                        <Zap size={17} aria-hidden="true" />
                        Pay {amountLabel} &amp; Activate Pro
                      </>
                    )}
                  </button>

                  <ol className="upgrade-steps">
                    <li><span>1</span> Click Pay &amp; choose UPI or Card</li>
                    <li><span>2</span> Complete gateway checkout</li>
                    <li><span>3</span> Pro unlocks instantly</li>
                  </ol>

                  <p className="upgrade-fineprint">
                    <Lock size={14} aria-hidden="true" />
                    256-bit encrypted checkout. Your payment signature is verified server-side before unlocking Pro.
                  </p>
                </motion.section>
              </div>

              {history.length > 0 && (
                <section className="upgrade-card upgrade-history">
                  <div className="upgrade-card__heading">
                    <div className="upgrade-card__icon"><Receipt size={19} aria-hidden="true" /></div>
                    <div>
                      <h2>Recent Payment Attempts</h2>
                      <p>Gateway receipts linked to your account.</p>
                    </div>
                  </div>
                  <div className="upgrade-history-list">
                    {history.slice(0, 5).map((item) => (
                      <div key={item._id} className="upgrade-history-row">
                        <div>
                          <strong>{formatAmount(item.amount, item.currency)}</strong>
                          <span>{formatDate(item.paidAt || item.createdAt)}</span>
                        </div>
                        <div className="upgrade-history-meta">
                          <code>{item.paymentId || item.orderId}</code>
                          <span className={`upgrade-status upgrade-status--${item.status.toLowerCase()}`}>
                            {item.status === 'PAID' ? <CheckCircle2 size={12} /> : <ShieldCheck size={12} />}
                            {item.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
