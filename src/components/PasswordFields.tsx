import { useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { useAuth } from '../lib/auth'
import { validateNewPassword } from '../lib/password'
import { IconCheck, IconEye, IconEyeOff } from './icons'
import { Button, ErrorBox, Field, Input } from './ui'

export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <Input {...props} type={show ? 'text' : 'password'} className={`pr-10 ${props.className ?? ''}`} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        {show ? <IconEyeOff size={16} /> : <IconEye size={16} />}
      </button>
    </div>
  )
}

export function UpdatePasswordForm({
  submitLabel = 'Update password',
  onSuccess,
}: {
  submitLabel?: string
  onSuccess?: () => void
}) {
  const { updatePassword } = useAuth()
  const [pw, setPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [okMsg, setOkMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setErr(null)
    setOkMsg(null)
    const vErr = validateNewPassword(pw, confirmPw)
    if (vErr) {
      setErr(vErr)
      return
    }
    setBusy(true)
    const msg = await updatePassword(pw)
    setBusy(false)
    if (msg) {
      setErr(msg)
      return
    }
    setPw('')
    setConfirmPw('')
    setOkMsg('Password updated successfully.')
    onSuccess?.()
  }

  return (
    <form onSubmit={submit} className="space-y-3.5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New password" hint="At least 6 characters">
          <PasswordInput
            autoComplete="new-password"
            placeholder="Enter new password"
            required
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
        </Field>
        <Field label="Confirm new password">
          <PasswordInput
            autoComplete="new-password"
            placeholder="Re-enter new password"
            required
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
          />
        </Field>
      </div>
      {err && <ErrorBox>{err}</ErrorBox>}
      {okMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--color-best-border)] bg-[var(--color-best-bg)] px-3 py-2 text-sm text-[var(--color-best)]">
          <IconCheck size={16} className="shrink-0" />
          <span>{okMsg}</span>
        </div>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : submitLabel}
      </Button>
    </form>
  )
}
