import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { getLoginRedirectUrl, getResetRedirectUrl, hasRecoveryParams, normalizeOtpCode, parseAuthCallbackError } from './password'
import { supabase } from './supabase'
import type { Role } from './types'

interface AuthState {
  loading: boolean
  session: Session | null
  userId: string | null
  email: string | null
  role: Role | null
  workspaceId: string | null
  directAccess: boolean
  noWorkspace: boolean
  needsOpenAccessSql: boolean
  isAdmin: boolean
  passwordRecovery: boolean
  authCallbackError: string | null
  retryWorkspace: () => Promise<void>
  clearPasswordRecovery: () => void
  clearAuthCallbackError: () => void
  signIn: (email: string, password: string) => Promise<string | null>
  signInWithOtp: (email: string) => Promise<string | null>
  verifyEmailOtp: (email: string, token: string) => Promise<string | null>
  signOut: () => Promise<void>
  requestPasswordReset: (email: string) => Promise<string | null>
  updatePassword: (newPassword: string) => Promise<string | null>
}

const Ctx = createContext<AuthState | null>(null)
export const useAuth = () => useContext(Ctx)!

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [role, setRole] = useState<Role | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [directAccess, setDirectAccess] = useState(false)
  const [noWorkspace, setNoWorkspace] = useState(false)
  const [needsOpenAccessSql, setNeedsOpenAccessSql] = useState(false)
  const [passwordRecovery, setPasswordRecovery] = useState(() =>
    typeof window !== 'undefined' ? hasRecoveryParams(window.location) : false,
  )
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(() =>
    typeof window !== 'undefined' ? (parseAuthCallbackError(window.location)?.message ?? null) : null,
  )

  const loadWorkspace = useCallback(async (s: Session | null) => {
    if (s) {
      const { data, error } = await supabase
        .from('workspace_members')
        .select('role, workspace_id')
        .eq('user_id', s.user.id)
        .maybeSingle()
      if (!error && data) {
        setRole(data.role as Role)
        setWorkspaceId(data.workspace_id)
        setDirectAccess(false)
        setNoWorkspace(false)
        setNeedsOpenAccessSql(false)
        return
      }
      // Fallback: if direct open workspace SQL is enabled, allow workspace even without membership row
      const openWs = await supabase.from('workspaces').select('id').order('created_at').limit(1).maybeSingle()
      if (!openWs.error && openWs.data) {
        setRole('admin')
        setWorkspaceId(openWs.data.id)
        setDirectAccess(true)
        setNoWorkspace(false)
        setNeedsOpenAccessSql(false)
        return
      }
      setRole(null)
      setWorkspaceId(null)
      setDirectAccess(false)
      setNoWorkspace(true)
      setNeedsOpenAccessSql(false)
      return
    }

    // No auth session: attempt direct single-workspace mode (enabled by 0006_direct_open_workspace.sql)
    const { data: wsRow, error: wsErr } = await supabase
      .from('workspaces')
      .select('id')
      .order('created_at')
      .limit(1)
      .maybeSingle()

    if (!wsErr && wsRow?.id) {
      setRole('admin')
      setWorkspaceId(wsRow.id)
      setDirectAccess(true)
      setNoWorkspace(false)
      setNeedsOpenAccessSql(false)
      return
    }

    setRole(null)
    setWorkspaceId(null)
    setDirectAccess(false)
    setNoWorkspace(false)
    setNeedsOpenAccessSql(true)
  }, [])

  const retryWorkspace = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.auth.getSession()
    setSession(data.session)
    await loadWorkspace(data.session)
    setLoading(false)
  }, [loadWorkspace])

  useEffect(() => {
    let alive = true
    let currentUserId: string | null = null
    supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return
      currentUserId = data.session?.user.id ?? null
      if (data.session) setAuthCallbackError(null)
      setSession(data.session)
      await loadWorkspace(data.session)
      if (alive) setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecovery(true)
      } else if (event === 'SIGNED_OUT') {
        setPasswordRecovery(false)
      }
      if (s) setAuthCallbackError(null)
      const nextUserId = s?.user.id ?? null
      const userChanged = nextUserId !== currentUserId
      currentUserId = nextUserId
      setSession(s)
      if (userChanged) setLoading(true)
      // defer: calling supabase inside this callback can deadlock
      setTimeout(async () => {
        await loadWorkspace(s)
        if (alive && userChanged) setLoading(false)
      }, 0)
    })
    return () => {
      alive = false
      sub.subscription.unsubscribe()
    }
  }, [loadWorkspace])

  const value: AuthState = {
    loading,
    session,
    role,
    workspaceId,
    directAccess,
    noWorkspace,
    needsOpenAccessSql,
    passwordRecovery,
    authCallbackError,
    userId: session?.user.id ?? null,
    email: session?.user.email ?? null,
    isAdmin: directAccess || role === 'admin',
    retryWorkspace,
    clearPasswordRecovery: () => setPasswordRecovery(false),
    clearAuthCallbackError: () => setAuthCallbackError(null),
    signIn: async (email, password) => {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      return error ? error.message : null
    },
    signInWithOtp: async (email) => {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: {
          shouldCreateUser: false,
          emailRedirectTo: getLoginRedirectUrl(window.location.origin),
        },
      })
      return error ? error.message : null
    },
    verifyEmailOtp: async (email, token) => {
      const { error } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: normalizeOtpCode(token),
        type: 'email',
      })
      return error ? error.message : null
    },
    signOut: async () => {
      setPasswordRecovery(false)
      await supabase.auth.signOut()
    },
    requestPasswordReset: async (email) => {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: getResetRedirectUrl(window.location.origin),
      })
      return error ? error.message : null
    },
    updatePassword: async (newPassword) => {
      const { error } = await supabase.auth.updateUser({ password: newPassword })
      if (!error) setPasswordRecovery(false)
      return error ? error.message : null
    },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
