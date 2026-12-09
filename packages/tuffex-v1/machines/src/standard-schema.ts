/**
 * Zero-dependency Standard Schema v1 client (https://standardschema.dev).
 * Works seamlessly with Zod v4+, Valibot v1+, ArkType v2+, or any custom schema
 * implementing the `~standard` protocol.
 */
export interface StandardSchemaV1PathSegment {
  readonly key: PropertyKey
}

export interface StandardSchemaV1Issue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | StandardSchemaV1PathSegment>
}

export type StandardSchemaV1Result<Output>
  = | { readonly value: Output, readonly issues?: undefined }
    | { readonly issues: ReadonlyArray<StandardSchemaV1Issue> }

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown,
    ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>
  }
}

export interface TxValidationIssue {
  readonly path: string
  readonly message: string
}

export type TxValidationOutcome<Output>
  = | {
    readonly ok: true
    readonly value: Output
    readonly issues: readonly []
    readonly fieldErrors: Readonly<Record<string, string>>
  }
  | {
    readonly ok: false
    readonly value?: undefined
    readonly issues: readonly TxValidationIssue[]
    readonly fieldErrors: Readonly<Record<string, string>>
  }

function formatIssuePath(path: StandardSchemaV1Issue['path']): string {
  if (!path || path.length === 0)
    return ''
  return path
    .map(segment => (typeof segment === 'object' && segment !== null && 'key' in segment
      ? String(segment.key)
      : String(segment)))
    .join('.')
}

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  return (
    typeof value === 'object'
    && value !== null
    && '~standard' in value
    && typeof (value as StandardSchemaV1)['~standard']?.validate === 'function'
  )
}

export async function validateStandardSchema<Input, Output>(
  schema: StandardSchemaV1<Input, Output>,
  input: unknown,
): Promise<TxValidationOutcome<Output>> {
  const result = await schema['~standard'].validate(input)
  if (result.issues && result.issues.length > 0) {
    const issues: TxValidationIssue[] = []
    const fieldErrors: Record<string, string> = {}
    for (const issue of result.issues) {
      const path = formatIssuePath(issue.path)
      issues.push({ path, message: issue.message })
      if (!(path in fieldErrors))
        fieldErrors[path] = issue.message
    }
    return { ok: false, issues, fieldErrors }
  }
  return {
    ok: true,
    value: (result as { readonly value: Output }).value,
    issues: [],
    fieldErrors: {},
  }
}
