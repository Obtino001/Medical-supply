import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { IconBrandMark, IconCheck, IconKey, IconUsers } from '../components/icons'
import { PasswordInput } from '../components/PasswordFields'
import { Button, Card, ErrorBox, Field, Input, Spinner, ThemeSelector, cx } from '../components/ui'
import { useAuth } from '../lib/auth'
import { validateOtpCode } from '../lib/password'

const LAST_EMAIL_KEY = 'wpi:lastLoginEmail'

type Mode = 'otp' | 'password' | 'forgot'

export default function Login() {
  const {
    session,
    workspaceId,
    loading,
    passwordRecovery,
    authCallbackError,
    clearAuthCallbackError,
    signIn,
    signInWithOtp,
    verifyEmailOtp,
    requestPasswordReset,
  } = useAuth()

  const [mode, setMode] = useState<Mode>('otp')
  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem(LAST_EMAIL_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [password, setPassword] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null)
  const [resetSentTo, setResetSentTo] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(authCallbackError)
  const [busy, setBusy] = useState(false)

  if (loading) return <Spinner />
  if (passwordRecovery) return <Navigate to="/reset-password" replace />
  if (workspaceId || session) return <Navigate to="/" replace />

  const rememberEmail = (clean: string) => {
    try {
      if (clean) localStorage.setItem(LAST_EMAIL_KEY, clean)
    } catch {
      /* ignore */
    }
  }

  const switchMode = (nextMode: Mode) => {
    setMode(nextMode)
    setErr(null)
    setResetSentTo(null)
    clearAuthCallbackError()
  }

  const sendOtpOrLink = async (e: FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim()
    if (!cleanEmail) {
      setErr('Enter your account email address.')
      return
    }
    rememberEmail(cleanEmail)
    clearAuthCallbackError()
    setBusy(true)
    setErr(null)
    const m = await signInWithOtp(cleanEmail)
    setBusy(false)
    if (m) {
      setErr(/signups not allowed/i.test(m) ? 'This email is not registered in this workspace yet.' : m)
    } else {
      setOtpSentTo(cleanEmail)
      setOtpCode('')
    }
  }

  const submitOtpCode = async (e: FormEvent) => {
    e.preventDefault()
    const targetEmail = (otpSentTo ?? email).trim()
    const vErr = validateOtpCode(otpCode)
    if (vErr) {
      setErr(vErr)
      return
    }
    clearAuthCallbackError()
    setBusy(true)
    setErr(null)
    const m = await verifyEmailOtp(targetEmail, otpCode)
    setBusy(false)
    if (m) setErr(m)
  }

  const submitSignIn = async (e: FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim()
    rememberEmail(cleanEmail)
    clearAuthCallbackError()
    setBusy(true)
    setErr(null)
    const m = await signIn(cleanEmail, password)
    setBusy(false)
    if (m) setErr(m)
  }

  const submitReset = async (e: FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim()
    if (!cleanEmail) {
      setErr('Enter your account email address.')
      return
    }
    rememberEmail(cleanEmail)
    clearAuthCallbackError()
    setBusy(true)
    setErr(null)
    setResetSentTo(null)
    const m = await requestPasswordReset(cleanEmail)
    setBusy(false)
    if (m) setErr(m)
    else setResetSentTo(cleanEmail)
  }

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-4 flex justify-end">
        <ThemeSelector compact />
      </div>
      <div className="mb-6 flex flex-col items-center text-center">
        <IconBrandMark size={40} />
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">Hafsa Medicose</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Wholesale Price Intelligence &amp; Market Comparison System</p>
      </div>

      <Card className="p-6">
        {mode !== 'forgot' && (
          <div className="mb-4 grid grid-cols-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] p-1">
            <button
              type="button"
              onClick={() => switchMode('otp')}
              className={cx(
                'rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
                mode === 'otp'
                  ? 'bg-[var(--bg-surface)] text-[var(--color-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              No password (Email)
            </button>
            <button
              type="button"
              onClick={() => switchMode('password')}
              className={cx(
                'rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
                mode === 'password'
                  ? 'bg-[var(--bg-surface)] text-[var(--color-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              Use password
            </button>
          </div>
        )}

        {mode === 'otp' && (
          <div className="space-y-4">
            <form onSubmit={sendOtpOrLink} className="space-y-3.5">
              <div>
                <h2 className="text-base font-medium text-[var(--text-primary)]">Sign in without password</h2>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Enter your workspace email once — sign in via email link or 6-digit code and stay signed in on this device.
                </p>
              </div>
              <Field label="Email address">
                <Input
                  type="email"
                  autoComplete="email"
                  placeholder="devyasir001@gmail.com"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              {err && !otpSentTo && <ErrorBox>{err}</ErrorBox>}
              <Button type="submit" disabled={busy} className="w-full">
                {busy && !otpSentTo
                  ? 'Sending…'
                  : otpSentTo
                    ? 'Resend sign-in link / code'
                    : 'Send sign-in link / code'}
              </Button>
            </form>

            {otpSentTo && (
              <form onSubmit={submitOtpCode} className="space-y-3 border-t border-[var(--border-default)] pt-4">
                <div className="flex items-start gap-2 rounded-lg border border-[var(--color-best-border)] bg-[var(--color-best-bg)] p-3 text-xs text-[var(--color-best)]">
                  <IconCheck size={16} className="mt-0.5 shrink-0" />
                  <div>
                    Email sent to <b className="font-semibold">{otpSentTo}</b>. Click the sign-in link in your inbox once — OR enter the 6-digit code below if shown in the email.
                  </div>
                </div>
                <Field label="6-digit email code (optional if using link)" hint="Only needed if typing a code instead of clicking the link">
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="123456"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                  />
                </Field>
                {err && <ErrorBox>{err}</ErrorBox>}
                <Button type="submit" disabled={busy || !otpCode.trim()} className="w-full">
                  <IconKey size={15} />
                  <span>{busy ? 'Verifying…' : 'Verify code & sign in'}</span>
                </Button>
              </form>
            )}
          </div>
        )}

        {mode === 'password' && (
          <form onSubmit={submitSignIn} className="space-y-4">
            <Field label="Email address">
              <Input
                type="email"
                autoComplete="username"
                placeholder="devyasir001@gmail.com"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label htmlFor="login-password" className="text-xs font-medium text-[var(--text-primary)] sm:text-[13px]">
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="text-xs font-medium text-[var(--color-primary)] hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <PasswordInput
                id="login-password"
                autoComplete="current-password"
                placeholder="Enter your password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {err && <ErrorBox>{err}</ErrorBox>}
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? 'Signing in…' : 'Sign in to workspace'}
            </Button>
          </form>
        )}

        {mode === 'forgot' && (
          <form onSubmit={submitReset} className="space-y-4">
            <div>
              <h2 className="text-base font-medium text-[var(--text-primary)]">Reset your password</h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Enter your account email and we will send you a password reset link.
              </p>
            </div>
            <Field label="Email address">
              <Input
                type="email"
                autoComplete="email"
                placeholder="devyasir001@gmail.com"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            {err && <ErrorBox>{err}</ErrorBox>}
            {resetSentTo && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--color-best-border)] bg-[var(--color-best-bg)] p-3 text-xs text-[var(--color-best)]">
                <IconCheck size={16} className="mt-0.5 shrink-0" />
                <div>
                  Password reset link sent to <b className="font-semibold">{resetSentTo}</b>. Check your inbox and Spam folder, and open it once.
                </div>
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Button type="submit" disabled={busy} className="w-full">
                {busy ? 'Sending link…' : 'Send password reset link'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                className="w-full"
                onClick={() => switchMode('otp')}
              >
                Back to sign in
              </Button>
            </div>
          </form>
        )}

        <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-secondary)]">
          <IconUsers size={16} className="mt-0.5 shrink-0 text-[var(--color-primary)]" />
          <span>Sign in with your partner email once — your browser stays signed in so you do not need to re-enter passwords.</span>
        </div>
      </Card>
    </div>
  )
}
