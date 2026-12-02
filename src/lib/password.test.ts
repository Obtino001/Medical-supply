import { describe, expect, it } from 'vitest'
import {
  getLoginRedirectUrl,
  getResetRedirectUrl,
  hasRecoveryParams,
  normalizeOtpCode,
  parseAuthCallbackError,
  validateNewPassword,
  validateOtpCode,
} from './password'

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

  it('builds normalized redirect URLs and validates 6-8 digit email OTP codes', () => {
    expect(getResetRedirectUrl('https://medical-supply-inv.vercel.app')).toBe(
      'https://medical-supply-inv.vercel.app/reset-password',
    )
    expect(getResetRedirectUrl('http://localhost:5173/')).toBe('http://localhost:5173/reset-password')
    expect(getLoginRedirectUrl('https://medical-supply-inv.vercel.app/')).toBe('https://medical-supply-inv.vercel.app/')

    expect(normalizeOtpCode(' 123 456 ')).toBe('123456')
    expect(validateOtpCode('')).toBe('Enter the verification code from your email.')
    expect(validateOtpCode('12ab')).toBe('Verification code must be 6 to 8 digits.')
    expect(validateOtpCode('482-910')).toBeNull()
  })

  it('parses Supabase auth error hashes such as otp_expired into user-friendly guidance', () => {
    expect(
      parseAuthCallbackError({
        hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=',
      }),
    ).toEqual({
      code: 'otp_expired',
      message: 'That email link or code is invalid, expired, or was already opened once. Request a fresh one below.',
    })
    expect(parseAuthCallbackError({ hash: '', search: '' })).toBeNull()
  })
})
