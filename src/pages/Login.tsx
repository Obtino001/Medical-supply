import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { IconBrandMark, IconCheck, IconUsers } from '../components/icons'
import { PasswordInput } from '../components/PasswordFields'
import { Button, Card, ErrorBox, Field, Input, Spinner, ThemeSelector } from '../components/ui'
import { useAuth } from '../lib/auth'

export default function Login() {
  const { session, loading, passwordRecovery, signIn, requestPasswordReset } = useAuth()
  const [mode, setMode] = useState<'signin' | 'forgot'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [resetSentTo, setResetSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Spinner />
  if (passwordRecovery) return <Navigate to="/reset-password" replace />
  if (session) return <Navigate to="/" replace />

  const submitSignIn = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    const m = await signIn(email.trim(), password)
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
        {mode === 'signin' ? (
          <form onSubmit={submitSignIn} className="space-y-4">
            <Field label="Email address">
              <Input
                type="email"
                autoComplete="username"
                placeholder="name@business.com"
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
                  onClick={() => {
                    setMode('forgot')
                    setErr(null)
                    setResetSentTo(null)
                  }}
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
        ) : (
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
                  Password reset link sent to <b className="font-semibold">{resetSentTo}</b>. Check your inbox and Spam folder.
                  If emails are not enabled on your Supabase project, an admin can also set a new password in Supabase Dashboard → Authentication → Users.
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
                onClick={() => {
                  setMode('signin')
                  setErr(null)
                  setResetSentTo(null)
                }}
              >
                Back to sign in
              </Button>
            </div>
          </form>
        )}

        <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-secondary)]">
          <IconUsers size={16} className="mt-0.5 shrink-0 text-[var(--color-primary)]" />
          <span>Sign in with your personal partner account. Both partners share the same shops, products, price lists, and wishlist in real time.</span>
        </div>
      </Card>
    </div>
  )
}
