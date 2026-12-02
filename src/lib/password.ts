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
