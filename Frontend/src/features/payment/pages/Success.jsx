import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { CheckCircle, ArrowLeft, Loader2, AlertCircle } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../../auth/hooks/useAuth'
import { verifyStripeSession } from '../../auth/services/payment.api'

export default function PaymentSuccess() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { refreshUser } = useAuth()
  const [verifying, setVerifying] = useState(true)
  const [errorMessage, setErrorMessage] = useState('')

  useEffect(() => {
    let cancelled = false
    const sessionId = searchParams.get('session_id')

    const syncAccount = async () => {
      try {
        if (sessionId) {
          await verifyStripeSession(sessionId)
        }
        await refreshUser()
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err.response?.data?.message || 'We could not confirm your payment yet. Please refresh or check your profile.'
          )
        }
      } finally {
        if (!cancelled) {
          setVerifying(false)
        }
      }
    }

    syncAccount()
    return () => { cancelled = true }
  }, [searchParams, refreshUser])

  return (
    <motion.main
      className="payment-status-page"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <motion.div
        className="payment-status-card"
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.2 }}
      >
        <div className={`payment-status-card__icon ${errorMessage ? 'payment-status-card__icon--cancel' : ''}`}>
          {verifying ? (
            <Loader2 size={44} className="upgrade-spin" />
          ) : errorMessage ? (
            <AlertCircle size={48} />
          ) : (
            <CheckCircle size={48} />
          )}
        </div>
        <h1>
          {verifying
            ? 'Activating Pro Access…'
            : errorMessage
              ? 'Verification Pending'
              : 'Payment Successful!'}
        </h1>
        <p>
          {verifying
            ? 'Confirming your payment with the gateway and unlocking your Pro features.'
            : errorMessage || 'Welcome to ResuNova Pro. You now have unlimited access to all features.'}
        </p>
        <button className="payment-status-card__btn" onClick={() => navigate('/dashboard')}>
          <ArrowLeft size={16} />
          Go to Dashboard
        </button>
      </motion.div>
    </motion.main>
  )
}
