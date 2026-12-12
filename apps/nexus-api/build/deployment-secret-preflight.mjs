import { readFileSync } from 'node:fs'

/**
 * Cloudflare Workers credential preflight for `tuff-nexus-api`.
 *
 * Reads the canonical secret inventory (`shared/security/deployment-secret-inventory.json`)
 * and verifies live Cloudflare Worker secrets via the Workers REST API so scheduled drift
 * checks run without `pnpm install` or legacy Cloudflare Pages dependencies.
 */

const inventory = JSON.parse(
  readFileSync(new URL('../shared/security/deployment-secret-inventory.json', import.meta.url), 'utf8'),
)

function readInventoryNames(section) {
  const names = inventory[section]
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || name.trim() === '')) {
    throw new Error(`Invalid deployment credential inventory section: ${section}`)
  }
  return Object.freeze([...names].sort())
}

export const REQUIRED_SECRET_NAMES = readInventoryNames('required')
export const PRODUCTION_REQUIRED_SECRET_NAMES = readInventoryNames('productionRequired')
export const FEATURE_GATED_SECRET_NAMES = readInventoryNames('featureGated')
export const OPTIONAL_SECRET_NAMES = readInventoryNames('optional')

export const DEPLOYMENT_CREDENTIAL_NAMES = Object.freeze(
  [
    ...REQUIRED_SECRET_NAMES,
    ...PRODUCTION_REQUIRED_SECRET_NAMES,
    ...FEATURE_GATED_SECRET_NAMES,
    ...OPTIONAL_SECRET_NAMES,
  ].sort(),
)

if (new Set(DEPLOYMENT_CREDENTIAL_NAMES).size !== DEPLOYMENT_CREDENTIAL_NAMES.length) {
  throw new Error('Deployment credential inventory names must belong to exactly one section.')
}

export const DEFAULT_WORKER_SCRIPT_NAME = 'tuff-nexus-api'
export const LOCAL_PREVIEW_MARKER_NAME = 'NEXUS_LOCAL_PAGES_PREVIEW'

export const DEPLOYMENT_SECRET_ERROR_CODES = Object.freeze({
  missingConfiguration: 'DEPLOYMENT_SECRET_PREFLIGHT_CONFIG_MISSING',
  metadataUnavailable: 'DEPLOYMENT_SECRET_METADATA_UNAVAILABLE',
  missingInventory: 'DEPLOYMENT_SECRET_INVENTORY_MISSING',
  invalidBindingType: 'DEPLOYMENT_SECRET_BINDING_TYPE_INVALID',
  localMarkerConfigured: 'DEPLOYMENT_LOCAL_MARKER_REMOTE_BINDING',
})

export const DEPLOYMENT_SECRET_EXIT_CODES = Object.freeze({
  missingConfiguration: 64,
  metadataUnavailable: 69,
  missingInventory: 78,
  invalidBindingType: 78,
  localMarkerConfigured: 78,
})

export class DeploymentSecretPreflightError extends Error {
  constructor(code, message, options = {}) {
    super(`[${code}] ${message}`)
    this.name = 'DeploymentSecretPreflightError'
    this.code = code
    this.exitCode = options.exitCode ?? DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable
    this.missingNames = options.missingNames ?? []
    this.invalidTypeNames = options.invalidTypeNames ?? []
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function requiredProductionWorkerSecretNames() {
  return Object.freeze([...REQUIRED_SECRET_NAMES, ...PRODUCTION_REQUIRED_SECRET_NAMES].sort())
}

export function parseWorkerSecrets(payload) {
  if (!isRecord(payload) || payload.success !== true || !Array.isArray(payload.result)) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.metadataUnavailable,
      'Cloudflare Worker secret metadata was unavailable.',
      { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable },
    )
  }

  const bindings = payload.result
    .filter(entry => isRecord(entry) && typeof entry.name === 'string' && entry.name.trim() !== '')
    .map(entry => ({
      name: entry.name.trim(),
      type: typeof entry.type === 'string' ? entry.type : null,
    }))
    .sort((left, right) => left.name.localeCompare(right.name))

  if (bindings.some(binding => binding.name === LOCAL_PREVIEW_MARKER_NAME)) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.localMarkerConfigured,
      `${LOCAL_PREVIEW_MARKER_NAME} is local-only and must not be configured on Cloudflare Worker.`,
      { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.localMarkerConfigured },
    )
  }

  return bindings
}

export function assertWorkerCredentialBindings(bindings, scriptName = DEFAULT_WORKER_SCRIPT_NAME) {
  const bindingTypes = new Map(bindings.map(binding => [binding.name, binding.type]))
  const invalidTypeNames = DEPLOYMENT_CREDENTIAL_NAMES.filter(
    name => bindingTypes.has(name) && bindingTypes.get(name) !== 'secret_text',
  )

  if (invalidTypeNames.length > 0) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.invalidBindingType,
      `Credential-bearing bindings on Worker "${scriptName}" must use secret_text: ${invalidTypeNames.join(', ')}.`,
      {
        exitCode: DEPLOYMENT_SECRET_EXIT_CODES.invalidBindingType,
        invalidTypeNames,
      },
    )
  }

  const secretNames = new Set(
    bindings.filter(binding => binding.type === 'secret_text').map(binding => binding.name),
  )
  const required = requiredProductionWorkerSecretNames()
  const missingNames = required.filter(name => !secretNames.has(name))

  if (missingNames.length > 0) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.missingInventory,
      `Missing required Cloudflare Worker "${scriptName}" Secrets: ${missingNames.join(', ')}.`,
      {
        exitCode: DEPLOYMENT_SECRET_EXIT_CODES.missingInventory,
        missingNames,
      },
    )
  }

  return {
    scriptName,
    required: [...required],
    featureGatedPresent: FEATURE_GATED_SECRET_NAMES.filter(name => secretNames.has(name)),
    featureGatedAbsent: FEATURE_GATED_SECRET_NAMES.filter(name => !secretNames.has(name)),
    optionalPresent: OPTIONAL_SECRET_NAMES.filter(name => secretNames.has(name)),
  }
}

function requirePreflightEnvironment(env) {
  const missingNames = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'].filter(
    name => typeof env[name] !== 'string' || env[name].trim() === '',
  )
  if (missingNames.length > 0) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.missingConfiguration,
      `Missing preflight environment variables: ${missingNames.join(', ')}.`,
      {
        exitCode: DEPLOYMENT_SECRET_EXIT_CODES.missingConfiguration,
        missingNames,
      },
    )
  }

  return {
    accountId: env.CLOUDFLARE_ACCOUNT_ID.trim(),
    apiToken: env.CLOUDFLARE_API_TOKEN.trim(),
    scriptName:
      typeof env.CLOUDFLARE_WORKER_NAME === 'string' && env.CLOUDFLARE_WORKER_NAME.trim()
        ? env.CLOUDFLARE_WORKER_NAME.trim()
        : DEFAULT_WORKER_SCRIPT_NAME,
  }
}

async function fetchWorkerSecrets({ accountId, apiToken, scriptName }, fetchImpl) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptName)}/secrets`
  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: 'application/json',
      },
    })
  }
  catch {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.metadataUnavailable,
      `Cloudflare Worker "${scriptName}" secrets request failed.`,
      { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable },
    )
  }

  if (!response.ok) {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.metadataUnavailable,
      `Cloudflare Worker "${scriptName}" secrets request failed with HTTP ${response.status}.`,
      { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable },
    )
  }

  try {
    return await response.json()
  }
  catch {
    throw new DeploymentSecretPreflightError(
      DEPLOYMENT_SECRET_ERROR_CODES.metadataUnavailable,
      `Cloudflare Worker "${scriptName}" secrets response was invalid JSON.`,
      { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable },
    )
  }
}

export async function runDeploymentSecretPreflight({
  env = process.env,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  try {
    const config = requirePreflightEnvironment(env)
    const payload = await fetchWorkerSecrets(config, fetchImpl)
    const bindings = parseWorkerSecrets(payload)
    const result = assertWorkerCredentialBindings(bindings, config.scriptName)

    logger.log(
      `[DEPLOYMENT_SECRET_PREFLIGHT_OK] Worker "${config.scriptName}" verified ${result.required.length} required Secrets (${result.featureGatedPresent.length}/${FEATURE_GATED_SECRET_NAMES.length} feature-gated configured).`,
    )
    if (result.featureGatedAbsent.length > 0) {
      logger.warn(
        `[DEPLOYMENT_SECRET_PREFLIGHT_INFO] Unconfigured feature-gated Secrets on "${config.scriptName}": ${result.featureGatedAbsent.join(', ')}`,
      )
    }

    return result
  }
  catch (error) {
    const safeError = error instanceof DeploymentSecretPreflightError
      ? error
      : new DeploymentSecretPreflightError(
          DEPLOYMENT_SECRET_ERROR_CODES.metadataUnavailable,
          'Cloudflare Worker deployment Secret preflight failed.',
          { exitCode: DEPLOYMENT_SECRET_EXIT_CODES.metadataUnavailable },
        )
    logger.error(safeError.message)
    throw safeError
  }
}
