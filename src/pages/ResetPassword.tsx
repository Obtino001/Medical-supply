import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { IconBrandMark, IconCheck, IconKey } from '../components/icons'
import { UpdatePasswordForm } from '../components/PasswordFields'
import { Button, Card, ErrorBox, Field, Input, Spinner, ThemeSelector } from '../components/ui'
import { useAuth } from '../lib/auth'

export default function ResetPassword() {
  const { loading, session, email, authCallbackError, clearAuthCallbackError, clearPasswordRecovery, requestPasswordReset } = useAuth()
  const nav = useNavigate()
  const [resetEmail, setResetEmail] = useState('')
  const [err, setErr] = useState<string | null>(authCallbackError)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Spinner />

  const sendFreshLink = async (e: FormEvent) => {
    e.preventDefault()
    const clean = resetEmail.trim()
    if (!clean) {
      setErr('Enter your account email address.')
      return
    }
    clearAuthCallbackError()
    setBusy(true)
    setErr(null)
    setSentTo(null)
    const m = await requestPasswordReset(clean)
    setBusy(false)
    if (m) setErr(m)
    else setSentTo(clean)
  }

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-4 flex justify-end">
        <ThemeSelector compact />
      </div>
      <div className="mb-6 flex flex-col items-center text-center">
        <IconBrandMark size={40} />
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">Hafsa Medicose</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Set a new password for your workspace account</p>
      </div>

      <Card className="space-y-4 p-6">
        {session ? (
          <>
            <div className="flex items-start gap-2.5 rounded-lg border border-[var(--color-primary-border)] bg-[var(--color-primary-light)]/50 p-3 text-xs text-[var(--text-primary)]">
              <IconKey size={16} className="mt-0.5 shrink-0 text-[var(--color-primary)]" />
              <div>
                Setting new password for <b className="font-semibold">{email ?? 'your account'}</b>.
              </div>
            </div>
            <UpdatePasswordForm
              submitLabel="Save new password & continue"
              onSuccess={() => {
                clearPasswordRecovery()
                nav('/', { replace: true })
              }}
            />
            <div className="border-t border-[var(--border-default)] pt-3 text-center">
              <Link
                to="/"
                onClick={() => clearPasswordRecovery()}
                className="text-xs font-medium text-[var(--color-primary)] hover:underline"
              >
                Skip and return to workspace
              </Link>
            </div>
          </>
        ) : (
          <form onSubmit={sendFreshLink} className="space-y-3.5">
            <div>
              <h2 className="text-base font-medium text-[var(--text-primary)]">Reset link needed or expired</h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Request a fresh reset link below, then open the link once from your email.
              </p>
            </div>
            <Field label="Email address">
              <Input
                type="email"
                autoComplete="email"
                placeholder="devyasir001@gmail.com"
                required
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
              />
            </Field>
            {err && <ErrorBox>{err}</ErrorBox>}
            {sentTo && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--color-best-border)] bg-[var(--color-best-bg)] p-3 text-xs text-[var(--color-best)]">
                <IconCheck size={16} className="mt-0.5 shrink-0" />
                <span>Fresh reset link sent to {sentTo}. Open the email link once cleanly.</span>
              </div>
            )}
            <div className="flex flex-col gap-2 pt-1">
              <Button type="submit" disabled={busy} className="w-full">
                {busy ? 'Sending link…' : 'Send fresh reset link'}
              </Button>
              <Link to="/login" onClick={() => { clearPasswordRecovery(); clearAuthCallbackError() }}>
                <Button type="button" variant="secondary" className="w-full">
                  Back to sign in
                </Button>
              </Link>
            </div>
          </form>
        )}
      </Card>
    </div>
  )
}
