// Password validation and recovery URL helpers. Pure functions.

export const MIN_PASSWORD_LENGTH = 6

export function validateNewPassword(password: string, confirmPassword: string): string | null {
  if (!password) return 'Enter a new password.'
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
  }
  if (password !== confirmPassword) return 'Passwords do not match.'
  return null
}

export function hasRecoveryParams(loc: { hash?: string; search?: string; pathname?: string }): boolean {
  const hash = loc.hash ?? ''
  const search = loc.search ?? ''
  const pathname = loc.pathname ?? ''
  return (
    /(?:^|[#&])type=recovery(?:&|$)/i.test(hash) ||
    /(?:^|[?&])type=recovery(?:&|$)/i.test(search) ||
    pathname.replace(/\/+$/, '') === '/reset-password'
  )
}

export function getResetRedirectUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/reset-password`
}

export function getLoginRedirectUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/`
}

export function normalizeOtpCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').trim()
}

export function validateOtpCode(raw: string): string | null {
  const clean = normalizeOtpCode(raw)
  if (!clean) return 'Enter the verification code from your email.'
  if (!/^\d{6,8}$/.test(clean)) return 'Verification code must be 6 to 8 digits.'
  return null
}

export interface AuthCallbackError {
  code: string | null
  message: string
}

export function parseAuthCallbackError(loc: { hash?: string; search?: string }): AuthCallbackError | null {
  const tryParse = (raw: string | undefined): AuthCallbackError | null => {
    if (!raw) return null
    const clean = raw.replace(/^[#?]+/, '')
    if (!clean) return null
    const params = new URLSearchParams(clean)
    const err = params.get('error')
    const code = params.get('error_code')
    const desc = params.get('error_description')
    if (!err && !code && !desc) return null
    const normalizedDesc = desc ? desc.replace(/\+/g, ' ').trim() : ''
    if (code === 'otp_expired') {
      return {
        code,
        message: 'That email link or code is invalid, expired, or was already opened once. Request a fresh one below.',
      }
    }
    return {
      code: code ?? err,
      message: normalizedDesc || 'Authentication link could not be verified. Please try again.',
    }
  }
  return tryParse(loc.hash) ?? tryParse(loc.search)
}
