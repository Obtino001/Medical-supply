import { Link, useNavigate } from 'react-router-dom'
import { IconBrandMark, IconKey } from '../components/icons'
import { UpdatePasswordForm } from '../components/PasswordFields'
import { Button, Card, Spinner, ThemeSelector } from '../components/ui'
import { useAuth } from '../lib/auth'

export default function ResetPassword() {
  const { loading, session, email, clearPasswordRecovery } = useAuth()
  const nav = useNavigate()

  if (loading) return <Spinner />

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
          <div className="space-y-3 text-center">
            <h2 className="text-base font-medium text-[var(--text-primary)]">Reset link needed or expired</h2>
            <p className="text-sm text-[var(--text-secondary)]">
              Open this page directly from the password reset email link sent to your inbox, or request a fresh link from the sign-in screen.
            </p>
            <div className="pt-1">
              <Link to="/login">
                <Button className="w-full" onClick={() => clearPasswordRecovery()}>
                  Go to sign in &amp; reset password
                </Button>
              </Link>
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}
