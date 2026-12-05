import { defineEventHandler } from 'h3'
import { hasAdminBootstrapSecret } from '../../../utils/adminBootstrapSecret'
import { requireSessionAuth } from '../../../utils/auth'
import { getAdminBootstrapState } from '../../../utils/authStore'

export default defineEventHandler(async (event) => {
  const { userId } = await requireSessionAuth(event)
  const state = await getAdminBootstrapState(event, userId)
  const enabled = hasAdminBootstrapSecret(event)

  return {
    enabled,
    required: state.requiresBootstrap,
    adminExists: state.adminExists,
    isFirstUser: state.isFirstUser,
    canPromote: enabled && state.requiresBootstrap && state.isFirstUser,
  }
})
