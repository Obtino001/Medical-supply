import { describe, expect, it } from 'vitest'
import { getResetRedirectUrl, hasRecoveryParams, validateNewPassword } from './password'

describe('Password validation & recovery routing helpers', () => {
  it('validates new password requirements and confirmation match', () => {
    expect(validateNewPassword('', '')).toBe('Enter a new password.')
    expect(validateNewPassword('12345', '12345')).toBe('Password must be at least 6 characters long.')
    expect(validateNewPassword('secret12', 'secret99')).toBe('Passwords do not match.')
    expect(validateNewPassword('Hafsa@2026', 'Hafsa@2026')).toBeNull()
  })

  it('detects Supabase recovery URL parameters cleanly', () => {
    expect(hasRecoveryParams({ hash: '#access_token=tok&type=recovery' })).toBe(true)
    expect(hasRecoveryParams({ search: '?type=recovery&code=123' })).toBe(true)
    expect(hasRecoveryParams({ pathname: '/reset-password' })).toBe(true)
    expect(hasRecoveryParams({ hash: '', search: '', pathname: '/login' })).toBe(false)
    expect(hasRecoveryParams({ pathname: '/compare', search: '?q=PANADOL' })).toBe(false)
  })

  it('builds normalized reset redirect URLs without double slashes', () => {
    expect(getResetRedirectUrl('https://medical-supply-inv.vercel.app')).toBe(
      'https://medical-supply-inv.vercel.app/reset-password',
    )
    expect(getResetRedirectUrl('http://localhost:5173/')).toBe('http://localhost:5173/reset-password')
  })
})
